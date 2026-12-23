from pathlib import Path
from types import SimpleNamespace as NS
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/kicad-generator"))
import antenna
from traceforge.kicad.route import _Router


class AntennaTests(unittest.TestCase):
    def setUp(self):
        self.fp = NS(lib_id="jl17t:JL-17T1", reference="U1", layer="F.Cu", angle=0, x=20, y=40)
        self.board = NS(footprints=[self.fp], copper_layers=["F.Cu", "B.Cu"])

    def test_geometry(self):
        points = antenna.regions(self.board)["JL17T_ANT_U1"]
        self.assertEqual(points[0], (10.5, 22))
        self.assertEqual(points[2], (28.1, 28.8))
        self.fp.angle = 90
        x, y = antenna.regions(self.board)["JL17T_ANT_U1"][0]
        self.assertAlmostEqual(x, 2)
        self.assertAlmostEqual(y, 49.5)
        self.fp.layer = "B.Cu"
        with self.assertRaises(ValueError):
            antenna.regions(self.board)

    def test_all_layers_and_vias(self):
        router = NS(opt=NS(grid=.5, via_size=.6), w0=.25, W=100, H=100, x0=0, y0=0,
                    fixed=[[0]*10000 for _ in range(4)], novia=[0]*10000)
        antenna.block_cells(router, antenna.regions(self.board))
        for layer in router.fixed:
            self.assertEqual(layer[5040], -1)
            self.assertEqual(layer[7040], 0)
        self.assertEqual(router.novia[5040], 1)

    def test_relocation_and_saved_zone_checks(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(antenna, "read_board", return_value=self.board):
            pcb = Path(folder) / "board.kicad_pcb"
            self.board.path = pcb
            pcb.write_text('(kicad_pcb (zone (name "other")))', encoding="utf-8")
            self.assertTrue(antenna.missing(self.board))
            antenna.install(pcb)
            self.assertFalse(antenna.missing(self.board))
            self.fp.y += 1
            self.assertTrue(antenna.missing(self.board))
            antenna.install(pcb)
            self.assertFalse(antenna.missing(self.board))
            text = pcb.read_text(encoding="utf-8")
            self.assertEqual(text.count("JL17T_ANT_U1"), 1)
            self.assertIn('"other"', text)
            for label in ["tracks", "vias", "pads", "copperpour"]:
                pcb.write_text(text.replace(label+" not_allowed", label+" allowed"), encoding="utf-8")
                self.assertTrue(antenna.missing(self.board))
            pcb.write_text(text.replace('"B.Cu"', '"In1.Cu"'), encoding="utf-8")
            self.assertTrue(antenna.missing(self.board))
            original = _Router._build_fixed
            with self.assertRaises(TimeoutError), antenna.route_constraints(pcb):
                raise TimeoutError()
            self.assertIs(_Router._build_fixed, original)


if __name__ == "__main__":
    unittest.main()
