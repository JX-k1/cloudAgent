/**
 * 任务卡补全探针：把一条历史消息跑一遍 hydrateTaskMessages，看补全后的卡片。
 *
 * `hydrateTaskMessages` 负责用 tasks.phases 与 SF 侧 pending_action 回填派发快照
 * （快照里 phases 为空，刷新后会一直显示“等待任务开始…”）。这里直接验证补全结果。
 *
 * 用法：
 *   npx tsx scripts/probe-hydrate.ts --message-id 458
 *   npx tsx scripts/probe-hydrate.ts                # 取最近一条 task_progress 消息
 *   npx tsx scripts/probe-hydrate.ts --message-id 458 --json
 *
 * 只读：SELECT 一条消息，不写库。
 */

import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL, getPool } from "../src/db/connection";
import { hydrateTaskMessages } from "../src/server/routes/conversations";

interface Args {
  messageId: number;
  json: boolean;
  help: boolean;
}

function usage(): string {
  return [
    "用法：npx tsx scripts/probe-hydrate.ts [选项]",
    "",
    "  --message-id <id>  要补全的消息 id（默认取最近一条 task_progress 消息）",
    "  --json             输出补全后的完整消息体",
    "  -h, --help         显示本帮助",
  ].join("\n");
}

function parseArgs(argv: string[]): Args {
  const args: Args = { messageId: 0, json: false, help: false };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--message-id": {
        const value = Number(next());
        if (Number.isFinite(value) && value > 0) args.messageId = Math.trunc(value);
        break;
      }
      case "--json":
        args.json = true;
        break;
      case "-h":
      case "--help":
        args.help = true;
        break;
      default:
        if (flag.startsWith("--")) console.warn(`未知参数：${flag}`);
    }
  }
  return args;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }

  await initMySQL(loadConfig().mysql);
  const pool = getPool();

  let row: any = null;
  if (args.messageId) {
    const [rows] = await pool.query("SELECT id, role, content FROM messages WHERE id = ?", [args.messageId]);
    row = (rows as any[])[0] ?? null;
    if (!row) {
      console.error(`messages 里没有 id=${args.messageId}`);
      return 2;
    }
  } else {
    const [rows] = await pool.query(
      "SELECT id, role, content FROM messages WHERE content LIKE ? ORDER BY id DESC LIMIT 1",
      ['%"task_progress"%'],
    );
    row = (rows as any[])[0] ?? null;
    if (!row) {
      console.error('messages 里没有 task_progress 消息（用 --message-id 指定）');
      return 2;
    }
    console.log(`(未指定 --message-id，取最近一条：id=${row.id})`);
  }

  const out = await hydrateTaskMessages([{ id: row.id, role: row.role, content: row.content }]);
  const data = JSON.parse(out[0].content);

  if (data?.type !== "task_progress") {
    console.log(`消息 ${row.id} 不是 task_progress（type=${data?.type ?? "(无)"}），补全不会改动它`);
    return 0;
  }

  console.log(
    `消息 ${row.id} · status: ${data.task?.status} | phases: ${Array.isArray(data.phases) ? data.phases.length : 0} | result 长度: ${String(data.task?.result || "").length}`,
  );
  console.log(`first phase: ${JSON.stringify(data.phases?.[0] ?? null)}`);
  if (args.json) console.log(JSON.stringify(data, null, 2));
  return 0;
}

const code = await main().catch((err) => {
  console.error(err);
  return 1;
});
await closeMySQL().catch(() => {});
process.exit(code);
