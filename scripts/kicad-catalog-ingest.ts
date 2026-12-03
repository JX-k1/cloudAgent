#!/usr/bin/env tsx
/**
 * 器件目录 ingest：从已安装的 KiCad 官方库派生「可入库的器件定义」。
 *
 * 这是「不再手工录入 pins/footprint」的入口：
 *   - 按需求关键词离线检索全库候选（不需要联网、不依赖供应商接口）
 *   - 抽取引脚（沿 extends 派生符号解析）+ 解析 footprint（含 KiCad 跨版本改名）
 *   - 输出 JSON 快照（含 catalogVersion），供后台导入 / 回滚基线 / 测试夹具
 *
 * 用法：
 *   npm run kicad:catalog-ingest -- --query "humidity sensor" --limit 10
 *   npm run kicad:catalog-ingest -- --ids "Device:R,RF_Module:ESP32-S3-WROOM-1"
 *   npm run kicad:catalog-ingest -- --batch            # 现有提示词里的 15 项基线
 *   npm run kicad:catalog-ingest -- --query "usb-c" --out data/my.json
 *
 * 退出码：0 成功；1 有 symbol 找不到；2 未找到 KiCad 库。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  KicadLibrary,
  findKicadLibraries,
  type KicadLibPin,
} from "../src/hardware/kicadLibrary";
import { BUILTIN_PARTS } from "../src/hardware/builtinParts";

interface IngestEntry {
  name: string;
  libId: string;
  description: string;
  keywords: string;
  /** 解析后可用的 footprint id；解析不出来为 null（需要人工补） */
  footprint: string | null;
  /** symbol 自带的 footprint 属性（可能为旧版本名字） */
  footprintHint: string;
  footprintExists: boolean;
  pins: KicadLibPin[];
  pinCount: number;
  /** 非空表示引脚来自父符号 */
  extends: string[];
}

function argValue(args: string[], flag: string): string | null {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] ?? null : null;
}

function help(): void {
  console.log(
    [
      "用法：npm run kicad:catalog-ingest -- <选项>",
      "",
      "  --query <关键词>   离线检索 KiCad 官方库，取回候选并抽取引脚",
      "  --ids <lib:name>   指定器件（逗号分隔）",
      "  --batch            导出提示词里现有 15 项基线",
      "  --limit <n>        --query 时最多返回多少个候选（默认 10）",
      "  --out <file>       输出路径（默认 data/kicad-catalog-ingest.json）",
      "  --symbols <dir>    指定 symbol 库目录（默认自动探测）",
      "  --footprints <dir> 指定 footprint 库目录（默认自动探测）",
    ].join("\n"),
  );
}

/** 从任意一个 .kicad_sym 文件头读库格式版本，写进快照便于回溯 */
function readFormatVersion(symbolsDir: string): string | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(symbolsDir).filter((name) => name.endsWith(".kicad_sym"));
  } catch {
    return null;
  }
  const file = files.sort().find((name) => name !== "");
  if (!file) return null;
  try {
    const head = fs.readFileSync(path.join(symbolsDir, file), "utf8").slice(0, 400);
    const match = head.match(/\(version\s+(\d+)\)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    help();
    return;
  }

  const query = argValue(args, "--query");
  const idsArg = argValue(args, "--ids");
  const batch = args.includes("--batch");
  const limit = Number(argValue(args, "--limit") ?? 10) || 10;
  const outPath = path.resolve(
    argValue(args, "--out") ?? path.join(process.cwd(), "data", "kicad-catalog-ingest.json"),
  );

  if (!query && !idsArg && !batch) {
    help();
    process.exitCode = 1;
    return;
  }

  const paths = findKicadLibraries({
    symbols: argValue(args, "--symbols") ?? undefined,
    footprints: argValue(args, "--footprints") ?? undefined,
  });
  if (!paths) {
    console.error("未找到 KiCad 库目录：请安装 KiCad，或用 --symbols / --footprints 指定。");
    process.exitCode = 2;
    return;
  }

  const lib = new KicadLibrary(paths);
  const entries: IngestEntry[] = [];
  const missing: string[] = [];

  const pushDetail = (detail: ReturnType<KicadLibrary["read"]>, footprintOverride?: string) => {
    if (!detail) return;
    const hint = detail.footprintHint;
    const resolved = footprintOverride
      ? lib.resolveFootprint(footprintOverride) ?? footprintOverride
      : hint
        ? lib.resolveFootprint(hint)
        : null;
    entries.push({
      name: detail.name,
      libId: detail.libId,
      description: detail.description,
      keywords: detail.keywords,
      footprint: resolved,
      footprintHint: hint,
      footprintExists: resolved ? lib.hasFootprint(resolved) : false,
      pins: detail.pins,
      pinCount: detail.pinCount,
      extends: detail.extendsChain,
    });
  };

  if (batch) {
    for (const part of BUILTIN_PARTS) {
      const detail = lib.read(part.symbol);
      if (!detail) {
        missing.push(part.symbol);
        continue;
      }
      const entry = {
        name: part.name,
        libId: detail.libId,
        description: detail.description,
        keywords: detail.keywords,
        footprint: part.footprint,
        footprintHint: detail.footprintHint,
        footprintExists: lib.hasFootprint(part.footprint),
        pins: detail.pins,
        pinCount: detail.pinCount,
        extends: detail.extendsChain,
      };
      entries.push(entry);
      if (!entry.footprintExists) missing.push(part.footprint);
    }
  } else if (idsArg) {
    const ids = idsArg
      .split(/[,;\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    for (const id of ids) {
      const detail = lib.read(id);
      if (!detail) {
        missing.push(id);
        continue;
      }
      pushDetail(detail);
    }
  } else if (query) {
    const candidates = lib.search(query, limit);
    console.log(`检索「${query}」：${candidates.length} 个候选\n`);
    for (const meta of candidates) {
      pushDetail(lib.read(meta.libId));
    }
  }

  entries.sort((a, b) => a.libId.localeCompare(b.libId) || a.name.localeCompare(b.name));
  const catalogVersion = crypto
    .createHash("sha256")
    .update(JSON.stringify(entries))
    .digest("hex")
    .slice(0, 16);

  const snapshot = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    library: {
      symbols: paths.symbols,
      footprints: paths.footprints,
      formatVersion: readFormatVersion(paths.symbols),
    },
    query: query ?? null,
    catalogVersion,
    entries,
    missing,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), "utf8");

  for (const entry of entries) {
    const flags = [
      entry.footprint ? "" : "未指定 footprint（需人工补充）",
      entry.footprint && !entry.footprintExists ? "footprint 文件不存在" : "",
      entry.extends.length ? `extends ${entry.extends.join("<-")}` : "",
      entry.pinCount ? "" : "0 引脚",
    ]
      .filter(Boolean)
      .join("；");
    console.log(
      `· ${entry.libId}  pins=${entry.pinCount}  footprint=${entry.footprint ?? "（无）"}` +
        (flags ? `  ⚠ ${flags}` : ""),
    );
    if (entry.description) console.log(`  ${entry.description.slice(0, 90)}`);
  }

  console.log(
    `\n共 ${entries.length} 项，catalogVersion=${catalogVersion}` +
      (missing.length ? `，缺失 ${missing.length} 项：${missing.join(", ")}` : ""),
  );
  console.log(`快照：${outPath}`);
  if (missing.length) process.exitCode = 1;
}

main();
