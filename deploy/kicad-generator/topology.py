"""Independent DC path checks over resolved physical pin numbers."""
from collections import defaultdict
import re


def resistance(value):
    match = re.fullmatch(r"(\d+(?:[.,]\d+)?)\s*([kKmM]?)(?:[RrΩ]|[Oo]hm[s]?)?", str(value).strip())
    if not match:
        return None
    return float(match[1].replace(",", ".")) * {"": 1, "k": 1e3, "K": 1e3, "M": 1e6, "m": 1e-3}[match[2]]


def supply_reachability(parts, seeds):
    """Trace externally identified power nets. Never follow a charger or a load."""
    edges = defaultdict(set)
    for part in parts:
        a, b = part.pins.get("1"), part.pins.get("2")
        if not a or not b:
            continue
        if part.symbol in ("Device:Fuse", "Device:Polyfuse", "Device:FerriteBead", "Device:L") or (
                part.symbol == "Device:R" and resistance(part.value) == 0):
            edges[a].add(b)
            edges[b].add(a)
        if part.symbol in ("Device:D", "Device:D_Schottky"):
            edges[b].add(a)
    seen = set(seeds)
    pending = list(seen)
    while pending:
        for net in edges[pending.pop()] - seen:
            seen.add(net)
            pending.append(net)
    return seen


def topology_issues(parts):
    links = defaultdict(set)
    sources, cells, loads = set(), set(), set()
    for part in parts:
        pins = part.pins
        if part.symbol in ("Device:Polyfuse", "Device:Fuse", "Device:FerriteBead", "Device:L"):
            if pins.get("1") and pins.get("2"):
                links[pins["1"]].add(pins["2"])
                links[pins["2"]].add(pins["1"])
        if part.symbol.startswith("Connector:USB_C_Receptacle"):
            sources.update(pins[k] for k in ("A4", "A9", "B4", "B9") if pins.get(k))
        if part.symbol == "Battery_Management:MCP73831-2-OT" and pins.get("3"):
            cells.add(pins["3"])
        if part.symbol == "Regulator_Linear:AP2112K-3.3" and pins.get("1"):
            loads.add(pins["1"])

    def connected(seeds):
        seen = set(seeds)
        pending = list(seeds)
        while pending:
            for net in links[pending.pop()] - seen:
                seen.add(net)
                pending.append(net)
        return seen

    usb, battery, inputs = map(connected, (sources, cells, loads))
    protected = {p.pins["5"] for p in parts if p.symbol == "Battery_Management:DW01A" and p.pins.get("5")}
    issues = []

    def issue(code, target, detail):
        issues.append(dict(code=code, target=target, detail=detail))

    # Fixed Rd on both CC pins identifies a sink. Follow battery -> diode -> DC path -> VBUS.
    # Active power switches are intentionally not traversed.
    for port in parts:
        if not port.symbol.startswith("Connector:USB_C_Receptacle"):
            continue
        cc = {port.pins.get("A5"), port.pins.get("B5")}
        ground = port.pins.get("A1")
        if not ground or None in cc or len(cc) != 2:
            continue
        if not all(any(r.symbol == "Device:R" and set(r.pins.values()) == {n, ground}
                       and resistance(r.value) == 5100 for r in parts) for n in cc):
            continue
        vbus = connected({port.pins[k] for k in ("A4", "A9", "B4", "B9") if port.pins.get(k)})
        for d in parts:
            if d.symbol in ("Device:D_Schottky", "Device:D") and d.pins.get("2") in battery and d.pins.get("1") in vbus:
                issue("USB_BACKFEED", f"{d.ref}.1", f"电池经 {d.ref} 到 {port.ref} VBUS 存在直流通路，复核受电端反向隔离")

    # Only judge polarity when both sides of a dual-source supply are known.
    diodes = [p for p in parts if p.symbol in ("Device:D_Schottky", "Device:D")]
    fed = connected({p.pins.get("1") for p in diodes if p.pins.get("2") in battery | usb})
    for p in parts:
        net = p.pins.get("5", "")
        if p.symbol == "Sensor_Audio:ICS-43434" and (net in usb or re.fullmatch(r"\+?5[Vv](?:0)?", net)):
            issue("VOLTAGE_RANGE", f"{p.ref}.5", f"{net} 超出 ICS-43434 工作范围 1.65–3.63 V")
        if p.symbol == "Device:R" and protected.intersection(p.pins.values()) and battery.intersection(p.pins.values()):
            ohms = resistance(p.value)
            if ohms is None or not 100 <= ohms <= 470:
                issue("SENSE_RESISTANCE", p.ref, f"DW01A 电芯正极至 VCC 的串联电阻 {p.value}，参考范围 100–470 Ω")
    for p in diodes:
        k, a = p.pins.get("1"), p.pins.get("2")
        if battery and usb and a in inputs & fed and k in usb | battery and a not in usb | battery:
            issue("POWER_DIRECTION", f"{p.ref}.1", f"二极管允许系统输入 {a} 向电源入口 {k} 反向供电")
    return issues


def shared_clocks(parts):
    # A board-defined alias is accepted only for two matching clock endpoints and a controller.
    endpoints = defaultdict(set)
    for p in parts:
        required = {"Sensor_Audio:ICS-43434": ("4", "1"), "Audio:MAX98357A": ("16", "14")}.get(p.symbol)
        if required:
            for pin, role in zip(required, ("BCLK", "WS")):
                if p.pins.get(pin):
                    endpoints[p.pins[pin]].add((p.symbol, role))
    controllers = {net for p in parts if p.symbol == "RF_Module:ESP32-S3-WROOM-1"
                   for n, net in p.pins.items() if n not in ("1", "2", "3", "40", "41")}
    return {(role, net) for net, values in endpoints.items() for role in ("BCLK", "WS")
            if net in controllers and values == {("Sensor_Audio:ICS-43434", role), ("Audio:MAX98357A", role)}}
