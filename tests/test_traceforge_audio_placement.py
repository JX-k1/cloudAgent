"""Regression for Traceforge 1.0.1 pairing a two-pin audio header with itself."""
import unittest

from traceforge.design.generate import DesignSpec, Generator, _ResolvedPart
from traceforge.sexpr import parse


class AudioPlacementTest(unittest.TestCase):
    def test_shared_connector_fits_once(self):
        spec = DesignSpec(name="audio", board=dict(width=12, height=10), parts=[
            dict(ref="J3", symbol="Connector_Generic:Conn_01x02", footprint="Test:2P",
                 pins={"1": "SPK_P", "2": "SPK_N"})
        ])
        fp = parse("""(footprint "2P"
            (pad "1" thru_hole circle (at 0 0) (size 1.6 1.6) (drill 1))
            (pad "2" thru_hole circle (at 2.54 0) (size 1.6 1.6) (drill 1)))""")
        generator = Generator(spec)
        part = spec.parts[0]
        self.assertEqual(generator.diff_pairs()[0]["nets"], ["SPK_P", "SPK_N"])
        positions = generator._place([_ResolvedPart(part, None, part.pins, set(), fp, {})])
        self.assertEqual(set(positions), {"J3"})
        x, y = positions["J3"]
        self.assertTrue(0 < x < 12 and 0 < y < 10)


if __name__ == "__main__":
    unittest.main()
