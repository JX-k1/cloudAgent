/**
 * 抓取 SF 平台当前的 OpenAPI 规范并落盘到 docs/。
 *
 * 从本库 sf_bindings 表里取一条可用的 sfu_ 绑定密钥（密文用 SF_KEY_ENC_SECRET 解密），
 * 先调 /health 拿 releaseVersion 作为版本号，再把 /web/openapi.json 存成
 * `docs/sf-openapi-<版本>.json`，供对接时比对字段。
 *
 * 用法：
 *   npx tsx scripts/sf-openapi-fetch.ts
 *   npx tsx scripts/sf-openapi-fetch.ts --out docs/sf-openapi-latest.json
 *   npx tsx scripts/sf-openapi-fetch.ts --user ca-user-42 --project <uuid>
 *   npx tsx scripts/sf-openapi-fetch.ts --base http://192.168.1.234:8183 --limit 20
 *
 * 密钥只在本进程内存里使用，日志不打印明文。
 */

import fs from "node:fs";
import path from "node:path";

import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL, getPool } from "../src/db/connection";
import { decryptSecret, decodeMasterKey } from "../src/executors/sf/secrets";

interface Args {
  out: string;
  base: string;
  user: string;
  project: string;
  limit: number;
  dryRun: boolean;
  help: boolean;
}

function usage(): string {
  return [
    "用法：npx tsx scripts/sf-openapi-fetch.ts [选项]",
    "",
    "  --out <路径>     输出文件（默认 docs/sf-openapi-<releaseVersion>.json，版本号取不到时用 unknown）",
    "  --base <URL>     SF 基址（默认取 .env 的 SF_BASE）",
    "  --user <id>      只用该用户绑定的密钥（默认按 active、最近校验排序挑第一条可用的）",
    "  --project <id>   覆盖 x-project-id（默认取绑定行的 default_project_id）",
    "  --limit <n>      候选绑定行数上限（默认 8）",
    "  --dry-run        只抓取并打印目标路径，不写文件",
    "  -h, --help       显示本帮助",
  ].join("\n");
}

function parseArgs(argv: string[]): Args {
  const args: Args = { out: "", base: "", user: "", project: "", limit: 8, dryRun: false, help: false };
  for (let i = 2; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i] || "";
    switch (flag) {
      case "--out":
        args.out = next();
        break;
      case "--base":
        args.base = next();
        break;
      case "--user":
        args.user = next();
        break;
      case "--project":
        args.project = next();
        break;
      case "--limit": {
        const value = Number(next());
        if (Number.isFinite(value) && value > 0) args.limit = Math.min(200, Math.trunc(value));
        break;
      }
      case "--dry-run":
        args.dryRun = true;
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

  const cfg = loadConfig();
  const base = (args.base || cfg.sf.base || "").trim().replace(/\/+$/, "");
  if (!base) {
    console.error("缺少 SF 基址：用 --base 或 .env 的 SF_BASE");
    return 2;
  }
  if (!cfg.sf.keyEncSecret) {
    console.error("缺少密钥加密主键：.env 的 SF_KEY_ENC_SECRET / SF_KEY_ENC_SECRET_FILE");
    return 2;
  }

  await initMySQL(cfg.mysql);
  const master = decodeMasterKey(cfg.sf.keyEncSecret);
  const where = ["key_cipher IS NOT NULL"];
  const params: unknown[] = [];
  if (args.user) {
    where.push("user_id = ?");
    params.push(args.user);
  }
  const [rows] = await getPool().query(
    `SELECT user_id, default_project_id, key_cipher, state
       FROM sf_bindings
      WHERE ${where.join(" AND ")}
      ORDER BY (state = 'active') DESC, last_checked_at DESC
      LIMIT ${args.limit}`,
    params,
  );

  let chosen: any = null;
  let key = "";
  for (const row of rows as any[]) {
    try {
      const plain = decryptSecret(row.key_cipher, master);
      if (plain.startsWith("sfu_")) {
        chosen = row;
        key = plain;
        break;
      }
    } catch {
      // 单条密文解不开不影响继续找下一条
    }
  }
  if (!chosen) {
    console.error("没有可用的 sfu_ 绑定密钥（检查 sf_bindings 与 SF_KEY_ENC_SECRET）");
    return 2;
  }
  const projectId = args.project || chosen.default_project_id || "";
  console.log(`绑定用户 ${chosen.user_id} · project=${projectId || "(无)"} · base=${base}`);

  // /health 不一定返回 JSON（有的部署只回纯文本 "ok"），两种都接受
  const healthRaw = await fetch(`${base}/health`)
    .then(async (r) => ({ status: r.status, text: await r.text() }))
    .catch((err) => ({ status: 0, text: String(err) }));
  let health: any = healthRaw.text;
  try {
    health = JSON.parse(healthRaw.text);
  } catch {
    // 保留原始文本
  }
  console.log(`health: ${typeof health === "string" ? health.trim().slice(0, 120) : JSON.stringify(health)}`);

  const resp = await fetch(`${base}/web/openapi.json`, {
    headers: {
      authorization: `Bearer ${key}`,
      ...(projectId ? { "x-project-id": projectId } : {}),
    },
  });
  console.log(`openapi status: ${resp.status}`);
  const text = await resp.text();
  if (!resp.ok) {
    console.error(text.slice(0, 400));
    return 1;
  }

  const spec = JSON.parse(text);
  // 版本号优先取 /health 的 releaseVersion，退化到 spec.info.version
  const version = String((health as any)?.releaseVersion ?? spec?.info?.version ?? "unknown");
  const out = path.resolve(args.out || `docs/sf-openapi-${version}.json`);
  if (args.dryRun) {
    console.log(`(dry-run) 将写入 ${path.relative(process.cwd(), out)} · paths=${Object.keys(spec.paths ?? {}).length}`);
    return 0;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(spec, null, 2));
  console.log(
    `已保存 ${path.relative(process.cwd(), out)} · paths=${Object.keys(spec.paths ?? {}).length} · info.version=${spec?.info?.version ?? "-"}`,
  );
  return 0;
}

const code = await main().catch((err) => {
  console.error(err);
  return 1;
});
await closeMySQL().catch(() => {});
process.exit(code);
