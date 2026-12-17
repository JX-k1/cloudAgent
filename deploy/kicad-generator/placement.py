"""Local pre-route geometry corrections in mm. Never rewrite electrical data."""
import math
from pathlib import Path
from traceforge import sexpr
from traceforge.sexpr import find, find_all, fmt, prop
from traceforge.kicad.pcb import read_board


def bounds(fp):
    boxes = [fp.courtyard] if fp.courtyard else []
    # TraceForge bounds for a circular courtyard contain only centre and one rim point.
    if fp.courtyard:
        x0, y0, x1, y1 = fp.courtyard
        if x1 == x0 or y1 == y0:
            radius = max(x1-x0, y1-y0)
            boxes.append((fp.x-radius, fp.y-radius, fp.x+radius, fp.y+radius))
    for p in fp.pads:
        boxes.append((p.x - p.width / 2, p.y - p.height / 2,
                      p.x + p.width / 2, p.y + p.height / 2))
    if not boxes:
        return fp.x-1, fp.y-1, fp.x+1, fp.y+1
    return min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)


def overlaps(a, b, gap=0.4):
    return a[0] < b[2]+gap and a[2]+gap > b[0] and a[1] < b[3]+gap and a[3]+gap > b[1]


def shifted(box, x, y):
    return box[0]+x, box[1]+y, box[2]+x, box[3]+y


def local_repair(pcb, spec, fixed):
    board = read_board(pcb)
    if not board.outline or spec.board.outline or spec.rule_areas or board.tracks:
        return []
    boxes = {f.reference: bounds(f) for f in board.footprints}
    x0, y0, x1, y1 = board.outline
    changes = {}
    for fp in sorted(board.footprints, key=lambda f: len(f.pads)):
        ref = fp.reference
        if fp.locked or fp.edge or ref in fixed or ref.startswith("H"):
            continue
        box = boxes[ref]
        others = [b for k, b in boxes.items() if k != ref]
        if not any(overlaps(box, b) for b in others):
            continue
        for radius in range(1, 41):
            for i in range(16):
                dx = round(radius * 0.5 * math.cos(i*math.pi/8), 2)
                dy = round(radius * 0.5 * math.sin(i*math.pi/8), 2)
                test = shifted(box, dx, dy)
                if test[0] < x0+0.6 or test[1] < y0+0.6 or test[2] > x1-0.6 or test[3] > y1-0.6:
                    continue
                if not any(overlaps(test, b, 0.8) for b in others):
                    boxes[ref] = test
                    changes[ref] = (fp.x+dx, fp.y+dy)
                    break
            if ref in changes:
                break
    if changes:
        write_positions(pcb, changes)
    return list(changes)


def write_positions(pcb, changes):
    root = sexpr.parse(Path(pcb).read_text(encoding="utf-8"))
    for f in find_all(root, "footprint"):
        ref = prop(f, "Reference")
        if ref in changes:
            at = find(f, "at")
            at[1:3] = [fmt(n) for n in changes[ref]]
    Path(pcb).write_text(sexpr.dumps(root), encoding="utf-8")
