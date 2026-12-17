"""Compare the routed PCBs of the 18 frozen designs. Use the generator venv."""
import argparse
from collections import Counter
import json
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy/kicad-generator"))
from traceforge.kicad.pcb import read_board
from generate import find_kicad_cli


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def recheck(pcb, checks, quality):
    """Read-only DRC on the persisted PCB, without an implicit refill."""
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "parity.json"
        subprocess.run([str(find_kicad_cli()), "pcb", "drc", "--schematic-parity",
                        "--format", "json", str(pcb.resolve()), "-o", str(output)],
                       check=True, capture_output=True, timeout=180)
        result = load(output)
    rows = result["violations"] + result["unconnected_items"]
    if (Counter(r["type"] for r in rows if r["severity"] == "error") != Counter(quality["drcTypes"])
            or len(result["unconnected_items"]) != checks["unconnected_pads"]
            or sum(r["severity"] == "warning" for r in rows) != checks["drc_warnings"]
            or Counter(r["type"] for r in result["schematic_parity"]) !=
               Counter(r["type"] for r in quality["parity"])):
        raise AssertionError((pcb, "fresh KiCad diagnostics differ"))


def measure(folder, manifest, adaptive=False, verify=False, reference=None):
    index = load(folder / "results.json")["cases"]
    if len(index) != len(manifest) or {row["id"] for row in index} != manifest.keys():
        raise ValueError("Sample set differs from the frozen manifest")
    data = {}
    for item in index:
        key = item["id"]
        case = manifest[key]
        path = folder / key
        report = load(path / "report.json")
        quality = report["quality"]
        checks = report["checks"]
        if (quality != item["quality"] or quality != load(path / "quality.json")
                or checks != item["checks"] or item["ok"] != report["ok"]
                or quality["build"]["inputSha256"] != case["sha256"]["design.yaml"]):
            raise AssertionError((key, "mismatched project or input"))
        pins = [i["target"] for i in quality["issues"] if i["code"] == "PIN_ROLE"]
        if (sorted(pins) != sorted(case["pins"]) or
                sorted(quality["conflictPads"]) != sorted(f"U5.{pin}" for pin in case["conflicts"])):
            raise AssertionError((key, "electrical diagnostics changed"))
        pcb, = path.glob("*.kicad_pcb")
        board = read_board(pcb)
        layers = {layer for z in board.zones if z["net"] == "GND" and z["filled"] for layer in z["layers"]}
        if not {"F.Cu", "B.Cu"} <= layers:
            raise AssertionError((key, "ground planes missing"))
        row = dict(passed=int(item["ok"]), erc=checks["erc_errors"], errors=checks["drc_errors"],
                   unconnected=checks["unconnected_pads"], warnings=checks["drc_warnings"],
                   lengthMm=round(sum(t.length for t in board.tracks), 2), vias=len(board.vias),
                   narrowMm=round(sum(t["narrowMm"] for t in quality["powerTraces"]), 2),
                   bypass={c["target"]: c["mm"] for c in quality["bypass"]},
                   edges=quality["edges"], pins=len(pins), conflicts=len(quality["conflictPads"]))
        if adaptive:
            if verify:
                recheck(pcb, checks, quality)
            info = quality["layout"]
            if reference:
                previous, = (reference / key).glob("*.kicad_pcb")
                original = read_board(previous)
                def electrical(b):
                    return {fp.reference: (fp.lib_id, fp.layer, fp.angle,
                            sorted((pad.number, pad.net) for pad in fp.pads)) for fp in b.footprints}
                if original.outline != board.outline or electrical(board) != electrical(original):
                    raise AssertionError((key, "outline, orientation or pin change"))
                previous_xy = {f.reference: (f.x, f.y) for f in original.footprints}
                changed = {f.reference for f in board.footprints if (f.x, f.y) != previous_xy[f.reference]}
                if changed != set(info.get("moved", [])):
                    raise AssertionError((key, "undocumented movement", changed))
            if info["reason"] in ("budget", "failed", "skipped", "disabled"):
                raise AssertionError((key, "comparison incomplete", info["reason"]))
            winner, = (c for c in info["candidates"] if c["name"] == info["selected"])
            for field in ("errors", "unconnected", "warnings", "lengthMm", "vias", "narrowMm"):
                if row[field] != winner[field]:
                    raise AssertionError((key, "selected PCB differs", field, row[field], winner[field]))
            control, = (dict(c) for c in info["candidates"] if c["name"] == "reference")
            if info["selected"] == "reference" and "warningsBeforeLabels" in info:
                control["warnings"] = info["warningsBeforeLabels"]
            row.update(selected=info["selected"], reason=info["reason"], labels=len(info.get("labels", [])),
                       control={k: control[k] for k in ("errors", "unconnected", "warnings", "lengthMm", "vias", "narrowMm")},
                       compared=int(len(info["candidates"]) == 2), seconds=report["elapsedSeconds"],
                       weight=info["weight"], threshold=info["threshold"])
        data[key] = row
    return data


