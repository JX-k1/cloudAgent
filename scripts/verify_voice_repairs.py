"""Verify the actual exported E1 project archives and assemble review packages."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import csv
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

from repair_voice_boards import PREFIXES, ROOT, require_paths

sys.path.insert(0, str(ROOT / "deploy/kicad-generator"))
from generate import find_kicad_cli, parse_checks
from quality import audit
from traceforge.design.spec import load_spec
from traceforge.kicad.pcb import read_board


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def verify(case, source, dest, cli, samples):
    key = case["id"]
    original = samples / key
    for name, digest in case["sha256"].items():
        if sha256((original / name).read_bytes()).hexdigest() != digest:
            raise ValueError(f"Historical input changed {key}/{name}")
    src = source / key
    preview = load(src / "preview.json")
    assets = ROOT / "data/kicad-previews" / preview["id"]
    folder = dest / key[:8]
    folder.mkdir()
    with zipfile.ZipFile(assets / "project.zip") as z:
        if z.testzip():
            raise ValueError("Corrupt preview ZIP")
        for name in z.namelist():
            if name.endswith(".kicad_prl"):
                continue
            z.extract(name, folder)
    evidence = folder / "checks"
    evidence.mkdir()
    shutil.copyfile(src / "changes.json", folder / "changes.json")
    shutil.copyfile(assets / "design.yaml", folder / "design.yaml")
    shutil.copyfile(assets / "pcb.png", folder / "pcb.png")
    spec = load_spec(folder / "design.yaml")
    before = load_spec(original / "design.yaml")
    digest = sha256((folder / "design.yaml").read_bytes()).hexdigest()
    q = load(folder / "quality.json")
    if (q != preview["quality"] or not preview["ok"] or q["build"]["inputSha256"] != digest
            or spec.board != before.board or spec.rev != "E1-" + key[:8]
            or (src / "design.yaml").read_text(encoding="utf-8").strip() !=
            (folder / "design.yaml").read_text(encoding="utf-8")):
        raise AssertionError((key, "version or board mismatch"))
    parts = {p.ref: p.model_dump() for p in spec.parts}
    require_paths(parts)
    for part in before.parts:
        if part.ref in ("U1", "J1", "J2", "J3", "J4") and part.pins != parts[part.ref]["pins"]:
            raise AssertionError((key, part.ref, "interface changed"))
    for name in ("libs/pwr_ext.kicad_sym", "sym-lib-table", "audio.kicad_sch",
                 "controller.kicad_sch", "cell_protection.kicad_sch", "power.kicad_sch"):
        if not (folder / name).is_file():
            raise ValueError(f"Missing {name}")
    pcb, = folder.glob("*.kicad_pcb")
    sch = pcb.with_suffix(".kicad_sch")
    def run(*args):
        subprocess.run([str(cli), *args], cwd=folder, capture_output=True, check=True, timeout=180)
    erc = evidence / "erc.rpt"
    parity = evidence / "drc.json"
    netlist = evidence / "netlist.net"
    run("sch", "erc", sch.name, "-o", str(erc))
    run("sch", "export", "netlist", sch.name, "-o", str(netlist))
    run("pcb", "drc", "--schematic-parity", "--format", "json", pcb.name, "-o", str(parity))
    data = load(parity)
    actual = audit(spec, pcb, netlist, data)
    checks = parse_checks(erc, assets / "drc.rpt")
    if (checks["erc_errors"] != 0 or data["schematic_parity"] or actual["issues"]
            or data["unconnected_items"] or any(x["severity"] == "error" for x in data["violations"])
            or actual["conflictPads"] or len(actual["bypass"]) != 8
            or any(item["mm"] is None or item["mm"] > 5 for item in actual["bypass"])):
        raise AssertionError((key, "failed KiCad or electrical audit", checks, actual["issues"]))
    if checks["erc_warnings"] != q["checks"]["erc_warnings"] or len(data["violations"]) != q["checks"]["drc_warnings"]:
        raise AssertionError((key, "changed warnings after extraction"))
    if {layer for zone in actual["planes"] if zone["filled"] and zone["net"] == "GND"
            for layer in zone["layers"]} != {"F.Cu", "B.Cu"}:
        raise AssertionError((key, "missing copper"))
    # Check physical pad membership independently of power flags or net names alone.
    nets = {}
    for fp in read_board(pcb).footprints:
        for pad in fp.pads:
            if pad.net and pad.number:
                nets.setdefault(pad.net, set()).add(f"{fp.reference}.{pad.number}")
    expected = {
        "BAT_N": "J2.2 Q1.2 U3.6 C10.2", "BAT_MID": "Q1.3 Q2.3",
        "BAT_P": "U2.3 J2.1 D1.2 R5.1 C11.1", "DW_VCC": "U3.5 R5.2 C10.1",
        "CS_SENSE": "U3.2 R6.1", "OD_GATE": "U3.1 Q1.1", "OC_GATE": "U3.3 Q2.1",
        "I2S_MIC_SD": "U1.6 U6.6 R9.1", "I2S_BCLK": "U1.4 U5.16 U6.4",
        "I2S_LRCLK": "U1.5 U5.14 U6.1", "I2S_AMP_DIN": "U1.7 U5.1",
        "SPK_P": "J3.1 U5.9", "SPK_N": "J3.2 U5.10", "USB_FUSED": "F1.2 L1.1",
    }
    for net, pins in expected.items():
        if nets.get(net) != set(pins.split()):
            raise AssertionError((key, net, nets.get(net)))
    for net, pins in {"GND": "U5.2 U5.3 U5.11 U5.15 U5.17 U6.2 U6.3 R9.2 R6.2 Q2.2",
                      "VCC": "D1.1 D3.1 U4.1 U5.4 U5.7 U5.8 C12.1",
                      "VCC_F": "L1.2 D3.2", "+3V3": "U1.2 U4.5 U6.5 C9.1 C7.1"}.items():
        if not set(pins.split()) <= nets[net]:
            raise AssertionError((key, net, "missing required pad"))
    run("sch", "export", "svg", sch.name, "-o", "sheets/")
    if len(list((folder / "sheets").glob("*.svg"))) != 5:
        raise ValueError("Incomplete schematic export")
    with (folder / "components.csv").open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["位号", "标称值", "原理图符号", "封装", "子图"])
        writer.writerows((p.ref, p.value, p.symbol, p.footprint, p.sheet) for p in spec.parts)
    return dict(original=key, preview=preview["id"], sha256=digest, components=len(parts),
                beforeConflicts=len(case["conflicts"]), beforePinRoles=len(case["pins"]),
                ercErrors=checks["erc_errors"], ercWarnings=checks["erc_warnings"],
                drcWarnings=dict(Counter(r["type"] for r in data["violations"])),
                drcErrors=0, parity=data["schematic_parity"], unconnected=len(data["unconnected_items"]),
                pinAudit=actual["issues"], bypass=actual["bypass"], powerTraces=actual["powerTraces"],
                planes=actual["planes"], advisory=preview["warnings"])


def bundle(dest):
    rows = load(dest / "verification.json")
    if {r["original"][:8] for r in rows} != PREFIXES or len(rows) != 5:
        raise AssertionError("Incomplete project set")
    note = ROOT / "docs/语音板E1电气修复.md"
    shutil.copyfile(note, dest / "README.md")
    output = dest.parent / (dest.name + "-voice-boards.zip")
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED) as z:
        for file in sorted(dest.rglob("*")):
            if not file.is_file() or file.suffix in (".kicad_prl", ".lck"):
                continue
            data = file.read_bytes()
            if file.name == "netlist.net":
                # Preserve the actual netlist. Remove only the workstation prefix in its source field.
                data = re.sub(rb'\(source "[^"]+esp32-s3-voice-board\.kicad_sch"\)',
                              b'(source "esp32-s3-voice-board.kicad_sch")', data, count=1)
            z.writestr(file.relative_to(dest).as_posix(), data)
    with zipfile.ZipFile(output) as z:
        if z.testzip() or len([n for n in z.namelist() if n.endswith(".kicad_pcb")]) != 5:
            raise AssertionError("Bad bundle")
        for row in rows:
            key = row["original"][:8]
            if sha256(z.read(f"{key}/design.yaml")).hexdigest() != row["sha256"]:
                raise AssertionError("Bundle input mismatch")
    return output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--samples", type=Path, default=ROOT / "out/hardware-regression-20261215/samples")
    args = parser.parse_args()
    cases = [c for c in load(ROOT / "tests/hardware-baseline.json") if c["id"][:8] in PREFIXES]
    if len(cases) != 5:
        raise ValueError("Expected five boards")
    dest = args.out.resolve()
    dest.mkdir(parents=True, exist_ok=False)
    cli = find_kicad_cli()
    with ThreadPoolExecutor(max_workers=2) as pool:
        rows = list(pool.map(lambda case: verify(case, args.source, dest, cli, args.samples), cases))
    (dest / "verification.json").write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    print(bundle(dest))
    for row in rows:
        print(row["original"], row["preview"], row["drcWarnings"])


if __name__ == "__main__":
    main()
