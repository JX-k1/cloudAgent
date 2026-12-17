// P1：从 Huaqiu 按需下载 KiCad 原生符号/封装，落到 data/kicad-curated，
// 重建索引后成为「普通本地器件」，之后每次生成都能直接搜到（不再联网）。
//
// 配额与门禁都由调用方（工具循环）按管理后台配置控制，这里只做单颗料的搬运：
//   download → 校验结构 → 写盘（符号库 + .pretty）→ 重建索引 → 可选试跑门禁。

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { findExtraLibraryDirs, readProperty } from "./kicadLibrary";
import { getPartLibrary, readCandidate, resetPartLibrary } from "./kicadPartSearch";
import { getHuaqiuModels } from "./partSearchHuaqiu";
import { lcscOutputDir } from "./lcscFetch";
import { verifySpecPartRow, type VerifyOutcome } from "./specPartVerify";
import type { SpecPartRow } from "../db/hardwareSpecParts";
import type { PartGateMode } from "../db/hardwareSettings";

const MAX_DOWNLOAD_BYTES = 4 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/** 写入 curated 的库名前缀，便于后台区分来源 */
export const HUAQIU_LIB_PREFIX = "huaqiu_";

/** mpn → 安全的文件名/库名（KiCad 库名不能带路径分隔符与空格） */
export function sanitizePartName(raw: unknown): string {
  const text = String(raw ?? "").trim();
  const cleaned = text
    .replace(/[^A-Za-z0-9_.+-]+/g, "_")
    .replace(/^[_.+-]+|[_.+-]+$/g, "")
    .slice(0, 48);
  return cleaned || `part_${crypto.createHash("sha1").update(text).digest("hex").slice(0, 8)}`;
}

export function buildLibName(mpn: string): string {
  return `${HUAQIU_LIB_PREFIX}${sanitizePartName(mpn)}`;
}

export interface ImportPaths {
  libName: string;
  symbolFile: string;
  footprintDir: string;
  footprintFile: string;
  footprintName: string;
}

export function buildImportPaths(baseDir: string, mpn: string, footprintBase: string): ImportPaths {
  const libName = buildLibName(mpn);
  // Huaqiu 有些封装 URL 是 36 位不透明 id（如 wKgzI2bl...），直接当封装名不友好，
  // 这类统一回退成 `<库名>_fp`。
  const opaque = footprintBase.length > 24 && /^[A-Za-z0-9]+$/.test(footprintBase);
  const rawName = !footprintBase || opaque ? `${libName}_fp` : footprintBase;
  const footprintName = sanitizePartName(rawName);
  const symbolFile = path.join(baseDir, `${libName}.kicad_sym`);
  const footprintDir = path.join(baseDir, `${libName}.pretty`);
  return {
    libName,
    symbolFile,
    footprintDir,
    footprintFile: path.join(footprintDir, `${footprintName}.kicad_mod`),
    footprintName,
  };
}

