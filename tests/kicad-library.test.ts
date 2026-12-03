import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  KicadLibrary,
  extractPins,
  footprintKey,
  scanSymbolBlocks,
} from "../src/hardware/kicadLibrary";

// 一个最小可解析的 .kicad_sym：PARENT 带引脚与 footprint，CHILD 通过 extends 继承
const FIXTURE = `(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor")
  (symbol "PARENT"
    (property "Reference" "U")
    (property "Value" "PARENT")
    (property "Description" "parent part with wifi")
    (property "ki_keywords" "parent alpha beta")
    (property "Footprint" "Test:P")
    (symbol "PARENT_0_1"
      (pin passive line (at 0 0 0) (length 2.54)
        (name "A" (effects (font (size 1.27 1.27))))
        (number "1" (effects (font (size 1.27 1.27)))))
      (pin power_in line (at 0 0 0) (length 2.54)
        (name "VCC" (effects (font (size 1.27 1.27))))
        (number "2" (effects (font (size 1.27 1.27)))))
    )
  )
  (symbol "CHILD"
    (extends "PARENT")
    (property "Description" "child sensor part")
  )
)`;

function makeLibrary(): {
  symbols: string;
  footprints: string;
  prettyDir: string;
} {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-lib-"));
  const symbols = path.join(root, "symbols");
  const footprints = path.join(root, "footprints");
  const prettyDir = path.join(footprints, "Test.pretty");
  fs.mkdirSync(symbols, { recursive: true });
  fs.mkdirSync(prettyDir, { recursive: true });
  fs.writeFileSync(path.join(symbols, "Test.kicad_sym"), FIXTURE, "utf8");
  fs.writeFileSync(path.join(prettyDir, "P.kicad_mod"), '(footprint "P")', "utf8");
  return { symbols, footprints, prettyDir };
}

test("scanSymbolBlocks 只取顶层 symbol，跳过 _0_1 子符号", () => {
  const blocks = scanSymbolBlocks(FIXTURE);
  assert.deepEqual(
    blocks.map((item) => item.name),
    ["PARENT", "CHILD"],
  );
  assert.equal(extractPins(blocks[0].block).length, 2);
  assert.deepEqual(
    extractPins(blocks[0].block).map((pin) => pin.number),
    ["1", "2"],
  );
});

test("read 沿 extends 链取父符号引脚与 footprint", () => {
  const dirs = makeLibrary();
  const lib = new KicadLibrary(dirs);
  const child = lib.read("Test:CHILD");
  assert.ok(child);
  assert.equal(child.pinCount, 2);
  assert.deepEqual(child.extendsChain, ["PARENT"]);
  assert.equal(child.footprintHint, "Test:P");
  assert.equal(child.description, "child sensor part");
  assert.equal(lib.read("Test:CHILD")?.pins[1].type, "power_in");
});

test("read 对不存在的 symbol 返回 null", () => {
  const dirs = makeLibrary();
  const lib = new KicadLibrary(dirs);
  assert.equal(lib.read("Test:NOT_THERE"), null);
  assert.equal(lib.read("NoLib:PARENT"), null);
});

test("search 命中名称、描述与关键词", () => {
  const dirs = makeLibrary();
  const lib = new KicadLibrary(dirs);
  assert.deepEqual(
    lib.search("child").map((item) => item.libId),
    ["Test:CHILD"],
  );
  assert.deepEqual(
    lib.search("wifi").map((item) => item.libId),
    ["Test:PARENT"],
  );
  assert.deepEqual(
    lib.search("alpha").map((item) => item.libId),
    ["Test:PARENT"],
  );
  assert.deepEqual(lib.search("nothing-matches-this"), []);
});

test("footprint 精确命中与跨版本改名反查", () => {
  assert.equal(footprintKey("SOIC-8W_5.3x5.3mm_P1.27mm"), footprintKey("SOIC-8_5.3x5.3mm_P1.27mm"));

  const dirs = makeLibrary();
  fs.writeFileSync(
    path.join(dirs.prettyDir, "SOIC-8_5.3x5.3mm_P1.27mm.kicad_mod"),
    '(footprint "SOIC-8")',
    "utf8",
  );
  const lib = new KicadLibrary(dirs);
  assert.equal(lib.hasFootprint("Test:P"), true);
  assert.equal(lib.hasFootprint("Test:Missing"), false);
  assert.equal(lib.resolveFootprint("Test:P"), "Test:P");
  // 老名字（8.x 的 SOIC-8W_）应解析到新名字
  assert.equal(
    lib.resolveFootprint("Test:SOIC-8W_5.3x5.3mm_P1.27mm"),
    "Test:SOIC-8_5.3x5.3mm_P1.27mm",
  );
  assert.equal(lib.resolveFootprint("Test:completely-unknown"), null);
});

