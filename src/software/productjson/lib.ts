// 生成器（vendor/productjson-ts）的加载层与模组匹配。
//
// 为什么用动态 import：生成器是独立项目（零依赖、Node 原生跑 .ts），
// 拷进仓库后既不能进本项目的 tsc 类型检查（它的 tsconfig 与我们不同），
// 也不该编译成 dist。运行时按目录动态加载 `src/index.ts`（tsx 可直接跑），
// 没有源码时退回上游的 `dist/index.js`。

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { getProductJsonSettings, type ProductJsonSettings } from "./config";

export interface ProductJsonModule {
  /** 平台模组名，例如 CI-03T */
  name: string;
  moduleId: number;
  pSystem: string;
  chipType: string;
  family: string;
  languages: string[];
  flashLimitKb: number;
  supports: Record<string, boolean>;
  defaultEnv: { moduleId: number; goodsId: number; sceneId: number };
  defaults: {
    signal: Record<string, any>;
    voice: Record<string, any>;
    uart: Record<string, any>;
    uartPriority: string[];
  };
  pinCount: number;
  speakerCount: Record<string, number>;
}

export interface ProductJsonLib {
  build(spec: any): any;
  validate(doc: any, strict?: boolean): any;
  capability(key: string | number): any;
  moduleNames(): string[];
  /** 平台在线接口客户端（只生成/校验时为 undefined 也不必报错） */
  LiveClient: (new (opts: any) => any) | null;
  statusDone: number;
  statusFail: number;
  statusText: Record<number, string>;
  entry: string;
}

const libCache = new Map<string, ProductJsonLib>();

