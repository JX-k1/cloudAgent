"""Replay isolated edits in memory against two design checks. Never writes designs."""
import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "deploy/kicad-generator"))
from quality import pin_issues
from traceforge.design.spec import DesignSpec

NODE = """
const {validateElectrical} = require('./src/hardware/designQuality.ts')
const inputs = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
const checks = inputs.map(input => {
  try {
    return {warnings: validateElectrical(input).map(i => i.code)}
  } catch (e) {
    if (!e.message.startsWith('电气校验失败')) throw e
    return {error: e.message}
  }
})
process.stdout.write(JSON.stringify(checks))
"""


def variants(base):
    yield "baseline", base
    for name, ref, a, b in [("swap_clocks", "U6", "1", "4"), ("reverse_d3", "D3", "1", "2")]:
        design = deepcopy(base)
        pins = next(p["pins"] for p in design["parts"] if p["ref"] == ref)
        assert pins[a] != pins[b]
        pins[a], pins[b] = pins[b], pins[a]
        yield name, design
    design = deepcopy(base)
    mic = next(p for p in design["parts"] if p["ref"] == "U6")
    assert mic["pins"]["5"] == "+3V3"
    mic["pins"]["5"] = "+5V"
    yield "mic_5v", design
    design = deepcopy(base)
    resistor = next(p for p in design["parts"] if p["ref"] == "R5")
    assert resistor["value"] == "100R"
    resistor["value"] = "1M"
    yield "r5_value", design
    # Rename all endpoints and the net class without changing connectivity.
    raw = json.dumps(base)
    assert raw.count('"I2S_BCLK"') == 4 and "AUDIO_CLK_A" not in raw
    yield "rename_only", json.loads(raw.replace('"I2S_BCLK"', '"AUDIO_CLK_A"'))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--strict", action="store_true", help="Fail on missed edits or blocked controls")
    args = parser.parse_args()
    sources = json.loads((args.folder / "verification.json").read_text(encoding="utf8"))
    if len(sources) != 5 or len({s["original"][:8] for s in sources}) != 5:
        raise ValueError("Expected five distinct E1 projects")
    rows, inputs = [], []
    for source in sources:
        key = source["original"][:8]
        data = (args.folder / key / "design.yaml").read_bytes()
        if sha256(data).hexdigest() != source["sha256"]:
            raise ValueError(f"Input changed: {key}")
        for name, design in variants(yaml.safe_load(data)):
            issues = pin_issues(DesignSpec.model_validate(design))
            inputs.append(yaml.safe_dump(design, sort_keys=False, allow_unicode=True))
            rows.append(dict(project=key, case=name, python=issues,
                             expectBlock=name not in ("baseline", "rename_only")))
    proc = subprocess.run(["node", "--import", "tsx", "-e", NODE], cwd=ROOT, check=True,
                          input=json.dumps(inputs), stdout=subprocess.PIPE, encoding="utf8", timeout=120)
    expected = {
        "baseline": set(), "rename_only": set(),
        "swap_clocks": {("PIN_ROLE", "U6.1"), ("PIN_ROLE", "U6.4")},
        "reverse_d3": {("POWER_DIRECTION", "D3.1")},
        "mic_5v": {("VOLTAGE_RANGE", "U6.5")},
        "r5_value": {("SENSE_RESISTANCE", "R5")},
    }
    failures = Counter()
    for row, ts in zip(rows, json.loads(proc.stdout), strict=True):
        row["typescript"] = ts
        row["blocked"] = bool(row["python"] or ts.get("error"))
        if row["case"] == "baseline" and row["blocked"]:
            raise ValueError(f"Check E1 environment or baseline: {row}")
        actual = {(i["code"], i["target"]) for i in row["python"]}
        wanted = expected[row["case"]]
        ts_match = all(f"{target} [{code}]" in ts.get("error", "") for code, target in wanted if code != "PIN_ROLE")
        if actual != wanted or not ts_match or row["blocked"] != row["expectBlock"]:
            failures[row["case"]] += 1
    print(json.dumps(dict(mismatches=failures, rows=rows), ensure_ascii=False, indent=2))
    if args.strict and failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
