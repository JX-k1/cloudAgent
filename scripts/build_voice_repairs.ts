/** Compile the prepared E1 specifications using the production preview checks. */
import { strict as assert } from "node:assert";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { canArchivePreview, validateElectrical } from "../src/hardware/designQuality";
import {
  generateKicadPreview, getKicadPreview, kicadPreviewAsset, readKicadPreviewYaml,
} from "../src/hardware/kicadPreview";

async function compile(dir: string) {
  const yaml = readFileSync(path.join(dir, "design.yaml"), "utf8").trim();
  const key = path.basename(dir);
  assert.equal(JSON.parse(readFileSync(path.join(dir, "changes.json"), "utf8")).originalId, key);
  assert.ok(yaml.includes("rev: E1-" + key.slice(0, 8)));
  validateElectrical(yaml);
  const manifest = path.join(dir, "preview.json");
  const previous = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : null;
  const id = previous?.id ?? (await generateKicadPreview(yaml, {
    timeoutMs: 600_000,
    onLog: line => { if (/错误|failed|checks:|完成/.test(line)) console.log(key.slice(0, 8), line); },
  })).id;
  const result = await getKicadPreview(id);
  assert.equal(await readKicadPreviewYaml(id), yaml);
  if (!previous) writeFileSync(manifest, JSON.stringify(result, null, 2), { flag: "wx" });
  console.log(key, id, result.metrics, result.quality?.issues);
  assert.ok(canArchivePreview(result, yaml), "Blocked preview " + id);
  const zip = await JSZip.loadAsync(readFileSync(kicadPreviewAsset(id, "project.zip")));
  for (const name of ["esp32-s3-voice-board.kicad_pro", "esp32-s3-voice-board.kicad_pcb",
    "esp32-s3-voice-board.kicad_sch", "power.kicad_sch", "cell_protection.kicad_sch",
    "controller.kicad_sch", "audio.kicad_sch", "sym-lib-table", "libs/pwr_ext.kicad_sym"]) {
    assert.ok(zip.file(name), "Missing project file " + name);
  }
  assert.deepEqual(JSON.parse(await zip.file("quality.json")!.async("string")), result.quality);
  assert.equal(result.quality?.bypass.length, 8);
  assert.ok(result.quality?.bypass.every(c => c.mm != null && c.mm <= 5));
}

async function main() {
  const root = process.argv[2];
  if (!root) throw new Error("Pass the output directory from repair_voice_boards.py");
  const pending = readdirSync(root).filter(name => /^[0-9a-f-]{36}$/.test(name));
  assert.equal(pending.length, 5);
  const failures: string[] = [];
  async function worker() {
    for (let key; (key = pending.shift());) {
      try {
        await compile(path.join(root, key));
      } catch (error) {
        failures.push(key);
        console.error(key, error);
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  assert.deepEqual(failures, []);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
