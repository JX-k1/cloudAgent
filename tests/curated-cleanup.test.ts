import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { parseCuratedLibId, removeCuratedSymbol, removeCuratedSymbols } from "../src/hardware/curatedCleanup";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function symbolBlock(name: string, footprint: string): string {
  return `  (symbol "${name}"
    (property "Reference" "U" (at 0 0 0))
    (property "Footprint" "${footprint}" (at 0 0 0))
    (symbol "${name}_0_1"
      (pin passive line (at 0 0 0) (length 1) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
    )
  )`;
}

function writeLib(dir: string, lib: string, blocks: string[]): string {
  const file = path.join(dir, `${lib}.kicad_sym`);
  fs.writeFileSync(
    file,
    `(kicad_symbol_lib (version 20231120) (generator kicad_symbol_editor)\n${blocks.join("\n")}\n)\n`,
    "utf8",
  );
  return file;
}

function writeFootprint(dir: string, lib: string, name: string): string {
  const pretty = path.join(dir, `${lib}.pretty`);
  fs.mkdirSync(pretty, { recursive: true });
  const file = path.join(pretty, `${name}.kicad_mod`);
  fs.writeFileSync(file, `(footprint "${name}" (layer "F.Cu"))\n`, "utf8");
  return file;
}

test("删除 symbol 会删掉独占的封装，但保留同库其它 symbol 与共享封装", () => {
  const dir = tempDir("curated-clean-");
  const official = tempDir("kicad-official-");
  const lib = "lib_a";
  writeLib(dir, lib, [
    symbolBlock("S1", `${lib}:fp1`),
    symbolBlock("S2", `${lib}:fp2`),
    symbolBlock("S3", `${lib}:fp1`), // 与 S1 共享 fp1
  ]);
  writeFootprint(dir, lib, "fp1");
  writeFootprint(dir, lib, "fp2");

  const result = removeCuratedSymbol(`${lib}:S1`, { dirs: [dir], officialSymbolsDir: official });
  assert.equal(result.symbolRemoved, true);
  // fp1 仍被 S3 引用，不能删
  assert.equal(result.filesRemoved, 0);
  assert.ok(fs.existsSync(path.join(dir, `${lib}.pretty`, "fp1.kicad_mod")));
  const text = fs.readFileSync(path.join(dir, `${lib}.kicad_sym`), "utf8");
  assert.match(text, /S2/);
  assert.match(text, /S3/);
  assert.doesNotMatch(text, /"S1"/);
});

test("删掉最后一个 symbol 时库文件、.pretty、.3dshapes 一起清理", () => {
  const dir = tempDir("curated-clean-");
  const official = tempDir("kicad-official-");
  const lib = "lib_b";
  writeLib(dir, lib, [symbolBlock("ONLY", `${lib}:only_fp`)]);
  writeFootprint(dir, lib, "only_fp");
  fs.mkdirSync(path.join(dir, `${lib}.3dshapes`), { recursive: true });
  fs.writeFileSync(path.join(dir, `${lib}.3dshapes`, "x.step"), "solid", "utf8");

  const result = removeCuratedSymbol(`${lib}:ONLY`, { dirs: [dir], officialSymbolsDir: official });
  assert.equal(result.symbolRemoved, true);
  assert.deepEqual(result.librariesRemoved, [lib]);
  assert.ok(result.filesRemoved >= 1);
  assert.equal(fs.existsSync(path.join(dir, `${lib}.kicad_sym`)), false);
  assert.equal(fs.existsSync(path.join(dir, `${lib}.pretty`)), false);
  assert.equal(fs.existsSync(path.join(dir, `${lib}.3dshapes`)), false);
});

test("官方库器件不动库文件；非法 libId / 不存在的器件给出跳过原因", () => {
  const dir = tempDir("curated-clean-");
  const official = tempDir("kicad-official-");
  writeLib(dir, "Device", [symbolBlock("R", "Resistor_SMD:R_0402")]);
  fs.writeFileSync(path.join(official, "Device.kicad_sym"), "(kicad_symbol_lib (version 1))", "utf8");

  const officialHit = removeCuratedSymbol("Device:R", { dirs: [dir], officialSymbolsDir: official });
  assert.equal(officialHit.symbolRemoved, false);
  assert.match(officialHit.skippedReason ?? "", /官方库/);
  assert.ok(fs.existsSync(path.join(dir, "Device.kicad_sym")));

  const traversal = removeCuratedSymbol("../evil:X", { dirs: [dir], officialSymbolsDir: official });
  assert.equal(traversal.symbolRemoved, false);
  assert.match(traversal.skippedReason ?? "", /非法/);

  const missing = removeCuratedSymbol("lib_none:NOPE", { dirs: [dir], officialSymbolsDir: official });
  assert.equal(missing.symbolRemoved, false);
  assert.match(missing.skippedReason ?? "", /不在 curated/);
});

test("未打包的 .kicad_symdir 库：删单个 symbol 文件，空目录一起删", () => {
  const dir = tempDir("curated-clean-");
  const official = tempDir("kicad-official-");
  const libDir = path.join(dir, "lib_c.kicad_symdir");
  fs.mkdirSync(libDir);
  fs.writeFileSync(path.join(libDir, "A.kicad_sym"), "(symbol \"A\")", "utf8");

  const result = removeCuratedSymbol("lib_c:A", { dirs: [dir], officialSymbolsDir: official });
  assert.equal(result.symbolRemoved, true);
  assert.equal(fs.existsSync(libDir), false);
});

test("批量清理统计正确，并汇总跳过原因", () => {
  const dir = tempDir("curated-clean-");
  const official = tempDir("kicad-official-");
  const lib = "lib_d";
  writeLib(dir, lib, [symbolBlock("X", `${lib}:x_fp`), symbolBlock("Y", `${lib}:y_fp`)]);
  writeFootprint(dir, lib, "x_fp");
  writeFootprint(dir, lib, "y_fp");

  const result = removeCuratedSymbols([`${lib}:X`, `${lib}:Y`, "Device:R"], {
    dirs: [dir],
    officialSymbolsDir: official,
  });
  assert.equal(result.symbolsRemoved, 2);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.filesRemoved > 0, true);
  assert.deepEqual(result.librariesRemoved, [lib]);
});

test("parseCuratedLibId 只接受 Lib:Symbol，拒绝路径穿越", () => {
  assert.deepEqual(parseCuratedLibId("A:B"), { lib: "A", symbol: "B" });
  assert.equal(parseCuratedLibId("A"), null);
  assert.equal(parseCuratedLibId(":B"), null);
  assert.equal(parseCuratedLibId("A:"), null);
  assert.equal(parseCuratedLibId("../A:B"), null);
  assert.equal(parseCuratedLibId("A:../B"), null);
  assert.equal(parseCuratedLibId("A/B:C"), null);
});
