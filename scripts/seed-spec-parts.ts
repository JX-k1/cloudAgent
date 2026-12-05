#!/usr/bin/env tsx
/**
 * 把 data/spec-parts-seed.json 幂等导入后台「硬件器件目录」。
 *
 * 为什么需要：器件目录存在 MySQL 里，本地开发库的记录不会随镜像带到线上；
 * 线上第一次部署或换库后跑一次即可。重复执行不会产生重复行（按 lib_id 匹配）。
 *
 * 行为：
 *   - 已存在（同 lib_id）：更新名称/封装/分类/优先级/描述/关键词/引脚，**保留**原有启用状态；
 *     种子是 verified 而库里没通过过时，补写 verify_status=ok（引脚未变的前提下）并启用。
 *   - 不存在：新建，并按种子写入 verify_status / enabled。
 *
 * 用法：
 *   npm run kicad:spec-parts-seed
 *   npm run kicad:spec-parts-seed -- --file data/spec-parts-seed.json
 *   docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
 *     npx tsx scripts/seed-spec-parts.ts
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

import { loadConfig } from "../src/config";
import { getPool, initMySQL } from "../src/db/connection";
import {
  createSpecPart,
  markSpecPartVerified,
  updateSpecPart,
} from "../src/db/hardwareSpecParts";
import type { SpecPartSeed } from "./export-spec-parts";

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index < 0) return null;
  const next = process.argv[index + 1];
  return next && !next.startsWith("--") ? next : null;
}

interface ExistingRow {
  id: number;
  lib_id: string;
  enabled: number;
  verify_status: string;
}

export function readSeed(file: string): SpecPartSeed {
  const text = fs.readFileSync(file, "utf8");
  const parsed = JSON.parse(text) as SpecPartSeed;
  if (!parsed || !Array.isArray(parsed.parts)) {
    throw new Error("种子文件格式不正确：缺少 parts 数组");
  }
  return parsed;
}

async function main(): Promise<void> {
  const file = path.resolve(argValue("--file") ?? path.join("data", "spec-parts-seed.json"));
  if (!fs.existsSync(file)) {
    console.error(`找不到种子文件 ${file}，请先执行 npm run kicad:spec-parts-export`);
    process.exit(1);
  }
  const seed = readSeed(file);

  const config = loadConfig();
  await initMySQL(config.mysql);
  const pool = getPool();

  let created = 0;
  let updated = 0;
  let enabledNow = 0;
  const skipped: Array<{ libId: string; reason: string }> = [];

  for (const part of seed.parts) {
    const libId = String(part.libId ?? "").trim();
    if (!libId || !libId.includes(":")) {
      skipped.push({ libId: libId || "(空)", reason: "libId 不合法" });
      continue;
    }
    if (!Array.isArray(part.pins) || part.pins.length === 0) {
      skipped.push({ libId, reason: "没有引脚，跳过（避免建出空器件）" });
      continue;
    }

    const [rows] = await pool.execute(
      "SELECT id, lib_id, enabled, verify_status FROM hardware_spec_parts WHERE lib_id = ? LIMIT 1",
      [libId],
    );
    const existing = (rows as ExistingRow[])[0];

    if (existing) {
      await updateSpecPart(existing.id, {
        name: part.name,
        footprint: part.footprint,
        kind: part.kind,
        priority: part.priority,
        description: part.description,
        keywords: part.keywords,
        // 老种子没有 integration 字段：不要用它把后台已填的说明清空
        ...(part.integration !== undefined ? { integration: part.integration } : {}),
        pins: part.pins,
      });
      updated += 1;
      // 种子里是已验证、库里还没通过 → 补写验证结果并启用
      if (part.verifyStatus === "ok" && existing.verify_status !== "ok") {
        await markSpecPartVerified(existing.id, { ok: true });
        if (part.enabled === 1 && existing.enabled !== 1) {
          await updateSpecPart(existing.id, { enabled: true });
          enabledNow += 1;
        }
      }
      continue;
    }

    const createdRow = await createSpecPart({
      name: part.name,
      libId,
      footprint: part.footprint,
      kind: part.kind,
      priority: part.priority,
      description: part.description,
      keywords: part.keywords,
      integration: part.integration ?? null,
      pins: part.pins,
      source: "manual",
      enabled: 0,
    });
    created += 1;
    if (part.verifyStatus === "ok") {
      await markSpecPartVerified(createdRow.id, { ok: true });
      if (part.enabled === 1) {
        await updateSpecPart(createdRow.id, { enabled: true });
        enabledNow += 1;
      }
    }
  }

  console.log(
    `导入完成：新建 ${created}，更新 ${updated}，本次启用 ${enabledNow}，跳过 ${skipped.length}`,
  );
  for (const item of skipped) {
    console.log(`  跳过 ${item.libId}：${item.reason}`);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("导入失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
