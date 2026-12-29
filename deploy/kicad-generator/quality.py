"""Independent checks against the design, exported schematic netlist and saved PCB."""
from collections import defaultdict
import re
from topology import shared_clocks, topology_issues, supply_reachability
from traceforge import sexpr
from traceforge.sexpr import find, find_all, value
from traceforge.kicad.pcb import read_board

# Package-specific roles. Unknown names are never silently rewritten.
ROLES = {
    "Audio:MAX98357A": {
        "DIN": [1], "STRAP": [2], "GND": [3, 11, 15, 17], "NC": [5, 6, 12, 13],
        "VDD": [7, 8], "OUTP": [9], "OUTN": [10], "WS": [14], "BCLK": [16],
    },
    "Sensor_Audio:ICS-43434": {
        "WS": [1], "GND": [3], "BCLK": [4], "VDD": [5], "SD": [6],
    },
    "RF_Module:ESP32-S3-WROOM-1": {"GND": [1, 40, 41], "3V3": [2], "EN": [3]},
    "Battery_Management:DW01A": {"CELL+": [5], "CELL-": [6]},
    "Battery_Management:MCP73831-2-OT": {"GND": [2], "BAT": [3], "VDD": [4], "PROG": [5]},
    "Regulator_Linear:AP2112K-3.3": {"VDD": [1], "GND": [2], "EN": [3], "NC": [4], "3V3": [5]},
    # TSR 1-2433, positive output circuit, https://www.tracopower.com/products/tsr1.pdf
    "Converter_DCDC:TSR_1-2433": {"VDD": [1], "GND": [2], "3V3": [3]},
}

PATTERNS = {
    "GND": r"(?:.*_)?(?:GND|VSS)\d*|[ADP]GND|0V",
    "3V3": r"\+?3[.V]3V?|V(?:DD|CC)_?3V3",
    "CELL-": r"(?:V_?)?(?:BATT?|CELL|B)(?:_?(?:N|NEG|MINUS)|-)",
    "BAT": r"(?:V?BAT|CELL|B)(?:_?(?:P|POS|PLUS)|\+)?",
    "WS": r"(?:.*_)?(?:LRCK|LRCLK|WS|FSYNC)\d*",
    "BCLK": r"(?:.*_)?(?:BCLK|BCK|SCK|SCLK)\d*",
    "SD": r"(?:.*_)?(?:SD|SDOUT|DOUT|DATA|DATA_IN|DIN)\d*",
    "DIN": r"(?:.*_)?(?:SD|DIN|DATA|DOUT|DATA_OUT)\d*",
    "OUTP": r"(?:SPK|OUT|SPEAKER)(?:_?P|\+)",
    "OUTN": r"(?:SPK|OUT|SPEAKER)(?:_?N|-)",
    "VDD": r"\+?\d+(?:[.V]\d+)?V?|(?:.*_)?(?:VCC|VBUS|VDD|VIN|VAA|VSYS|VREG|AVDD|VOUT|VBAT)(?:_.*|\d.*)?|BAT[+P]|BAT_P",
}

def matches(role, net):
    return bool(re.fullmatch(PATTERNS[role], net, re.I))

def pin_issues(spec):
    issues = []
    def issue(code, target, detail):
        issues.append(dict(code=code, target=target, detail=detail))
    clocks = shared_clocks(spec.parts)
    sources = set()
    for part in spec.parts:
        if part.symbol.startswith("Connector:USB_C_Receptacle"):
            sources.update(part.pins[k] for k in ("A4", "A9", "B4", "B9") if part.pins.get(k))
        elif part.symbol.startswith(("Connector_Generic:", "Connector_Pluggable:", "Connector:Screw_Terminal")):
            if any(matches("GND", n) for n in part.pins.values()):
                sources.update(n for n in part.pins.values() if n in getattr(spec, "power_nets", [])
                               and matches("VDD", n) and not matches("GND", n))
    supplied = supply_reachability(spec.parts, sources)
    nets = spec.all_nets()
    resistors = [set(p.pins.values()) for p in spec.parts if p.symbol == "Device:R"]
    for p in spec.parts:
        for role, numbers in ROLES.get(p.symbol, {}).items():
            for number in numbers:
                pin = str(number)
                net = p.pins.get(pin, "")
                valid = bool(net)
                if role == "NC":
                    valid = not net
                elif role == "CELL+":
                    valid = matches("BAT", net) or any(
                        net in pair and len(pair) == 2 and any(matches("BAT", x) for x in pair - {net})
                        for pair in resistors)
                elif role == "STRAP":
                    valid = not any(matches(key, net) for key in ("WS", "BCLK", "DIN"))
                elif role in PATTERNS:
                    valid = matches(role, net)
                    if role == "VDD" and net in supplied and not any(
                            matches(other, net) for other in ("GND", "CELL-", "BCLK", "WS", "SD", "DIN")):
                        valid = True
                    if not valid and (role, net) in clocks:
                        valid = not any(matches(other, net) for other in ("GND", "VDD", "WS", "BCLK", "SD", "CELL-"))
                elif role == "EN":
                    valid = valid and not matches("GND", net)
                elif role == "PROG":
                    valid = valid and any(net in pair and any(matches("GND", x) for x in pair) for pair in resistors)
                if not valid:
                    issue("PIN_ROLE", f"{p.ref}.{pin}", f"{p.symbol} 期望 {role}，实际 {net or 'NC'}")
        if p.symbol == "Audio:MAX98357A" and p.pins.get("7") != p.pins.get("8"):
            issue("SPLIT_SUPPLY", p.ref, "功放两个 VDD 引脚异网")
        if p.symbol == "Converter_DCDC:TSR_1-2433":
            vin = p.pins.get("1", "")
            volts = re.fullmatch(r"\+?(\d+(?:[.V]\d+)?)V?", vin.upper())
            out_of_range = volts and not 4.75 <= float(volts[1].replace("V", ".")) <= 36
            if out_of_range or matches("3V3", vin) or matches("GND", vin) or vin == p.pins.get("3"):
                issue("VOLTAGE_RANGE", f"{p.ref}.1", "TSR 1-2433 输入应为 4.75–36 V，须与输出分开")
        if p.symbol == "Battery_Management:DW01A":
            neg = p.pins.get("6")
            if neg and neg == p.pins.get("5"):
                issue("BATTERY_DOMAIN", p.ref, "保护芯片供电两端同网")
            if not any(matches("CELL-", name) for name in nets):
                issue("BATTERY_DOMAIN", p.ref, "缺少独立电芯负端，核对保护回路")
        for pin, net in p.pins.items():
            if len(nets[net]) < 2:
                issue("SINGLE_PIN", f"{p.ref}.{pin}", f"{net} 无其他端点，需显式确认 NC")
    return issues + topology_issues(spec.parts)

