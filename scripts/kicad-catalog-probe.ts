#!/usr/bin/env tsx
/**
 * KiCad 目录探针：核对提示词里的内置器件目录与本地 KiCad 官方库是否一致。
 *
 * 检查项：
 *   - symbol 是否存在、能否解析出引脚（含 extends 派生符号）
 *   - 提示词里写到的引脚号在官方库里是否存在
 *   - 指定的 footprint 是否存在
 *
 * 用途：提示词里 7 类器件是手写的，KiCad 升级或器件换型后可能漂移；
 * 这个探针是「目录没写错」的守门测试，也是 catalog-ingest 的同源校验。
 *
 * 用法：
 *   npm run kicad:catalog-probe
 *   tsx scripts/kicad-catalog-probe.ts --symbols <dir> --footprints <dir>
 *
 * 退出码：0 = 全部命中；1 = 有缺失；2 = 未找到 KiCad 库。
 */

import fs from "node:fs";
import path from "node:path";

import { KicadLibrary, findKicadLibraries } from "../src/hardware/kicadLibrary";
import { BUILTIN_PARTS } from "../src/hardware/builtinParts";

function argValue(args: string[], flag: string): string | null {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] ?? null : null;
}

function main(): void {
  const args = process.argv.slice(2);
  const paths = findKicadLibraries({
    symbols: argValue(args, "--symbols") ?? undefined,
    footprints: argValue(args, "--footprints") ?? undefined,
  });
  if (!paths) {
    console.error("未找到 KiCad 库目录：请安装 KiCad，或用 --symbols / --footprints 指定。");
    process.exitCode = 2;
    return;
  }

  console.log(`symbols  : ${paths.symbols}`);
  console.log(`footprints: ${paths.footprints}\n`);

  const lib = new KicadLibrary(paths);
  let failures = 0;
  const rows: Array<Record<string, unknown>> = [];

  for (const part of BUILTIN_PARTS) {
    const detail = lib.read(part.symbol);
    const footprintExists = lib.hasFootprint(part.footprint);
    const mismatches: string[] = [];

    if (!detail) mismatches.push(`symbol 缺失 ${part.symbol}`);
    if (!footprintExists) mismatches.push(`footprint 缺失 ${part.footprint}`);
    if (detail && !detail.pins.length) mismatches.push("symbol 存在但解析不到引脚");
    if (detail && part.expectedPins) {
      const numbers = new Set(detail.pins.map((pin) => pin.number));
      for (const number of part.expectedPins) {
        if (!numbers.has(number)) mismatches.push(`提示词写了 pin ${number}，官方库没有该引脚`);
      }
    }
    if (mismatches.length) failures += 1;

    rows.push({
      name: part.name,
      symbol: part.symbol,
      footprint: part.footprint,
      symbolOk: Boolean(detail),
      footprintOk: footprintExists,
      pins: detail?.pinCount ?? 0,
      extends: detail?.extendsChain ?? [],
      mismatches,
    });

    const status = mismatches.length ? "FAIL" : "ok  ";
    console.log(
      `${status} ${part.name.padEnd(18)} pins=${String(detail?.pinCount ?? 0).padStart(3)}  ${part.symbol}`,
    );
    for (const item of mismatches) console.log(`       - ${item}`);
    if (detail && part.expectedPins?.length && detail.pins.length) {
      const sample = detail.pins
        .filter((pin) => part.expectedPins?.includes(pin.number))
        .map((pin) => `${pin.number}=${pin.name}`)
        .join(", ");
      if (sample) {
        const parent = detail.extendsChain.length ? `（extends ${detail.extendsChain.join("<-")}）` : "";
        console.log(`       引脚: ${sample}${parent}`);
      }
    }
  }

  console.log(`\n合计 ${BUILTIN_PARTS.length} 项，失败 ${failures} 项`);

  // 放 data/（已 gitignore），避免把生成物提交进仓库
  const reportPath = path.join(process.cwd(), "data", "kicad-catalog-probe.json");
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify({ library: paths, rows }, null, 2), "utf8");
  console.log(`报告：${reportPath}`);
  if (failures) process.exitCode = 1;
}

main();
