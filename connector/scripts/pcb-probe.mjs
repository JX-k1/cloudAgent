// Dev probe for PCB ops against an isolated KiCad instance.
// Requires a second KiCad started with an isolated TEMP (see README).
//
// node scripts/pcb-probe.mjs

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const socket = path.join(os.tmpdir(), "kicad-iso", "temp", "kicad", "api.sock");
process.env.KICAD_API_SOCKET = `ipc://${socket}`;
console.log(`using socket ${process.env.KICAD_API_SOCKET}`);

const projectRoot = path.join(os.tmpdir(), "kicad-iso", "proj");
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

const before = await fs.readFile(pcbFile, "utf8");
const count = (text, value) => (text.match(new RegExp(`\\(width ${value}\\)`, "g")) || []).length;
console.log(`before: width0.8=${count(before, "0.8")} width0.5=${count(before, "0.5")}`);

const ops = [{ op: "set_track_width", scope: "net", net: "Net-(P3-P1)", widthMm: 0.5 }];
const plan = await handler("pcb.plan_ops", { pathHash: target.pathHash, ops });
console.log(`plan count=${plan.count} sample=${JSON.stringify(plan.diff[0])}`);

const applied = await handler("pcb.apply_ops", {
  pathHash: target.pathHash,
  ops,
  confirmed: true,
});
console.log(`apply backup=${applied.backupId} saved=${applied.saved}`);

await new Promise((resolve) => setTimeout(resolve, 800));
const after = await fs.readFile(pcbFile, "utf8");
console.log(`after: width0.8=${count(after, "0.8")} width0.5=${count(after, "0.5")}`);

const restored = await handler("pcb.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
console.log(`restore files=${restored.restored.length} reverted=${restored.reverted}`);

await new Promise((resolve) => setTimeout(resolve, 500));
const final = await fs.readFile(pcbFile, "utf8");
console.log(`final: width0.8=${count(final, "0.8")} width0.5=${count(final, "0.5")}`);
console.log("PCB PROBE PASS");
