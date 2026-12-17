"""Prepare review copies of the five frozen ESP32-S3 voice board revisions."""
import argparse
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
ARCHIVES = ROOT / "out/hardware-regression-20261215/samples"
PREFIXES = {"2be8f5e6", "5e93ea5f", "e76135fc", "7d4bf600", "0dc952f8"}

SHEETS = {
    "Power": {
        "USB-C input and isolation": "J1 R7 R8 F1 L1 D3 D1",
        "Cell charger": "U2 C1 C2 C11 R4 R3 D2",
        "3V3 regulator": "U4 C5 C14",
    },
    "Cell protection": {"Cell return and protection": "J2 U3 Q1 Q2 R5 R6 C10"},
    "Controller": {"ESP32-S3, boot and reset": "U1 R1 C6 C7 C8 SW2 SW1 R2"},
    "Audio": {"I2S microphone": "U6 R9 C9", "I2S amplifier": "U5 C3 C12 J3",
              "External ADC input": "J4"},
}

# Board-local mm and counterclockwise rotation. The original USB, antenna,
# cell and analog connector positions come from the previous routed board.
POSITIONS = {
    "U1": (50, 6.75), "U2": (19, 49), "U3": (19, 60), "U4": (28, 28),
    "U5": (74, 57.6), "U6": (18, 17),
    "J1": (4.15, 40.07, 270), "J2": (11, 72), "J3": (78, 72), "J4": (50, 72),
    "Q1": (16, 66), "Q2": (21, 66, 180),
    "D1": (34, 51, 180), "D2": (8, 53, 90), "D3": (31, 40, 180),
    "F1": (15, 40), "L1": (21, 40), "SW1": (68, 18), "SW2": (28, 6),
    "R1": (35, 4, 270), "R2": (63, 18), "R3": (13, 49, 180),
    "R4": (23, 47), "R5": (23, 62, 90), "R6": (15, 60),
    "R7": (11.9, 37), "R8": (11.9, 43), "R9": (24, 16),
    "C1": (23, 51, 270), "C2": (20, 53, 270), "C3": (69, 61, 180),
    "C4": (25, 40, 270), "C5": (31.6, 27), "C6": (35, 10, 90),
    "C7": (39, 2.8, 180), "C8": (35, 7), "C9": (19, 13.6, 180),
    "C10": (22.5, 59), "C11": (15, 52, 180), "C12": (74.4, 61, 270),
    "C13": (24.4, 27, 180), "C14": (31.6, 30),
}


def pins(*nets):
    return {str(i): net for i, net in enumerate(nets, 1) if net is not None}


def repair(source, prefix):
    d = deepcopy(source)
    d["rev"] = "E1-" + prefix
    parts = {p["ref"]: p for p in d["parts"]}
    def add(ref, symbol, footprint, value, a, b):
        if ref in parts:
            raise ValueError(f"Occupied reference {ref}")
        part = dict(ref=ref, symbol=symbol, footprint=footprint, value=value, pins=pins(a, b))
        parts[ref] = part
        d["parts"].append(part)

    # U3 return is cell negative, not the switched system return.
    parts["U3"].update(pins=pins("OD_GATE", "CS_SENSE", "OC_GATE", None, "DW_VCC", "BAT_N"), nc=["4"])
    parts["U5"].update(pins=pins("I2S_AMP_DIN", "GND", "GND", "VCC", None, None,
                                  "VCC", "VCC", "SPK_P", "SPK_N", "GND", None, None,
                                  "I2S_LRCLK", "GND", "I2S_BCLK", "GND"),
                       nc=["5", "6", "12", "13"])
    parts["U6"]["pins"] = pins("I2S_LRCLK", "GND", "GND", "I2S_BCLK", "+3V3", "I2S_MIC_SD")
    # USB and battery diode-OR, with no passive path from VCC back into VBUS.
    parts["F1"]["pins"] = pins("+5V", "USB_FUSED")
    parts["L1"].update(symbol="Device:FerriteBead", pins=pins("USB_FUSED", "VCC_F"))
    parts["D1"]["footprint"] = "Diode_SMD:D_SMA"
    add("D3", "Device:D_Schottky", "Diode_SMD:D_SMA", "SS14", "VCC", "VCC_F")
    add("R9", "Device:R", parts["R1"]["footprint"], "100k", "I2S_MIC_SD", "GND")
    small = parts["C7"]["footprint"]
    bulk = "Capacitor_SMD:C_0805_2012Metric"
    for ref in ("C1", "C3", "C6"):
        parts[ref]["footprint"] = bulk
    parts["C8"].update(value="1uF", footprint="Capacitor_SMD:C_0603_1608Metric")
    add("C10", "Device:C", small, "100nF", "DW_VCC", "BAT_N")
    add("C11", "Device:C", bulk, "10uF", "BAT_P", "GND")
    add("C12", "Device:C", small, "100nF", "VCC", "GND")
    # Keep the original C4 rail and C5 value. Supply the other input and
    # make sure the regulator has a local 1 uF output in every revision.
    other = "VCC_F" if parts["C4"]["pins"]["1"] == "VCC" else "VCC"
    add("C13", "Device:C", small, "1uF", other, "GND")
    if parts["C5"]["value"] == "100nF":
        add("C14", "Device:C", small, "1uF", "+3V3", "GND")
    d["sheets"] = list(SHEETS)
    for sheet, groups in SHEETS.items():
        for group, refs in groups.items():
            for ref in refs.split():
                if ref in parts:
                    parts[ref].update(group=group, sheet=sheet)
    for ref, part in parts.items():
        pos = POSITIONS[ref]
        if ref in ("C4", "C13"):
            pos = POSITIONS["C4" if part["pins"]["1"] == "VCC_F" else "C13"]
            part.update(sheet="Power", group="USB-C input and isolation" if pos == POSITIONS["C4"]
                        else "3V3 regulator")
        part["at"] = list(pos[:2])
        if len(pos) == 3:
            part["rotation"] = pos[2]
    rails = d["net_classes"]["Power"]["nets"]
    for net in ("USB_FUSED", "BAT_N", "BAT_MID"):
        if net not in rails:
            rails.append(net)
    # Validate the actual supply paths before describing any passive-fed rail to ERC.
    require_paths(parts)
    d["power_nets"] = ["+5V", "VCC", "GND", "VCC_F", "BAT_N", "DW_VCC"]
    return d


