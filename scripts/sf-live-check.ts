/**
 * SF 生产联调检查（对齐平台 v0.7.23；只读为主，写操作必须 --write）。
 *
 * 与 sf-probe.ts 的区别：本脚本从交接包文件读取真实凭据（sfp_ / ingress / sfu_），
 * 不依赖 .env 与数据库，专门用于“上线前把真实平台链路跑一遍”。
 *
 * 用法：
 *   npx tsx scripts/sf-live-check.ts --base https://soft--…code.run \
 *     --sfp-file <sfp-key.txt> --ingress-file <ingress.txt> --sfu-file <sfu-key.txt> \
 *     --user-id <SF 客户 UUID> [--project DEMO01]
 *
 *   --write             建一个草稿任务（不 start），验证轻量建任务链路
 *   --write --plan      建并启动一条交付计划，等总指挥拆解出任务（≤120s）
 *   --write --plan --cancel  同上并在最后取消计划（自清理）
 *
 * 纪律：不打印任何密钥明文；写操作标题带 `[联调]` 前缀便于平台侧清理。
 */

import "dotenv/config";
import { readFileSync } from "node:fs";

import { SfError, readableSfError } from "../src/executors/sf/errors";
import { buildSfBrief } from "../src/executors/sf/mapping";
import { maskKey } from "../src/executors/sf/secrets";
import { sfRequest, type SfAdminAuth, type SfWorkspaceAuth } from "../src/executors/sf/client";

interface Args {
  base: string;
  sfpFile: string;
  ingressFile: string;
  sfuFile: string;
  userId: string;
  project: string;
  write: boolean;
  plan: boolean;
  cancel: boolean;
  goal: string;
  criteria: string;
  title: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: "",
    sfpFile: "",
    ingressFile: "",
    sfuFile: "",
    userId: "",
    project: "",
    write: false,
    plan: false,
    cancel: false,
    goal: "",
    criteria: "",
    title: `[联调] cloudAgent 派发检查 ${new Date().toISOString().slice(0, 19)}`,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--base":
        args.base = next();
        break;
      case "--sfp-file":
        args.sfpFile = next();
        break;
      case "--ingress-file":
        args.ingressFile = next();
        break;
      case "--sfu-file":
        args.sfuFile = next();
        break;
      case "--user-id":
        args.userId = next();
        break;
      case "--project":
        args.project = next();
        break;
      case "--title":
        args.title = next();
        break;
      case "--goal":
        args.goal = next();
        break;
      case "--criteria":
        args.criteria = next();
        break;
      case "--write":
        args.write = true;
        break;
      case "--plan":
        args.plan = true;
        break;
      case "--cancel":
        args.cancel = true;
        break;
      default:
        if (flag.startsWith("--")) console.warn(`未知参数：${flag}`);
    }
  }
  return args;
}

