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
  /** 额外识别别名（能力字典里的 aliases，例如 CI-73T / CI1324） */
  aliases: string[];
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
  /** 按 ACmodel 查声学模型（value/level/size/lang）；旧版生成器没有这个导出时为 null */
  acousticModel: ((value: string) => any) | null;
  /** 注册本地扩展模组（vendor 的 data.registerModules） */
  registerModules: ((mods: Record<string, any>) => void) | null;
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
    acousticModel:
      typeof data.acousticModel === "function"
        ? (value: string) => data.acousticModel(String(value))
        : null,
    registerModules:
      typeof data.registerModules === "function" ? data.registerModules.bind(data) : null,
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
      registerExtraModules(lib, settings);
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

/**
 * 把本地扩展模组（SU-03T / SU-23T / SU-63T / CI-95Cx / CI-73Tx / JL-17T）注册进生成器。
 *
 * 数据文件由 `scripts/productjson-modules.ts` 从厂商平台抽取；缺文件时不算错误
 * （部署里只有 CI-03T 也能跑），JSON 坏掉才报错——否则会静默退回「只支持 CI-03T」
 * 而用户看不到任何提示。
 */
function registerExtraModules(lib: ProductJsonLib, settings: ProductJsonSettings): void {
  if (!lib.registerModules) return;
  const file = settings.modulesFile;
  if (!file || !fs.existsSync(file)) return;
  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`本地模组字典不是合法 JSON：${file}（${message(err)}）`);
  }
  const modules = parsed?.modules;
  if (!modules || typeof modules !== "object") {
    throw new Error(`本地模组字典缺少 modules 对象：${file}`);
  }
  lib.registerModules(modules);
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
    aliases: stringList(cap?.aliases),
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

/** 按 ACmodel 查声学模型（value/level/size/lang）；生成器没有这份数据时返回 null */
export async function getAcousticModel(
  value: string,
  settings: ProductJsonSettings = getProductJsonSettings(),
): Promise<any | null> {
  const key = String(value ?? "").trim();
  if (!key) return null;
  const lib = await loadProductJsonLib(settings);
  if (typeof lib.acousticModel !== "function") return null;
  try {
    return lib.acousticModel(key);
  } catch {
    return null;
  }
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

/** 精确匹配用的 token（名称 / 别名 / 系统名 / 芯片型号 / module_id） */
export function moduleTokens(module: ProductJsonModule): string[] {
  const out: string[] = [];
  for (const value of [
    module.name,
    ...(module.aliases ?? []),
    module.pSystem,
    module.chipType,
    module.moduleId > 0 ? String(module.moduleId) : "",
  ]) {
    const token = normalizeModuleToken(value);
    if (token && !out.includes(token)) out.push(token);
  }
  return out;
}

/**
 * 多个模组同时命中时的取舍：**命中越具体越优先，其次 Flash 越大越优先**。
 *
 * 这条规则解决的是「一个名字对应两个模组」的平台现状：
 *   * CI-95C 只有 CI-95C2 带这个别名（CI-95C1 要写全称），命中唯一；
 *   * CI1324 / CI-73T 两个 Flash 版本都带别名 → 取 2MB 版本，
 *     要 1MB 版本就写 CI-73T1 / CI-13241。
 * 文本命中时「具体」用命中串的归一化长度衡量（CI-1302 比 CI-1302x1 短，后者优先）。
 */
function pickBestMatch(
  hits: Array<{ module: ProductJsonModule; score: number }>,
): ProductJsonModule | null {
  if (!hits.length) return null;
  const best = [...hits].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.module.flashLimitKb !== a.module.flashLimitKb) {
      return b.module.flashLimitKb - a.module.flashLimitKb;
    }
    return a.module.moduleId - b.module.moduleId;
  })[0];
  return best.module;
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
  const hits: Array<{ module: ProductJsonModule; score: number }> = [];
  for (const module of modules) {
    if (module.pSystem === "jl_ac791n" && !tokens.some(t => t?.trim().toUpperCase() === module.name)) continue;
    const own = moduleTokens(module);
    const matched = wanted.filter((token) => own.includes(token));
    if (matched.length) {
      hits.push({
        module,
        score: Math.max(...matched.map((token) => token.length)),
      });
    }
  }
  return pickBestMatch(hits);
}

/** 在自由文本里找模组（需求里写了 CI-03T / ci03t / CI1302 / qytl_ci1302 都算） */
export function findModuleInText(
  text: string,
  modules: ProductJsonModule[],
): ProductJsonModule | null {
  const hay = String(text ?? "").slice(0, 20_000);
  if (!hay.trim()) return null;
  const hits: Array<{ module: ProductJsonModule; score: number }> = [];
  for (const module of modules) {
    if (module.pSystem === "jl_ac791n") {
      if (/(?:^|[^A-Za-z0-9_])JL-17T(?![A-Za-z0-9_])/i.test(hay)) hits.push({module,score:module.name.length});
      continue;
    }
    const sources = [module.name, ...(module.aliases ?? []), module.pSystem, module.chipType]
      .map((value) => String(value ?? "").trim())
      .filter((value) => value.length >= 3)
      .map((value) => ({ value, pattern: loosePattern(value) }))
      .filter((item) => item.pattern);
    let best = 0;
    for (const { value, pattern } of sources) {
      const re = new RegExp(`(?:^|[^A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, "i");
      if (re.test(hay)) best = Math.max(best, normalizeModuleToken(value).length);
    }
    if (best) hits.push({ module, score: best });
  }
  return pickBestMatch(hits);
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
  // JL-17T 引脚表里有大量显示/麦克风/USB/日志专用功能（LCD_*、MIC*、USB_*、LOG1_*、
  // POWER_KEY、MCPWM_*），生成器只支持 GPIO/UART/PWM 控制，别把它们喂给模型当可选项。
  const controlOnly = String(cap?.p_system ?? "") === "jl_ac791n";
  for (const pin of pins) {
    const all: string[] = Array.isArray(pin?.functions) ? pin.functions.map((x: unknown) => String(x)) : [];
    const visible = controlOnly ? all.filter((fn) => /^(GPIO|UART|PWM)/.test(fn)) : all;
    const functions = visible.join(" / ");
    lines.push(
      `- 引脚 ${pin?.pin}：默认 ${pin?.default_function}；可用 ${
        functions || "仅内部使用（麦克风/显示/USB 等，不参与控制）"
      }`,
    );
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