def compare(reference, adaptive, previous=None, verify=False):
    manifest = {r["id"]: r for r in load(ROOT / "tests/hardware-baseline.json")}
    if len(manifest) != 18:
        raise AssertionError("Expected 18 distinct archives")
    base = measure(reference, manifest)
    groups = {"基准布局": base}
    if previous:
        groups["旧分散算法"] = measure(previous, manifest)
    result = measure(adaptive, manifest, True, verify, reference)
    groups["自适应布局"] = result
    for key, r in result.items():
        old = base[key]
        if (r["passed"] < old["passed"] or r["errors"] > old["errors"] or r["erc"] != old["erc"]
                or r["unconnected"] > old["unconnected"] or r["edges"] != old["edges"]):
            raise AssertionError((key, "gate or edge regression"))
        for target, distance in old["bypass"].items():
            new = r["bypass"].get(target)
            if distance is not None and (new is None or new > distance + .01):
                raise AssertionError((key, target, "bypass regression"))
    totals = {name: {field: round(sum(row[field] for row in rows.values()), 2) for field in
                     ("passed", "erc", "errors", "unconnected", "warnings", "lengthMm",
                      "vias", "narrowMm", "pins", "conflicts")} for name, rows in groups.items()}
    choices = Counter(r["reason"] for r in result.values())
    controls = {field: round(sum(r["control"][field] for r in result.values()), 2)
                for field in next(iter(result.values()))["control"]}
    compared = sum(r["compared"] for r in result.values())
    selected = sum(r["selected"] == "adaptive" for r in result.values())
    labels = sum(r["labels"] for r in result.values())
    elapsed = median(r["seconds"] for r in result.values())
    lines = [
        "# PCB 布局实测对照", "",
        "同一批 18 份冻结 YAML。走线长度、过孔数和已填充铜区从最终保存的 PCB 读取。"
        "未连接也可能计入 DRC。存在未连接的板子不宜单凭走线长度比较优劣。", "",
        "| 策略 | 通过 | ERC 错误 | DRC 错误 | 未接 | DRC 警告 | 走线 mm | 过孔 | 电源窄线 mm |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for name, t in totals.items():
        lines.append(f"| {name} | {t['passed']} | {t['erc']} | {t['errors']} | {t['unconnected']} | "
                     f"{t['warnings']} | {t['lengthMm']:.2f} | {t['vias']} | {t['narrowMm']:.2f} |")
    common = [key for key in manifest if all(g[key]["passed"] for g in groups.values())]
    lines += ["", f"同轮基准板来自本轮选优前的测量，共 {controls['errors']} 个 DRC 错误、"
              f"{controls['unconnected']} 处未接、{controls['warnings']} 条警告、"
              f"{controls['lengthMm']:.2f} mm 走线、{controls['vias']} 个过孔和 {controls['narrowMm']:.2f} mm 电源窄线。",
              "", f"有 {compared} 份实际比较了两版布线，{selected} 份选择自适应布局。"
              f"共调整 {labels} 个位号。自适应编译用时中位数 {elapsed:.1f} 秒，包含并行运行时的资源竞争。",
              "", f"各组均通过的 {len(common)} 份工程中，" + "，".join(
                  f"{name}走线 {sum(rows[k]['lengthMm'] for k in common):.2f} mm、"
                  f"过孔 {sum(rows[k]['vias'] for k in common)} 个" for name, rows in groups.items()) + "。",
              "", "下表箭头左侧为基准布局，右侧为自适应算法最终结果。", "",
              "| 工程 | 选用 | DRC 错误 | 未接 | DRC 警告 | 走线 mm | 过孔 | 位号调整 |",
              "|---|---|---:|---:|---:|---:|---:|---:|"]
    for key, b in result.items():
        a = base[key]
        cells = " | ".join(f"{a[k]} → {b[k]}" for k in ("errors", "unconnected", "warnings", "lengthMm", "vias"))
        choice = "自适应" if b["selected"] == "adaptive" else "基准"
        lines.append(f"| [{key[:8]}]({key}/quality.json) | {choice} | {cells} | {b['labels']} |")
    (adaptive / "layout-comparison.md").write_text("\n".join(lines)+"\n", encoding="utf-8")
    payload = dict(totals=totals, controls=controls, decisions=choices, cases=groups, rechecked=verify)
    (adaptive / "layout-comparison.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                                                       encoding="utf-8")
    print(totals, choices)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("adaptive", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--recheck", action="store_true")
    args = parser.parse_args()
    compare(args.reference, args.adaptive, args.previous, args.recheck)
