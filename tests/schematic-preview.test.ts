import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { schematicPreview } from "../src/hardware/schematicPreview";

test("原理图按图框页码排列，保留不同纸张比例和所有子页", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "schematic-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const page = (id: number, width: number) =>
    `<?xml version="1.0"?><svg width="${width}mm" height="100mm" viewBox="0 0 ${width} 100"><desc>Id: ${id}/3</desc></svg>`;
  await fs.writeFile(path.join(dir, "root.svg"), page(1, 100));
  await assert.rejects(schematicPreview(dir, "root.svg"), /缺页/);
  await fs.writeFile(path.join(dir, "root-Z.svg"), page(2, 200));
  await fs.writeFile(path.join(dir, "root-A.svg"), page(3, 100));
  const svg = await schematicPreview(dir, "root.svg");
  assert.deepEqual(svg.match(/Id: \d/g), ["Id: 1", "Id: 2", "Id: 3"]);
  assert.doesNotMatch(svg, /<\?xml/);
  assert.match(svg, /viewBox="0 0 200 508"/);
  assert.match(svg, /y="204" width="200" height="100"/);
  assert.match(svg, /y="308" width="200" height="200"/);
});

test("单页原理图保持原文件", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "schematic-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = '<?xml version="1.0"?><svg viewBox="0 0 297 210"></svg>';
  await fs.writeFile(path.join(dir, "one.svg"), source);
  assert.equal(await schematicPreview(dir, "one.svg"), source);
});
