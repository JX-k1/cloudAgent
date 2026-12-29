"""Role-aware placement for the low-voltage reference circuits. Coordinates are in mm."""
import math
import re

from traceforge.kicad.pcb import read_board, _rotate
from placement import bounds, can_relocate, shifted, overlaps, write_positions

from quality import ROLES

WROOM = "RF_Module:ESP32-S3-WROOM-1"
ANCHORS = {
    "ICS-43434": (.82, .30),
    "MAX98357A": (.74, .72),
    "DW01A": (.23, .75),
    "MCP73831-2-OT": (.38, .78),
    "AP2112K-3.3": (.32, .45),
}


def anchor_groups(spec):
    b = spec.board
    if not b.width or not b.height or b.outline or spec.rule_areas or b.layers != 2:
        return
    taken = [(p.at[0], p.at[1]) for p in spec.parts if p.at is not None]
    has_module = any(p.footprint == WROOM for p in spec.parts)
    if not has_module or b.width < 65 or b.height < 45:
        return
    for p in sorted(spec.parts, key=lambda item: item.footprint != WROOM):
        if p.at is not None or p.rotation or p.side != "top":
            continue
        role = p.symbol.partition(":")[2]
        if p.footprint == WROOM:
            # In this exact footprint the antenna starts 6.75 mm above the origin.
            pos = (round(b.width / 2, 2), 6.75)
            clearance = 23
        elif role in ANCHORS:
            x, y = ANCHORS[role]
            pos = (round(x*b.width, 2), round(y*b.height, 2))
            clearance = 10
        else:
            continue
        if all(math.dist(pos, xy) > clearance for xy in taken):
            p.at = pos
            taken.append(pos)


def is_bypass(fp, net, ground):
    return (re.fullmatch(r"C\d+", fp.reference) and len(fp.pads) == 2
            and {p.net for p in fp.pads} == {net, ground})


def pad_of(fp, number):
    return next((p for p in fp.pads if p.number == number), None)


def supply_targets(board, spec, functions=None):
    parts = {p.ref: p for p in spec.parts}
    targets = []
    for fp in board.footprints:
        part = parts.get(fp.reference)
        if not part:
            continue
        if not part.ref.startswith("U"):
            continue
        roles = ROLES.get(part.symbol, {})
        ground = part.pins.get("6") if "CELL+" in roles else spec.board.ground_plane
        if not ground:
            continue
        # Prefer verified roles. Fall back to power functions embedded in KiCad pads.
        pins = [str(n) for role in ("3V3", "VDD", "BAT", "CELL+") for n in roles.get(role, [])]
        if not pins:
            pins = [pad.number for pad in fp.pads if re.fullmatch(
                r"(?:VDD|VCC|VI|VO|VIN|VOUT|VDDIO|AVDD|VDDA|3V3|\+3V3)(?:_\d+)?",
                ((functions or {}).get((part.ref, pad.number)) or getattr(pad, "function", "") or "").upper())]
        seen = set()
        for pin in pins:
            pad = pad_of(fp, pin)
            if not pad or not pad.net or pad.net.startswith("unconnected-") or pad.net == ground or pad.net in seen:
                continue
            seen.add(pad.net)
            rank = 0 if "SD" in roles else 1 if part.symbol == WROOM else 2 if "DIN" in roles else 3
            targets.append((rank, fp, pad, ground))
    return sorted(targets, key=lambda x: (x[0], x[1].reference))


def distance(cap, pad):
    return min(math.hypot(p.x-pad.x, p.y-pad.y) for p in cap.pads if p.net == pad.net)


def bypass_priority(cap):
    return 0 if re.fullmatch(r"(?:100n|0\.1[uµμ])f?", cap.value.strip(), re.I) else 1


def pair_caps(board, spec, functions=None):
    assigned = set()
    for rank, fp, pad, ground in supply_targets(board, spec, functions):
        choices = [c for c in board.footprints if c.reference not in assigned and
                   c.layer == fp.layer and is_bypass(c, pad.net, ground)]
        best = min(choices, key=lambda c: (bypass_priority(c) if rank < 3 else 0, distance(c, pad)), default=None)
        if best:
            assigned.add(best.reference)
        yield fp, pad, best
    # A low-side switched load has a flyback diode across the terminal.
    # Place an unassigned bulk capacitor at its supply pad, never on the
    # switched return. Do not claim a shared capacitor for multiple loads.
    ground = spec.board.ground_plane
    if not ground:
        return
    fps = {f.reference: f for f in board.footprints if not getattr(f, "dnp", False)}

    def pairs(symbols):
        for part in spec.parts:
            if part.symbol in symbols and part.ref in fps:
                fp = fps[part.ref]
                a, b = pad_of(fp, "1"), pad_of(fp, "2")
                if a and b and a.net and b.net and a.net != b.net:
                    yield fp, a, b

    flyback = {(k.net, a.net) for _, k, a in pairs({"Diode:SS14", "Device:D_Schottky", "Device:D"})}
    if not flyback:
        return
    drains = {p.pins.get("3") for p in spec.parts if p.symbol == "Transistor_FET:AO3400A"
              and p.ref in fps and p.pins.get("2") == ground}
    loads = []
    for fp, a, b in pairs({"Connector_Generic:Conn_01x02"}):
        for supply, ret in ((a, b), (b, a)):
            if (supply.net, ret.net) in flyback and ret.net in drains and supply.net != ground:
                loads.append((fp, supply))
    for fp, supply in loads:
        if sum(pin.net == supply.net for _, pin in loads) != 1:
            continue
        choices = [c for c, pos, neg in pairs({"Device:C_Polarized"})
                   if c.reference not in assigned and c.layer == fp.layer
                   and pos.net == supply.net and neg.net == ground]
        if len(choices) == 1:
            yield fp, supply, choices[0]


