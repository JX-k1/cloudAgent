import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { getCached, hashFile, putCached } from "../src/kicad/drc-cache.mjs";

test("DRC snapshots round-trip through the file-hash cache", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "drc-cache-"));
  const file = path.join(dir, "board.kicad_pcb");
  await fs.writeFile(file, "(kicad_pcb (version 20250114))", "utf8");

  const hash = await hashFile(file);
  const snapshot = {
    summary: { error: 1, warning: 2, total: 3 },
    violations: [{ type: "track_width", description: "too thin" }],
  };

  await putCached(hash, snapshot);
  const cached = await getCached(hash);

  assert.ok(cached);
  assert.deepEqual(cached.summary, snapshot.summary);
  assert.equal(cached.violations.length, 1);

  await fs.rm(path.join(os.homedir(), ".jxagent-connector", "cache", "drc", `${hash}.json`), {
    force: true,
  });
  await fs.rm(dir, { recursive: true, force: true });

  assert.equal(await getCached(hash), null);
});
