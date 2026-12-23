"""Deterministic pre-route search. All lengths are in mm, in board coordinates."""
from collections import defaultdict
from dataclasses import dataclass
import math
import os
import re

from layout_rules import pair_caps, placement_boxes
from placement import can_relocate, overlaps, shifted
from quality import matches


def number(name, default, maximum):
    try:
        n = float(os.environ.get(name, default))
    except ValueError:
        return default
    return min(maximum, max(0, n)) if math.isfinite(n) else default


@dataclass(frozen=True)
class Settings:
    weight: float
    threshold: float
    radius: float

    @classmethod
    def read(cls):
        return cls(number("KICAD_SPREAD_COST", 0, 100),
                   number("KICAD_SPREAD_MIN_SLACK", 175, 1000),
                   number("KICAD_SPREAD_RADIUS", 9, 30) or 9)


def clearance(a, b):
    """Edge-to-edge distance, independent of footprint origins and rotation."""
    return math.hypot(max(0, a[0]-b[2], b[0]-a[2]), max(0, a[1]-b[3], b[1]-a[3]))


def congestion(a, b, radius, related):
    # Related parts still need a small fanout channel. They should not push
    # each other out of a functional block as the weight increases.
    reach = min(2, radius) if related else radius
    gap = clearance(a, b)
    return (0.12 if related else 1) * max(0, 1-gap/reach)**2


class Search:
    def __init__(self, board, spec, fixed, settings, functions=None):
        self.settings = settings
        self.boxes = placement_boxes(board)
        self.parts = {p.ref: p for p in spec.parts}
        self.fps = {f.reference: f for f in board.footprints}
        self.areas = board.outline
        self.margin = max(1, spec.board.margin, spec.board.corner_radius)
        self.movable, self.headers = set(), set()
        reserved = set(fixed)
        for host, _, cap in pair_caps(board, spec, functions):
            reserved.add(host.reference)
            if cap:
                reserved.add(cap.reference)

        # Build the graph from resolved pad numbers, including symbolic input pins.
        nets = defaultdict(lambda: defaultdict(list))
        self.related = defaultdict(set)
        self.links = defaultdict(list)
        self.signals = defaultdict(dict)
        groups = defaultdict(set)
        for ref, f in self.fps.items():
            p = self.parts.get(ref)
            if not p or f.dnp:
                continue
            for pad in f.pads:
                net = pad.net
                if (net and net != spec.board.ground_plane and not net.startswith("unconnected-")
                        and not matches("GND", net)):
                    nets[net][ref].append((pad.x, pad.y))
            if p.group:
                groups[p.group].add(ref)
            if f.locked or f.edge or ref in reserved or f.layer != "F.Cu" or p.side != "top":
                continue
            # Only auto-seated vertical 2-pin headers can slide along their row.
            # Edge markers, explicit positions and all other anchors stay fixed.
            if (p.at is not None and p.symbol == "Connector_Generic:Conn_01x02"
                    and f.lib_id.startswith("Connector_PinHeader_") and f.lib_id.endswith("_Vertical")
                    and len(f.pads) == 2):
                self.headers.add(ref)
            elif (p.at is None and re.fullmatch(r"(?:R|C|Q|L|D|F|FB|TP)\d+", ref)
                  and f.courtyard and 1 <= len(f.pads) <= 4
                  and not any(pad.castellated for pad in f.pads)):
                self.movable.add(ref)

        for group in groups.values():
            for ref in group:
                self.related[ref].update(group - {ref})
        power = {net for name, cfg in spec.net_classes.items() if name.lower() == "power"
                 for net in cfg.get("nets", [])}
        for net, nodes in nets.items():
            if len(nodes) < 2 or len(nodes) > 16:
                continue
            rail = net in power or any(matches(role, net) for role in ("VDD", "BAT", "CELL-"))
            # Do not let a shared supply turn the entire board into one cluster.
            strength = 0.3 if rail and len(nodes) > 2 else 1.0
            if matches("BCLK", net) or matches("WS", net):
                strength = 1.8
            for ref, pads in nodes.items():
                peers = nodes.keys() - {ref}
                if len(nodes) == 2 or (not rail and len(nodes) <= 4):
                    self.related[ref].update(peers)
                targets = [(other, x, y) for other in sorted(peers) for x, y in nodes[other]]
                self.links[ref].append((strength, pads, targets))
                if not rail and len(nodes) <= 4:
                    self.signals[ref][net] = (pads, targets)
        self.movable.update(ref for ref in self.headers if len(self.links[ref]) == 2
                            and all(s >= 1 for s, _, _ in self.links[ref])
                            and len({t for _, _, targets in self.links[ref] for t, _, _ in targets}) == 1)
        self.order = sorted((r for r in self.movable if self.links[r]),
                            key=lambda r: (r not in self.headers, -len(self.links[r]), r))

    def cost(self, ref, delta, offsets, boxes, weight):
        dx, dy = delta
        length = 0
        for strength, pads, targets in self.links[ref]:
            length += strength * min(
                math.hypot(x+dx-u-offsets[t][0], y+dy-v-offsets[t][1])
                for x, y in pads for t, u, v in targets)
        area = shifted(self.boxes[ref], dx, dy)
        nearby = sum(congestion(area, box, self.settings.radius, other in self.related[ref])
                     for other, box in boxes.items() if other != ref)
        return length + .06*math.hypot(dx, dy) + weight*nearby

    def positions(self, ref, offsets):
        """Try both local steps and jumps to the other end of a connection."""
        dx, dy = offsets[ref]
        if ref in self.headers:
            left, _, right, _ = self.areas
            for x in range(math.ceil(left), math.floor(right), max(1, int((right-left)/150))):
                yield round(x-self.fps[ref].x, 3), 0
            return
        origins = [(dx, dy)]
        for _, pads, targets in self.links[ref]:
            for t, u, v in targets[:8]:
                origins.append((u+offsets[t][0]-pads[0][0], v+offsets[t][1]-pads[0][1]))
        for i, (x, y) in enumerate(origins):
            radii = (1, 3, 6, 10) if i == 0 else (3, 6)
            for radius in radii:
                for step in range(8):
                    angle = step*math.pi/4
                    yield round(x+radius*math.cos(angle), 3), round(y+radius*math.sin(angle), 3)

    def solve(self, weight, targets=None):
        offsets = dict.fromkeys(self.fps, (0, 0))
        boxes = dict(self.boxes)
        left, top, right, bottom = self.areas
        margin = self.margin
        for order in (self.order, reversed(self.order)):
            for ref in order:
                selected = self.signals[ref].keys() & targets if targets else set()
                if targets and not selected:
                    continue
                best = offsets[ref]
                best_cost = self.cost(ref, best, offsets, boxes, weight)
                def spans(delta):
                    return {net: net_span(link, delta, offsets)
                            for net, link in self.signals[ref].items()}
                if selected:
                    baseline = spans(best)
                    best_cost += sum(baseline[n] for n in sorted(selected))
                for move in dict.fromkeys(self.positions(ref, offsets)):
                    area = shifted(self.boxes[ref], *move)
                    if (area[0] < left+margin or area[2] > right-margin or
                            area[1] < top+margin or area[3] > bottom-margin):
                        continue
                    # 插座外廓不含位号和插拔空间，局部收紧时额外给连接器留出余量。
                    if any(overlaps(area, b, 3 if selected and r.startswith(("M", "J")) else .8)
                           for r, b in boxes.items() if r != ref):
                        continue
                    cost = self.cost(ref, move, offsets, boxes, weight)
                    if selected:
                        lengths = spans(move)
                        # 单条断线不能变长，也不能靠把绕行转移到串联电阻另一端获益。
                        if (any(lengths[n] > baseline[n] + .001 for n in selected)
                                or sum(lengths.values()) > sum(baseline.values()) + .001
                                or not any(lengths[n] < baseline[n] - .1 for n in selected)):
                            continue
                        cost += sum(lengths[n] for n in sorted(selected))
                    if cost < best_cost - .01:
                        best_cost, best = cost, move
                offsets[ref] = best
                boxes[ref] = shifted(self.boxes[ref], *best)
        # Compare all weights at one common operating point.
        score = sum(self.cost(r, offsets[r], offsets, boxes, self.settings.weight)
                    for r in self.order)
        changes = {r: (round(self.fps[r].x+dx, 3), round(self.fps[r].y+dy, 3))
                   for r, (dx, dy) in offsets.items() if dx or dy}
        return score, changes


