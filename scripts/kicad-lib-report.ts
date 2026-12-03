// KiCad 器件库报告：看清「当前选型到底能用哪些器件」。
//
// 用法：
//   npm run kicad:lib-report                                       # 概览：库数/符号数/封装数/关注库
//   npm run kicad:lib-report -- --out data/kicad-libs.csv          # 每个库一行（库名、符号数、路径）
//   npm run kicad:lib-report -- --symbols-out data/kicad-symbols.csv
//                                                                  # 每个符号一行（libId、引脚数、封装），2 万+ 行，较慢
// 可选：--symbols-dir / --footprints 显式指定库目录（默认自动探测）。

import fs from "node:fs";
import path from "node:path";

import {
  KicadLibrary,
  findExtraLibraryDirs,
  findKicadLibraries,
  scanSymbolBlocks,
} from "../src/hardware/kicadLibrary";

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

/** 关注的库：出板常用 / 电源与安规相关，概览里单独列出来 */
const WATCHED_LIBS = [
  "Device",
  "Connector",
  "Connector_Generic",
  "Regulator_Linear",
  "Regulator_Switching",
  "Regulator_Controller",
  "Reference_Voltage",
  "Isolator",
  "Transformer",
  "Converter_DCDC_Isolated",
  "Diode",
  "Transistor_FET",
  "Switch",
  "LED",
  "Motor",
  "RF_Module",
  "Display_Graphic",
  "Sensor_Audio",
  "Battery_Management",
];

interface ScannedLib {
  lib: string;
  symbols: string[];
  source: string;
}

/** 扫描库目录：.kicad_sym 文件 + 未打包的 .kicad_symdir 目录 */
function scanDir(root: string): ScannedLib[] {
  if (!fs.existsSync(root)) return [];
  const out: ScannedLib[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".kicad_sym")) {
      const file = path.join(root, entry.name);
      const names = scanSymbolBlocks(fs.readFileSync(file, "utf8")).map((item) => item.name);
      out.push({ lib: entry.name.replace(/\.kicad_sym$/, ""), symbols: names, source: file });
    } else if (entry.isDirectory() && entry.name.endsWith(".kicad_symdir")) {
      const dir = path.join(root, entry.name);
      const names: string[] = [];
      for (const name of fs.readdirSync(dir)) {
        if (!name.endsWith(".kicad_sym")) continue;
        names.push(
          ...scanSymbolBlocks(fs.readFileSync(path.join(dir, name), "utf8")).map((item) => item.name),
        );
      }
      out.push({ lib: entry.name.replace(/\.kicad_symdir$/, ""), symbols: names, source: dir });
    }
  }
  return out;
}

function scanFootprints(root: string): { libs: number; mods: number } {
  let libs = 0;
  let mods = 0;
  if (!fs.existsSync(root)) return { libs, mods };
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.endsWith(".pretty")) continue;
    libs += 1;
    mods += fs
      .readdirSync(path.join(root, entry.name))
      .filter((name) => name.endsWith(".kicad_mod")).length;
  }
  return { libs, mods };
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function writeCsv(file: string, header: string[], rows: unknown[][]): void {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(","));
  fs.writeFileSync(target, `${lines.join("\n")}\n`, "utf8");
  console.log(`已写出：${target}（${rows.length} 行）`);
}

async function main(): Promise<void> {
  const explicitSymbols = argValue("--symbols-dir");
  const paths = findKicadLibraries({
    symbols: explicitSymbols,
    footprints: argValue("--footprints"),
  });
  if (!paths) {
    console.error("未找到 KiCad 库目录（可装 KiCad，或用 --symbols-dir/--footprints 指定）");
    process.exitCode = 1;
    return;
  }
  const extras = findExtraLibraryDirs();
  const library = new KicadLibrary({ ...paths, extras });

  const official = scanDir(paths.symbols);
  const extraLibs = extras.flatMap((dir) => scanDir(dir));
  const officialFootprints = scanFootprints(paths.footprints);
  const all = [...official, ...extraLibs];
  const totalSymbols = official.reduce((sum, item) => sum + item.symbols.length, 0);
  const extraSymbols = extraLibs.reduce((sum, item) => sum + item.symbols.length, 0);

  console.log("=== 选型用到的 KiCad 库 ===");
  console.log(`官方 symbols   : ${paths.symbols}`);
  console.log(`官方 footprints: ${paths.footprints}`);
  console.log(`额外库         : ${extras.length ? extras.join(", ") : "(无)"}`);
  console.log("");
  console.log(`官方符号库 ${official.length} 个 / 符号 ${totalSymbols} 个`);
  console.log(`官方封装库 ${officialFootprints.libs} 个 / 封装 ${officialFootprints.mods} 个`);
  console.log(`额外符号库 ${extraLibs.length} 个 / 符号 ${extraSymbols} 个`);
  console.log(`KicadLibrary 识别的库总数：${library.libNames().length}`);
  console.log("");
  console.log("关注库：");
  for (const name of WATCHED_LIBS) {
    const hit = all.find((item) => item.lib === name);
    console.log(`  ${name.padEnd(26)} ${hit ? hit.symbols.length : "(无)"}`);
  }

  const out = argValue("--out");
  if (out) {
    const rows = [...all]
      .sort((left, right) => right.symbols.length - left.symbols.length)
      .map((item) => [item.lib, item.symbols.length, item.source]);
    writeCsv(out, ["library", "symbols", "path"], rows);
  }

  const symbolsOut = argValue("--symbols-out");
  if (symbolsOut) {
    const rows: unknown[][] = [];
    let done = 0;
    for (const item of all) {
      for (const name of item.symbols) {
        const libId = `${item.lib}:${name}`;
        const detail = library.read(libId);
        const hint = detail?.footprintHint ?? "";
        const resolved = hint ? (library.resolveFootprint(hint) ?? "") : "";
        rows.push([libId, detail?.pinCount ?? 0, hint, resolved]);
        done += 1;
        if (done % 5000 === 0) console.log(`  …已扫描 ${done} 个符号`);
      }
    }
    writeCsv(symbolsOut, ["libId", "pins", "footprintHint", "resolvedFootprint"], rows);
  }
}

await main();
