"""Local pre-route geometry corrections in mm. Never rewrite electrical data."""
import math
from collections import Counter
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


class PlacementError(ValueError):
    """A routing retry cannot repair invalid geometry."""


def outside(board):
    if not board.outline:
        return []
    left, top, right, bottom = board.outline
    # Connector bodies and antennas may overhang. Half holes may straddle an
    # edge, but their centres must not be parked outside with the whole module.
    def off_board(p):
        dx, dy = (0, 0) if p.castellated else (p.width/2, p.height/2)
        return (p.x-dx < left-1e-5 or p.y-dy < top-1e-5
                or p.x+dx > right+1e-5 or p.y+dy > bottom+1e-5)
    return [f.reference for f in board.footprints if any(off_board(p) for p in f.pads)]


def check_outline(board):
    bad = outside(board)
    if bad:
        x, y, u, v = board.outline
        raise PlacementError(f"板框 {u-x:g}×{v-y:g} mm 内未能放下 {', '.join(bad)}，"
                             "请检查固定坐标、器件封装或调整板框尺寸")


def repack(board, fixed, targets=()):
    """Place large modules first. Search free rectangle boundaries, never resize the PCB."""
    if not targets and outside(board):
        # An off-board module has no useful relationship to the old positions.
        # Follow point-to-point signals and three-pad branches (e.g. mic bias).
        # Large supply/ground nets otherwise pull every part towards the centre.
        counts = Counter(p.net for f in board.footprints for p in f.pads if p.net)
        targets = {net for net, count in counts.items() if 2 <= count <= 3}
    if targets:
        changes = _pack(board, fixed, targets)
        if changes:
            return changes
    # A connectivity preference must not prevent a feasible geometric placement.
    return _pack(board, fixed, ())


def _pack(board, fixed, targets):
    left, top, right, bottom = board.outline
    boxes = {f.reference: bounds(f) for f in board.footprints}
    movable = [f for f in board.footprints if not (
        f.locked or f.edge or f.reference in fixed or f.reference.startswith("H"))]
    def priority(f):
        x, y, u, v = boxes[f.reference]
        return (not (f.reference.startswith("U") and len(f.pads) >= 8),
                not any(p.net in targets for p in f.pads), -(u-x)*(v-y), f.reference)
    movable.sort(key=priority)
    reserved = set(boxes) - {f.reference for f in movable}
    for gap in (1.2, .6, .4):
        placed = [boxes[r] for r in sorted(reserved)]
        changes = {}
        pins = {}
        def record(fp, dx, dy):
            for p in fp.pads:
                if p.net in targets:
                    pins.setdefault(p.net, []).append((p.x+dx, p.y+dy))
        for f in board.footprints:
            if f.reference in reserved:
                record(f, 0, 0)
        for f in movable:
            box = boxes[f.reference]
            x, y, u, v = box
            lo, hi = left+.6-x, right-.6-u
            low, high = top+.6-y, bottom-.6-v
            near = [(a-p.x, b-p.y) for p in f.pads for a, b in pins.get(p.net, ())]
            if near:
                tx, ty = (sum(axis)/len(near) for axis in zip(*near))
            elif f.reference.startswith("U") and len(f.pads) >= 8:
                tx, ty = (lo+hi)/2, (low+high)/2
            else:
                tx, ty = 0, 0
            xs = {lo, hi, min(hi, max(lo, tx))}
            ys = {low, high, min(high, max(low, ty))}
            for a, b, c, d in placed:
                xs.update((a-gap-u, c+gap-x))
                ys.update((b-gap-v, d+gap-y))
            candidates = sorted(((dx-tx)**2+(dy-ty)**2, dx, dy)
                                for dx in xs if lo <= dx <= hi for dy in ys if low <= dy <= high)
            for _, dx, dy in candidates:
                test = shifted(box, dx, dy)
                if not any(overlaps(test, other, gap-1e-6) for other in placed):
                    placed.append(test)
                    changes[f.reference] = (f.x+dx, f.y+dy)
                    record(f, dx, dy)
                    break
            else:
                break
        else:
            return changes
    return {}


def can_relocate(board, spec):
    """Only relocate on an unrouted rectangle without placement or timing constraints."""
    return bool(board.outline and not spec.board.outline and not spec.board.panel
                and not spec.rule_areas and not board.rule_areas
                and not board.tracks and not board.vias
                and not spec.diff_pairs and not spec.length_groups)


def local_repair(pcb, spec, fixed, *, rebuild=False, targets=()):
    board = read_board(pcb)
    if not can_relocate(board, spec):
        return []
    if outside(board) or rebuild:
        changes = repack(board, fixed, targets)
        if changes:
            write_positions(pcb, changes)
            return list(changes)
        check_outline(board)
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
