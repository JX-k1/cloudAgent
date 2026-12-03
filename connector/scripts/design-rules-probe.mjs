// Dev probe: read min track width from the project file.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const work = await fs.mkdtemp(path.join(os.tmpdir(), "jxagent-rules-"));
const projectDir = path.join(work, "spike");
await fs.mkdir(projectDir, { recursive: true });
await fs.copyFile(
  "F:\\KiCad\\share\\kicad\\demos\\ecc83\\ecc83-pp.kicad_pro",
  path.join(projectDir, "spike.kicad_pro"),
);

const proPath = path.join(projectDir, "spike.kicad_pro");
const pro = JSON.parse(await fs.readFile(proPath, "utf8"));
pro.board.design_settings.rules.min_track_width = 0.3;
await fs.writeFile(proPath, JSON.stringify(pro, null, 2), "utf8");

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
const target = list.projects.find((item) => item.name === "spike");
if (!target) throw new Error("spike not found");

const rules = await handler("pcb.design_rules", { pathHash: target.pathHash });
console.log(JSON.stringify(rules));
if (rules.minTrackWidthMm !== 0.3) throw new Error(`expected 0.3, got ${rules.minTrackWidthMm}`);

await fs.rm(work, { recursive: true, force: true });
console.log("DESIGN RULES PROBE PASS");
