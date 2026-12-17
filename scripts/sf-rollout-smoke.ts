/**
 * SF 灰度首单验证（plan 模式，走真实派发 + 真实轮询器，不经过 HTTP/LLM）。
 *
 * 用途：把目标用户的软件需求真正派一单到 Software Factory，
 * 跟到终态，用来验证「配置 → 灰度分桶 → 开通客户 → 建计划 → 总指挥拆解 → 实施/审查/合流 → 验收」整条链路。
 *
 * 用法（先配好 .env 里的 SF_*，然后）：
 *   npx tsx scripts/sf-rollout-smoke.ts --user-id 5 --title "[灰度] 首单验证"
 *   npx tsx scripts/sf-rollout-smoke.ts --user-id 5 --timeout 1200 --wait-action 1
 *
 * 选项：
 *   --user-id <id>        必填；灰度白名单里的 cloudAgent 用户
 *   --title <text>        任务标题（默认带时间戳）
 *   --content <text>      需求正文；默认给一段"只读、不改代码"的安全需求
 *   --timeout <seconds>   等待终态的上限（默认 900）
 *   --interval <seconds>  轮询间隔（默认 8，脚本自己调 pollSfLinkOnce，不依赖后台 poller）
 *   --wait-action 1       遇到人工待办（plan_ready/plan_review/plan_blocked）时停下来打印，不自动 accept
 *   --accept              计划 ready 时自动走生产动作 plan_accept（跑完整生命周期）
 *
 * 纪律：不打印密钥；任务标题带 `[灰度]` 前缀便于平台侧识别。
 */

import "dotenv/config";

import { startRemoteTask } from "../src/executors/dispatch";
import { loadConfig } from "../src/config";
import { initMySQL } from "../src/db/connection";
import { createConversation } from "../src/db/conversations";
import { createTask, getTask } from "../src/db/tasks";
import { getSfTaskLink } from "../src/db/sfTaskLinks";
import { getSfBinding } from "../src/db/sfBindings";
import { pollSfLinkOnce } from "../src/executors/sf/poller";
import { resolveSfBackend } from "../src/executors/sf/backend";
import { maskKey } from "../src/executors/sf/secrets";

interface Args {
  userId: number;
  title: string;
  content: string;
  timeoutSec: number;
  intervalSec: number;
  waitAction: boolean;
  accept: boolean;
}

function parseArgs(argv: string[]): Args {
  const stamp = new Date().toISOString().slice(0, 19);
  const args: Args = {
    userId: 0,
    title: `[灰度] plan 首单验证 ${stamp}`,
    content: "",
    timeoutSec: 900,
    intervalSec: 8,
    waitAction: false,
    accept: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--user-id":
        args.userId = Number(next());
        break;
      case "--title":
        args.title = next();
        break;
      case "--content":
        args.content = next();
        break;
      case "--timeout":
        args.timeoutSec = Number(next()) || 900;
        break;
      case "--interval":
        args.intervalSec = Math.max(3, Number(next()) || 8);
        break;
      case "--wait-action":
        args.waitAction = next() === "1" || next() === "true";
        break;
      case "--accept":
        args.accept = true;
        break;
      default:
        if (flag.startsWith("--")) console.warn(`未知参数：${flag}`);
    }
  }
  return args;
}

const TERMINAL = new Set(["completed", "failed", "timeout", "cancelled"]);

