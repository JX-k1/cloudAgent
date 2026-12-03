// Dev probe: DRC baseline diff for PCB edits (added / removed violations).

import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const base = path.join(os.tmpdir(), "kicad-iso");
process.env.KICAD_API_SOCKET = `ipc://${path.join(base, "temp", "kicad", "api.sock")}`;

const kicad = discoverKiCad();
const config = {
  python: kicad.python,
  cli: kicad.cli,
  projectRoots: [path.join(base, "proj")],
  requestTimeoutMs: 30000,
};
const logger = { info: () => {}, warn: () => {}, debug: () => {} };
const { handler } = createHandler(config, { logger });

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "spike");
if (!target) throw new Error("spike not found");

async function runCase(widthMm) {
  const ops = [{ op: "set_track_width", scope: "net", net: "Net-(P3-P1)", widthMm }];
  const applied = await handler("pcb.apply_ops", {
    pathHash: target.pathHash,
    ops,
    confirmed: true,
    verify: true,
  });
  const drc = applied.verification?.drc;
  console.log(
    `width=${widthMm} added=${drc?.addedCount} removed=${drc?.removedCount} before=${JSON.stringify(drc?.before)} after=${JSON.stringify(drc?.after)}`,
  );
  if (drc?.added?.length) {
    console.log(`  sample added: ${drc.added.slice(0, 2).map((v) => v.description).join(" | ")}`);
  }
  await handler("pcb.restore", {
    pathHash: target.pathHash,
    backupId: applied.backupId,
    confirmed: true,
  });
  return drc;
}

const normal = await runCase(0.5);
const thin = await runCase(0.05);

if (!normal || thin === undefined) throw new Error("missing drc result");
if (thin.addedCount <= 0) {
  throw new Error(`expected new DRC violations for 0.05mm, got ${thin.addedCount}`);
}
console.log("DRC DIFF PROBE PASS");
