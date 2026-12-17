"""Compare original and rebuilt samples with exact IDs and pin-level diagnostics."""
import json
from pathlib import Path
from statistics import median
import sys

def compare(before, after):
    def load(folder):
        rows = json.loads((folder / "results.json").read_text(encoding="utf-8"))["cases"]
        result = {r["id"]: r for r in rows}
        if len(rows) != len(result) or len(result) != 18:
            raise ValueError("Expected 18 unique samples")
        return result
    old, new = load(before), load(after)
    if old.keys() != new.keys():
        raise ValueError("Mismatched sample sets")
    def count(cases, code):
        return sum(i["code"] == code for r in cases.values() for i in r["quality"]["issues"])
    original = sum(r["oldOk"] for r in old.values())
    passed = sum(r["ok"] for r in new.values())
    old_rechecked = sum(not r["quality"]["issues"] and not any(
        r["metrics"][k] for k in ("ercErrors", "drcErrors", "unconnected")) for r in old.values())
    lost = [name[:8] for name, row in old.items() if row["oldOk"] and not new[name]["ok"]]
    gained = sum(not row["oldOk"] and new[name]["ok"] for name, row in old.items())
    def geometry(rows, key, field, match):
        return {(name, item[match]): abs(item[field]) for name, row in rows.items()
                for item in row["quality"].get(key, []) if item[field] is not None}
    def delta(key, field, match, target=None, profile=None):
        a, b = (geometry(rows, key, field, match) for rows in (old, new))
        pairs = [k for k in a.keys() & b.keys() if (target is None or k[1] == target)
                 and (profile is None or any(p["id"] == profile and p["ref"] == k[1].split(".")[0]
                       for p in new[k[0]]["quality"].get("profiles", [])))]
        if not pairs:
            return "无配对测量"
        return (f"{len(pairs)} 组，绝对值中位数 {median(a[k] for k in pairs):.2f} → "
                f"{median(b[k] for k in pairs):.2f} mm")
    lines = ["# 18 份冻结规格的单次重编译", "",
             "使用相同 YAML，不调用模型、不更改历史文件、不启用失败重试。相同需求的多个版本分别计数。",
             "原通过按旧 result.json，重建按当前生成器检查。规则有变化，比例只代表本批样本。",
             "", f"- 通过 {original}/18 → {passed}/18，变化 {(passed-original)/18*100:+.2f} 个百分点",
             f"- 原工程按新检查复核通过 {old_rechecked}/18。按原记录比较，新增通过 {gained} 份，回退 {len(lost)} 份",
             f"- ERC 错误 {sum(r['metrics']['ercErrors'] for r in old.values())} → {sum(r['checks']['erc_errors'] for r in new.values())}",
             f"- DRC 错误 {sum(r['metrics']['drcErrors'] for r in old.values())} → {sum(r['checks']['drc_errors'] for r in new.values())}",
             f"- 未接 {sum(r['metrics']['unconnected'] for r in old.values())} → {sum(r['checks']['unconnected_pads'] for r in new.values())}，与 DRC 计数可能重叠",
             f"- 缺失铺铜 {count(old,'MISSING_PLANE')} → {count(new,'MISSING_PLANE')}",
             f"- 网络冲突 {count(old,'NET_CONFLICT')} → {count(new,'NET_CONFLICT')}",
             f"- 关键引脚错误 {count(old,'PIN_ROLE')} → {count(new,'PIN_ROLE')}",
             f"- 接口板边偏差 {delta('edges', 'offset', 'ref')}",
             f"- ESP32-S3 U1.2 与分配到的同层电容供电焊盘中心距 {delta('bypass','mm','target','U1.2','ESP32-S3')}。该值不代表实际走线长度",
             "", "| 样本 | 原通过 | 重建通过 | ERC | DRC | 未接 | 冲突 | 引脚异常 | 已填充地铜区 |",
             "|---|---|---|---:|---:|---:|---:|---:|---:|"]
    for id_, a in old.items():
        b = new[id_]
        q, checks = b["quality"], b["checks"]
        if "score" in q:
            layers = {layer for zone in q["planes"] if zone["filled"] and zone["net"] == "GND"
                      for layer in zone["layers"]}
            if not {"F.Cu", "B.Cu"} <= layers:
                raise AssertionError("Both ground layers expected in this suite " + id_)
        if not any(z["filled"] and z["net"] == "GND" for z in q["planes"]):
            raise AssertionError("Unfilled ground " + id_)
        if b["ok"] and (q["issues"] or any(checks[k] for k in ("erc_errors","drc_errors","unconnected_pads"))):
            raise AssertionError("Bad release " + id_)
        yes = lambda x: "通过" if x else "未通过"
        lines.append(f"| [{a['name']} {id_[:8]}]({id_}/report.json) | {yes(a['oldOk'])} | {yes(b['ok'])} | "
                     f"{checks['erc_errors']} | {checks['drc_errors']} | {checks['unconnected_pads']} | "
                     f"{count({id_:b},'NET_CONFLICT')} | {count({id_:b},'PIN_ROLE')} | "
                     f"{sum(z['filled'] and z['net']=='GND' for z in q['planes'])} |")
    lines.extend(["", "## 冲突与引脚证据", "",
                  "冲突定位取自 KiCad 一致性报告，引脚角色来自独立器件规则。两类诊断可指向同一焊盘，不能简单相加。",
                  "", "| 样本 | 原板冲突焊盘 | 原始关键引脚错误 | 重建后阻断项 |",
                  "|---|---|---|---|"])
    for name, row in old.items():
        original_q, rebuilt = row["quality"], new[name]
        if not rebuilt["ok"] or original_q["conflictPads"]:
            role_keys = [i["target"] for i in original_q["issues"] if i["code"] == "PIN_ROLE"]
            blocks = set(rebuilt["quality"]["drcTypes"])
            blocks.update(i["code"] for i in rebuilt["quality"]["issues"])
            if rebuilt["checks"]["erc_errors"]:
                blocks.add("ERC")
            lines.append(f"| {name[:8]} | {', '.join(original_q['conflictPads']) or '无'} | "
                         f"{', '.join(sorted(role_keys)) or '无'} | {', '.join(sorted(blocks)) or '无'} |")
    (after / "comparison.md").write_text("\n".join(lines)+"\n", encoding="utf-8")
    print("\n".join(lines[5:14]))

if __name__ == "__main__":
    compare(Path(sys.argv[1]), Path(sys.argv[2]))
