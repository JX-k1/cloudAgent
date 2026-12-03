// Dev probe: netclass-scoped width change on a board with POWER netclass.

import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const base = path.join(os.tmpdir(), "kicad-iso");
process.env.KICAD_API_SOCKET = `ipc://${path.join(base, "temp", "kicad", "api.sock")}`;

const kicad = discoverKiCad();
const { handler } = createHandler(
  {
    python: kicad.python,
    cli: kicad.cli,
    projectRoots: [path.join(base, "proj")],
    requestTimeoutMs: 30000,
  },
  { logger: { info: () => {}, warn: () => {}, debug: () => {} } },
);

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "pic");
if (!target) throw new Error("pic project not found");

const classes = await handler("pcb.netclasses", { pathHash: target.pathHash });
console.log(`netclasses=${JSON.stringify(classes.netclasses)}`);

const plan = await handler("pcb.plan_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "set_track_width", scope: "netclass", netclass: "POWER", widthMm: 1.0 }],
});
console.log(`plan diff=${plan.diff.length} resolved=${plan.resolvedOps[0].ids.length}`);
if (!plan.diff.length) throw new Error("POWER netclass has no tracks");

const applied = await handler("pcb.apply_ops", {
  pathHash: target.pathHash,
  ops: plan.resolvedOps,
  confirmed: true,
  verify: true,
});
console.log(
  `apply backup=${applied.backupId} drcAdded=${applied.verification?.drc?.addedCount} drcRemoved=${applied.verification?.drc?.removedCount}`,
);

await handler("pcb.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
console.log("NETCLASS PROBE PASS");