def require_paths(parts):
    paths = {
        "J1": {"A4": "+5V", "B4": "+5V", "A9": "+5V", "B9": "+5V", "A1": "GND"},
        "J2": pins("BAT_P", "BAT_N"), "R5": pins("BAT_P", "DW_VCC"),
        "R6": pins("CS_SENSE", "GND"), "Q1": pins("OD_GATE", "BAT_N", "BAT_MID"),
        "Q2": pins("OC_GATE", "GND", "BAT_MID"),
        "F1": pins("+5V", "USB_FUSED"), "L1": pins("USB_FUSED", "VCC_F"),
        "D1": pins("VCC", "BAT_P"), "D3": pins("VCC", "VCC_F"),
        "U2": pins("CHG_STAT", "GND", "BAT_P", "+5V", "PROG"),
        "U4": pins("VCC", "GND", "VCC", None, "+3V3"),
    }
    for ref, expected in paths.items():
        if not expected.items() <= parts[ref]["pins"].items():
            raise ValueError(f"Invalid source or return path at {ref}")
    if parts["R5"]["value"] != "100R" or parts["R6"]["value"] != "1k":
        raise ValueError("Unexpected DW01A sensing values")


def prepare(samples, dest):
    cases = json.loads((ROOT / "tests/hardware-baseline.json").read_text(encoding="utf-8"))
    inputs = {}
    for case in cases:
        key = case["id"]
        if key[:8] not in PREFIXES:
            continue
        raw = (samples / key / "design.yaml").read_bytes()
        if sha256(raw).hexdigest() != case["sha256"]["design.yaml"]:
            raise ValueError(f"Unexpected input {key}")
        source = yaml.safe_load(raw)
        for part in source["parts"]:
            part["pins"] = {str(n): net for n, net in part["pins"].items()}
        inputs[key] = (source, repair(source, key[:8]))
    if {k[:8] for k in inputs} != PREFIXES or len(inputs) != 5:
        raise ValueError("Expected five frozen revisions")
    dest.mkdir(parents=True, exist_ok=False)
    for key, (before, after) in inputs.items():
        path = dest / key
        path.mkdir()
        old = {p["ref"]: p for p in before["parts"]}
        changes = {}
        for p in after["parts"]:
            ref = p["ref"]
            fields = {k: [old.get(ref, {}).get(k), v] for k, v in p.items()
                      if k not in ("at", "rotation") and old.get(ref, {}).get(k) != v}
            if fields:
                changes[ref] = fields
        (path / "design.yaml").write_text(yaml.safe_dump(after, sort_keys=False, allow_unicode=True),
                                           encoding="utf-8")
        delta = dict(originalId=key, parts=changes, powerNets=[before["power_nets"], after["power_nets"]],
                     netClasses=[before["net_classes"], after["net_classes"]])
        (path / "changes.json").write_text(json.dumps(delta, indent=2), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--samples", type=Path, default=ARCHIVES)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    prepare(args.samples, args.out)
