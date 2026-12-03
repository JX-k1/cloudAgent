import assert from "node:assert/strict";
import { test } from "node:test";
import { head, parseSexpr } from "../src/kicad/sexpr.mjs";
import {
  applyChanges,
  describeSchematicGeometry,
  planSchematicOps,
} from "../src/kicad/schematic-ops.mjs";

const SAMPLE = `(kicad_sch
  (version 20250114)
  (symbol
    (lib_id "Device:R")
    (at 100 100 0)
    (uuid "r-symbol-uuid")
    (property "Reference" "R1" (at 100 100 0))
    (property "Value" "10k" (at 100 100 0))
    (property "Footprint" "Resistor_SMD:R_0402" (at 100 100 0))
  )
  (symbol
    (lib_id "Device:C")
    (at 120 100 0)
    (uuid "c-symbol-uuid")
    (property "Reference" "C1" (at 120 100 0))
    (property "Value" "100n" (at 120 100 0))
  )
  (wire
    (pts (xy 100 100) (xy 110 100))
    (stroke (width 0) (type default))
    (uuid "wire-1")
  )
)`;

function schematic(text = SAMPLE) {
  return { name: "test.kicad_sch", file: "test.kicad_sch", text, root: parseSexpr(text) };
}

test("parses nested lists and quoted strings", () => {
  const root = parseSexpr(SAMPLE);
  assert.equal(head(root), "kicad_sch");
  assert.equal(root.items.length, 5);
});

test("plans a value change and reports before/after", () => {
  const plan = planSchematicOps([schematic()], [
    { op: "set_value", refs: ["R1"], value: "22k" },
  ]);
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.diff.length, 1);
  assert.deepEqual(
    { ref: plan.diff[0].ref, before: plan.diff[0].before, after: plan.diff[0].after },
    { ref: "R1", before: "10k", after: "22k" },
  );
});

test("applies only the targeted literal", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [{ op: "set_value", refs: ["R1"], value: "22k" }]);
  const output = applyChanges(schematics, plan.changes);
  const text = output.get("test.kicad_sch");
  assert.match(text, /"Value" "22k"/);
  assert.match(text, /"Value" "100n"/);
  assert.doesNotMatch(text, /"Value" "10k"/);
});

test("supports arbitrary fields but rejects Reference", () => {
  const plan = planSchematicOps([schematic()], [
    { op: "set_field", field: "Footprint", refs: ["R1"], value: "Resistor_SMD:R_0603" },
  ]);
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.diff[0].field, "Footprint");

  const rejected = planSchematicOps([schematic()], [
    { op: "set_field", field: "Reference", refs: ["R1"], value: "R9" },
  ]);
  assert.ok(rejected.errors.length > 0);
});

test("unknown references and unchanged values are handled", () => {
  const missing = planSchematicOps([schematic()], [
    { op: "set_value", refs: ["R404"], value: "1k" },
  ]);
  assert.equal(missing.diff.length, 0);
  assert.equal(missing.errors[0].ref, "R404");

  const same = planSchematicOps([schematic()], [
    { op: "set_value", refs: ["R1"], value: "10k" },
  ]);
  assert.equal(same.diff.length, 0);
  assert.equal(same.warnings.length, 1);
});

test("plans and applies symbol deletion", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [
    { op: "delete_symbol", refs: ["C1"] },
  ]);
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.diff[0].action, "delete");
  const text = applyChanges(schematics, plan.changes).get("test.kicad_sch");
  assert.doesNotMatch(text, /Device:C/);
  assert.match(text, /Device:R/);
  assert.doesNotThrow(() => parseSexpr(text));
  assert.ok(plan.warnings.some((warning) => warning.ref === "C1"));
});

test("escapes quotes in replacement values", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [
    { op: "set_field", field: "Description", refs: ["R1"], value: '5" display' },
  ]);
  // R1 has no Description field in the sample, so the op is rejected.
  assert.ok(plan.errors.length > 0);

  const withDescription = SAMPLE.replace(
    '(property "Footprint" "Resistor_SMD:R_0402" (at 100 100 0))',
    '(property "Footprint" "Resistor_SMD:R_0402" (at 100 100 0))\n    (property "Description" "old" (at 100 100 0))',
  );
  const plan2 = planSchematicOps([schematic(withDescription)], [
    { op: "set_field", field: "Description", refs: ["R1"], value: '5" display' },
  ]);
  const text = applyChanges([schematic(withDescription)], plan2.changes).get("test.kicad_sch");
  assert.match(text, /"Description" "5\\" display"/);
});

