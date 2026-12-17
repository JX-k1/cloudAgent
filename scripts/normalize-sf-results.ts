// 一次性规整：SF 结果/正文里的内网链接、旧下载提示与产物数量。
//
// 历史终态结果是在“公网深链/日志过滤”之前生成的，可能含：
//   - 内网 192.168.x 链接（外部不可达）
//   - 「需登录平台下载」旧提示
//   - 交付产物（N）与实际行数不一致（日志被隐藏后）
// 本脚本按当前口径重写这些文本。幂等，可重复执行。
//
// 用法：npx tsx scripts/normalize-sf-results.ts [--dry-run]

import fs from "node:fs";
import mysql from "mysql2/promise";
import Redis from "ioredis";
import { stripInternalLinks } from "../src/executors/sf/mapping";

const dryRun = process.argv.includes("--dry-run");

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of fs.readFileSync(".env", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) env[match[1]] = match[2];
  }
  return env;
}

/** 交付产物（N）的 N 与后续 “- ” 行数对齐 */
function fixArtifactCount(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let headerIndex = -1;
  const flush = () => {
    if (headerIndex < 0) return;
    let count = 0;
    for (let i = headerIndex + 1; i < out.length; i += 1) {
      if (/^-\s/.test(out[i])) count += 1;
    }
    out[headerIndex] = `交付产物（${count}）：`;
    headerIndex = -1;
  };
  for (const line of lines) {
    if (/^交付产物（\d+）：/.test(line)) {
      out.push(line);
      headerIndex = out.length - 1;
      continue;
    }
    if (headerIndex >= 0 && !/^-\s/.test(line)) flush();
    out.push(line);
  }
  flush();
  return out.join("\n");
}

function normalize(text: string): string {
  const cleaned = stripInternalLinks(text)
    .split("\n")
    .filter(
      (line) =>
        !/^-\s.*\.log\b/i.test(line) &&
        !/^平台任务：/.test(line) &&
        !/^代码分支：/.test(line) &&
        !/^合并请求：/.test(line),
    )
    .map((line) =>
      line.replace(/（可在任务卡「交付产物」下载）/g, "").replace(/（需登录平台下载）/g, ""),
    )
    .join("\n")
    .replace(/^交付计划已完成（acceptedAt=[^）]*）$/gm, "全部任务已完成并通过独立审查，代码已合入主干。")
    .replace(/^合入状态：已合入$/gm, "合入状态：已合入主干");
  let out = fixArtifactCount(cleaned.trim());
  if (/交付产物（/.test(out) && !/下载：产品空间/.test(out)) {
    out += "\n下载：产品空间 →「软件固件」页（主件可直接烧录）";
  }
  return out;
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
    `SELECT task_id, result FROM tasks
      WHERE executor = 'sf' AND result IS NOT NULL
        AND (result LIKE '%192.168.%' OR result LIKE '%需登录平台下载%' OR result LIKE '%.log%'
             OR result LIKE '%交付产物（%')`,
  );
  let taskUpdated = 0;
  for (const row of tasks as Array<{ task_id: string; result: string }>) {
    const next = normalize(String(row.result));
    if (next === row.result) continue;
    if (!dryRun) await conn.execute("UPDATE tasks SET result = ? WHERE task_id = ?", [next, row.task_id]);
    taskUpdated += 1;
  }

  const [messages] = await conn.query(
    `SELECT m.id, m.conversation_id, m.content, c.user_id
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'ai'
        AND (m.content LIKE '%192.168.%' OR m.content LIKE '%需登录平台下载%' OR m.content LIKE '%.log%'
             OR m.content LIKE '%交付产物（%')`,
  );
  let messageUpdated = 0;
  const cacheKeys = new Set<string>();
  for (const row of messages as Array<{ id: number; conversation_id: number; content: string; user_id: number }>) {
    const next = normalize(String(row.content));
    if (next === row.content) continue;
    if (!dryRun) await conn.execute("UPDATE messages SET content = ? WHERE id = ?", [next, row.id]);
    cacheKeys.add(`user:${row.user_id}:conv:msgs:${row.conversation_id}`);
    messageUpdated += 1;
  }
  if (!dryRun && cacheKeys.size) await redis.del(...Array.from(cacheKeys)).catch(() => {});

  console.log(
    `done: tasks=${taskUpdated} messages=${messageUpdated} cacheKeys=${cacheKeys.size}${dryRun ? " (dry-run)" : ""}`,
  );
  await redis.quit().catch(() => {});
  await conn.end();
}

main().catch((err) => {
  console.error("规整失败:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
