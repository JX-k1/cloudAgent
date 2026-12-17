// 一次性回填：为已完成的 SF 任务补一条对话正文。
//
// 背景：轮询器异步终态时旧代码不写助手消息（只有 chat 的 SSE 分支会写），
// 导致“任务卡已完成、对话里没有正文”。新代码在终态时已自动补；
// 本脚本用于修补历史任务（幂等：已存在同任务正文时跳过）。
//
// 用法：npx tsx scripts/backfill-sf-completions.ts [--dry-run]

import fs from "node:fs";
import mysql from "mysql2/promise";
import Redis from "ioredis";
import { stripInternalLinks } from "../src/executors/sf/mapping";

interface Row {
  task_id: string;
  task_name: string;
  status: string;
  result: string | null;
  conversation_id: number;
  user_id: number;
  plan_id: string | null;
  issue_id: string;
  project_id: string;
}

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

const dryRun = process.argv.includes("--dry-run");

async function main(): Promise<void> {
  const env = loadEnv();
  const conn = await mysql.createConnection({
    host: env.MYSQL_HOST || "127.0.0.1",
    port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER,
    password: env.MYSQL_PASSWORD,
    database: env.MYSQL_DATABASE,
    timezone: "+08:00",
    dateStrings: true,
  });
  const redis = new Redis({
    host: env.REDIS_HOST || "127.0.0.1",
    port: Number(env.REDIS_PORT || 6379),
    password: env.REDIS_PASSWORD || undefined,
    db: Number(env.REDIS_DB || 0),
    lazyConnect: true,
    retryStrategy: () => null,
  });
  redis.on("error", () => {});

  const [rows] = await conn.query(
    `SELECT t.task_id, t.task_name, t.status, t.result, t.conversation_id, c.user_id,
            l.plan_id, l.issue_id, l.project_id
       FROM tasks t
       JOIN conversations c ON c.id = t.conversation_id
       JOIN sf_task_links l ON l.task_id = t.task_id
      WHERE t.status IN ('completed', 'failed')
        AND t.conversation_id IS NOT NULL
      ORDER BY t.created_at ASC`,
  );

  let inserted = 0;
  let skipped = 0;
  for (const row of rows as Row[]) {
    const label = row.status === "failed" ? "执行失败" : "已完成";
    const marker = `任务${label}：${row.task_name}`;
    const [exists] = await conn.execute(
      `SELECT id FROM messages WHERE conversation_id = ? AND role = 'ai' AND content LIKE ? LIMIT 1`,
      [row.conversation_id, `%${marker}%`],
    );
    if ((exists as unknown[]).length) {
      skipped += 1;
      continue;
    }
    let text = marker.trim();
    if (row.result) {
      const body = stripInternalLinks(String(row.result).slice(0, 1500))
        .split("\n")
        .filter(
          (line) =>
            !/^-\s.*\.log\b/i.test(line) &&
            !/^平台任务：/.test(line) &&
            !/^代码分支：/.test(line) &&
            !/^合并请求：/.test(line),
        )
        .join("\n")
        .replace(/（可在任务卡「交付产物」下载）/g, "")
        .replace(/（需登录平台下载）/g, "");
      text += `\n\n${body}`;
      if (/交付产物（/.test(body) && !/下载：产品空间/.test(body)) {
        text += "\n下载：产品空间 →「软件固件」页（主件可直接烧录）";
      }
    }
    if (dryRun) {
      console.log(`[dry-run] ${row.task_id} → conv ${row.conversation_id}: ${text.slice(0, 90)}…`);
      inserted += 1;
      continue;
    }
    await conn.execute("INSERT INTO messages (conversation_id, role, content) VALUES (?, 'ai', ?)", [
      row.conversation_id,
      text,
    ]);
    try {
      await redis.connect().catch(() => {});
      await redis.del(`user:${row.user_id}:conv:msgs:${row.conversation_id}`);
    } catch {
      // Redis 不可用时跳过缓存失效（最坏 1h 后自然过期）
    }
    inserted += 1;
    console.log(`补齐 ${row.task_id} → conv ${row.conversation_id}`);
  }

  console.log(`done: inserted=${inserted} skipped=${skipped}${dryRun ? " (dry-run)" : ""}`);
  await redis.quit().catch(() => {});
  await conn.end();
}

main().catch((err) => {
  console.error("回填失败:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