export function resetProductJsonLibCache(): void {
  libCache.clear();
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function adapt(mod: any, entry: string): ProductJsonLib {
  if (!mod || typeof mod !== "object") throw new Error("生成器入口没有导出任何内容");
  const build = mod.build;
  const validate = mod.validate;
  if (typeof build !== "function" || typeof validate !== "function") {
    throw new Error("生成器入口缺少 build() / validate() 导出");
  }
  const data = mod.data ?? {};
  if (typeof data.capability !== "function" || typeof data.moduleNames !== "function") {
    throw new Error("生成器入口缺少 data.capability() / data.moduleNames() 导出");
  }
  return {
    build,
    validate,
    capability: data.capability,
    moduleNames: data.moduleNames,
    LiveClient: typeof mod.LiveClient === "function" ? mod.LiveClient : null,
    statusDone: Number(mod.STATUS_DONE ?? 2),
    statusFail: Number(mod.STATUS_FAIL ?? 3),
    statusText: (mod.STATUS_TEXT ?? {}) as Record<number, string>,
    entry,
  };
}

/**
 * 加载生成器。优先源码（跟着仓库走），其次上游构建产物。
 * 失败时抛出带目录与候选路径的可读错误——调用方据此决定回退还是报错。
 */
export async function loadProductJsonLib(
  settings: ProductJsonSettings = getProductJsonSettings(),
): Promise<ProductJsonLib> {
  const cached = libCache.get(settings.dir);
  if (cached) return cached;

  const candidates = [
    path.join(settings.dir, "src", "index.ts"),
    path.join(settings.dir, "dist", "index.js"),
  ];
  const problems: string[] = [];
  for (const entry of candidates) {
    if (!fs.existsSync(entry)) {
      problems.push(`缺少 ${entry}`);
      continue;
    }
    try {
      const mod = await import(pathToFileURL(entry).href);
      const lib = adapt(mod, entry);
      libCache.set(settings.dir, lib);
      return lib;
    } catch (err) {
      problems.push(`${entry}: ${message(err)}`);
    }
  }
  throw new Error(
    `产品版本 JSON 生成器不可用（目录 ${settings.dir}）：${problems.join("；") || "目录不存在"}`,
  );
}

export async function tryLoadProductJsonLib(
  settings: ProductJsonSettings = getProductJsonSettings(),
): Promise<{ lib: ProductJsonLib | null; error: string | null }> {
  try {
    return { lib: await loadProductJsonLib(settings), error: null };
  } catch (err) {
    return { lib: null, error: message(err) };
  }
}

function intOf(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : fallback;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter(Boolean);
}

export function summarizeModule(cap: any): ProductJsonModule {
  const pins = Array.isArray(cap?.pins) ? cap.pins : [];
  const speakers = cap?.speakers && typeof cap.speakers === "object" ? cap.speakers : {};
  const speakerCount: Record<string, number> = {};
  for (const [lang, list] of Object.entries(speakers as Record<string, unknown>)) {
    speakerCount[lang] = Array.isArray(list) ? list.length : 0;
  }
  const defaultEnv = cap?.default_env && typeof cap.default_env === "object" ? cap.default_env : {};
  return {
    name: String(cap?.name ?? cap?._module_name_ ?? "").trim(),
    moduleId: intOf(cap?.module_id, 0),
    pSystem: String(cap?.p_system ?? ""),
    chipType: String(cap?.chip_type ?? ""),
    family: String(cap?.family ?? ""),
    languages: stringList(cap?.languages),
    flashLimitKb: intOf(cap?.flash_limit_kb, 0),
    supports: (cap?.supports ?? {}) as Record<string, boolean>,
    defaultEnv: {
      moduleId: intOf(defaultEnv.module_id ?? cap?.module_id, 0),
      goodsId: intOf(defaultEnv.goods_id, 1),
      sceneId: intOf(defaultEnv.scene_id, 1),
    },
    defaults: {
      signal: (cap?.signal_default ?? {}) as Record<string, any>,
      voice: (cap?.default_voice ?? {}) as Record<string, any>,
      uart: (cap?.uart_defaults ?? {}) as Record<string, any>,
      uartPriority: stringList(cap?.uart_priority),
    },
    pinCount: pins.length,
    speakerCount,
  };
}

/** 读出字典里的所有模组（能力字典里的 key，例如 CI-03T） */
export async function listProductJsonModules(
  settings: ProductJsonSettings = getProductJsonSettings(),
): Promise<ProductJsonModule[]> {
  const lib = await loadProductJsonLib(settings);
  return lib
    .moduleNames()
    .map((name) => summarizeModule({ name, ...lib.capability(name) }))
    .filter((item) => item.name);
}

export async function getModuleCapability(
  key: string | number,
  settings: ProductJsonSettings = getProductJsonSettings(),
): Promise<any> {
  const lib = await loadProductJsonLib(settings);
  return lib.capability(key);
}

// ------------------------------------------------------------------ 模组匹配

/** 去掉大小写与所有非字母数字字符：CI-03T / ci03t / CI_03T → ci03t */
export function normalizeModuleToken(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** CI-03T → CI[-_\s]?03T，兼容平台里可能出现的 ci03t / CI 03T 写法 */
function loosePattern(value: string): string {
  return String(value)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map(escapeRegExp)
    .join("[-_\\s]?");
}

/** 精确匹配用的 token（名称 / 系统名 / 芯片型号 / module_id） */
export function moduleTokens(module: ProductJsonModule): string[] {
  return [
    module.name,
    module.pSystem,
    module.chipType,
    module.moduleId > 0 ? String(module.moduleId) : "",
  ]
    .map(normalizeModuleToken)
    .filter(Boolean);
}

/**
 * 按「候选名称」精确匹配（忽略大小写与符号，不做包含匹配）。
 * 例如候选 CI03T 命中 CI-03T；ESP32-S3 不会命中任何 CI 模组。
 */
export function findModuleByTokens(
  tokens: Array<string | null | undefined>,
  modules: ProductJsonModule[],
): ProductJsonModule | null {
  const wanted = tokens.map(normalizeModuleToken).filter(Boolean);
  if (!wanted.length) return null;
  for (const module of modules) {
    const own = moduleTokens(module);
    if (wanted.some((token) => own.includes(token))) return module;
  }
  return null;
}

/** 在自由文本里找模组（需求里写了 CI-03T / ci03t / CI1302 / qytl_ci1302 都算） */
export function findModuleInText(
  text: string,
  modules: ProductJsonModule[],
): ProductJsonModule | null {
  const hay = String(text ?? "").slice(0, 20_000);
  if (!hay.trim()) return null;
  for (const module of modules) {
    const sources = [module.name, module.pSystem, module.chipType]
      .map((value) => String(value ?? "").trim())
      .filter((value) => value.length >= 3)
      .map(loosePattern)
      .filter(Boolean);
    for (const source of sources) {
      const pattern = new RegExp(`(?:^|[^A-Za-z0-9])(?:${source})(?![A-Za-z0-9])`, "i");
      if (pattern.test(hay)) return module;
    }
  }
  return null;
}

// ------------------------------------------------------------------ 提示词素材

/** 给模型的能力字典摘要：引脚可用功能、发音人、默认值 → 防止编造 */
export function capabilityPromptText(cap: any, module: ProductJsonModule): string {
  const lines: string[] = [];
  lines.push(
    `模组：${module.name}（module_id=${module.moduleId}，p_system=${module.pSystem}，芯片 ${module.chipType}）`,
  );
  lines.push(
    `语言：${module.languages.join(" / ") || "cn"}；Flash 上限 ${module.flashLimitKb}KB；` +
      `支持：${Object.entries(module.supports)
        .map(([key, value]) => `${key}=${value ? "是" : "否"}`)
        .join(" ")}`,
  );
  lines.push(`默认配置：${JSON.stringify(module.defaults)}`);

  const pins = Array.isArray(cap?.pins) ? cap.pins : [];
  lines.push("引脚（只能使用这些功能名）：");
  for (const pin of pins) {
    const functions = Array.isArray(pin?.functions) ? pin.functions.join(" / ") : "";
    lines.push(`- 引脚 ${pin?.pin}：默认 ${pin?.default_function}；可用 ${functions}`);
  }

  const speakers = cap?.speakers && typeof cap.speakers === "object" ? cap.speakers : {};
  lines.push("发音人（pinyin 写在 voice.speaker）：");
  for (const [lang, list] of Object.entries(speakers as Record<string, any>)) {
    if (!Array.isArray(list)) continue;
    lines.push(
      `- ${lang}：${list
        .map((item: any) => `${item?.name_pinyin ?? item?.pinyin ?? "?"}(${item?.name ?? "?"})`)
        .join("、")}`,
    );
  }

  const uart = module.defaults.uart;
  if (uart && Object.keys(uart).length) {
    lines.push(`串口默认：${JSON.stringify(uart)}；串口优先级 ${module.defaults.uartPriority.join(" > ")}`);
  }
  return lines.join("\n");
}
