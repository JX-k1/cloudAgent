/**
 * Software Factory 联调探针（P0）。
 *
 * 默认只做只读检查：健康、客户查询、工作区模板/项目列表。
 * 任何写操作（开通客户、建草稿）都必须显式加 --yes，避免误触发真实派发或扣配额。
 *
 * 用法：
 *   npx tsx scripts/sf-probe.ts --base http://192.168.1.234:8183
 *   npx tsx scripts/sf-probe.ts --customers ca-user-42
 *   npx tsx scripts/sf-probe.ts --provision 张三 --external-id ca-user-42 --yes
 *   npx tsx scripts/sf-probe.ts --sfu-file ./sfu.key --project <uuid>
 *   npx tsx scripts/sf-probe.ts --sfu-file ./sfu.key --project <uuid> --draft "测试派发" --yes
 *
 * 输出只包含状态码、ID 与可读错误；密钥只显示前缀，绝不打印明文。
 */

import "dotenv/config";
import { readFileSync } from "node:fs";

import { loadConfig, validateSfConfig } from "../src/config";
import { SfError, readableSfError } from "../src/executors/sf/errors";
import { maskKey, redactSecrets } from "../src/executors/sf/secrets";
import { sfRequest, type SfAdminAuth, type SfAuth } from "../src/executors/sf/client";

interface Args {
  base: string;
  customers: string;
  provision: string;
  externalId: string;
  sfuFile: string;
  project: string;
  draft: string;
  definition: string;
  purpose: string;
  yes: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    base: "",
    customers: "",
    provision: "",
    externalId: "",
    sfuFile: "",
    project: "",
    draft: "",
    definition: "",
    purpose: "analysis",
    yes: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--base":
        args.base = next();
        break;
      case "--customers":
        args.customers = next();
        break;
      case "--provision":
        args.provision = next();
        break;
      case "--external-id":
        args.externalId = next();
        break;
      case "--sfu-file":
        args.sfuFile = next();
        break;
      case "--project":
        args.project = next();
        break;
      case "--draft":
        args.draft = next();
        break;
      case "--definition":
        args.definition = next();
        break;
      case "--purpose":
        args.purpose = next();
        break;
      case "--yes":
        args.yes = true;
        break;
      default:
        if (flag.startsWith("--")) console.warn(`未知参数：${flag}`);
    }
  }
  return args;
}

function line(ok: boolean | null, label: string, detail: string): void {
  const mark = ok === null ? "·" : ok ? "✓" : "✗";
  console.log(`  ${mark} ${label}${detail ? `  ${detail}` : ""}`);
}

