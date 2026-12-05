#!/usr/bin/env tsx
/**
 * 导出后台「硬件器件目录」为可移植的种子文件（data/spec-parts-seed.json）。
 *
 * 用途：本地开发库录入的器件（自建模组等）不会自动出现在线上 MySQL；
 * 发版前导出一次，线上用 `npm run kicad:spec-parts-seed` 幂等导入。
 *
 * 用法：
 *   npm run kicad:spec-parts-export
 *   npm run kicad:spec-parts-export -- --out data/my-seed.json
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

import { loadConfig } from "../src/config";
import { getPool, initMySQL } from "../src/db/connection";

export interface SpecPartSeed {
  version: 1;
  generatedAt: string;
  parts: Array<{
    libId: string;
    name: string;
    footprint: string;
    kind: string;
    priority: number;
    description: string | null;
    keywords: string | null;
    /** 内部已集成/应用说明（老种子可能没有这个字段） */
    integration?: string | null;
    pins: Array<{ number: string; name: string }>;
    verifyStatus: string;
    enabled: number;
  }>;
}

/** 解析 pins_json：兼容数组与字符串两种存储形态 */
export function parseSeedPins(raw: unknown): Array<{ number: string; name: string }> {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const pins: Array<{ number: string; name: string }> = [];
  for (const item of value) {
    const number = String((item as { number?: unknown })?.number ?? "").trim();
    if (!number) continue;
    const name = String((item as { name?: unknown })?.name ?? "").trim();
    pins.push({ number, name });
  }
  return pins;
}

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index < 0) return null;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : null;
}

async function main(): Promise<void> {
  const config = loadConfig();
  await initMySQL(config.mysql);
  const [rows] = await getPool().query(
    `SELECT lib_id, name, footprint, kind, priority, description, keywords, integration,
            pins_json, verify_status, enabled
       FROM hardware_spec_parts
      WHERE lib_id <> ''
      ORDER BY lib_id ASC`,
  );

  const seed: SpecPartSeed = {
    version: 1,
    generatedAt: new Date().toISOString(),
    parts: (rows as Array<Record<string, unknown>>).map((row) => ({
      libId: String(row.lib_id ?? ""),
      name: String(row.name ?? ""),
      footprint: String(row.footprint ?? ""),
      kind: String(row.kind ?? "other"),
      priority: Number(row.priority ?? 100) || 100,
      description: row.description ? String(row.description) : null,
      keywords: row.keywords ? String(row.keywords) : null,
      integration: row.integration ? String(row.integration) : null,
      pins: parseSeedPins(row.pins_json),
      verifyStatus: String(row.verify_status ?? "unknown"),
      enabled: Number(row.enabled ?? 0) ? 1 : 0,
    })),
  };

  const out = path.resolve(argValue("--out") ?? path.join("data", "spec-parts-seed.json"));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(seed, null, 2)}\n`, "utf8");
  const withPins = seed.parts.filter((part) => part.pins.length > 0).length;
  console.log(`已导出 ${seed.parts.length} 个器件（其中 ${withPins} 个带引脚）→ ${out}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("导出失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
