/** Integration smoke with real KiCad, no model request or project writes. */
import assert from "node:assert/strict";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { parse, stringify } from "yaml";
import { canArchivePreview } from "../src/hardware/designQuality";
import {
  generateKicadPreview, getKicadPreview, kicadPreviewAsset, readKicadPreviewYaml,
} from "../src/hardware/kicadPreview";

async function main() {
  const root = process.argv[2];
  if (!root) throw new Error("Pass the regression directory containing samples/");
  const cases: { id: string; sha256: Record<string,string> }[] =
    JSON.parse(readFileSync("tests/hardware-baseline.json", "utf8"));
  const sample = cases.find(c => {
    const yaml = readFileSync(path.join(root, "samples", c.id, "design.yaml"), "utf8");
    return parse(yaml).name === "ci03t-red-led-switch";
  });
  assert.ok(sample);
  const raw = readFileSync(path.join(root, "samples", sample.id, "design.yaml"), "utf8");
  assert.equal(createHash("sha256").update(raw).digest("hex"), sample.sha256["design.yaml"]);
  const collision = parse(raw);
  const passives = collision.parts.filter((part: { ref: string }) => /^[RC]\d+$/.test(part.ref)).slice(0, 2);
  assert.equal(passives.length, 2);
  for (const part of passives) part.at = [21, 25];
  for (const [label, yaml, ok] of [["clean", raw, true], ["collision", stringify(collision), false]] as const) {
    const built = await generateKicadPreview(yaml);
    const actual = await getKicadPreview(built.id);
    assert.equal(actual.ok, ok);
    assert.equal(actual.quality?.status, ok ? "review" : "blocked");
    assert.equal(Boolean(actual.files.gerber), ok);
    assert.equal(existsSync(kicadPreviewAsset(built.id, "gerber.zip")), ok);
    const source = await readKicadPreviewYaml(built.id);
    assert.equal(canArchivePreview(actual, source), ok);
    assert.equal(canArchivePreview(actual, source + "\n# mismatched version"), false);
    if (!ok) assert.ok(actual.quality?.drcTypes.includes("courtyards_overlap"));
    const pack = await JSZip.loadAsync(readFileSync(kicadPreviewAsset(built.id, "project.zip")));
    const quality = pack.file("quality.json");
    assert.ok(quality);
    assert.deepEqual(JSON.parse(await quality.async("text")), actual.quality);
    assert.ok(pack.file(/\.kicad_sch$/).length && pack.file(/\.kicad_pcb$/).length);
    writeFileSync(path.join(root, "preview-" + label + ".json"), JSON.stringify(actual, null, 2));
    console.log(label, actual.quality?.status, actual.metrics, actual.quality?.drcTypes);
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
