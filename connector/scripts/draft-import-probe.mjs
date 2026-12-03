// Dev probe: draft.import extraction and unique folders.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const work = await fs.mkdtemp(path.join(os.tmpdir(), "draft-import-"));
const kicad = discoverKiCad();

const { handler } = createHandler(
  {
    python: kicad.python,
    cli: kicad.cli,
    projectRoots: [work],
    draftRoot: path.join(work, "drafts"),
    requestTimeoutMs: 30000,
  },
  { logger: { info: () => {}, warn: () => {}, debug: () => {} } },
);

const zip = new JSZip();
zip.file("demo.kicad_pro", "{}");
zip.file("demo.kicad_sch", "(kicad_sch)");
zip.file("demo.kicad_pcb", "(kicad_pcb)");
const buffer = await zip.generateAsync({ type: "nodebuffer" });

const first = await handler("draft.import", {
  projectName: "demo-v1",
  fileName: "demo-v1.zip",
  zipBase64: buffer.toString("base64"),
});
console.log(`first path=${first.path} files=${first.files.length}`);

const second = await handler("draft.import", {
  projectName: "demo-v1",
  fileName: "demo-v1.zip",
  zipBase64: buffer.toString("base64"),
});
console.log(`second path=${second.path}`);

if (!first.projectFile?.endsWith(".kicad_pro")) throw new Error("missing project file");
if (first.path === second.path) throw new Error("folders should be unique");
if ((await fs.readdir(first.path)).length !== 3) throw new Error("files not extracted");

await fs.rm(work, { recursive: true, force: true });
console.log("DRAFT IMPORT PROBE PASS");
