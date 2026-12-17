"""Standalone negative fixtures. Run with the generator venv, no archived projects needed."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace as NS

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "deploy/kicad-generator"))
from datasheet import extract
from topology import resistance
from quality import pin_issues
from generate import adapt_wroom_drills, write_custom_power_library, write_project_lib_tables
from placement import bounds, overlaps
from layout_rules import layout_audit
from quality_score import score, review_traces
from schematic_review import caption


class DeviceRules(unittest.TestCase):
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
            self.assertEqual(adapt_wroom_drills(pcb), 1)
            self.assertEqual(pcb.read_text(encoding="utf-8").count("(drill 0.2)"), 4)
            self.assertEqual(adapt_wroom_drills(pcb), 0)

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
