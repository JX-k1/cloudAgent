"""Run with the generator venv. Historical inputs are immutable and never used as rules."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
GEN = ROOT / "deploy/kicad-generator"
sys.path.insert(0, str(GEN))
from generate import find_kicad_cli, supports_zone_save
from quality import audit
from traceforge.design.spec import load_spec


def run_case(case, out, cli, rebuild, refill, samples):
    base = samples / case["id"]
    for name, digest in case["sha256"].items():
        if hashlib.sha256((base / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Historical sample changed: {base}/{name}")
    dest = out / case["id"]
    dest.mkdir(exist_ok=True, parents=True)
    spec = load_spec(base / "design.yaml")
    if rebuild:
        with (dest / "build.log").open("w", encoding="utf-8") as log:
            subprocess.run([sys.executable, str(GEN / "generate.py"), "--out", str(dest),
                            "--design", str(base / "design.yaml"), "--skip-gerber", "--fix-small-drills"],
                           env={**os.environ, "KICAD_EXTRA_LIB_DIRS": str(ROOT / "data/kicad-curated"),
                                "PYTHONUTF8": "1"}, stdout=log, stderr=subprocess.STDOUT,
                           check=True, timeout=600)
        report = json.loads((dest / "report.json").read_text(encoding="utf-8"))
        q = report["quality"]
        if q["build"]["inputSha256"] != case["sha256"]["design.yaml"]:
            raise AssertionError((case["id"], "wrong design"))
        if q["status"] != ("review" if report["ok"] else "blocked"):
            raise AssertionError((case["id"], "inconsistent gate"))
        if q["score"] != sum(d["points"] for d in q["dimensions"]) or sum(d["max"] for d in q["dimensions"]) != 100:
            raise AssertionError((case["id"], "invalid score"))
        if any((dest / "gerber").glob("*")):
            raise AssertionError((case["id"], "regression must not produce fabrication files"))
        return dict(id=case["id"], ok=report["ok"], checks=report["checks"], quality=report["quality"])
    with tempfile.TemporaryDirectory() as tmp:
        with zipfile.ZipFile(base / "project.zip") as z:
            for name in z.namelist():
                if name.endswith((".kicad_sch", ".kicad_pcb", ".kicad_pro", ".kicad_sym", "sym-lib-table", "fp-lib-table")):
                    z.extract(name, tmp)
        board = next(Path(tmp).glob("*.kicad_pcb"))
        output = dest / "parity.json"
        subprocess.run([str(cli), "pcb", "drc", "--schematic-parity", *refill, "--format",
                        "json", "-o", str(output), str(board)], check=True, capture_output=True, timeout=180)
        q = audit(spec, board, base / "netlist.net", json.loads(output.read_text(encoding="utf-8")))
    conflicts = {x["target"] for x in q["issues"] if x["code"] == "SPEC_NET"}
    roles = {x["target"] for x in q["issues"] if x["code"] == "PIN_ROLE"}
    expected = {f"U5.{k}" for k in case["conflicts"]}
    # TraceForge may omit pad UUIDs. Resolve KiCad diagnostics by exact physical location.
    actual = [x for x in q["conflictPads"]]
    if set(actual) != expected or len(actual) != len(expected) or conflicts != expected:
        raise AssertionError((case["id"], "parity", actual, conflicts, expected))
    if roles != set(case["pins"]):
        raise AssertionError((case["id"], "pins", roles, case["pins"]))
    if not any(x["code"] == "MISSING_PLANE" for x in q["issues"]):
        raise AssertionError((case["id"], "plane"))
    old = json.loads((base / "result.json").read_text(encoding="utf-8"))
    return dict(id=case["id"], name=spec.name, oldOk=old["ok"], metrics=old["metrics"], quality=q)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--samples", type=Path, default=ROOT / "data/kicad-previews",
                        help="Read-only sample folder containing the frozen project IDs")
    parser.add_argument("--rebuild", action="store_true")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()
    cli = find_kicad_cli()
    if not cli:
        raise RuntimeError("KiCad CLI required")
    cases = json.loads((ROOT / "tests/hardware-baseline.json").read_text(encoding="utf-8"))
    if len({c["id"] for c in cases}) != 18:
        raise ValueError("Expected 18 historical projects")
    args.out.mkdir(parents=True, exist_ok=False)
    refill = ["--refill-zones"] if supports_zone_save(cli) else []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        rows = list(pool.map(lambda c: run_case(c, args.out, cli, args.rebuild, refill, args.samples), cases))
    # Independent labels for the additional battery-to-USB finding. Never passed into the detector.
    expected_paths = {"2be8f5e6", "5e93ea5f", "e76135fc", "7d4bf600", "0dc952f8", "4fe46f85", "3503d3d7"}
    for row in rows:
        paths = [issue["target"] for issue in row["quality"]["issues"] if issue["code"] == "USB_BACKFEED"]
        if paths != (["D1.1"] if row["id"][:8] in expected_paths else []) or (paths and row.get("ok")):
            raise AssertionError((row["id"], "unexpected USB sourcing path result", paths))
    counts = {code: sum(x["code"] == code for r in rows for x in r["quality"]["issues"])
              for code in ("NET_CONFLICT", "MISSING_PLANE", "PIN_ROLE", "USB_BACKFEED")}
    counts["projects"] = len(rows)
    counts["passed" if args.rebuild else "oldPassed"] = sum(r.get("ok", r.get("oldOk")) for r in rows)
    print(counts)
    (args.out / "results.json").write_text(json.dumps(dict(counts=counts, cases=rows),
                                                       ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
