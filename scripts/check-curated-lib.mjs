#!/usr/bin/env node
/**
 * 自建模组库一致性自检（零依赖，docker build / 容器启动都能跑）。
 *
 * 规则与 tests/kicad-library.test.ts 一致：
 *   1) 符号引脚编号 ↔ 封装焊盘编号必须一一对应（数量、编号集合都要相同）；
 *   2) 1 脚必须在左上：
 *        .kicad_sym 是 Y 向上 → 1 脚 x<0, y>0
 *        .kicad_mod 是 Y 向下 → 1 脚 x<0, y<0
 *      照抄符号坐标去画封装，PCB 上整颗模组会上下颠倒（SU-03T 真实翻车过）。
 *
 * 用法：
 *   node scripts/check-curated-lib.mjs                # 校验仓库 data/kicad-curated
 *   node scripts/check-curated-lib.mjs /some/dir      # 校验指定目录
 *
 * 退出码：0 = 全部通过；1 = 有问题（错误明细打印到 stderr）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const libRoot = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(here, "..", "data", "kicad-curated");

/** 需要检查手绘方向的自建模组（与 tests 里的清单保持一致） */
const MODULES = ["ci03t", "ci73t", "jl17t", "su03t", "su23t", "su63t"];

const PIN_RE = /\(pin [^\n]*\n?\s*\(at (-?[\d.]+) (-?[\d.]+)[\s\S]{0,300}?\(number "([^"]+)"/g;
const PAD_RE = /\(pad "([^"]+)"[\s\S]{0,60}?\(at (-?[\d.]+) (-?[\d.]+)/g;

function symbolPins(file) {
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf('(symbol "');
  const slice = start >= 0 ? text.slice(start) : text;
  const pins = [];
  for (const m of slice.matchAll(PIN_RE)) {
    pins.push({ num: m[3], x: Number(m[1]), y: Number(m[2]) });
  }
  return pins;
}

function footprintFileOf(dir) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".kicad_mod"));
  return files.length > 0 ? path.join(dir, files[0]) : null;
}

function footprintPads(file) {
  const text = fs.readFileSync(file, "utf8");
  const pads = [];
  for (const m of text.matchAll(PAD_RE)) {
    pads.push({ num: m[1], x: Number(m[2]), y: Number(m[3]) });
  }
  return pads;
}

const problems = [];
const passed = [];

for (const name of MODULES) {
  const symFile = path.join(libRoot, `${name}.kicad_sym`);
  const fpDir = path.join(libRoot, `${name}.pretty`);
  // 没装这个库就跳过（例如裁剪过的镜像）
  if (!fs.existsSync(symFile) || !fs.existsSync(fpDir)) continue;

  const fpFile = footprintFileOf(fpDir);
  if (!fpFile) {
    problems.push(`${name}: ${fpDir} 下没有 .kicad_mod`);
    continue;
  }

  let pins;
  let pads;
  try {
    pins = symbolPins(symFile);
    pads = footprintPads(fpFile);
  } catch (error) {
    problems.push(`${name}: 解析失败（${error instanceof Error ? error.message : String(error)}）`);
    continue;
  }

  if (pins.length === 0 || pads.length === 0) {
    problems.push(`${name}: 引脚/焊盘解析为空（pins=${pins.length}, pads=${pads.length}）`);
    continue;
  }
  if (pads.length !== pins.length) {
    problems.push(`${name}: 焊盘数 ${pads.length} ≠ 符号引脚数 ${pins.length}`);
    continue;
  }
  const padNums = pads.map((pad) => pad.num).sort();
  const pinNums = pins.map((pin) => pin.num).sort();
  if (padNums.join(",") !== pinNums.join(",")) {
    problems.push(`${name}: 焊盘编号与符号引脚编号不一致 [${padNums}] vs [${pinNums}]`);
    continue;
  }

  const pin1 = pins.find((pin) => pin.num === "1");
  const pad1 = pads.find((pad) => pad.num === "1");
  if (!pin1 || !pad1) {
    problems.push(`${name}: 缺少 1 脚/1 号焊盘`);
    continue;
  }
  if (!(pin1.x < 0 && pin1.y > 0)) {
    problems.push(`${name}: 符号 1 脚不在左上（${pin1.x}, ${pin1.y}；应为 x<0, y>0）`);
  }
  if (!(pad1.x < 0 && pad1.y < 0)) {
    // 这是最致命的一条：1 脚跑到下方 = 整颗模组在 PCB 上上下颠倒
    problems.push(
      `${name}: 封装 1 脚不在左上（${pad1.x}, ${pad1.y}；KiCad 封装 Y 向下，应为 x<0, y<0）` +
        ` —— 整颗模组会上下颠倒！`,
    );
  }
  passed.push(`${name}: ${pins.length} 脚，1 脚 (${pin1.x},${pin1.y}) / (${pad1.x},${pad1.y})`);
}

if (problems.length > 0) {
  console.error(`✗ 自建模组库校验失败（${libRoot}）`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(`✓ 自建模组库校验通过（${libRoot}）`);
for (const line of passed) console.log(`  · ${line}`);
