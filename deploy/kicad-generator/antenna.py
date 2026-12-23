"""JL-17T1 F.Fab antenna rectangle relative to its actual footprint origin.
Source: docs/jl17t-module.md and jl17t.pretty/JL-17T1.kicad_mod.
"""
from contextlib import contextmanager
import math
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid5, NAMESPACE_URL

from traceforge import sexpr
from traceforge.design.constraints import RuleAreaSpec, rule_area_nodes
from traceforge.kicad.pcb import _rotate, read_board
from traceforge.sexpr import find, find_all, num, value

BLOCK = ["tracks", "vias", "pads", "copperpour"]


def regions(board):
    result = {}
    for fp in board.footprints:
        if fp.lib_id != "jl17t:JL-17T1":
            continue
        if fp.layer != "F.Cu" or fp.angle % 90:
            raise ValueError(f"{fp.reference} 的天线禁布区仅支持正面直角旋转")
        corners = [_rotate(x, y, fp.angle) for x, y in
                   [(-9.5, -18), (8.1, -18), (8.1, -11.2), (-9.5, -11.2)]]
        result["JL17T_ANT_" + fp.reference] = [(fp.x + x, fp.y + y) for x, y in corners]
    return result


def install(pcb):
    """Run after placement, including retries. Do not remove user-defined zones."""
    path = Path(pcb)
    board = read_board(path)
    areas = regions(board)
    if not areas:
        return areas
    root = sexpr.parse(path.read_text(encoding="utf-8"))
    for zone in list(find_all(root, "zone")):
        if value(zone, "name") in areas:
            if find(zone, "keepout") is None:
                raise ValueError("天线禁布区名称被铜区占用")
            root.remove(zone)
    spec = SimpleNamespace(board=SimpleNamespace(layers=len(board.copper_layers)),
                           rule_areas=[RuleAreaSpec(name=n, polygon=p, keepout=BLOCK)
                                       for n, p in areas.items()])
    root.extend(rule_area_nodes(spec, (0, 0), lambda name: str(uuid5(NAMESPACE_URL, name))))
    path.write_text(sexpr.dumps(root), encoding="utf-8")
    return areas


def missing(board):
    """Verify saved layers, flags and polygon after KiCad refill and any trial."""
    areas = regions(board)
    if not areas:
        return []
    def points(pairs):
        return sorted((round(x, 4), round(y, 4)) for x, y in pairs)
    root = sexpr.parse(Path(board.path).read_text(encoding="utf-8"))
    for z in find_all(root, "zone"):
        name = value(z, "name")
        if name not in areas:
            continue
        flags = find(z, "keepout")
        layers = set((find(z, "layers") or [])[1:])
        poly = find(find(z, "polygon") or [], "pts")
        if (flags and poly and ("*.Cu" in layers or set(board.copper_layers) <= layers)
                and all(value(flags, k) == "not_allowed" for k in BLOCK)
                and points((num(p[1]), num(p[2])) for p in find_all(poly, "xy")) == points(areas[name])):
            del areas[name]
    return list(areas)


def block_cells(router, areas):
    step = router.opt.grid
    # Reserve the entire copper width and guard diagonal hops at the boundary.
    margin = max(router.w0, router.opt.via_size) / 2 + step
    def span(coords, origin, limit):
        return range(max(0, math.floor((min(coords)-margin-origin)/step)),
                     min(limit, math.ceil((max(coords)+margin-origin)/step)+1))
    for corners in areas.values():
        xs, ys = zip(*corners)
        for y in span(ys, router.y0, router.H):
            for x in span(xs, router.x0, router.W):
                i = y * router.W + x
                router.novia[i] = 1
                for layer in router.fixed:
                    layer[i] = -1


@contextmanager
def route_constraints(pcb):
    # The bundled grid router ignores KiCad rule areas. Each route runs in an
    # isolated generator process. Restore its method even on timeout/exception.
    from traceforge.kicad.route import _Router
    areas = install(pcb)
    if not areas:
        yield
        return
    original = _Router._build_fixed
    def constrained(router):
        original(router)
        block_cells(router, areas)
    _Router._build_fixed = constrained
    try:
        yield
    finally:
        _Router._build_fixed = original
