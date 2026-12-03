// Dev probe: selection-scoped PCB edit + DRC verification.
// Requires scripts/prepare-selection.py to have selected tracks first.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const base = path.join(os.tmpdir(), "kicad-iso");
process.env.KICAD_API_SOCKET = `ipc://${path.join(base, "temp", "kicad", "api.sock")}`;

const projectRoot = path.join(base, "proj");
const pcbFile = path.join(projectRoot, "spike.kicad_pcb");
const kicad = discoverKiCad();

const config = {
  python: kicad.python,
  cli: kicad.cli,
  projectRoots: [projectRoot],
  requestTimeoutMs: 30000,
};
const logger = { info: () => {}, warn: () => {}, debug: () => {} };
const { handler } = createHandler(config, { logger });

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "spike");
if (!target) throw new Error("spike project not found");

const selection = await handler("pcb.selection", {});
console.log(`selection count=${selection.count}`);
console.log(selection.items.slice(0, 3).map((item) => `${item.type} ${item.net} ${item.widthMm}mm`).join("\n"));

const ops = [{ op: "set_track_width", scope: "selected", widthMm: 0.3 }];
const plan = await handler("pcb.plan_ops", { pathHash: target.pathHash, ops });
console.log(`plan count=${plan.count}`);

const applied = await handler("pcb.apply_ops", {
  pathHash: target.pathHash,
  ops,
  confirmed: true,
  verify: true,
});
console.log(
  `apply backup=${applied.backupId} verification=${JSON.stringify(applied.verification)}`,
);

await new Promise((resolve) => setTimeout(resolve, 500));
const text = await fs.readFile(pcbFile, "utf8");
console.log(`width 0.3 count=${(text.match(/\(width 0\.3\)/g) || []).length}`);

await handler("pcb.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
console.log("restored");

const final = await fs.readFile(pcbFile, "utf8");
console.log(`after restore width 0.3 count=${(final.match(/\(width 0\.3\)/g) || []).length}`);
console.log("SELECTION PROBE PASS");