def net_span(link, delta, offsets):
    """Half-perimeter bounding box of the actual pads, including every branch."""
    pads, peers = link
    points = [(x + delta[0], y + delta[1]) for x, y in pads]
    points.extend((x + offsets[r][0], y + offsets[r][1]) for r, x, y in peers)
    return sum(max(axis) - min(axis) for axis in zip(*points))


def supports_search(board, spec):
    return spec.board.layers == 2 and len(board.footprints) <= 160 and can_relocate(board, spec)


def refine_signals(board, spec, fixed, targets, functions=None):
    """First pass only follows servo PWM pads. Retries use the DRC net list."""
    if not supports_search(board, spec) or len(spec.parts) > 120:
        return {}
    servos = {p.ref for p in spec.parts if p.symbol == "Motor:Motor_Servo"}
    pwm = {p.net for f in board.footprints if f.reference in servos and not f.dnp
           for p in f.pads if p.number == "1" and p.net} if len(servos) >= 4 else set()
    if targets and set(targets) == pwm:
        # The same deterministic search already ran on the first attempt.
        return {}
    if not targets:
        targets = pwm
    if not targets:
        return {}
    cfg = Settings(2, 0, 4)
    search = Search(board, spec, fixed, cfg, functions)
    return search.solve(cfg.weight, set(targets))[1]


def propose(board, spec, fixed, settings, functions=None):
    refs = {p.ref for p in spec.parts if p.group != "__holes__"}
    count = sum(f.reference in refs for f in board.footprints)
    b = spec.board
    slack = (b.width or 0)*(b.height or 0)/max(1, count)
    info = dict(weight=settings.weight, threshold=settings.threshold, slack=round(slack, 2),
                radius=settings.radius, proposals=[])
    if not settings.weight or slack < settings.threshold:
        info["reason"] = "disabled" if not settings.weight else "compact"
        return info, {}
    if not supports_search(board, spec) or count > 120:
        info["reason"] = "unsupported"
        return info, {}
    search = Search(board, spec, fixed, settings, functions)
    best_score, best = math.inf, {}
    for scale in (1, .5):
        weight = settings.weight * scale
        score, positions = search.solve(weight)
        info["proposals"].append(dict(weight=weight, estimate=round(score, 2), moved=len(positions)))
        if positions and score < best_score:
            info["effectiveWeight"] = weight
            best_score, best = score, positions
    if not best:
        info["reason"] = "unchanged"
    return info, best
