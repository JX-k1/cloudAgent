"""Evaluate routed alternatives against the same schematic, limits and KiCad rules."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from traceforge.kicad.pcb import read_board
from placement import write_positions


def route(pcb, plane, grid):
    from traceforge.kicad.route import RouteOptions, route_board
    from antenna import route_constraints
    with route_constraints(pcb):
        return route_board(pcb, RouteOptions(time_limit=60, repair_time=60, grid=grid,
                                         plane_nets=[plane] if plane else [])).to_dict()


def route_trial(pcb, original, changes, plane, grid, timeout):
    # A failed, timed-out or partially routed attempt must never corrupt the reference.
    with TemporaryDirectory(prefix="layout-") as tmp:
        trial = Path(tmp) / pcb.name
        for suffix in (".kicad_pro", ".kicad_dru"):
            source = pcb.with_suffix(suffix)
            if source.exists():
                shutil.copyfile(source, trial.with_suffix(suffix))
        trial.write_bytes(original)
        write_positions(trial, changes)
        subprocess.run([sys.executable, __file__, str(trial), plane or "", str(grid)],
                       timeout=timeout, check=True)
        return trial.read_bytes(), json.loads((trial.parent / "route.json").read_text(encoding="utf-8"))


def measure(name, pcb, q, drc):
    board = read_board(pcb)
    rows = drc["violations"] + drc["unconnected_items"]
    length = sum(t.length for t in board.tracks)
    narrow = sum(r["narrowMm"] for r in q["powerTraces"])
    warnings = sum(r["severity"] == "warning" for r in rows)
    # Comparison only, never used for release. Estimate one via as 3 mm of
    # extra routing, and penalize neck-downs relative to net-class targets.
    cost = length + 3*len(board.vias) + narrow + 2*warnings
    return dict(name=name, lengthMm=round(length, 2), vias=len(board.vias), narrowMm=round(narrow, 2),
                warnings=warnings, cost=round(cost, 2), unconnected=len(drc["unconnected_items"]),
                errors=sum(r["severity"] == "error" for r in rows),
                violations=sorted(r["type"] for r in drc["violations"] if r["severity"] == "error"),
                filled=sum(bool(z["filled"]) for z in q["planes"]))


def choose(base, trial, original, candidate):
    """Return a stable reason. No geometric or routing score can buy a new fault."""
    from collections import Counter
    defects = lambda q: Counter((r["code"], r["target"]) for r in q["issues"])
    if (defects(candidate) - defects(original) or trial["filled"] < base["filled"]
            or sorted(candidate["conflictPads"]) != sorted(original["conflictPads"])):
        return False, "electrical"
    if (trial["unconnected"] > base["unconnected"] or trial["errors"] > base["errors"]
            or Counter(trial["violations"]) - Counter(base["violations"])):
        return False, "drc"
    distances = {c["target"]: c["mm"] for c in candidate["bypass"]}
    for cap in original["bypass"]:
        d = distances.get(cap["target"])
        if cap["mm"] is not None and (d is None or d > cap["mm"] + .01):
            return False, "bypass"
    if trial["errors"] < base["errors"] or trial["unconnected"] < base["unconnected"]:
        return True, "fewerErrors"
    if trial["narrowMm"] > base["narrowMm"]:
        return False, "powerWidth"
    if trial["cost"] < base["cost"]:
        return True, "routing"
    return False, "reference"


if __name__ == "__main__":
    from generate import move_mounting_hole_refs_to_fab
    path = Path(sys.argv[1])
    result = route(path, sys.argv[2], float(sys.argv[3]))
    move_mounting_hole_refs_to_fab(path)
    (path.parent / "route.json").write_text(json.dumps(result), encoding="utf-8")
