/**
 * 任务数据探针：打印 tasks 与 sf_task_links 的落库状态。
 *
 * 排查“任务卡刷新后没进度 / 待办按钮不出现”时用，确认 phases 是否已增量落库、
 * SF 侧 pending_action 是否还挂着。
 *
 * 用法：
 *   npx tsx scripts/probe-task.ts --task-id sfdb8e506b881e47d0b840ba9505181516
 *   npx tsx scripts/probe-task.ts --latest          # 取最近更新的 SF 任务
 *   npx tsx scripts/probe-task.ts --task-id <id> --json
 *
 * 只读：全部是 SELECT，不会改库。
 */

import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL, getPool } from "../src/db/connection";
import { getTask } from "../src/db/tasks";
import { getSfTaskLink } from "../src/db/sfTaskLinks";

interface Args {
  taskId: string;
  latest: boolean;
  json: boolean;
  help: boolean;
}

function usage(): string {
  return [
    "用法：npx tsx scripts/probe-task.ts (--task-id <id> | --latest) [--json]",
    "",
    "  --task-id <id>   要查的本地任务 id（tasks.task_id）",
    "  --latest         不指定 id 时，取最近更新的一条 SF 任务",
    "  --json           额外输出 tasks / sf_task_links 的完整行",
    "  -h, --help       显示本帮助",
  ].join("\n");
}

function parseArgs(argv: string[]): Args {
  const args: Args = { taskId: "", latest: false, json: false, help: false };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--task-id":
        args.taskId = next();
        break;
      case "--latest":
        args.latest = true;
        break;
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

  let taskId = args.taskId;
  if (!taskId && !args.latest) {
    console.error("缺少 --task-id（或用 --latest 取最近一条）\n");
    console.error(usage());
    return 2;
  }

  await initMySQL(loadConfig().mysql);

  if (!taskId) {
    const [rows] = await getPool().query(
      "SELECT task_id FROM sf_task_links ORDER BY last_poll_at DESC, updated_at DESC LIMIT 1",
    );
    taskId = (rows as any[])?.[0]?.task_id || "";
    if (!taskId) {
      console.error("sf_task_links 里没有任务");
      return 2;
    }
  }

  const [task, link] = await Promise.all([getTask(taskId), getSfTaskLink(taskId)]);
  console.log(`task_id: ${taskId}`);
  if (!task) {
    console.log("tasks: (未找到)");
  } else {
    const phases = (task as any).phases;
    console.log(
      `tasks.status: ${task.status} | phases: ${Array.isArray(phases) ? `array(${phases.length})` : typeof phases}`,
    );
  }
  if (!link) {
    console.log("sf_task_links: (未找到)");
  } else {
    const label = String(link.pending_payload?.label || "").slice(0, 60);
    console.log(
      `link.poll_state: ${link.poll_state} | pending_action: ${link.pending_action || "(无)"} | label: ${label || "-"}`,
    );
  }

  if (args.json) {
    console.log("\n--- tasks ---");
    console.log(JSON.stringify(task, null, 2));
    console.log("\n--- sf_task_links ---");
    console.log(JSON.stringify(link, null, 2));
  }
  return 0;
}

const code = await main().catch((err) => {
  console.error(err);
  return 1;
});
await closeMySQL().catch(() => {});
process.exit(code);
