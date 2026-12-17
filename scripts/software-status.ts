// 软件固件分支（产品版本 JSON）自检：配置来源、生成器能否加载、产物目录是否可写、账号是否齐全。
//
// 用法：
//   npx tsx scripts/software-status.ts          # 人类可读
//   npx tsx scripts/software-status.ts --json   # 机器可读（部署脚本用）
//
// 退出码：0 正常；1 分支启用但生成器不可用；2 产物目录不可写。
// 数据库不可用时只报告环境变量/默认值，不阻塞（便于在本地没起库时排查）。

import fs from "node:fs";
import path from "node:path";

import { loadConfig } from "../src/config";
import { initMySQL } from "../src/db";
import { closeMySQL } from "../src/db/connection";
import { ensureSoftwareSettings, getSoftwareSettings } from "../src/db/softwareSettings";
import {
  getProductJsonEnv,
  getProductJsonSettings,
  summarizeProductJsonSettings,
} from "../src/software/productjson/config";
import {
  listProductJsonModules,
  tryLoadProductJsonLib,
} from "../src/software/productjson/lib";

const wantJson = process.argv.includes("--json");

interface ProbeResult {
  dir: string;
  writable: boolean;
  error?: string;
}

function probeDir(dir: string): ProbeResult {
  const probe = path.join(dir, `.write-probe-${process.pid}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return { dir, writable: true };
  } catch (err) {
    return { dir, writable: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function main(): Promise<number> {
  const config = loadConfig();
  let dbReady = true;
  let dbError: string | null = null;
  try {
    await initMySQL(config.mysql);
    await ensureSoftwareSettings();
  } catch (err) {
    dbReady = false;
    dbError = err instanceof Error ? err.message : String(err);
  }

  const env = getProductJsonEnv();
  const settings = getProductJsonSettings();
  const summary = summarizeProductJsonSettings(settings);
  const raw = dbReady ? await getSoftwareSettings().catch(() => null) : null;
  const loaded = await tryLoadProductJsonLib(settings);
  const modules = loaded.lib ? await listProductJsonModules(settings).catch(() => []) : [];
  const artifactProbe = probeDir(settings.artifactDir);
  // 小程序产品模板快照（SU-63T 默认开小程序用）；不在生成器能力字典里，单独统计
  let iotTemplateCount = 0;
  const iotTemplatesFile = path.join(settings.dir, "data", "iot_templates.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(iotTemplatesFile, "utf8"));
    iotTemplateCount = Object.keys(parsed?.templates ?? {}).length;
  } catch {
    iotTemplateCount = 0;
  }
  const branchEnabled = settings.mode !== "off";
  const artifactOk = artifactProbe.writable;

  const payload = {
    ok: (!branchEnabled || Boolean(loaded.lib)) && artifactOk,
    db: { ready: dbReady, error: dbError },
    env: {
      mode: env.mode,
      live: env.live,
      dir: env.dir,
      base: env.base,
      hasUser: Boolean(env.user),
      hasPassword: Boolean(env.password),
    },
    overrides: raw
      ? {
          mode: raw.productJsonMode || null,
          live: raw.productJsonLive || null,
          base: raw.productJsonBase || null,
          user: raw.productJsonUser || null,
          hasPassword: Boolean(raw.productJsonPassword),
          generatorDir: raw.generatorDir || null,
          artifactDir: raw.artifactDir || null,
          trainTimeoutSeconds: raw.trainTimeoutSeconds || null,
          firmwareTimeoutSeconds: raw.firmwareTimeoutSeconds || null,
          pollIntervalSeconds: raw.pollIntervalSeconds || null,
          specAttempts: raw.specAttempts || null,
          updatedAt: raw.updatedAt ?? null,
        }
      : null,
    resolved: summary,
    branchEnabled,
    liveConfigured: Boolean(settings.base && settings.user && settings.password),
    generator: {
      ok: Boolean(loaded.lib),
      entry: loaded.lib?.entry ?? null,
      error: loaded.error,
      iotTemplates: iotTemplateCount,
      modules: modules.map((item) => ({
        name: item.name,
        moduleId: item.moduleId,
        pSystem: item.pSystem,
        pinCount: item.pinCount,
      })),
    },
    artifact: artifactProbe,
  };

  if (wantJson) {
    console.log(JSON.stringify(payload, null, 2));
    return payload.ok ? 0 : loaded.lib ? 2 : 1;
  }

  const line = (label: string, value: unknown): void => {
    console.log(`${label.padEnd(16, " ")}${String(value ?? "—")}`);
  };
  line("分支开关", `${settings.mode}${branchEnabled ? "" : "（已关闭）"}`);
  line("在线构建", settings.live);
  line("平台地址", settings.base);
  line("平台账号", settings.user ? `${settings.user}（密码${settings.password ? "已配置" : "缺失"}）` : "未配置");
  line("生成器目录", settings.dir);
  line("扩展模组字典", settings.modulesFile);
  line("生成器", loaded.lib ? `可用（${loaded.lib.entry}）` : `不可用：${loaded.error ?? "未知原因"}`);
  if (modules.length) {
    line("支持模组", modules.map((item) => `${item.name}（${item.pinCount} 脚）`).join("、"));
  } else if (loaded.lib) {
    line("支持模组", "（能力字典为空）");
  }
  line(
    "小程序模板",
    iotTemplateCount
      ? `${iotTemplateCount} 个（SU-63T 默认开小程序，控件取产品模板）`
      : `缺少 ${iotTemplatesFile}（SU-63T 不会写小程序配置）`,
  );
  line("产物目录", `${settings.artifactDir}${artifactOk ? "（可写）" : `（不可写：${artifactProbe.error ?? "未知原因"}）`}`);
  line("等待预算", `训练 ${settings.trainTimeoutSec}s / 固件 ${settings.firmwareTimeoutSec}s / 轮询 ${settings.pollIntervalSec}s / spec ${settings.specAttempts} 次`);
  line("配置来源", dbReady ? "数据库优先，其次环境变量" : `数据库不可用（${dbError ?? "未知原因"}），仅环境变量`);
  line(
    "后台覆盖",
    raw
      ? [
          raw.productJsonMode ? `mode=${raw.productJsonMode}` : "",
          raw.productJsonLive ? `live=${raw.productJsonLive}` : "",
          raw.productJsonBase ? "base=已设置" : "",
          raw.productJsonUser ? "user=已设置" : "",
          Boolean(raw.productJsonPassword) ? "password=已设置" : "",
          raw.generatorDir ? "generatorDir=已设置" : "",
          raw.artifactDir ? "artifactDir=已设置" : "",
        ]
          .filter(Boolean)
          .join(" ") || "无（全部跟随环境变量/默认值）"
      : "未读取",
  );

  if (!artifactOk) {
    console.error("\n[失败] 产物目录不可写，产品版本 JSON 无法保存。检查卷挂载/权限。");
    return 2;
  }
  if (branchEnabled && !loaded.lib) {
    console.error("\n[失败] 分支已启用但生成器不可用：检查 vendor/productjson-ts 是否随镜像发布。");
    return 1;
  }
  console.log("\n[ok] 软件固件分支环境正常");
  return 0;
}

let exitCode = 0;
try {
  exitCode = await main();
} finally {
  // 连接池会一直持有 socket，不关掉脚本不会退出（容器里的自检会一直挂着）
  await closeMySQL().catch(() => {});
}
process.exitCode = exitCode;
