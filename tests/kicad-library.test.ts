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

test("自建可插拔端子符号库覆盖 2–9P，引脚连续且指向 Phoenix MCV 官方封装", () => {
  const text = fs.readFileSync(
    path.join(process.cwd(), "data", "kicad-curated", "Connector_Pluggable.kicad_sym"),
    "utf8",
  );
  const blocks = scanSymbolBlocks(text);
  assert.equal(blocks.length, 8);
  for (let pins = 2; pins <= 9; pins += 1) {
    const name = `Pluggable_Terminal_01x0${pins}`;
    const block = blocks.find((item) => item.name === name);
    assert.ok(block, name);
    const numbers = extractPins(block!.block).map((pin) => pin.number).sort((a, b) => Number(a) - Number(b));
    assert.deepEqual(numbers, Array.from({ length: pins }, (_, index) => String(index + 1)));
    assert.match(
      block!.block,
      new RegExp(`\\(property "Footprint" "Connector_Phoenix_MC:PhoenixContact_MCV_1,5_${pins}-G-3.5_1x0${pins}_P3.50mm_Vertical"`),
    );
    assert.match(block!.block, /pluggable terminal block/i);
  }
});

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

// ── 自建模组：符号与封装的引脚顺序必须一致 ────────────────────────────────
//
// KiCad 的 .kicad_sym 是 Y 向上、.kicad_mod 是 Y 向下（官方封装里 1 脚在负 Y 一侧）。
// 手绘封装如果照抄符号坐标，PCB 上整颗模组会上下颠倒（真实翻车过：SU-03T 焊上去引脚全反）。
function curatedSymbolPins(lib: string): Array<{ num: string; x: number; y: number }> {
  const file = path.join(process.cwd(), "data", "kicad-curated", `${lib}.kicad_sym`);
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf(`(symbol "`);
  const slice = start >= 0 ? text.slice(start) : text;
  const pins: Array<{ num: string; x: number; y: number }> = [];
  const re = /\(pin [^\n]*\n?\s*\(at (-?[\d.]+) (-?[\d.]+)[\s\S]{0,300}?\(number "([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(slice))) {
    pins.push({ num: match[3], x: Number(match[1]), y: Number(match[2]) });
  }
  return pins;
}

function curatedFootprintPads(lib: string): Array<{ num: string; x: number; y: number }> {
  const dir = path.join(process.cwd(), "data", "kicad-curated", `${lib}.pretty`);
  const file = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".kicad_mod"))
    .map((name) => path.join(dir, name))[0];
  const text = fs.readFileSync(file, "utf8");
  const pads: Array<{ num: string; x: number; y: number }> = [];
  const re = /\(pad "([^"]+)"[\s\S]{0,60}?\(at (-?[\d.]+) (-?[\d.]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    pads.push({ num: match[1], x: Number(match[2]), y: Number(match[3]) });
  }
  return pads;
}

test("自建模组：1 脚在左上（封装负 Y / 符号正 Y），封装焊盘与符号引脚编号一一对应", () => {
  for (const lib of ["ci03t", "ci73t", "jl17t", "su03t", "su23t", "su63t"]) {
    const pins = curatedSymbolPins(lib);
    const pads = curatedFootprintPads(lib);
    assert.ok(pins.length > 0 && pads.length > 0, `${lib} 引脚/焊盘解析失败`);
    assert.equal(pads.length, pins.length, `${lib} 焊盘数与引脚数不一致`);
    assert.deepEqual(
      pads.map((pad) => pad.num).sort(),
      pins.map((pin) => pin.num).sort(),
      `${lib} 焊盘编号与符号引脚编号不一致`,
    );
    // 符号：1 脚在左上（X 负、Y 正）
    const pin1 = pins.find((pin) => pin.num === "1");
    assert.ok(pin1, `${lib} 符号缺少 1 脚`);
    assert.ok(pin1.x < 0 && pin1.y > 0, `${lib} 符号 1 脚不在左上（${pin1.x}, ${pin1.y}）`);
    // 封装：1 脚在左上（X 负、Y 负）——KiCad 封装 Y 向下，写反了 PCB 上模组会上下颠倒
    const pad1 = pads.find((pad) => pad.num === "1");
    assert.ok(pad1, `${lib} 封装缺少 1 号焊盘`);
    assert.ok(
      pad1.x < 0 && pad1.y < 0,
      `${lib} 封装 1 脚不在左上（${pad1.x}, ${pad1.y}）；KiCad 封装 Y 向下，符号 Y 向上，坐标不能直接照抄`,
    );
  }
});

test("CI-95C 参考封装：4P 焊盘 2.54 间距、3 个 Ø3.5 定位孔（按规格书 V1.1 §2.2）", () => {
  const pads = curatedFootprintPads("ci95c");
  assert.equal(pads.length, 8);
  assert.deepEqual(
    pads.map((pad) => pad.num).sort(),
    ["1", "2", "3", "4", "5", "6", "7", "8"],
  );
  // 1-4 是底部 4P/2.54 母座（VCC/GND/TX0/RX0）：同一排、间距 2.54
  const row = ["1", "2", "3", "4"].map((num) => pads.find((pad) => pad.num === num)!);
  const ys = new Set(row.map((pad) => pad.y));
  assert.equal(ys.size, 1, "1-4 号焊盘应排成一排");
  for (let i = 1; i < row.length; i += 1) {
    const pitch = row[i].x - row[i - 1].x;
    assert.ok(Math.abs(pitch - 2.54) < 0.05, `4P 间距应为 2.54，实际 ${pitch.toFixed(2)}`);
  }
  // 3 个 Ø3.5 定位孔：3.5 mm 孔 + 距板边 3.5 mm（板 29 x 39 -> 角点 ±11, ±16）
  const text = fs.readFileSync(
    path.join(process.cwd(), "data", "kicad-curated", "ci95c.pretty", "CI-95C.kicad_mod"),
    "utf8",
  );
  const holes = [...text.matchAll(/\(pad "" np_thru_hole circle \(at (-?[\d.]+) (-?[\d.]+)\) \(size 3\.5 3\.5\) \(drill 3\.5\)/g)].map(
    (match) => ({ x: Number(match[1]), y: Number(match[2]) }),
  );
  assert.equal(holes.length, 3, "应有 3 个 Ø3.5 定位孔");
  const expected = [
    { x: 11, y: -16 },
    { x: -11, y: 16 },
    { x: 11, y: 16 },
  ];
  for (const hole of expected) {
    assert.ok(
      holes.some((item) => Math.abs(item.x - hole.x) < 0.01 && Math.abs(item.y - hole.y) < 0.01),
      `缺少定位孔 (${hole.x}, ${hole.y})`,
    );
  }
});

test("每个自建模组都有预览图（由 scripts/gen-module-previews.py 生成）", () => {
  for (const lib of ["ci03t", "ci73t", "ci95c", "jl17t", "su03t", "su23t", "su63t"]) {
    assert.ok(
      fs.existsSync(path.join(process.cwd(), "data", "kicad-curated", `${lib}-preview.png`)),
      `${lib} 缺少预览图（运行 python scripts/gen-module-previews.py 生成）`,
    );
  }
});