test("unpacked .kicad_symdir 目录也按库读取", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-libdir-"));
  const symbols = path.join(root, "symbols");
  const footprints = path.join(root, "footprints");
  const symdir = path.join(symbols, "Test.kicad_symdir");
  fs.mkdirSync(symdir, { recursive: true });
  fs.mkdirSync(path.join(footprints, "Test.pretty"), { recursive: true });
  // v10 git 仓库形态：每个 symbol 一个文件
  fs.writeFileSync(path.join(symdir, "PARENT.kicad_sym"), FIXTURE, "utf8");
  fs.writeFileSync(
    path.join(footprints, "Test.pretty", "P.kicad_mod"),
    '(footprint "P")',
    "utf8",
  );

  const lib = new KicadLibrary({ symbols, footprints });
  assert.deepEqual(lib.libNames(), ["Test"]);
  const parent = lib.read("Test:PARENT");
  assert.ok(parent);
  assert.equal(parent.pinCount, 2);
});

// ---------------------------------------------------------------- LCSC 通道（额外库目录）

const LCSC_FIXTURE = `(kicad_symbol_lib (version 20251024) (generator "kicad_symbol_editor")
  (symbol "C2040"
    (property "Reference" "U")
    (property "Value" "SHT30-DIS")
    (property "Description" "Digital humidity and temperature sensor, I2C")
    (property "ki_keywords" "sensor humidity temperature")
    (property "Footprint" "easyeda2kicad:SHT30-DIS")
    (property "LCSC Part" "C2040")
    (symbol "C2040_0_1"
      (pin bidirectional line (at 0 0 0) (length 2.54)
        (name "SDA" (effects (font (size 1.27 1.27))))
        (number "1" (effects (font (size 1.27 1.27)))))
      (pin power_in line (at 0 0 0) (length 2.54)
        (name "VDD" (effects (font (size 1.27 1.27))))
        (number "2" (effects (font (size 1.27 1.27)))))
    )
  )
)`;

test("额外库目录（LCSC/自建）参与检索、解析与 footprint 查找", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-curated-"));
  const symbols = path.join(root, "symbols");
  const footprints = path.join(root, "footprints");
  const curated = path.join(root, "curated");
  fs.mkdirSync(symbols, { recursive: true });
  fs.mkdirSync(path.join(footprints, "Test.pretty"), { recursive: true });
  fs.mkdirSync(path.join(curated, "easyeda2kicad.pretty"), { recursive: true });
  fs.writeFileSync(path.join(symbols, "Test.kicad_sym"), FIXTURE, "utf8");
  fs.writeFileSync(
    path.join(footprints, "Test.pretty", "P.kicad_mod"),
    '(footprint "P")',
    "utf8",
  );
  fs.writeFileSync(path.join(curated, "easyeda2kicad.kicad_sym"), LCSC_FIXTURE, "utf8");
  fs.writeFileSync(
    path.join(curated, "easyeda2kicad.pretty", "SHT30-DIS.kicad_mod"),
    '(footprint "SHT30-DIS")',
    "utf8",
  );

  const lib = new KicadLibrary({ symbols, footprints, extras: [curated] });

  // 额外库里的库名可见，且不影响官方库
  assert.deepEqual(lib.libNames(), ["Test", "easyeda2kicad"]);

  // 能按 LCSC 料号检索
  const byLcsc = lib.search("c2040");
  assert.equal(byLcsc.length, 1);
  assert.equal(byLcsc[0].libId, "easyeda2kicad:C2040");
  assert.equal(byLcsc[0].lcsc, "C2040");

  // 读取详情：引脚 + footprint 提示 + 料号
  const detail = lib.read("easyeda2kicad:C2040");
  assert.ok(detail);
  assert.equal(detail.pinCount, 2);
  assert.equal(detail.lcsc, "C2040");
  assert.equal(detail.footprintHint, "easyeda2kicad:SHT30-DIS");

  // footprint 在额外目录里也能找到
  assert.equal(lib.hasFootprint("easyeda2kicad:SHT30-DIS"), true);
  assert.equal(lib.resolveFootprint("easyeda2kicad:SHT30-DIS"), "easyeda2kicad:SHT30-DIS");
});

test("官方库同名时优先，额外库不覆盖", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-priority-"));
  const symbols = path.join(root, "symbols");
  const footprints = path.join(root, "footprints");
  const curated = path.join(root, "curated");
  fs.mkdirSync(symbols, { recursive: true });
  fs.mkdirSync(footprints, { recursive: true });
  fs.mkdirSync(curated, { recursive: true });
  fs.writeFileSync(path.join(symbols, "Test.kicad_sym"), FIXTURE, "utf8");
  fs.writeFileSync(path.join(curated, "Test.kicad_sym"), LCSC_FIXTURE, "utf8");

  const lib = new KicadLibrary({ symbols, footprints, extras: [curated] });
  // 同名库仍按官方目录解析（PARENT 存在，C2040 不存在）
  assert.ok(lib.read("Test:PARENT"));
  assert.equal(lib.read("Test:C2040"), null);
});