test("moves a symbol and shifts its field positions", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [
    { op: "move_symbol", ref: "R1", xMm: 130, yMm: 120 },
  ]);
  assert.equal(plan.errors.length, 0);
  const text = applyChanges(schematics, plan.changes).get("test.kicad_sch");
  const root = parseSexpr(text);
  const symbol = root.items.find(
    (node) =>
      node.type === "list" &&
      head(node) === "symbol" &&
      node.items.some(
        (item) =>
          item.type === "list" &&
          head(item) === "property" &&
          item.items[1]?.value === "Reference" &&
          item.items[2]?.value === "R1",
      ),
  );
  const at = symbol.items.find((item) => item.type === "list" && head(item) === "at");
  assert.equal(Number(at.items[1].value), 130);
  assert.equal(Number(at.items[2].value), 120);
});

test("adds, moves and deletes wires", () => {
  const schematics = [schematic()];
  const added = planSchematicOps(schematics, [
    { op: "add_wire", x1Mm: 130, y1Mm: 120, x2Mm: 140, y2Mm: 120 },
  ]);
  const afterAdd = applyChanges(schematics, added.changes).get("test.kicad_sch");
  assert.doesNotThrow(() => parseSexpr(afterAdd));
  assert.equal((afterAdd.match(/\(wire/g) || []).length, 2);

  const moved = planSchematicOps([schematic(afterAdd)], [
    { op: "move_wire", uuid: "wire-1", x1Mm: 100, y1Mm: 105, x2Mm: 110, y2Mm: 105 },
  ]);
  const afterMove = applyChanges([schematic(afterAdd)], moved.changes).get(
    "test.kicad_sch",
  );
  assert.match(afterMove, /\(xy 100 105\)/);

  const deleted = planSchematicOps([schematic(afterMove)], [
    { op: "delete_wire", uuid: "wire-1" },
  ]);
  const afterDelete = applyChanges([schematic(afterMove)], deleted.changes).get(
    "test.kicad_sch",
  );
  assert.doesNotMatch(afterDelete, /"wire-1"/);
  assert.doesNotThrow(() => parseSexpr(afterDelete));
});

test("adds a symbol by cloning an existing lib_id", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [
    {
      op: "add_symbol",
      libId: "Device:R",
      ref: "R2",
      value: "4.7k",
      xMm: 140,
      yMm: 100,
    },
  ]);
  assert.equal(plan.errors.length, 0);
  const text = applyChanges(schematics, plan.changes).get("test.kicad_sch");
  const root = parseSexpr(text);
  assert.doesNotThrow(() => parseSexpr(text));
  assert.equal((text.match(/\(symbol/g) || []).length, 3);
  assert.match(text, /"Reference" "R2"/);
  assert.match(text, /"Value" "4.7k"/);
});

test("describes schematic geometry", () => {
  const geometry = describeSchematicGeometry([schematic()]);
  assert.equal(geometry.symbols.length, 2);
  assert.equal(geometry.wires.length, 1);
  const resistor = geometry.symbols.find((symbol) => symbol.ref === "R1");
  assert.equal(resistor.x, 100);
  assert.equal(geometry.wires[0].uuid, "wire-1");
});

test("applies multiple structural ops as one batch", () => {
  const schematics = [schematic()];
  const plan = planSchematicOps(schematics, [
    { op: "move_symbol", ref: "R1", xMm: 150, yMm: 150 },
    { op: "add_wire", x1Mm: 150, y1Mm: 150, x2Mm: 160, y2Mm: 150 },
    { op: "delete_symbol", refs: ["C1"] },
  ]);
  assert.equal(plan.errors.length, 0);
  const text = applyChanges(schematics, plan.changes).get("test.kicad_sch");
  assert.doesNotThrow(() => parseSexpr(text));
  assert.doesNotMatch(text, /Device:C/);
  assert.match(text, /\(xy 150 150\)/);
});