async function main() {
  const args = parseArgs(process.argv);
  const cfg = loadConfig();
  const base = (args.base || cfg.sf.base || "").trim();
  if (!base) {
    console.error("缺少基址：用 --base 或 .env 的 SF_BASE");
    process.exit(2);
  }
  console.log(`SF 探针 · base=${base}`);
  console.log(
    `  配置：SF_ENABLED=${cfg.sf.enabled} ` +
      `provisionKey=${maskKey(cfg.sf.provisionKey) || "(未配置)"} ingress=${maskKey(cfg.sf.ingressToken) || "(未配置)"}`,
  );
  const configError = cfg.sf.enabled ? validateSfConfig(cfg.sf) : null;
  if (configError) console.warn(`  ⚠ 配置不完整：${configError}`);

  const adminAuth: SfAdminAuth | null =
    cfg.sf.provisionKey && cfg.sf.ingressToken
      ? { kind: "admin", provisionKey: cfg.sf.provisionKey, ingressToken: cfg.sf.ingressToken }
      : null;

  // 1) 健康检查（无需鉴权）
  console.log("\n[1] 控制面健康");
  try {
    const health = await sfRequest<{ releaseVersion?: string; status?: string }>({
      baseUrl: base,
      auth: { kind: "none" },
      path: "/health",
      skipLog: true,
      maxRetries: 0,
      timeoutMs: 8000,
    });
    line(true, "GET /health", `releaseVersion=${health.releaseVersion ?? "(无)"} status=${health.status ?? "-"}`);
  } catch (err) {
    line(false, "GET /health", readableSfError(err));
    if (err instanceof SfError && err.status === 0) {
      console.warn("  提示：外网域名的 /health 是网关自身检查；控制面 JSON /health 请用内网基址。");
    }
  }

  // 2) 客户查询（只读）
  if (args.customers) {
    console.log("\n[2] 集成域内客户查询");
    if (!adminAuth) {
      line(false, "GET /platform/provision/customers", "缺少 SF_PROVISION_KEY / SF_INGRESS_TOKEN");
    } else {
      await call("GET /platform/provision/customers", () =>
        sfRequest({
          baseUrl: base,
          auth: adminAuth,
          path: "/platform/provision/customers",
          query: { externalCustomerId: args.customers },
        }),
        (data: any) =>
          `userId=${data?.customer?.userId} defaultProject=${data?.customer?.provisionedProjectId} ` +
          `keys=${(data?.customer?.apiKeys ?? []).length} disabled=${Boolean(data?.customer?.disabledAt)}`,
      );
    }
  }

  // 3) 开通（写）
  if (args.provision) {
    console.log("\n[3] 开通客户（写）");
    if (!args.yes) {
      line(null, "POST /platform/provision", "已跳过：写操作需要 --yes");
    } else if (!adminAuth) {
      line(false, "POST /platform/provision", "缺少 SF_PROVISION_KEY / SF_INGRESS_TOKEN");
    } else {
      await call("POST /platform/provision", () =>
        sfRequest({
          baseUrl: base,
          auth: adminAuth,
          method: "POST",
          path: "/platform/provision",
          body: {
            name: args.provision,
            ...(args.externalId ? { externalCustomerId: args.externalId } : {}),
          },
          requestId: `probe-provision-${args.externalId || args.provision}`,
        }),
        (data: any) =>
          `userId=${data?.userId} factoryId=${data?.factoryId} projectId=${data?.projectId} ` +
          `apiKey=${data?.apiKey ? maskKey(data.apiKey.key) : "(重放无明文)"}`,
      );
    }
  }

  // 4) 工作区只读（模板 / 项目）
  let workspaceAuth: SfAuth | null = null;
  if (args.sfuFile) {
    try {
      const key = readFileSync(args.sfuFile, "utf8").trim();
      if (!/^sfu_/.test(key)) throw new Error("文件内容不是 sfu_ 密钥");
      workspaceAuth = { kind: "workspace", apiKey: key };
      console.log(`\n[4] 工作区只读（sfu_=${maskKey(key)}）`);
    } catch (err) {
      line(false, "读取 --sfu-file", err instanceof Error ? err.message : String(err));
    }
  }
  if (workspaceAuth) {
    await call("GET /web/factory-bundles/templates", () =>
      sfRequest({ baseUrl: base, auth: workspaceAuth!, path: "/web/factory-bundles/templates" }),
      (data: any) =>
        `templates=${(data?.templates ?? data?.bundles ?? []).map((t: any) => t.slug || t.key || t.name).join(", ")}`,
    );
    await call("GET /web/projects", () =>
      sfRequest({ baseUrl: base, auth: workspaceAuth!, path: "/web/projects" }),
      (data: any) =>
        `projects=${(data?.projects ?? []).map((p: any) => `${p.key}:${p.id}`).join(" | ")}`,
    );
  }

  // 5) 草稿（写）+ intake
  if (workspaceAuth && args.project && args.draft) {
    console.log("\n[5] 草稿与简报");
    if (!args.yes) {
      line(null, "POST /web/tasks", "已跳过：写操作需要 --yes");
    } else {
      await call(
        "POST /web/tasks",
        () =>
          sfRequest({
            baseUrl: base,
            auth: workspaceAuth!,
            projectId: args.project,
            method: "POST",
            path: "/web/tasks",
            body: { title: args.draft, start: false },
            requestId: `probe-draft-${args.draft}`,
          }),
        (data: any) => `issueId=${data?.id} briefRevision=${data?.briefRevision ?? "-"}`,
      );
    }
  }

  // 6) 预检（只读，验证 definitionId 是否可用）
  if (workspaceAuth && args.definition && args.project) {
    console.log("\n[6] 预检（发现执行定义是否配置）");
    const draftId = args.externalId.startsWith("issue:") ? args.externalId.slice(6) : "";
    if (!draftId) {
      line(null, "GET /web/tasks/:id/preflight", "需要 --external-id issue:<任务UUID>");
    } else {
      await call(
        "GET /web/tasks/:id/preflight",
        () =>
          sfRequest({
            baseUrl: base,
            auth: workspaceAuth!,
            projectId: args.project,
            path: `/web/tasks/${draftId}/preflight`,
            query: { definitionId: args.definition, purpose: args.purpose },
          }),
        (data: any) =>
          `state=${data?.state} bindingDigest=${data?.bindingDigest ? `${String(data.bindingDigest).slice(0, 12)}…` : "(null)"} ` +
          `checks=${(data?.checks ?? []).map((c: any) => `${c.key}:${c.status}`).join(",")}`,
      );
    }
  }

  console.log("\n完成。写操作均需 --yes；密钥只显示前缀。");
}

async function call(label: string, run: () => Promise<any>, describe: (data: any) => string): Promise<void> {
  try {
    const data = await run();
    line(true, label, describe(data));
  } catch (err) {
    line(false, label, readableSfError(err));
    if (err instanceof SfError && err.body) {
      console.log("      响应体:", JSON.stringify(redactSecrets(err.body)).slice(0, 400));
    }
  }
}

main().catch((err) => {
  console.error("探针失败:", err);
  process.exit(1);
});
