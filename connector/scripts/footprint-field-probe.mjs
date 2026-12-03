// Dev probe: batch field change by footprint.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const work = await fs.mkdtemp(path.join(os.tmpdir(), "jxagent-fp-"));
const projectDir = path.join(work, "ecc83-pp");
await fs.cp("F:\\KiCad\\share\\kicad\\demos\\ecc83", projectDir, { recursive: true });

const kicad = discoverKiCad();
const { handler } = createHandler(
  {
    python: kicad.python,
    cli: kicad.cli,
    projectRoots: [work],
    requestTimeoutMs: 30000,
  },
  { logger: { info: () => {}, warn: () => {}, debug: () => {} } },
);

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "ecc83-pp");
if (!target) throw new Error("project not found");

const footprint = "Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P7.62mm_Horizontal";
const plan = await handler("project.plan_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "set_field", footprint, field: "Datasheet", value: "https://example.com/r.pdf" }],
});
console.log(`plan diff=${plan.diff.length} refs=${plan.diff.map((d) => d.ref).join(",")}`);
if (plan.diff.length !== 4) throw new Error(`expected 4 resistors, got ${plan.diff.length}`);

const applied = await handler("project.apply_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "set_field", footprint, field: "Datasheet", value: "https://example.com/r.pdf" }],
  confirmed: true,
});
console.log(`apply backup=${applied.backupId}`);

const schematic = await fs.readFile(path.join(projectDir, "ecc83-pp.kicad_sch"), "utf8");
const hits = (schematic.match(/https:\/\/example\.com\/r\.pdf/g) || []).length;
console.log(`url occurrences=${hits}`);
if (hits !== 4) throw new Error(`expected 4 replacements, got ${hits}`);

await handler("project.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
await fs.rm(work, { recursive: true, force: true });
console.log("FOOTPRINT FIELD PROBE PASS");