def audit(spec, pcb, netlist, drc):
    board = read_board(pcb)
    issues = []
    def issue(code, target, detail):
        issues.append(dict(code=code, target=target, detail=detail))

    from antenna import missing, regions
    absent = missing(board)
    antenna_zones = sorted(set(regions(board)) - set(absent))
    for name in absent:
        issue("ANTENNA_KEEPOUT", name, "天线禁布区缺失、错位或未覆盖所有铜层")
    # KiCad can report a net conflict as a warning. Severity alone isn't a release gate.
    parity = drc.get("schematic_parity")
    if not isinstance(parity, list):
        issue("NO_PARITY", "PCB", "KiCad 未返回原理图一致性结果")
    for row in parity or []:
        if row["type"] == "net_conflict" or row.get("severity") == "error":
            issue(row["type"].upper(), "PCB", row["description"])
    plane = spec.board.ground_plane
    if plane and not any(z["net"] == plane and z["filled"] for z in board.zones):
        issue("MISSING_PLANE", plane, "未找到已填充的板级地铜区")

    root = sexpr.parse(netlist.read_text(encoding="utf-8"))
    sheet = {}
    functions = {}
    names = defaultdict(dict)
    aliases = defaultdict(set)
    for net in find_all(find(root, "nets") or [], "net"):
        name = str(value(net, "name"))
        for node in find_all(net, "node"):
            ref, pin = str(value(node, "ref")), str(value(node, "pin"))
            sheet[ref, pin] = name
            function = re.sub(r"_" + re.escape(pin) + "$", "", str(value(node, "pinfunction", "")))
            functions[ref, pin] = function
            aliases[ref, function].add(pin)
            if name.startswith("unconnected-"):
                continue
            if function.upper() in ("VDD", "VCC", "VIN", "VDDA", "VDDIO") and (
                matches("GND", name) or matches("CELL-", name) or
                any(matches(k, name) for k in ("BCLK", "WS", "SD"))):
                issue("SUPPLY_SIGNAL", f"{ref}.{pin}", f"{function} 接入 {name}")
            if function.upper() in ("VSS", "GND") and not (matches("GND", name) or matches("CELL-", name)):
                issue("GROUND_SIGNAL", f"{ref}.{pin}", f"{function} 接入 {name}")

    # Physical role rules use numbers. Leave ambiguous symbolic names unresolved.
    for (ref, name), numbers in aliases.items():
        if name and len(numbers) == 1:
            names[ref][name] = next(iter(numbers))
    resolved = spec.model_copy(deep=True)
    for part in resolved.parts:
        pins = {}
        for number, net in part.pins.items():
            key = number if (part.ref, number) in sheet else names[part.ref].get(number, number)
            if key in pins and pins[key] != net:
                issue("PIN_ALIAS", f"{part.ref}.{key}", "引脚名与编号重复定义异网")
            pins[key] = net
        part.pins = pins
    issues.extend(pin_issues(resolved))
    pads = defaultdict(set)
    for fp in board.footprints:
        for pad in fp.pads:
            if pad.number:
                pads[fp.reference, pad.number].add(pad.net)
    for p in spec.parts:
        for number, expected in p.pins.items():
            key = p.ref, number
            if key not in sheet and number in names[p.ref]:
                key = p.ref, names[p.ref][number]
            if sheet.get(key) != expected or pads[key] != {expected}:
                issue("SPEC_NET", ".".join(key),
                      f"规格 {expected} / 原理图 {sheet.get(key)} / PCB {sorted(pads[key])}")
        for number in p.nc:
            key = p.ref, number
            if key not in sheet and number in names[p.ref]:
                key = p.ref, names[p.ref][number]
            values = pads[key] | {sheet.get(key, "")}
            if any(net and not net.startswith("unconnected-") for net in values):
                issue("NC_CONNECTED", ".".join(key), "声明 NC 的焊盘已接网")
    conflicts = []
    for row in parity or []:
        if row["type"] != "net_conflict":
            continue
        for item in row["items"]:
            pos = item["pos"]
            hits = [f"{fp.reference}.{pad.number}" for fp in board.footprints for pad in fp.pads
                    if abs(pad.x - pos["x"]) < 0.0001 and abs(pad.y - pos["y"]) < 0.0001]
            conflicts.append(",".join(sorted(set(hits))) or "unknown")
    from layout_rules import layout_audit
    physical = layout_audit(resolved, board, functions)
    issues.extend(physical.pop("issues"))
    from quality_score import review_traces
    return dict(issues=issues, antennaZones=antenna_zones, powerTraces=review_traces(spec, board), planes=board.zones, parity=parity or [], conflictPads=conflicts, **physical)
