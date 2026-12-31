"""Standalone negative fixtures. Run with the generator venv, no archived projects needed."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/kicad-generator"))
from datasheet import extract
from topology import resistance
from quality import pin_issues, matches
from generate import adapt_thermal_drills, write_custom_power_library, write_project_lib_tables
from placement import bounds, overlaps, repack, outside, check_outline, PlacementError, shifted
from generate import check_drills, repair_display_courtyards
from layout_rules import layout_audit
from quality_score import score, review_traces
from schematic_review import caption


class PlacementRegression(unittest.TestCase):
    def part(self, ref, x, y, w, h, count=1, net=""):
        return NS(reference=ref, x=x, y=y, edge=None, locked=False,
                  courtyard=(x-w/2, y-h/2, x+w/2, y+h/2),
                  pads=[NS(x=x, y=y, width=1, height=1, net=net, castellated=False)]*count)

    def test_off_board_module_without_collision(self):
        for width, height, x, w, h in [(30, 30, 144, 16, 20), (55, 35, 174, 28.5, 25.5)]:
            module = self.part("U1", x, 115, w, h, 19)
            connector = self.part("J1", 103, 115, 4, 5)
            cap = self.part("C1", 115, 115, 2, 1)
            board = NS(outline=(100, 100, 100+width, 100+height), footprints=[cap, connector, module])
            self.assertEqual(outside(board), ["U1"])
            changes = repack(board, {"J1"})
            self.assertEqual(list(changes), ["U1", "C1"])
            boxes = [bounds(connector)]
            for f in [module, cap]:
                a, b = changes[f.reference]
                box = shifted(bounds(f), a-f.x, b-f.y)
                self.assertTrue(100 <= box[0] < box[2] <= 100+width)
                self.assertTrue(100 <= box[1] < box[3] <= 100+height)
                self.assertFalse(any(overlaps(box, other) for other in boxes))
                boxes.append(box)

    def test_dual_mic_repack_follows_signal_pads_instead_of_old_connector_positions(self):
        # A 22-pad module was parked to the right of a 30 mm board. The two
        # interchangeable headers originally ended up opposite their mic inputs.
        module = self.part("U1", 144.25, 115, 18.5, 26.5)
        module.pads = [
            NS(x=module.x+dx, y=module.y+dy, width=1, height=1, net=net, castellated=False)
            for dx, dy, net in [(-7.5, 6, "MIC1_P"), (3, 8.5, "MIC2_P")] +
            [(0, 0, "GND")]*20
        ]
        left = self.part("J2", 126.42, 122, 3.54, 6.09, net="MIC1_P")
        right = self.part("J3", 103.58, 115, 3.54, 6.09, net="MIC2_P")
        bias = self.part("R7", 128, 102, 1.86, .94, net="MIC1_P")
        board = NS(outline=(100, 100, 130, 130), footprints=[left, right, bias, module])
        positions = repack(board, set())
        self.assertEqual(positions["U1"], (115, 115))
        self.assertLess(positions["J2"][0], 106)
        self.assertGreater(positions["J3"][0], 124)
        self.assertLess(positions["R7"][0], 106)

    def test_impossible_and_fixed_placement(self):
        module = self.part("U1", 40, 10, 25, 25, 16)
        board = NS(outline=(0, 0, 20, 20), footprints=[module])
        self.assertEqual(repack(board, set()), {})
        board.outline = (0, 0, 30, 30)
        self.assertEqual(repack(board, {"U1"}), {})
        with self.assertRaisesRegex(PlacementError, "30×30.*U1"):
            check_outline(board)

    def test_castellation_on_edge_but_not_off_board(self):
        module = self.part("U1", 30, 12, 4, 4)
        module.pads[0].castellated = True
        board = NS(outline=(0, 0, 30, 30), footprints=[module])
        self.assertEqual(outside(board), [])
        module.pads[0].x = 36.75
        self.assertEqual(outside(board), ["U1"])

    def test_drill_limit_comes_from_project(self):
        pad = NS(number="19", drill=.2)
        board = NS(footprints=[NS(reference="U1", lib_id="test", pads=[pad])])
        with tempfile.TemporaryDirectory() as td:
            project = Path(td) / "board.kicad_pro"
            project.write_text('{"board":{"design_settings":{"rules":{"min_through_hole_diameter":0.3}}}}')
            with self.assertRaisesRegex(PlacementError, "U1.*19.*0.2.*0.3"):
                check_drills(board, project)
            pad.drill = .3
            check_drills(board, project)

    def test_targeted_net_moves_part_closer(self):
        host = self.part("U1", 10, 10, 8, 8, 10, "PWM")
        resistor = self.part("R1", 38, 10, 2, 1, net="PWM")
        board = NS(outline=(0, 0, 40, 20), footprints=[host, resistor])
        self.assertLess(repack(board, {"U1"}, ["PWM"])["R1"][0], 20)

    def test_c3_thermal_only(self):
        pad = '(pad "19" thru_hole circle (size 0.6 0.6) (drill 0.2) (property pad_prop_heatsink))'
        with tempfile.TemporaryDirectory() as td:
            pcb = Path(td) / "c3.kicad_pcb"
            pcb.write_text('(kicad_pcb (footprint "RF_Module:ESP32-C3-WROOM-02" ' +
                           pad*12 + pad.replace('"19"', '"18"') + '))', encoding="utf-8")
            self.assertEqual(adapt_thermal_drills(pcb), 12)
            self.assertEqual(pcb.read_text().count("(drill 0.2)"), 1)
            self.assertEqual(adapt_thermal_drills(pcb), 0)

    def test_display_only_small_gaps(self):
        points = [(0,0),(0,5),(1,5),(1,6),(4,6),(4,5),(5,5),(5,0)]
        lines = "".join(f'(fp_line (start {a} {b}) (end {x} {y}) (layer "F.CrtYd"))'
                        for (a,b),(x,y) in zip(points, points[1:]+points[:1]))
        with tempfile.TemporaryDirectory() as td:
            pcb = Path(td) / "display.kicad_pcb"
            for gap, expected in [(.04, 1), (.5, 0)]:
                pcb.write_text('(kicad_pcb (footprint "Display:EA_T123X-I2C" ' +
                               lines.replace("end 0 0", f"end {gap} 0") + '))', encoding="utf-8")
                self.assertEqual(repair_display_courtyards(pcb), expected)
                self.assertEqual(repair_display_courtyards(pcb), 0)


class DeviceRules(unittest.TestCase):
    def test_vdd_uses_reachable_input_not_arbitrary_net_label(self):
        jack = NS(symbol="Connector_Generic:Conn_01x02", ref="J1", pins={"1":"+5V", "2":"GND"})
        fuse = NS(symbol="Device:Fuse", ref="F1", pins={"1":"+5V", "2":"MID"})
        diode = NS(symbol="Device:D_Schottky", ref="D1", pins={"2":"MID", "1":"FUSED"})
        ldo = NS(symbol="Regulator_Linear:AP2112K-3.3", ref="U1",
                 pins={"1":"FUSED", "2":"GND", "3":"FUSED", "5":"+3V3"})
        parts = [jack, fuse, diode, ldo]
        spec = NS(parts=parts, power_nets=["+5V", "GND"],
                  all_nets=lambda: {n:["x","y"] for p in parts for n in p.pins.values()})
        def errors():
            return [i["target"] for i in pin_issues(spec) if i["code"] == "PIN_ROLE"]
        self.assertEqual(errors(), [])
        diode.pins = {"1":"MID", "2":"FUSED"}
        self.assertEqual(errors(), ["U1.1"])
        diode.pins = {"2":"MID", "1":"FUSED"}
        parts.remove(fuse)
        self.assertEqual(errors(), ["U1.1"])

    def test_document_identity_and_pages(self):
        self.assertIsNone(extract("ICS-43434", ["ICS-434340 supply voltage"]))
        self.assertIsNone(extract("ICS-43434", ["Other sensor", "VDD", "index", "ICS-43434 pin name"]))
        doc = extract("ICS-43434", ["ICS-43434", "supply voltage 3.3 V", "Pin function table"])
        self.assertTrue(any("p.2 supply" in line for line in doc))
        self.assertTrue(any("p.3 pins" in line for line in doc))

    def test_resistance_units(self):
        self.assertEqual(resistance("1M"), 1e6)
        self.assertEqual(resistance("1m"), 1e-3)
        self.assertIsNone(resistance("100bad"))

    def test_netlist_roles_can_replace_missing_pad_functions(self):
        from layout_rules import supply_targets
        fp = NS(reference="U77", pads=[NS(number="7", net="RAIL"), NS(number="12", net="GND")])
        board = NS(footprints=[fp])
        spec = NS(parts=[NS(symbol="Test:Audio", ref="U77", pins={})], board=NS(ground_plane="GND"))
        targets = supply_targets(board, spec, {("U77","7"):"VIN", ("U77","12"):"GND"})
        self.assertEqual([pad.number for _, _, pad, _ in targets], ["7"])


    def defects(self, symbol, pins):
        p = NS(ref="U1", symbol=symbol, pins={str(k): v for k, v in pins.items()})
        spec = NS(parts=[p], all_nets=lambda: {n: ["U1", "J1"] for n in pins.values()})
        return {(i["code"], i["target"]) for i in pin_issues(spec)}

    def test_tsr_2433_positive_output_pinout(self):
        device = "Converter_DCDC:TSR_1-2433"
        self.assertFalse(self.defects(device, {1: "+5V", 2: "GND", 3: "+3V3"}))
        self.assertIn(("PIN_ROLE", "U1.2"), self.defects(device, {1: "+5V", 2: "+3V3", 3: "GND"}))
        self.assertIn(("PIN_ROLE", "U1.3"), self.defects(device, {1: "+3V3", 2: "GND", 3: "+5V"}))
        self.assertIn(("VOLTAGE_RANGE", "U1.1"), self.defects(device, {1: "+3V3", 2: "GND", 3: "+3V3"}))
        for net in ("+4V5", "+4.74V", "+48V"):
            self.assertIn(("VOLTAGE_RANGE", "U1.1"), self.defects(device, {1: net, 2: "GND", 3: "+3V3"}))

    def test_cell_return_is_separate(self):
        device = "Battery_Management:DW01A"
        self.assertFalse(self.defects(device, {5: "BAT_P", 6: "BAT_N"}))
        self.assertIn(("PIN_ROLE", "U1.5"), self.defects(device, {6: "BAT_P", 5: "BAT_N"}))
        self.assertIn(("BATTERY_DOMAIN", "U1"), self.defects(device, {5: "BAT_P", 6: "GND"}))

    def test_mic_missing_or_displaced_supply_and_clock(self):
        device = "Sensor_Audio:ICS-43434"
        pins = {1:"I2S_WS", 2:"GND", 3:"GND", 4:"I2S_BCLK", 5:"+3V3", 6:"I2S_MIC_SD"}
        self.assertFalse(self.defects(device, pins))
        pins[5] = "I2S_BCLK"
        del pins[4]
        self.assertEqual(self.defects(device, pins), {("PIN_ROLE", "U1.4"), ("PIN_ROLE", "U1.5")})

    def test_stack_and_nc(self):
        device = "Audio:MAX98357A"
        pins = {1:"I2S_AMP_DIN", 3:"GND", 7:"VCC", 8:"VCC", 9:"SPK_P", 10:"SPK_N",
                11:"GND", 14:"I2S_WS", 15:"GND", 16:"I2S_BCLK", 17:"GND"}
        self.assertFalse(self.defects(device, pins))
        pins.update({8:"+3V3", 5:"GND"})
        self.assertEqual(self.defects(device, pins), {("SPLIT_SUPPLY", "U1"), ("PIN_ROLE", "U1.5")})

    def test_round_courtyard(self):
        a = NS(courtyard=(0,0,1.25,0), x=0, y=0, pads=[])
        b = NS(courtyard=(0,2.1,0,3.35), x=0, y=2.1, pads=[])
        self.assertTrue(overlaps(bounds(a), bounds(b), 0))

    def test_connector_and_track_evidence(self):
        fp = NS(reference="J1", edge=((0,1), (10,10)), lib_id="Connector_USB:USB_C")
        board = NS(outline=(0,0,40,20), footprints=[fp], tracks=[
            NS(net="VCC", width=.2, x1=0, y1=0, x2=3, y2=4),
            NS(net="VCC", width=.8, x1=3, y1=4, x2=6, y2=4)])
        spec = NS(board=NS(ground_plane="GND", outline=None, mounting_holes=None), parts=[],
                  net_classes={"Power": {"nets":["VCC"], "track_width":.8}})
        self.assertEqual(layout_audit(spec, board)["issues"][0]["code"], "CONNECTOR_EDGE")
        fp.edge = ((0,1), (10,20))
        self.assertFalse(layout_audit(spec, board)["issues"])
        self.assertEqual(review_traces(spec, board)[0]["narrowMm"], 5)

    def test_score_cannot_grant_release(self):
        q = dict(issues=[dict(code="MISSING_PLANE")], notes=[], powerTraces=[], parity=[])
        score(q, NS(parts=[]), dict(erc_errors=0, erc_warnings=0, drc_errors=0, unconnected_pads=0),
              dict(violations=[]), dict(groups=1, longWires=0, overlaps=0), False)
        self.assertEqual(sum(d["max"] for d in q["dimensions"]), 100)
        self.assertEqual(q["score"], 90)
        self.assertEqual(q["status"], "blocked")

    def test_only_exact_thermal_pads_are_adapted(self):
        pad = '(pad "41" thru_hole circle (size 0.6 0.6) (drill 0.2) (property pad_prop_heatsink))'
        with tempfile.TemporaryDirectory() as td:
            pcb = Path(td) / "test.kicad_pcb"
            pcb.write_text('(kicad_pcb (footprint "RF_Module:ESP32-S3-WROOM-1" ' + pad +
                           pad.replace('"41"', '"1"') + pad.replace("0.6", "0.5") +
                           ') (footprint "Other:IC" ' + pad + ') (via (drill 0.2)))', encoding="utf-8")
            self.assertEqual(adapt_thermal_drills(pcb), 1)
            self.assertEqual(pcb.read_text(encoding="utf-8").count("(drill 0.2)"), 4)
            self.assertEqual(adapt_thermal_drills(pcb), 0)

    def test_soic_thermal_drills_keep_annular_ring_and_skip_other_holes(self):
        fp = "Package_SO:SOIC-8-1EP_3.9x4.9mm_P1.27mm_EP2.41x3.3mm_ThermalVias"
        pad = '(pad "9" thru_hole circle (size 0.5 0.5) (drill 0.2) (property pad_prop_heatsink))'
        with tempfile.TemporaryDirectory() as td:
            pcb = Path(td) / "test.kicad_pcb"
            pcb.write_text(f'(kicad_pcb (footprint "{fp}" ' + pad * 6 +
                           pad.replace('"9"', '"8"') + pad.replace("pad_prop_heatsink", "other") +
                           pad.replace("0.5", "0.4") + ') (footprint "Other:IC" ' + pad + '))', encoding="utf-8")
            self.assertEqual(adapt_thermal_drills(pcb), 6)
            result = pcb.read_text(encoding="utf-8")
            self.assertEqual(result.count("(drill 0.3)"), 6)
            self.assertEqual(result.count("(size 0.6 0.6)"), 6)
            self.assertEqual(result.count("(drill 0.2)"), 4)
            self.assertEqual(adapt_thermal_drills(pcb), 0)

    def test_cell_negative_alias_accepts_batt_names(self):
        for name in ("BATT-", "BATT_N", "BAT_NEG", "B_NEG", "BAT-"):
            self.assertTrue(matches("CELL-", name), name)
        for name in ("GND", "BAT+", "VBAT"):
            self.assertFalse(matches("CELL-", name), name)

    def test_preserve_custom_group(self):
        self.assertIsNone(caption("My Group (U1)", {"U1": NS(group="My Group")}))
        self.assertEqual(caption("Power input", {}), "供电入口")

    def test_custom_rails_on_multiple_child_sheets(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "a.kicad_pro").write_text("{}")
            (root / "a.kicad_sch").write_text("(kicad_sch (lib_symbols))")
            (root / "power.kicad_sym").write_text('(kicad_symbol_lib (symbol "GND"))')
            for name in ("BAT_N", "DW_VCC", "GND"):
                (root / f"{name}.kicad_sch").write_text(
                    f'(kicad_sch (lib_symbols (symbol "power:{name}")) '
                    f'(symbol (lib_id "power:{name}")) (text "power:{name}"))')
            for _ in range(2):
                self.assertEqual(write_custom_power_library(root, root), ["BAT_N", "DW_VCC"])
                write_project_lib_tables(root, root)
            self.assertIn('${KIPRJMOD}/libs/pwr_ext.kicad_sym', (root / "sym-lib-table").read_text())
            self.assertEqual((root / "libs/pwr_ext.kicad_sym").read_text().count('(symbol "'), 2)
            self.assertIn('(lib_id "power:GND")', (root / "GND.kicad_sch").read_text())
            for name in ("BAT_N", "DW_VCC"):
                content = (root / f"{name}.kicad_sch").read_text()
                self.assertIn(f'(lib_id "pwr_ext:{name}")', content)
                self.assertIn(f'(text "power:{name}")', content)


if __name__ == "__main__":
    unittest.main()
