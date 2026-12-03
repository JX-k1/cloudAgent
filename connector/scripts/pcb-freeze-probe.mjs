// Dev probe: a selection-scoped plan must apply to the frozen ids,
// even if the user changes the selection afterwards.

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

const idsA = py(`
from kipy import KiCad
k = KiCad(timeout_ms=10000)
b = k.get_board()
ts = [t for t in b.get_tracks() if (t.net.name or '') == 'Net-(P3-P1)'][:3]
b.clear_selection()
b.add_to_selection(ts)
print(','.join(t.id.value for t in ts))
k.close()
`).split(",");
console.log(`selected A: ${idsA.length} tracks`);

const plan = await handler("pcb.plan_ops", {
  pathHash: target.pathHash,
  ops: [{ op: "set_track_width", scope: "selected", widthMm: 0.3 }],
});
console.log(`plan diff=${plan.diff.length} resolved=${JSON.stringify(plan.resolvedOps[0].ids.length)}`);
if (!plan.resolvedOps?.[0]?.ids?.length) throw new Error("resolvedOps missing");

const idsB = py(`
from kipy import KiCad
k = KiCad(timeout_ms=10000)
b = k.get_board()
ts = [t for t in b.get_tracks() if t.id.value not in ${JSON.stringify(idsA)}][:2]
b.clear_selection()
b.add_to_selection(ts)
print(','.join(t.id.value for t in ts))
k.close()
`).split(",");
console.log(`selection changed to B: ${idsB.length} tracks`);

const applied = await handler("pcb.apply_ops", {
  pathHash: target.pathHash,
  ops: plan.resolvedOps,
  confirmed: true,
  verify: false,
});
console.log(`apply backup=${applied.backupId} diff=${applied.diff.length}`);

const widths = py(`
from kipy import KiCad
k = KiCad(timeout_ms=10000)
b = k.get_board()
a = ${JSON.stringify(idsA)}
bb = ${JSON.stringify(idsB)}
for t in b.get_tracks():
    if t.id.value in a:
        print('A', t.width)
    if t.id.value in bb:
        print('B', t.width)
k.close()
`);
console.log(widths);

const lines = widths.split("\n");
const aWidths = lines.filter((line) => line.startsWith("A ")).map((line) => Number(line.slice(2)));
const bWidths = lines.filter((line) => line.startsWith("B ")).map((line) => Number(line.slice(2)));
if (aWidths.length !== 3 || aWidths.some((value) => value !== 300000)) {
  throw new Error(`A tracks were not all changed: ${aWidths}`);
}
if (bWidths.some((value) => value !== 800000)) {
  throw new Error(`B tracks changed unexpectedly: ${bWidths}`);
}

await handler("pcb.restore", {
  pathHash: target.pathHash,
  backupId: applied.backupId,
  confirmed: true,
});
console.log("FREEZE PROBE PASS");
