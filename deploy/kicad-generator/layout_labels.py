"""Move only visible top reference fields identified by KiCad's silk diagnostics."""
from collections import Counter
import math

from traceforge import sexpr
from traceforge.kicad.pcb import read_board, _rotate
from traceforge.sexpr import find, find_all, fmt, num, prop, value
from layout_rules import placement_boxes
from placement import overlaps


def silk(row):
    return row["severity"] == "warning" and row["type"].startswith("silk")


def improves(before, after):
    def other(data):
        return Counter((k, r["severity"], r["type"]) for k in
                       ("violations", "unconnected_items", "schematic_parity")
                       for r in data.get(k, []) if not silk(r))
    return (other(before) == other(after)
            and sum(map(silk, after["violations"])) < sum(map(silk, before["violations"])))


def tidy(pcb, drc, fixed):
    ids = {item["uuid"] for row in drc["violations"] if silk(row)
           for item in row.get("items", []) if item.get("uuid")}
    if not ids:
        return []
    board = read_board(pcb)
    left, top, right, bottom = board.outline
    bodies = placement_boxes(board)
    fps = {fp.reference: fp for fp in board.footprints}
    root = sexpr.parse(pcb.read_text(encoding="utf-8"))
    fields, labels = {}, {}
    for node in find_all(root, "footprint"):
        ref = prop(node, "Reference")
        fp = fps.get(ref)
        if not fp or fp.layer != "F.Cu":
            continue
        field = next((p for p in find_all(node, "property") if str(p[1]) == "Reference"), None)
        if not field or value(field, "layer") != "F.SilkS" or value(field, "hide") == "yes":
            continue
        at, effects = find(field, "at"), find(field, "effects")
        size = find(find(effects or [], "font") or [], "size")
        if not at or not size or find(effects or [], "justify"):
            continue
        dx, dy = _rotate(num(at[1]), num(at[2]), fp.angle)
        angle = math.radians(num(at[3]) if len(at) > 3 else 0)
        w, h = (len(ref)+.2)*num(size[1])/2, .65*num(size[2])
        hw = abs(math.cos(angle))*w + abs(math.sin(angle))*h
        hh = abs(math.cos(angle))*h + abs(math.sin(angle))*w
        x, y = fp.x+dx, fp.y+dy
        labels[ref] = (x-hw, y-hh, x+hw, y+hh)
        if (str(value(field, "uuid")) in ids and not fp.locked and not fp.edge
                and ref not in fixed and not find(field, "locked")):
            fields[ref] = (at, x, y, hw, hh)

    moved = []
    for ref, (at, x, y, hw, hh) in sorted(fields.items()):
        fp = fps[ref]
        ax, ay, bx, by = bodies[ref]
        cx, cy = (ax+bx)/2, (ay+by)/2
        choices = []
        for offset in (0, -.75, .75, -1.5, 1.5):
            for u, v in ((cx+offset, ay-hh-.3), (cx+offset, by+hh+.3),
                         (ax-hw-.3, cy+offset), (bx+hw+.3, cy+offset)):
                area = u-hw, v-hh, u+hw, v+hh
                if (min(area[0]-left, area[1]-top, right-area[2], bottom-area[3]) < 1
                        or math.hypot(u-x, v-y) > 6):
                    continue
                if (any(overlaps(area, b, .2) for b in bodies.values()) or
                        any(overlaps(area, b, .2) for r, b in labels.items() if r != ref)):
                    continue
                choices.append((math.hypot(u-x, v-y)+abs(offset), u, v, area))
        if choices:
            _, u, v, labels[ref] = min(choices)
            at[1:3] = [fmt(n) for n in _rotate(u-fp.x, v-fp.y, -fp.angle)]
            moved.append(ref)
    if moved:
        pcb.write_text(sexpr.dumps(root), encoding="utf-8")
    return moved
