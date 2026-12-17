// 产品版本 JSON / 固件分支的配置。
//
// 取值优先级：管理后台（software_generation_settings）→ 环境变量（老部署兼容）→ 内置默认值。
// 后台存的是「显式配置」，空串/0 表示使用默认值；默认值在下面的 DEFAULT_* 常量里，
// 管理后台表单会按默认值预填，换参数不用改配置文件。
//
// 分支由两个开关决定：
//   SOFTWARE_PRODUCTJSON = off | auto（默认）| force
//   SOFTWARE_PRODUCTJSON_LIVE = off | auto（默认）| required
//
// 默认值刻意保证「不影响现有业务」：
//   * off —— 完全不走新分支；
//   * auto —— 只有需求命中已支持模组（CI-03T 等）时才走新分支，
//     且生成器不可用时自动回退远端执行器；
//   * force —— 命中就强制走新分支，生成器不可用时直接失败（便于排查）。
//
// 平台账号沿用上游项目 README 的环境变量名（PRODUCTJSON_*），
// 这样同一个 shell 里既能跑上游脚本也能跑本服务。

import path from "node:path";

import { getSoftwareSettingsSync } from "../../db/softwareSettings";

export type ProductJsonMode = "off" | "auto" | "force";
export type ProductJsonLiveMode = "off" | "auto" | "required";

export const DEFAULT_PRODUCTJSON_BASE = "https://demoapi.aimachip.com/home";

// 面向用户的平台入口。注意它和上面的「接口前缀」不是同一个东西：
//   * base 是后端 API（如 demoapi.aimachip.com/home），供本服务调导入/训练；
//   * 下面这个是用户自己的浏览器要打开的官网，用来手工导入产品版本 JSON。
// 产品版本 JSON 不是可直接烧录的固件：要用户在平台上「产品管理 → 导入产品」导入后，
// 才能生成 SDK / 固件并下载。所以凡是交付 JSON 的地方都要把这句话讲清楚。
export const PRODUCTJSON_PLATFORM_NAME = "智能公元平台";
export const PRODUCTJSON_PLATFORM_URL = "https://smartpi.cn/";
/** 一句话指引（对话结论、任务结果、日志共用同一份文案，避免各处说法不一） */
export const PRODUCTJSON_IMPORT_HINT =
  `产品版本 JSON 不是可直接烧录的固件：请到${PRODUCTJSON_PLATFORM_NAME}` +
  `（${PRODUCTJSON_PLATFORM_URL}）「产品管理 → 导入产品」导入后使用。`;

export const DEFAULT_GENERATOR_DIR = path.join("vendor", "productjson-ts");
export const DEFAULT_MODULES_FILE = path.join(
  "src",
  "software",
  "productjson",
  "modules",
  "productjson-modules.json",
);
export const DEFAULT_ARTIFACT_DIR = path.join("data", "software", "productjson");
export const DEFAULT_TRAIN_TIMEOUT_SECONDS = 1800;
export const DEFAULT_FIRMWARE_TIMEOUT_SECONDS = 900;
export const DEFAULT_POLL_INTERVAL_SECONDS = 20;
export const DEFAULT_SPEC_ATTEMPTS = 2;

const MODES: ProductJsonMode[] = ["off", "auto", "force"];
const LIVE_MODES: ProductJsonLiveMode[] = ["off", "auto", "required"];

export interface ProductJsonSettings {
  /** off 关闭新分支；auto 命中已支持模组才走；force 命中就必须走 */
  mode: ProductJsonMode;
  /** 在线链开关：off 只生成并校验产品版本 JSON，不连平台 */
  live: ProductJsonLiveMode;
  /** 生成器仓库目录（含 src/ 与 data/） */
  dir: string;
  /** 本地扩展模组能力字典（合并进生成器的 capability.json） */
  modulesFile: string;
  /** 平台接口前缀 */
  base: string;
  user: string;
  password: string;
  /** 单次 HTTP 超时（秒） */
  requestTimeoutSec: number;
  /** 云端训练（生成 SDK）最长等待（秒） */
  trainTimeoutSec: number;
  /** 固件构建最长等待（秒） */
  firmwareTimeoutSec: number;
  /** 轮询间隔（秒） */
  pollIntervalSec: number;
  /** spec 生成最多尝试次数（含按校验报告修复） */
  specAttempts: number;
  /** 产品版本 JSON 落盘目录 */
  artifactDir: string;
}

function text(name: string): string {
  return String(process.env[name] ?? "").trim();
}

function pick<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  const hit = allowed.find((item) => item === value.toLowerCase());
  return hit ?? fallback;
}

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = text(name);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