async function main() {
  const args = parseArgs(process.argv);
  if (!args.userId) {
    console.error("缺少 --user-id（灰度白名单里的 cloudAgent 用户）");
    process.exit(2);
  }

  const cfg = loadConfig();
  await initMySQL(cfg.mysql);
  console.log("=== SF 灰度首单验证 ===");
  console.log(`  基址          : ${cfg.sf.base}`);
  console.log(`  协作流程      : ${cfg.sf.collabFlow}（模板 ${cfg.sf.bundleTemplate}）`);
  console.log(`  收件箱流      : ${cfg.sf.inboxEnabled ? "开" : "关"}`);
  console.log(`  灰度白名单    : [${cfg.sf.rolloutUserIds.join(", ")}]  percent=${cfg.sf.rolloutPercent}`);

  const backend = await resolveSfBackend();
  console.log(`  SF 后端       : #${backend.id} ${backend.base_url}`);

  const conversation = await createConversation(args.userId, args.title);
  console.log(`  会话          : #${conversation.id}`);

  const content =
    args.content ||
    [
      "【已确认的需求简报 · 仅软件范围】",
      `任务：${args.title}`,
      "软件需求：在仓库 README.md 末尾追加一行纯文本 `cloudAgent 灰度首单验证（plan 模式）`，不改动其他文件。",
      "约束：只允许修改 README.md；不得改动源码与配置。",
      "验收标准：README.md 末尾新增该行；相对基线仅 README.md 变化；独立审查给出 pass。",
    ].join("\n");

  const taskId = `smoke-${Date.now().toString(36)}`;
  await createTask({
    taskId,
    conversationId: conversation.id,
    userId: args.userId,
    taskName: args.title,
    taskDescription: "SF 灰度首单验证（脚本发起，不经过对话 LLM）",
    userMessage: content,
    executor: "sf",
  });

  console.log(`\n[1] 派发（本地任务 ${taskId}）`);
  const started = await startRemoteTask({
    executorKind: "sf",
    taskName: args.title,
    taskDescription: "SF 灰度首单验证（脚本发起，不经过对话 LLM）",
    taskContent: content,
    userId: args.userId,
    conversationId: conversation.id,
    productId: null,
    timeoutMs: args.timeoutSec * 1000,
    requestTimeoutMs: cfg.sf.requestTimeoutMs,
    localTaskId: taskId,
    config: cfg,
  });

  if (!started.ok) {
    console.error(`  ✗ 派发失败：${started.error}`);
    process.exit(4);
  }
  console.log(`  ✓ 已派发  executor=${started.executor}  externalId=${started.externalId}`);
  for (const phase of started.seedPhases) console.log(`    · ${phase.phase_name}: ${phase.detail}`);

  const binding = await getSfBinding(args.userId);
  if (binding) console.log(`  客户工作区    : ${binding.sf_user_id}（key ${maskKey(binding.key_prefix ?? "")}）`);

  console.log(`\n[2] 跟随（每 ${args.intervalSec}s 调一次 pollSfLinkOnce，上限 ${args.timeoutSec}s）`);
  const deadline = Date.now() + args.timeoutSec * 1000;
  let last = "";
  while (Date.now() < deadline) {
    const poll = await pollSfLinkOnce(taskId).catch((err) => ({ ok: false, detail: String(err?.message || err) }));
    const task = await getTask(taskId);
    const link = await getSfTaskLink(taskId);
    const marker = `${task?.status}|${link?.pending_action ?? "-"}|${link?.pending_payload?.progress ?? "-"}`;
    const t = Math.round((Date.now() - (deadline - args.timeoutSec * 1000)) / 1000);
    if (marker !== last) {
      last = marker;
      console.log(
        `  t+${String(t).padStart(3)}s 本地=${task?.status ?? "?"} 待办=${link?.pending_action ?? "-"} ` +
          `进度=${String(link?.pending_payload?.progress ?? "-")} 总指挥=${String(link?.pending_payload?.coordinatorStatus ?? "-")}` +
          (poll.ok ? "" : `（同步提示：${poll.detail || "-"}）`),
      );
    }
    if (task && TERMINAL.has(task.status)) break;
    // 计划就绪 → 用生产动作 plan_accept 验收（等价于用户在待办里点"确认验收"）
    if (args.accept && link?.pending_action === "plan_ready") {
      const { handleSfAction } = await import("../src/executors/sf/actions");
      const accepted = await handleSfAction(taskId, "plan_accept").catch((err) => ({ ok: false, detail: String(err?.message || err) }));
      console.log(`\n  ✓ 自动验收（plan_accept）：ok=${accepted.ok} ${accepted.detail ?? ""}`);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      continue;
    }
    if (args.waitAction && link?.pending_action) {
      console.log(`\n  ⏸ 进入人工待办：${link.pending_action} — ${String(link.pending_payload?.label ?? "")}`);
      console.log("  按需在平台处理后，再运行本脚本或管理台「立即同步」即可继续。");
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, args.intervalSec * 1000));
  }

  const finalTask = await getTask(taskId);
  const finalLink = await getSfTaskLink(taskId);
  console.log("\n[3] 结果");
  console.log(`  本地任务状态 : ${finalTask?.status ?? "?"}`);
  if (finalTask?.result) console.log(`  结果文本     :\n${String(finalTask.result).split("\n").map((l) => `    ${l}`).join("\n")}`);
  if (finalLink) {
    console.log(`  计划/任务 ID : ${finalLink.plan_id ?? finalLink.issue_id}`);
    console.log(`  待办         : ${finalLink.pending_action ?? "-"}`);
    console.log(`  payload      : ${JSON.stringify(finalLink.pending_payload ?? {}).slice(0, 300)}`);
  }
  console.log("  提示：脚本不打印任何密钥；灰度验证任务标题带 [灰度] 前缀。");
}

main()
  .catch((err) => {
    console.error("灰度验证失败:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // 关掉 MySQL 连接池，否则脚本跟完终态也不退出
    const { closeMySQL } = await import("../src/db/connection");
    await closeMySQL().catch(() => {});
  });