/** 从 start 的 '(' 读到配对的 ')'（跳过字符串里的括号） */
function readBalanced(text: string, start: number): string | null {
  if (text[start] !== "(") return null;
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (inString) {
      if (ch === "\\") index += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * 取 .kicad_sym 里的顶层 symbol（跳过 `NAME_0_1` 这类子单元）。
 * 兼容两种输入：完整库文件（root = kicad_symbol_lib）与单个 symbol 片段。
 */
export function extractTopSymbol(text: string): { name: string; block: string } | null {
  const source = String(text ?? "");
  let depth = 0;
  let inString = false;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (inString) {
      if (ch === "\\") index += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      if (source.startsWith("(symbol", index)) {
        const name = /^\(symbol\s+"([^"]*)"/.exec(source.slice(index))?.[1] ?? "";
        // 顶层库文件：root(kicad_symbol_lib) 的子节点深度为 2；单 symbol 文件深度为 1
        if (name && !/_\d+_\d+$/.test(name) && (depth === 1 || depth === 2)) {
          const block = readBalanced(source, index);
          if (block && /\(pin\s/.test(block)) return { name, block };
        }
      }
      continue;
    }
    if (ch === ")") depth -= 1;
  }
  return null;
}

/** 去掉厂商料号里的分隔符/大小写差异，便于比较「料号」与「EDA 符号实际身份」 */
function compactPartIdentity(value: string): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

/**
 * 下载到的 EDA 符号是否真的属于请求的料号。
 *
 * Huaqiu 的 EDA 模型关联存在错配：例如请求 `74AHCT1G125DBVTG4`，返回的符号和
 * Value 都是 `NLVVHC1G125DFT2G`（74VHC，CMOS 输入门限，不能可靠做 3.3V→5V）。
 * 只按 MPN 文件名落盘、却把错符号当该料号用，会把错误带进原理图且很难在后续
 * 网表检查里发现。这里在写盘前核对符号名或 Value：忽略大小写/分隔符，允许
 * 订购后缀（如 TR、G4、Tape&Reel）带来的少量长度差；完全不相干就拒绝导入。
 */
export function symbolIdentityMatches(mpn: string, symbolName: string, symbolValue = ""): boolean {
  const requested = compactPartIdentity(mpn);
  if (!requested) return false;
  for (const candidate of [symbolName, symbolValue]) {
    const actual = compactPartIdentity(candidate);
    if (!actual) continue;
    if (actual === requested) return true;
    const difference = Math.abs(actual.length - requested.length);
    if (difference <= 6 && (actual.startsWith(requested) || requested.startsWith(actual))) return true;
  }
  return false;
}

/** 把 symbol 的 Footprint 属性改成我们写盘时的 `库名:封装名` */
export function rewriteFootprintProperty(
  symbolBlock: string,
  libName: string,
  footprintName: string,
): string {
  const target = `${libName}:${footprintName}`;
  if (/\(property\s+"Footprint"\s+"[^"]*"/.test(symbolBlock)) {
    return symbolBlock.replace(
      /(\(property\s+"Footprint"\s+)"[^"]*"/,
      `$1"${target}"`,
    );
  }
  // 没有该属性时补一条（放在 block 开头的 symbol 名之后即可被 KiCad 识别）
  return symbolBlock.replace(
    /(^\(symbol\s+"[^"]*")/,
    `$1\n    (property "Footprint" "${target}" (at 0 0 0) (effects (font (size 1.27 1.27)) (hide yes)))`,
  );
}

/** 组装一个只含该 symbol 的 .kicad_sym 文件（保留原文件的 version，兼容不同 KiCad） */
export function buildSymbolLibrary(text: string, symbolBlock: string): string {
  const version = /\(version\s+(\d+)\)/.exec(text)?.[1] ?? "20231120";
  return [
    `(kicad_symbol_lib (version ${version}) (generator "huaqiu-import")`,
    symbolBlock,
    ")",
    "",
  ].join("\n");
}

/** 从 URL 猜封装名（去掉扩展名，取文件名） */
export function footprintBaseFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const base = pathname.split("/").filter(Boolean).pop() ?? "";
    return base.replace(/\.(kicad_mod|mod|kicad|zip)$/i, "");
  } catch {
    return "";
  }
}

async function downloadText(url: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    headers: { "user-agent": "cloud-agent/huaqiu-import" },
  });
  if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_DOWNLOAD_BYTES) throw new Error("模型文件过大（>4MB）");
  const text = await response.text();
  if (text.length > MAX_DOWNLOAD_BYTES) throw new Error("模型文件过大（>4MB）");
  return text;
}

export interface ImportHuaqiuInput {
  manufacturerId: string;
  mpn: string;
  /** 门禁：strict=不过就删掉；warn=保留但标记；off=不试跑 */
  gateMode: PartGateMode;
  fetchImpl?: typeof fetch;
  /** 测试注入：写盘目录 */
  baseDir?: string;
}

export interface ImportHuaqiuResult {
  ok: boolean;
  libId?: string;
  footprint?: string;
  pins?: Array<{ number: string; name: string }>;
  fromCache?: boolean;
  gate?: { mode: PartGateMode; ok: boolean; error?: string | null };
  warning?: string;
  error?: string;
}

function cleanupFiles(paths: ImportPaths): void {
  try {
    fs.rmSync(paths.symbolFile, { force: true });
    fs.rmSync(paths.footprintFile, { force: true });
    fs.rmdirSync(paths.footprintDir);
  } catch {
    // 目录非空/文件已不存在都无所谓
  }
}

/** 已有的导入（同一颗料第二次）直接复用，不再下载 */
function existingImport(baseDir: string, mpn: string): { libId: string; footprint: string | null } | null {  const libName = buildLibName(mpn);
  const symbolFile = path.join(baseDir, `${libName}.kicad_sym`);
  if (!fs.existsSync(symbolFile)) return null;
  try {
    const symbol = extractTopSymbol(fs.readFileSync(symbolFile, "utf8"));
    if (!symbol) return null;
    if (!symbolIdentityMatches(mpn, symbol.name, readProperty(symbol.block, "Value"))) return null;
    const libId = `${libName}:${symbol.name}`;
    const candidate = readCandidate(libId);
    return candidate ? { libId, footprint: candidate.footprint } : null;
  } catch {
    return null;
  }
}

/** 该 mpn 是否已经导入过（命中缓存时不占用下载配额） */
export function isPartImported(mpn: string, baseDir?: string): boolean {
  const dir = baseDir ?? lcscOutputDir(findExtraLibraryDirs());
  return Boolean(existingImport(dir, mpn));
}