/** 只读环境变量（不含数据库） */
export function getProductJsonEnv(): ProductJsonSettings {
  return {
    mode: pick<ProductJsonMode>(text("SOFTWARE_PRODUCTJSON"), MODES, "auto"),
    live: pick<ProductJsonLiveMode>(
      text("SOFTWARE_PRODUCTJSON_LIVE"),
      LIVE_MODES,
      "auto",
    ),
    dir: path.resolve(text("SOFTWARE_PRODUCTJSON_DIR") || DEFAULT_GENERATOR_DIR),
    modulesFile: path.resolve(
      text("SOFTWARE_PRODUCTJSON_MODULES_FILE") || DEFAULT_MODULES_FILE,
    ),
    base: text("PRODUCTJSON_BASE") || DEFAULT_PRODUCTJSON_BASE,
    user: text("PRODUCTJSON_USER"),
    password: text("PRODUCTJSON_PWD"),
    requestTimeoutSec: intEnv("PRODUCTJSON_REQUEST_TIMEOUT_SECONDS", 120, 10, 600),
    trainTimeoutSec: intEnv(
      "PRODUCTJSON_TRAIN_TIMEOUT_SECONDS",
      DEFAULT_TRAIN_TIMEOUT_SECONDS,
      60,
      7200,
    ),
    firmwareTimeoutSec: intEnv(
      "PRODUCTJSON_FIRMWARE_TIMEOUT_SECONDS",
      DEFAULT_FIRMWARE_TIMEOUT_SECONDS,
      60,
      7200,
    ),
    pollIntervalSec: intEnv(
      "PRODUCTJSON_POLL_INTERVAL_SECONDS",
      DEFAULT_POLL_INTERVAL_SECONDS,
      2,
      300,
    ),
    specAttempts: intEnv("PRODUCTJSON_SPEC_ATTEMPTS", DEFAULT_SPEC_ATTEMPTS, 1, 4),
    artifactDir: path.resolve(text("SOFTWARE_PRODUCTJSON_ARTIFACT_DIR") || DEFAULT_ARTIFACT_DIR),
  };
}

/**
 * 生效配置：后台显式值优先，其次环境变量，最后内置默认值。
 * 同步读取（进程内缓存），管理后台保存后立即生效。
 */
export function getProductJsonSettings(): ProductJsonSettings {
  const env = getProductJsonEnv();
  let db: ReturnType<typeof getSoftwareSettingsSync> | null = null;
  try {
    db = getSoftwareSettingsSync();
  } catch {
    // 数据库层还没初始化（脚本/测试）：直接用环境变量
    db = null;
  }
  if (!db) return env;

  return {
    mode: db.productJsonMode ? (db.productJsonMode as ProductJsonMode) : env.mode,
    live: db.productJsonLive ? (db.productJsonLive as ProductJsonLiveMode) : env.live,
    dir: path.resolve(db.generatorDir || env.dir),
    modulesFile: env.modulesFile,
    base: db.productJsonBase || env.base,
    user: db.productJsonUser || env.user,
    password: db.productJsonPassword || env.password,
    requestTimeoutSec: env.requestTimeoutSec,
    trainTimeoutSec: db.trainTimeoutSeconds || env.trainTimeoutSec,
    firmwareTimeoutSec: db.firmwareTimeoutSeconds || env.firmwareTimeoutSec,
    pollIntervalSec: db.pollIntervalSeconds || env.pollIntervalSec,
    specAttempts: db.specAttempts || env.specAttempts,
    artifactDir: path.resolve(db.artifactDir || env.artifactDir),
  };
}

/** 新分支是否启用（off 时连生成器都不加载） */
export function isProductJsonEnabled(settings = getProductJsonSettings()): boolean {
  return settings.mode !== "off";
}

/** 平台账号是否齐全（缺一个就只能离线生成，不连云） */
export function isProductJsonLiveConfigured(settings = getProductJsonSettings()): boolean {
  return Boolean(settings.base && settings.user && settings.password);
}

/**
 * 实际是否跑在线链：
 *   live=off        → 否
 *   live=required   → 是（缺账号由调用方报错）
 *   live=auto       → 有账号才跑
 */
export function shouldRunProductJsonLive(settings = getProductJsonSettings()): boolean {
  if (settings.live === "off") return false;
  if (settings.live === "required") return true;
  return isProductJsonLiveConfigured(settings);
}

/** 给接口/后台展示用：不含明文密码，只给是否已配置 */
export interface ProductJsonSettingsSummary {
  mode: ProductJsonMode;
  live: ProductJsonLiveMode;
  base: string;
  user: string;
  hasPassword: boolean;
  dir: string;
  artifactDir: string;
  trainTimeoutSec: number;
  firmwareTimeoutSec: number;
  pollIntervalSec: number;
  specAttempts: number;
}

export function summarizeProductJsonSettings(
  settings: ProductJsonSettings = getProductJsonSettings(),
): ProductJsonSettingsSummary {
  return {
    mode: settings.mode,
    live: settings.live,
    base: settings.base,
    user: settings.user,
    hasPassword: Boolean(settings.password),
    dir: settings.dir,
    artifactDir: settings.artifactDir,
    trainTimeoutSec: settings.trainTimeoutSec,
    firmwareTimeoutSec: settings.firmwareTimeoutSec,
    pollIntervalSec: settings.pollIntervalSec,
    specAttempts: settings.specAttempts,
  };
}
