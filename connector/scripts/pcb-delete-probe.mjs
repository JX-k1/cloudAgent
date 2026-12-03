// Dev probe: delete selected items with frozen ids + DRC diff.

import { execFileSync } from "node:child_process";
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

function py(code) {
  return execFileSync(kicad.python, ["-c", code], {
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  })
    .toString()
    .trim();
}

const list = await handler("project.list", {});
const target = list.projects.find((item) => item.name === "spike");
if (!target) throw new Error("spike not found");

const before = await handler("pcb.state", {});
console.log(`tracks before=${before.counts.tracks}`);

const ids = py(`
from kipy import KiCad
k = KiCad(timeout_ms=10000)
b = k.get_board()
ts = [t for t in b.get_tracks() if (t.net.name or '') == 'Net-(P3-P1)'][:2]
b.clear_selection(); b.add_to_selection(ts)
print(','.join(t.id.value for t in ts))
k.close()
`).split(",");
console.log(`selected for delete=${ids.length}`);

const plan = await handler("pcb.plan_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "delete_items", scope: "selected" }],
});
console.log(`plan diff=${plan.diff.length} resolved=${JSON.stringify(plan.resolvedOps[0].ids.length)}`);

py(`
from kipy import KiCad
k = KiCad(timeout_ms=10000)
b = k.get_board()
ts = [t for t in b.get_tracks() if t.id.value not in ${JSON.stringify(ids)}][:2]
b.clear_selection(); b.add_to_selection(ts)
k.close()
`);

const applied = await handler("pcb.apply_ops", {
  pathHash: target.pathHash,
  ops: plan.resolvedOps,
  confirmed: true,
  verify: true,
});
const drc = applied.verification?.drc;
console.log(
  `apply backup=${applied.backupId} diff=${applied.diff.length} drc added=${drc?.addedCount} removed=${drc?.removedCount} after=${JSON.stringify(drc?.after)}`,
);

const after = await handler("pcb.state", {});
console.log(`tracks after=${after.counts.tracks}`);

await handler("pcb.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
const restored = await handler("pcb.state", {});
console.log(`tracks restored=${restored.counts.tracks}`);
if (after.counts.tracks !== before.counts.tracks - 2) {
  throw new Error("unexpected track count after delete");
}
if (restored.counts.tracks !== before.counts.tracks) {
  throw new Error("restore did not bring tracks back");
}
console.log("DELETE PROBE PASS");
