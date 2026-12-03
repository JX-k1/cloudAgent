// Dev probe for P2 reversible edits: copy demo -> plan -> apply -> verify -> restore.
// Usage: node scripts/ops-probe.mjs

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const kicad = discoverKiCad();
const work = await fs.mkdtemp(path.join(os.tmpdir(), "jxagent-ops-"));
const projectDir = path.join(work, "ecc83-pp");
await fs.cp("F:\\KiCad\\share\\kicad\\demos\\ecc83", projectDir, { recursive: true });

const config = {
  python: kicad.python,
  cli: kicad.cli,
  projectRoots: [work],
  requestTimeoutMs: 30000,
};

const logger = { info: () => {}, warn: () => {}, debug: () => {} };
const { handler } = createHandler(config, { logger });

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "ecc83-pp");
if (!target) throw new Error("copy not found");

const schematic = path.join(projectDir, "ecc83-pp.kicad_sch");
const before = await fs.readFile(schematic, "utf8");
console.log(`before contains 1.5K: ${before.includes('"1.5K"')}`);

const plan = await handler("project.plan_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "set_value", refs: ["R1", "R2"], value: "2.2K" }],
});
console.log(`plan diff=${JSON.stringify(plan.diff)} revision=${plan.revision.slice(0, 8)}`);

const applied = await handler("project.apply_ops", {
  pathHash: target.pathHash,
  revision: plan.revision,
  confirmed: true,
  ops: [{ op: "set_value", refs: ["R1", "R2"], value: "2.2K" }],
});
console.log(`apply backup=${applied.backupId} verification=${JSON.stringify(applied.verification)}`);

const after = await fs.readFile(schematic, "utf8");
console.log(`after contains 2.2K: ${after.includes('"2.2K"')}, old 1.5K: ${after.includes('"1.5K"')}`);

const projection = await handler("project.open", { pathHash: target.pathHash });
const values = projection.projection.components
  .filter((component) => ["R1", "R2"].includes(component.ref))
  .map((component) => `${component.ref}=${component.value}`);
console.log(`projection values: ${values.join(", ")}`);

const backups = await handler("project.backups", { pathHash: target.pathHash });
console.log(`backups=${backups.backups.length}`);

const restored = await handler("project.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
console.log(`restored=${restored.restored.join(",")}`);

const final = await fs.readFile(schematic, "utf8");
console.log(`restored 1.5K: ${final.includes('"1.5K"')}, 2.2K left: ${final.includes('"2.2K"')}`);

await fs.rm(work, { recursive: true, force: true });
console.log("OPS PROBE PASS");