function readSecretFile(path: string, label: string, pattern?: RegExp): string {
  if (!path) return "";
  try {
    const raw = readFileSync(path, "utf8").trim();
    // 兼容“注释头 + 键值行”的交接包文件形态
    const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const candidate =
      lines.find((line) => (pattern ? pattern.test(line) : true) && !line.startsWith("#")) || "";
    return candidate.replace(/^["']|["']$/g, "").trim();
  } catch (err) {
    console.warn(`  ⚠ 读取 ${label} 失败：${(err as Error).message}`);
    return "";
  }
}

function ok(flag: boolean | null, label: string, detail = ""): void {
  const mark = flag === null ? "·" : flag ? "✓" : "✗";
  console.log(`  ${mark} ${label}${detail ? `  ${detail}` : ""}`);
}

async function step<T>(label: string, run: () => Promise<T>, describe: (data: T) => string): Promise<T | null> {
  try {
    const data = await run();
    ok(true, label, describe(data));
    return data;
  } catch (err) {
    ok(false, label, readableSfError(err));
    if (err instanceof SfError && err.status) console.log(`      HTTP ${err.status}${err.message ? ` · ${err.message}` : ""}`);
    return null;
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const base = (args.base || process.env.SF_BASE || "").trim().replace(/\/+$/, "");
  if (!base) {
    console.error("缺少基址：--base 或 SF_BASE");
    process.exit(2);
  }

  const sfp = readSecretFile(args.sfpFile, "sfp_", /^sfp_/);
  const ingress = readSecretFile(args.ingressFile, "入口令牌", /^[0-9a-f]{64}$/i);
  const sfu = readSecretFile(args.sfuFile, "sfu_", /^sfu_/);

  console.log(`SF 生产联调 · base=${base}`);
  console.log(
    `  凭据：sfp=${maskKey(sfp) || "(无)"} ingress=${maskKey(ingress) || "(无)"} sfu=${maskKey(sfu) || "(无)"}` +
      `  写入=${args.write ? "开启（不会 start）" : "关闭"}`,
  );

  const adminAuth: SfAdminAuth | null =
    sfp && ingress ? { kind: "admin", provisionKey: sfp, ingressToken: ingress } : null;
  const workspaceAuth: SfWorkspaceAuth | null = sfu ? { kind: "workspace", apiKey: sfu } : null;

  console.log("\n[1] 控制面健康");
  const health = await step(
    "GET /health",
    () => sfRequest<any>({ baseUrl: base, auth: { kind: "none" }, path: "/health", skipLog: true, maxRetries: 0, timeoutMs: 8000 }),
    (data) =>
      data?.releaseVersion
        ? `releaseVersion=${data.releaseVersion}`
        : `/health 返回非 JSON（公网入口是网关探针 "ok"）；版本请用内网基址 http://192.168.1.234:8183/health 查看`,
  );

  console.log("\n[2] 集成开通面（sfp_ + 入口令牌）");
  if (!adminAuth) {
    ok(null, "跳过", "未提供 sfp_ / 入口令牌");
  } else if (!args.userId) {
    ok(null, "跳过", "未提供 --user-id（SF 客户 UUID）");
  } else {
    await step(
      `GET /platform/provision/users/${args.userId.slice(0, 8)}…/api-keys`,
      () => sfRequest<any>({ baseUrl: base, auth: adminAuth, path: `/platform/provision/users/${args.userId}/api-keys` }),
      (data) => `keys=${(data?.keys ?? []).length}(${(data?.keys ?? []).map((k: any) => k.prefix).join(",")})`,
    );
    await step(
      "GET .../quota",
      () => sfRequest<any>({ baseUrl: base, auth: adminAuth, path: `/platform/provision/users/${args.userId}/quota` }),
      (data) =>
        `maxConcurrentRuns=${data?.maxConcurrentRuns ?? "null"} dailyRunLimit=${data?.dailyRunLimit ?? "null"} ` +
        `tokenDaily=${data?.dailyTokenLimit ?? "null"}`,
    );
  }

  console.log("\n[3] 工作区只读（sfu_）");
  if (!workspaceAuth) {
    ok(null, "跳过", "未提供 sfu_");
  } else {
    await step(
      "GET /web/factory-bundles/templates",
      () => sfRequest<any>({ baseUrl: base, auth: workspaceAuth, path: "/web/factory-bundles/templates" }),
      (data) => (data?.templates ?? data?.bundles ?? []).map((t: any) => t.slug || t.key || t.name).join(", "),
    );
  }

  const projects = workspaceAuth
    ? await step(
        "GET /web/projects",
        () => sfRequest<any>({ baseUrl: base, auth: workspaceAuth, path: "/web/projects" }),
        (data) => (data?.projects ?? []).map((p: any) => `${p.key ?? "-"}:${p.id}`).join(" | "),
      )
    : null;

  const projectList: any[] = projects?.projects ?? [];
  const chosen =
    projectList.find((p) => String(p.key ?? "").toUpperCase() === args.project.toUpperCase()) ||
    projectList.find((p) => String(p.key ?? "").toUpperCase() === "DEMO01") ||
    projectList[0];
  if (chosen) console.log(`  使用项目：${chosen.key} (${chosen.id})`);

  if (workspaceAuth && chosen) {
    console.log("\n[4] 项目内只读");
    await step(
      "GET /web/agents",
      () =>
        sfRequest<any>({
          baseUrl: base,
          auth: workspaceAuth,
          path: "/web/agents",
          projectId: String(chosen.id),
        }),
      (data) =>
        (data?.agents ?? data?.list ?? [])
          .map((a: any) => `${a.role ?? "?"}/${a.name ?? "?"}:${String(a.id).slice(0, 8)}…`)
          .join(", ") || "(空)",
    );
  }

  console.log("\n[5] 就绪诊断（能力状态，仅诊断用）");
  if (!adminAuth || !args.userId) {
    ok(null, "跳过", "需要 sfp_ 与 --user-id");
  } else {
    await step(
      "GET /platform/provision/users/:id/readiness",
      () => sfRequest<any>({ baseUrl: base, auth: adminAuth, path: `/platform/provision/users/${args.userId}/readiness` }),
      (data) =>
        (data?.projects ?? [])
          .map((p: any) => {
            const caps = (p?.capabilities ?? []).map((c: any) => `${c.kind}:${c.status}`).join(",");
            return `${p?.projectKey ?? p?.projectId?.slice(0, 8)}: defs=${(p?.definitions ?? []).length} caps=[${caps}]`;
          })
          .join(" | "),
    );
  }

  console.log("\n[6] 轻量建任务草稿（写，需 --write；不会 start）");
  if (!workspaceAuth || !chosen) {
    ok(null, "跳过", "需要 sfu_ 与可用项目");
  } else if (!args.write) {
    ok(null, "跳过", "未加 --write");
  } else {
    const brief = buildSfBrief({
      taskName: args.title,
      taskDescription: "cloudAgent 联调：验证轻量建任务链路，不需要真正执行",
      taskContent: [
        "【已确认的需求简报 · 仅软件范围】",
        `任务：${args.title}`,
        "软件需求：仅验证接口链路，不产生业务代码",
        "约束：不启动任务",
        "验收标准：任务创建成功、可在平台看到",
      ].join("\n"),
    });

    const draft = await step(
      "POST /web/tasks（草稿，start:false）",
      () =>
        sfRequest<any>({
          baseUrl: base,
          auth: workspaceAuth,
          projectId: String(chosen.id),
          method: "POST",
          path: "/web/tasks",
          body: { title: brief.title, goal: brief.payload.goal, start: false },
          requestId: `ca-live-draft-${Date.now()}`,
        }),
      (data) => `issueId=${data?.id} identifier=${data?.identifier ?? "-"}`,
    );

    if (draft?.id) {
      console.log("\n  ── 本次联调创建的草稿 ──");
      console.log(`  issueId: ${draft.id}  identifier: ${draft.identifier ?? "-"}`);
      console.log(`  项目: ${chosen.key} (${chosen.id})  标题: ${brief.title}`);
      console.log("  未启动执行；平台侧如不允许留测试数据，请在平台删除该需求。");
    }
  }

  console.log("\n[7] 计划模式（写，需 --write --plan）");
  if (!workspaceAuth || !chosen) {
    ok(null, "跳过", "需要 sfu_ 与可用项目");
  } else if (!args.write || !args.plan) {
    ok(null, "跳过", "未同时加 --write --plan");
  } else {
    const plan = await step(
      "POST /web/delivery-plans",
      () =>
        sfRequest<any>({
          baseUrl: base,
          auth: workspaceAuth,
          projectId: String(chosen.id),
          method: "POST",
          path: "/web/delivery-plans",
          body: {
            title: args.title,
            goal: args.goal || "联调：验证交付计划由项目总指挥自动拆解；不改动既有代码。",
            criteria: args.criteria ? args.criteria.split("|").map((s) => s.trim()).filter(Boolean) : ["计划启动后总指挥拆出至少 1 个子任务"],
            requestId: `ca-live-plan-${Date.now()}`,
          },
        }),
      (data) => `planId=${data?.id} status=${data?.status} total=${data?.total ?? 0}`,
    );

    if (plan?.id) {
      const started = await step(
        "POST /web/delivery-plans/:id/start",
        () =>
          sfRequest<any>({
            baseUrl: base,
            auth: workspaceAuth,
            projectId: String(chosen.id),
            method: "POST",
            path: `/web/delivery-plans/${plan.id}/start`,
            requestId: `ca-live-plan-start-${Date.now()}`,
          }),
        (data) =>
          `status=${data?.status}/${data?.displayStatus} coordinatorRunId=${String(data?.coordinatorRunId ?? "-").slice(0, 8)}… ` +
          `agent=${data?.coordinatorRun?.agentName ?? "-"}`,
      );

      const deadline = Date.now() + 120_000;
      let detail: any = null;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 8000));
        try {
          detail = await sfRequest<any>({
            baseUrl: base,
            auth: workspaceAuth,
            projectId: String(chosen.id),
            path: `/web/delivery-plans/${plan.id}`,
            skipLog: true,
          });
        } catch {
          continue;
        }
        const coord = String(detail?.coordinatorRun?.status ?? "-");
        console.log(
          `     轮询 ${String(detail?.status ?? "?")}/${String(detail?.displayStatus ?? "?")} ` +
            `done=${detail?.done ?? 0}/${detail?.total ?? 0} coordinatorRun=${coord} ` +
            `blocked=${String(detail?.blockedReason ?? "").slice(0, 40)}`,
        );
        if (Number(detail?.total ?? 0) > 0 || ["ready", "completed"].includes(String(detail?.displayStatus))) break;
      }

      if (detail) {
        try {
          const delivery = await sfRequest<any>({
            baseUrl: base,
            auth: workspaceAuth,
            projectId: String(chosen.id),
            path: `/web/delivery-plans/${plan.id}/delivery`,
            skipLog: true,
          });
          const tasks = (delivery?.items ?? []).map((item: any) => item?.task).filter(Boolean);
          ok(
            tasks.length > 0,
            "计划内任务",
            tasks.map((t: any) => `${t.identifier}=${t.statusKey}(${t.assigneeAgent?.name ?? "-"})`).join(" "),
          );
        } catch (err) {
          ok(false, "读取 /delivery", readableSfError(err));
        }
      }

      console.log(`     计划地址：${plan.id}`);
      if (args.cancel) {
        await step(
          "POST /web/delivery-plans/:id/cancel（收尾）",
          () =>
            sfRequest<any>({
              baseUrl: base,
              auth: workspaceAuth,
              projectId: String(chosen.id),
              method: "POST",
              path: `/web/delivery-plans/${plan.id}/cancel`,
              requestId: `ca-live-plan-cancel-${Date.now()}`,
            }),
          (data) => `status=${data?.status}/${data?.displayStatus}`,
        );
      } else {
        console.log("     未取消；如需清理请加 --cancel 重跑，或在平台取消该计划。");
      }
    }
  }

  console.log("\n[8] 汇总");
  console.log(`  releaseVersion: ${health?.releaseVersion ?? "(未知)"}`);
  console.log(`  项目数: ${projectList.length}  选中: ${chosen?.key ?? "(无)"}`);
  console.log("  提示：不打印任何密钥明文。");
}

main().catch((err) => {
  console.error("联调失败:", err);
  process.exit(1);
});