def placement_boxes(board):
    """Physical envelopes, including the antenna's separate exclusion area."""
    boxes = {fp.reference: bounds(fp) for fp in board.footprints}
    # Only the antenna occupies the wider section of this nonrectangular courtyard.
    for f in board.footprints:
        if f.lib_id == WROOM and not f.angle and f.layer == "F.Cu":
            boxes[f.reference] = (f.x-9.75, f.y-6.75, f.x+9.75, f.y+13.45)
            boxes[f.reference + ":antenna"] = (f.x-24, f.y-27.75, f.x+24, f.y-6.75)
    return boxes


def place_bypass(pcb, spec, fixed, functions=None):
    b = spec.board
    if b.outline or spec.rule_areas or b.layers != 2:
        return {}
    board = read_board(pcb)
    if not can_relocate(board, spec):
        return {}
    left, top, right, bottom = board.outline
    boxes = placement_boxes(board)
    changes = {}
    for fp, pad, cap in pair_caps(board, spec, functions):
        if not cap or cap.locked or cap.reference in fixed or distance(cap, pad) <= 2:
            continue
        if not cap.lib_id.startswith("Capacitor_SMD:"):
            continue
        supply = next(p for p in cap.pads if p.net == pad.net)
        other = [box for ref, box in boxes.items() if ref != cap.reference]
        # Search concentric rings around the actual power pad, not the footprint centre.
        for step in range(5, 25):
            r = step / 4
            if r >= distance(cap, pad):
                break
            options = []
            for i in range(24):
                dx = round(pad.x + r*math.cos(math.pi*i/12) - supply.x, 3)
                dy = round(pad.y + r*math.sin(math.pi*i/12) - supply.y, 3)
                area = shifted(boxes[cap.reference], dx, dy)
                if area[0] < left+1 or area[1] < top+1 or area[2] > right-1 or area[3] > bottom-1:
                    continue
                if any(overlaps(area, other_box, 0.55) for other_box in other):
                    continue
                options.append((math.hypot(dx, dy), dx, dy, area))
            if options:
                _, dx, dy, area = min(options)
                changes[cap.reference] = (cap.x+dx, cap.y+dy)
                boxes[cap.reference] = area
                break
    if changes:
        write_positions(pcb, changes)
    return changes


def layout_audit(spec, board, functions=None):
    issues, notes, caps, edges = [], [], [], []
    def add(target, code, detail, fail=False):
        (issues if fail else notes).append(dict(target=target, code=code, detail=detail))
    for host, pad, cap in pair_caps(board, spec, functions):
        target = f"{host.reference}.{pad.number}"
        d = round(distance(cap, pad), 2) if cap else None
        caps.append(dict(target=target, net=pad.net, cap=cap.reference if cap else None, mm=d))
        if d is None:
            add(target, "BYPASS_REVIEW", f"{pad.net} 未匹配独立去耦，核对是否共用或模组内置")
        elif d > 5:
            add(target, "BYPASS_DISTANCE", f"{cap.reference} 距供电脚 {d} mm，复核回路")
        if "ICS-43434" in host.lib_id and (not cap or bypass_priority(cap)):
            add(target, "MIC_BYPASS", "未匹配到独立 100 nF 旁路电容")
    if board.outline:
        x0, y0, x1, y1 = board.outline
        for fp in board.footprints:
            ref = fp.reference
            if fp.edge:
                (dx, dy), (x, y) = fp.edge
                offset = (x1-x if dx > .5 else x-x0 if dx < -.5 else y1-y if dy > .5 else y-y0)
                edges.append(dict(ref=ref, offset=round(offset, 2)))
                if abs(offset) > 1:
                    add(ref, "CONNECTOR_EDGE", f"插口与朝向板边相差 {offset:.2f} mm，核对装配图",
                        fp.lib_id.startswith("Connector_USB:") and not spec.board.outline)
            if fp.lib_id == WROOM:
                dx, dy = _rotate(0, -1, fp.angle)
                offset = (x1-fp.x if dx > .5 else fp.x-x0 if dx < -.5 else y1-fp.y if dy > .5 else fp.y-y0)
                if offset > 6.85:
                    add(ref, "ANTENNA_REVIEW", "天线未完全伸出板边，按模组手册复核四周净空与外壳")
            if "ICS-43434" in fp.lib_id and not any(p.kind == "np_thru_hole" for p in fp.pads):
                add(ref, "MIC_PORT", "底部麦克风缺少声孔", True)
        if spec.board.mounting_holes:
            holes = [f for f in board.footprints if f.reference.startswith("H") and
                     any(p.drill >= spec.board.mounting_holes - .02 for p in f.pads)]
            if len(holes) < 4:
                add("PCB", "MOUNTING", "四角安装孔数量或孔径与要求不符", True)
    else:
        add("PCB", "OUTLINE", "无法识别板框", True)
    return dict(issues=issues, notes=notes, bypass=caps, edges=edges)
