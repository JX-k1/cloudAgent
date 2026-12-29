"""Standalone layout tests, independent of the archived board files."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/kicad-generator"))
from traceforge.kicad.pcb import Footprint, Pad
from layout_search import Settings, Search, congestion, propose, refine_signals, net_span
from layout_trials import choose, route_trial
from layout_labels import improves
from layout_rules import pair_caps
from placement import bounds, overlaps, shifted


def footprint(ref, x, y, nets, lib="Device:generic"):
    pads = [Pad(str(i+1), "smd", "rect", x+i, y, .7, .7, ["F.Cu"], net)
            for i, net in enumerate(nets)]
    return Footprint(lib, ref, "", x, y, 0, "F.Cu", pads,
                     courtyard=(x-1, y-1, x+len(nets), y+1))


def example():
    fps = [
        footprint("U1", 63, 15, ["CLK", "GND", "+3V3", "SPK_P", "SPK_N"]),
        footprint("R1", 11, 15, ["CLK", "GND"]),
        footprint("R2", 20, 28, ["+3V3", "GND"]),
        footprint("R3", 41, 10, ["+3V3", "GND"]),
        footprint("J1", 12, 50, ["SPK_P", "SPK_N"], "Connector_PinHeader_2.54mm:PinHeader_1x02_Vertical"),
        footprint("H1", 64, 50, [""]),
    ]
    parts = [NS(ref=f.reference, pins={}, symbol="Device:R", side="top", group=None, at=None)
             for f in fps[:-1]]
    parts[-1].symbol = "Connector_Generic:Conn_01x02"
    parts[-1].at = (12, 50)
    board = NS(footprints=fps, outline=(0, 0, 80, 60), tracks=[], vias=[], rule_areas=[])
    spec = NS(parts=parts, board=NS(layers=2, width=80, height=60, ground_plane="GND",
                                    margin=3, corner_radius=2, panel=None, outline=None),
              net_classes={}, rule_areas=[], diff_pairs=[], length_groups=[])
    return board, spec


CFG = Settings(20, 175, 9)


class LayoutTests(unittest.TestCase):
    def test_switched_load_bulk_cap_requires_an_unambiguous_return_path(self):
        board, spec = example()
        board.footprints.clear()
        spec.parts.clear()

        def add(ref, symbol, nets):
            fp = footprint(ref, 10, 10, nets)
            board.footprints.append(fp)
            spec.parts.append(NS(ref=ref, symbol=symbol, pins={p.number: p.net for p in fp.pads}))
            return fp

        header = add("J4", "Connector_Generic:Conn_01x02", ["+5V", "SW"])
        diode = add("D1", "Diode:SS14", ["+5V", "SW"])
        add("Q1", "Transistor_FET:AO3400A", ["GATE", "GND", "SW"])
        cap = add("C8", "Device:C_Polarized", ["+5V", "GND"])
        self.assertEqual(list(pair_caps(board, spec)), [(header, header.pads[0], cap)])
        with patch.object(diode.pads[0], "net", "OTHER"):
            self.assertEqual(list(pair_caps(board, spec)), [])
        with patch.dict(cap.fields, dnp="yes"):
            self.assertEqual(list(pair_caps(board, spec)), [])
        add("C9", "Device:C_Polarized", ["+5V", "GND"])
        self.assertEqual(list(pair_caps(board, spec)), [])

    def test_local_signal_repair_respects_targets_and_anchors(self):
        board, spec = example()
        moves = refine_signals(board, spec, {"J1"}, ["CLK"])
        self.assertEqual(set(moves), {"R1"})
        x, y = moves["R1"]
        self.assertLess(abs(x-63)+abs(y-15), 52)
        area = shifted(bounds(board.footprints[1]), x-11, y-15)
        self.assertFalse(any(overlaps(area, bounds(fp), .8) for fp in board.footprints
                             if fp.reference != "R1"))
        self.assertEqual(moves, refine_signals(board, spec, {"J1"}, ["CLK"]))
        self.assertEqual({}, refine_signals(board, spec, {"R1"}, ["CLK"]))
        self.assertEqual({}, refine_signals(board, spec, set(), ["GND", "+3V3"]))
        self.assertEqual({}, refine_signals(board, spec, set(), []))
        board.footprints[1].locked = True
        self.assertEqual({}, refine_signals(board, spec, set(), ["CLK"]))

    def test_local_signal_repair_skips_constrained_boards(self):
        from placement import local_repair
        from layout_rules import place_bypass
        board, spec = example()
        for owner, attr in [(board, "tracks"), (board, "vias"), (board, "rule_areas"),
                            (spec, "diff_pairs"), (spec, "length_groups"), (spec.board, "outline")]:
            with self.subTest(attr=attr), patch.object(owner, attr, [1]):
                self.assertEqual({}, refine_signals(board, spec, set(), ["CLK"]))
                with patch("placement.read_board", return_value=board), \
                        patch("layout_rules.read_board", return_value=board):
                    self.assertEqual(local_repair(None, spec, set(), rebuild=True), [])
                    self.assertEqual(place_bypass(None, spec, set()), {})

    def test_span_includes_all_pads_and_peer_offsets(self):
        link = ([(0, 0), (2, 2)], [("R1", 3, 4), ("R2", 5, 1)])
        self.assertEqual(net_span(link, (1, 0), {"R1": (0, 1), "R2": (1, 0)}), 10)

    def test_servo_signal_uses_pin_one_and_does_not_repeat_same_retry(self):
        board, spec = example()
        for i in range(4):
            ref = f"M{i+1}"
            board.footprints.append(footprint(ref, 72, 10+i*12, ["CLK" if not i else "", "+5V", "GND"]))
            spec.parts.append(NS(ref=ref, symbol="Motor:Motor_Servo", pins={}, side="top",
                                 group=None, at=None))
        self.assertEqual(set(refine_signals(board, spec, {"J1"}, [])), {"R1"})
        self.assertEqual(refine_signals(board, spec, {"J1"}, ["CLK"]), {})

    @patch.dict(os.environ, KICAD_ROUTE_RETRY="repack", KICAD_ANCHOR_LAYOUT="1")
    def test_servo_row_only_when_it_fits_and_is_free(self):
        from generate import anchor_layout
        from traceforge.design.spec import load_spec
        path = Path(__file__).parent / "fixtures/ci03t-four-servo-layout.yaml"
        for height, reserved, expected in [(60, False, 4), (50, False, 3), (60, True, 3)]:
            spec = load_spec(path)
            spec.board.height = height
            motors = [p for p in spec.parts if p.symbol == "Motor:Motor_Servo"]
            if reserved:
                motors[-1].at = (15, 20)
            anchor_layout(spec)
            ys = sorted(p.at[1] for p in motors if p.at and p.at[0] == 72)
            self.assertEqual(len(ys), expected)
            if expected == 4:
                self.assertTrue(all(b-a >= 10 for a, b in zip(ys, ys[1:])))
                self.assertLess(ys[-1]+5.08, height-spec.board.margin)
            if reserved:
                self.assertEqual(motors[-1].at, (15, 20))

    def test_usb_bridge_only_joins_same_net_vbus_pairs(self):
        from generate import usb_power_bridge
        fp = footprint("J1", 10, 10, ["+5V"]*4, "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12")
        for pad, number, y in zip(fp.pads, ("A4", "B9", "A9", "B4"), (7.55, 7.55, 12.45, 12.45)):
            pad.number, pad.x, pad.y = number, 14, y
        with patch("traceforge.kicad.pcb.read_board", return_value=NS(footprints=[fp])), \
                patch("traceforge.kicad.edit.pcb_add_track") as add:
            self.assertFalse(usb_power_bridge("test", ["CC1"]))
            self.assertTrue(usb_power_bridge("test", ["+5V"]))
            points = add.call_args.args[2]
            self.assertEqual(points[0], (14, 7.55))
            self.assertAlmostEqual(points[-1][1], 12.45)
            self.assertLess(points[2][0], 14)
            fp.pads[-1].net = "GND"
            self.assertFalse(usb_power_bridge("test", ["+5V"]))
            add.assert_called_once()

    def test_settings_and_dense_board(self):
        with patch.dict(os.environ, {"KICAD_SPREAD_COST": "NaN", "KICAD_SPREAD_RADIUS": "-2"}):
            self.assertEqual(Settings.read().weight, 0)
            self.assertEqual(Settings.read().radius, 9)
        b, s = example()
        info, moves = propose(b, s, set(), Settings(0, 175, 9))
        self.assertEqual((info["reason"], moves), ("disabled", {}))
        info, moves = propose(b, s, set(), Settings(20, 961, 9))
        self.assertEqual((info["slack"], info["reason"], moves), (960, "compact", {}))
        self.assertTrue(propose(b, s, set(), Settings(20, 960, 9))[1])

    def test_signal_affinity_no_ground_or_rail_clique(self):
        b, s = example()
        graph = Search(b, s, set(), CFG)
        self.assertIn("U1", graph.related["R1"])
        self.assertNotIn("R3", graph.related["R2"])
        s.parts[2].group = s.parts[3].group = "ADC"
        self.assertIn("R3", Search(b, s, set(), CFG).related["R2"])
        a, other = (0, 0, 10, 10), (11, 0, 14, 2)
        self.assertGreater(congestion(a, other, 9, False), congestion(a, other, 9, True))
        self.assertEqual(congestion(a, (19, 0, 21, 1), 9, False), 0)

    def test_keepouts_row_and_determinism(self):
        b, s = example()
        b.footprints[2].locked = True
        b.footprints[3].edge = ((1, 0), (41, 10))
        info, moves = propose(b, s, set(), CFG)
        self.assertEqual((info, moves), propose(b, s, set(), CFG))
        self.assertEqual(set(moves), {"R1", "J1"})
        self.assertGreater(moves["R1"][0], 50)
        self.assertEqual(moves["J1"][1], 50)
        self.assertGreater(moves["J1"][0], 50)
        self.assertEqual([v["weight"] for v in info["proposals"]], [20, 10])
        for f in b.footprints:
            if f.reference in moves:
                x, y = moves[f.reference]
                area = shifted(bounds(f), x-f.x, y-f.y)
                self.assertFalse(any(overlaps(area, bounds(g), .8) for g in b.footprints if g != f))
        self.assertFalse(propose(b, s, {"R1", "J1"}, CFG)[1])

    def test_bypass_and_constraints(self):
        b, s = example()
        s.parts[0].symbol = "RF_Module:ESP32-S3-WROOM-1"
        b.footprints[0].pads[1].net = "+3V3"
        b.footprints[2].reference = s.parts[2].ref = "C1"
        self.assertNotIn("C1", Search(b, s, set(), CFG).movable)
        for obj, key, value in ((s.board, "layers", 4), (s.board, "outline", True),
                                (s, "rule_areas", [1]), (s, "diff_pairs", [1]),
                                (s, "length_groups", [1]), (b, "tracks", [1]), (b, "vias", [1])):
            with self.subTest(key=key), patch.object(obj, key, value):
                info, changes = propose(b, s, set(), CFG)
                self.assertEqual((info["reason"], changes), ("unsupported", {}))

    def test_routing_cost_cannot_offset_a_new_failure(self):
        q = dict(issues=[], conflictPads=[], bypass=[dict(target="U1.2", mm=2)])
        ref = dict(cost=100, unconnected=0, errors=0, violations=[], filled=2, narrowMm=1)
        alt = dict(ref, cost=50)
        self.assertEqual(choose(ref, alt, q, q), (True, "routing"))
        self.assertFalse(choose(ref, ref, q, q)[0])
        for change in (dict(unconnected=1), dict(filled=1), dict(errors=1), dict(narrowMm=2)):
            self.assertFalse(choose(ref, {**alt, **change}, q, q)[0])
        for change in (dict(issues=[dict(code="NET_CONFLICT", target="PCB")]),
                       dict(bypass=[dict(target="U1.2", mm=2.5)]), dict(conflictPads=["U1.1"])):
            self.assertFalse(choose(ref, alt, q, {**q, **change})[0])
        broken = dict(ref, unconnected=2, errors=2)
        self.assertFalse(choose(broken, dict(alt, errors=1, violations=["clearance"]), q, q)[0])
        self.assertEqual(choose(broken, dict(alt, cost=200), q, q), (True, "fewerErrors"))

    def test_silk_recheck_rejects_a_new_fault(self):
        silk = dict(severity="warning", type="silk_overlap")
        baseline = dict(violations=[silk, silk], unconnected_items=[], schematic_parity=[])
        better = dict(baseline, violations=[silk])
        self.assertTrue(improves(baseline, better))
        self.assertFalse(improves(baseline, baseline))
        self.assertFalse(improves(baseline, dict(better, unconnected_items=[
            dict(severity="error", type="unconnected_items")])))
        self.assertFalse(improves(baseline, dict(better, schematic_parity=[
            dict(severity="warning", type="net_conflict")])))

    def test_trial_timeout_preserves_reference(self):
        with TemporaryDirectory() as tmp:
            pcb = Path(tmp) / "board.kicad_pcb"
            pcb.write_bytes(b"already routed")
            source = b'(kicad_pcb (footprint "R" (property "Reference" "R1") (at 5 5)))'
            with patch("layout_trials.subprocess.run", side_effect=subprocess.TimeoutExpired("route", 1)):
                with self.assertRaises(subprocess.TimeoutExpired):
                    route_trial(pcb, source, {"R1": (10, 11)}, "GND", .2, 1)
            self.assertEqual(pcb.read_bytes(), b"already routed")


if __name__ == "__main__":
    unittest.main()
