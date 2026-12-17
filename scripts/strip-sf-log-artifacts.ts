// 一次性清理：把历史结果/对话正文里的构建·测试日志（*.log）产物行去掉。
//
// 产品面向用户只展示可烧录产物（bin/elf/json/文档），日志属于内部证据。
// 新代码已在 mapPlanArtifacts 里过滤；本脚本修补历史数据。
//
// 用法：npx tsx scripts/strip-sf-log-artifacts.ts [--dry-run]

import fs from "node:fs";
import mysql from "mysql2/promise";
import Redis from "ioredis";

const dryRun = process.argv.includes("--dry-run");

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

function stripLogLines(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^-\s.*\.log\b/i.test(line))
    .join("\n");
}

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
  await redis.connect().catch(() => {});

  const [tasks] = await conn.query(
    `SELECT task_id, result FROM tasks WHERE executor = 'sf' AND result LIKE '%.log%'`,
  );
  let taskUpdated = 0;
  for (const row of tasks as Array<{ task_id: string; result: string }>) {
    const next = stripLogLines(String(row.result ?? ""));
    if (next === row.result) continue;
    if (!dryRun) await conn.execute("UPDATE tasks SET result = ? WHERE task_id = ?", [next, row.task_id]);
    taskUpdated += 1;
  }

  const [messages] = await conn.query(
    `SELECT m.id, m.conversation_id, m.content, c.user_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'ai' AND m.content LIKE '%.log%'
        AND m.content LIKE '%交付产物%'`,
  );
  let messageUpdated = 0;
  const cacheKeys = new Set<string>();
  for (const row of messages as Array<{ id: number; conversation_id: number; content: string; user_id: number }>) {
    const next = stripLogLines(String(row.content ?? ""));
    if (next === row.content) continue;
    if (!dryRun) await conn.execute("UPDATE messages SET content = ? WHERE id = ?", [next, row.id]);
    cacheKeys.add(`user:${row.user_id}:conv:msgs:${row.conversation_id}`);
    messageUpdated += 1;
  }

  if (!dryRun && cacheKeys.size) {
    try {
      await redis.del(...Array.from(cacheKeys));
    } catch {
      // 缓存不可用时忽略
    }
  }

  console.log(
    `done: tasks=${taskUpdated} messages=${messageUpdated} cacheKeys=${cacheKeys.size}${dryRun ? " (dry-run)" : ""}`,
  );
  await redis.quit().catch(() => {});
  await conn.end();
}

main().catch((err) => {
  console.error("清理失败:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