async function runGate(
  libId: string,
  footprint: string,
  pins: Array<{ number: string; name: string }>,
  mpn: string,
): Promise<VerifyOutcome> {
  const row = {
    name: mpn,
    lib_id: libId,
    footprint,
    pins_json: JSON.stringify(pins.map((pin) => ({ number: pin.number, name: pin.name }))),
  } as unknown as SpecPartRow;
  return verifySpecPartRow(row);
}

/**
 * 导入一颗网络器件。返回的 libId 可直接写进 design.yaml（已重建索引、已过门禁）。
 * 失败时不会留下半成品（strict 模式会清理写盘文件）。
 */
export async function importHuaqiuPart(input: ImportHuaqiuInput): Promise<ImportHuaqiuResult> {
  const manufacturerId = String(input.manufacturerId ?? "").trim();
  const mpn = String(input.mpn ?? "").trim();
  if (!manufacturerId || !mpn) return { ok: false, error: "缺少 manufacturerId 或 mpn" };
  if (!getPartLibrary()) return { ok: false, error: "本机 KiCad 库不可用" };

  const baseDir = input.baseDir ?? lcscOutputDir(findExtraLibraryDirs());
  const cached = existingImport(baseDir, mpn);
  if (cached) {
    const candidate = readCandidate(cached.libId);
    return {
      ok: true,
      fromCache: true,
      libId: cached.libId,
      footprint: cached.footprint ?? undefined,
      pins: candidate?.pins,
    };
  }

  const models = await getHuaqiuModels({ manufacturerId, mpn });
  if (!models) return { ok: false, error: "取不到该器件的 EDA 模型（网络或数据缺失）" };
  const symbolModel = models.symbol;
  const footprintModel = models.footprint;
  if (!symbolModel) return { ok: false, error: "该器件没有 KiCad 符号模型" };
  if (!footprintModel) return { ok: false, error: "该器件没有 KiCad 封装模型" };

  const fetchImpl = input.fetchImpl ?? fetch;
  let symbolText: string;
  let footprintText: string;
  try {
    symbolText = await downloadText(symbolModel.url, fetchImpl);
    footprintText = await downloadText(footprintModel.url, fetchImpl);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "下载失败" };
  }

  const symbol = extractTopSymbol(symbolText);
  if (!symbol) return { ok: false, error: "下载的符号文件无法解析（格式不兼容）" };
  const symbolValue = readProperty(symbol.block, "Value");
  if (!symbolIdentityMatches(mpn, symbol.name, symbolValue)) {
    return {
      ok: false,
      error:
        `供应商返回的符号是 ${symbol.name}（Value=${symbolValue || "空"}），与要导入的料号 ${mpn} 不一致；` +
        "已拒绝导入，未写入本地库。请改用本机官方符号或换一个数据对应的料号。",
    };
  }
  if (/\(extends\s+"/.test(symbol.block)) {
    return { ok: false, error: "该符号是 extends 派生件，缺少父符号，无法单独导入" };
  }
  if (!/\(footprint\s+"/.test(footprintText) && !/\(module\s+"/.test(footprintText)) {
    return { ok: false, error: "下载的封装文件无法解析（格式不兼容）" };
  }

  const paths = buildImportPaths(baseDir, mpn, footprintBaseFromUrl(footprintModel.url));
  try {
    fs.mkdirSync(paths.footprintDir, { recursive: true });
    const patchedSymbol = rewriteFootprintProperty(symbol.block, paths.libName, paths.footprintName);
    fs.writeFileSync(paths.symbolFile, buildSymbolLibrary(symbolText, patchedSymbol), "utf8");
    fs.writeFileSync(paths.footprintFile, footprintText, "utf8");
  } catch (err) {
    cleanupFiles(paths);
    return { ok: false, error: err instanceof Error ? err.message : "写盘失败" };
  }

  // 新库需要重建索引
  resetPartLibrary();
  const libId = `${paths.libName}:${symbol.name}`;
  const candidate = readCandidate(libId);
  if (!candidate) {
    cleanupFiles(paths);
    resetPartLibrary();
    return { ok: false, error: `导入后索引里找不到 ${libId}` };
  }
  const footprint = `${paths.libName}:${paths.footprintName}`;

  if (input.gateMode === "off") {
    return { ok: true, libId, footprint, pins: candidate.pins, gate: { mode: "off", ok: true } };
  }
  const outcome = await runGate(libId, footprint, candidate.pins, mpn);
  if (!outcome.ok && input.gateMode === "strict") {
    cleanupFiles(paths);
    resetPartLibrary();
    return {
      ok: false,
      error: `试跑门禁未通过：${outcome.error ?? "未知原因"}`,
      gate: { mode: "strict", ok: false, error: outcome.error },
    };
  }
  return {
    ok: true,
    libId,
    footprint,
    pins: candidate.pins,
    gate: { mode: input.gateMode, ok: outcome.ok, error: outcome.error },
    warning: outcome.ok
      ? undefined
      : `门禁未通过（${outcome.error ?? "未知原因"}），按「仅告警」策略保留，请复核`,
  };
}
