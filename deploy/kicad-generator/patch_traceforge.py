"""Keep shared differential endpoints out of Traceforge 1.0.1's series-part pairing."""
from importlib.metadata import version
from pathlib import Path
import sys

from traceforge.design import generate


def patch():
    path = Path(generate.__file__).resolve()
    if not path.is_relative_to(Path(sys.prefix).resolve()) or version("traceforge-pcb") != "1.0.1":
        raise RuntimeError("Expected traceforge-pcb 1.0.1 inside the generator venv")
    source = path.read_text(encoding="utf-8")
    # A connector carrying both nets is an endpoint, never a series component.
    # Keep the pair itself intact for routing and clearance calculations.
    updated = source
    for net, other in (("pos", "neg"), ("neg", "pos")):
        old = f"if {net} in nets_of[p.spec.ref] and len(p.pin_nets) <= 4]"
        new = old.replace("and len", f"and {other} not in nets_of[p.spec.ref] and len")
        if source.count(new) == 1:
            continue
        if source.count(old) != 1:
            raise RuntimeError("Traceforge placement code changed, review differential pairing")
        updated = updated.replace(old, new)
    if updated != source:
        path.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    patch()
