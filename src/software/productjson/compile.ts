// spec → 产品版本 JSON：编译、三层校验、摘要与落盘。
//
// 上游的 build() 只补机械字段，不做业务校验；所以这里必须紧接着跑 validate()，
// 并把错误按 `[层] 规则码 路径: 原因（建议）` 格式化——这份文本会直接进模型修复轮，
// 也会原样写进任务结果给用户看。

import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { getProductJsonSettings, type ProductJsonSettings } from "./config";
import { loadProductJsonLib } from "./lib";
import { analyzeVoiceBudget, voiceBudgetItems } from "./voiceBudget";

export interface ReportItem {
  severity: string;
  layer: string;
  code: string;
  path: string;
  message: string;
  suggestion?: string;
}

export interface CompiledProductJson {
  doc: any;
  ok: boolean;
  errors: string[];
  warnings: string[];
  items: ReportItem[];
  summary: ProductJsonSummary;
}

export interface ProductJsonSummary {
  productName: string;
  moduleName: string;
  pSystem: string;
  language: string;
  version: string;
  versions: number;
  actions: number;
  commands: number;
  pins: number;
  wakeupWords: string[];
  /** 去重后的播报词条数（平台按词条合成音频） */
  voiceEntries: number;
  /** 播报音频估算占用（KB） */
  voiceEstimatedKb: number;
  /** 该配置可用的音频预算（KB）；无法估算时为 0 */
  voiceBudgetKb: number;
}

export class ProductJsonCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductJsonCompileError";
  }
}

function safeJsonParse(text: unknown): any {
  if (typeof text !== "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function formatReportItem(item: ReportItem): string {
  const where = [item.path, item.message].filter(Boolean).join("：");
  const suggestion = item.suggestion ? `（建议：${item.suggestion}）` : "";
  return `[${item.layer}/${item.severity}] ${item.code} ${where}${suggestion}`;
}

/** 校验一份已生成的产品版本 JSON（不抛异常，报告见返回值） */
export async function validateProductJsonDoc(
  doc: any,
  strict = false,
): Promise<{ ok: boolean; items: ReportItem[]; errors: string[]; warnings: string[] }> {
  const lib = await loadProductJsonLib();
  const report = lib.validate(doc, strict);
  const items: ReportItem[] = Array.isArray(report?.items)
    ? report.items.map((item: any) => ({
        severity: String(item?.severity ?? "error"),
        layer: String(item?.layer ?? "L?"),
        code: String(item?.code ?? ""),
        path: String(item?.path ?? ""),
        message: String(item?.message ?? ""),
        suggestion: item?.suggestion ? String(item.suggestion) : undefined,
      }))
    : [];
  const errors = items.filter((item) => item.severity === "error").map(formatReportItem);
  const warnings = items.filter((item) => item.severity !== "error").map(formatReportItem);
  return { ok: Boolean(report?.ok) && errors.length === 0, items, errors, warnings };
}

export function summarizeProductJson(doc: any): ProductJsonSummary {
  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const actionConfig = safeJsonParse(version.action_config);
  const cmd = safeJsonParse(version.cmd);
  const pinConfig = safeJsonParse(version.pin_config);
  const actions = Array.isArray(actionConfig) ? actionConfig : [];
  const commands = Array.isArray(cmd?.cmdWord) ? cmd.cmdWord : [];
  const pins = Array.isArray(pinConfig) ? pinConfig : [];
  const wakeup = safeJsonParse(version.wakeup);
  const wakeupWords = Array.isArray(wakeup?.wakeupWord)
    ? wakeup.wakeupWord.map((item: any) => String(item?.word ?? "")).filter(Boolean)
    : [];
  return {
    productName: String(doc?.p_name ?? ""),
    moduleName: String(doc?._module_name_ ?? ""),
    pSystem: String(doc?._p_system_ ?? ""),
    language: String(doc?.p_language ?? ""),
    version: String(version.version ?? ""),
    versions: Array.isArray(doc?._ver_list) ? doc._ver_list.length : 0,
    actions: actions.length,
    commands: commands.length,
    pins: pins.length,
    wakeupWords,
    voiceEntries: 0,
    voiceEstimatedKb: 0,
    voiceBudgetKb: 0,
  };
}

/**
 * spec → 产品版本 JSON + 校验。
 * build() 抛错（spec 结构问题 / 未知模组）转成带原因的错误，交给调用方决定是否修。
 *
 * 除了平台校验，还会把「播报音频体积」算进来：平台按词条合成音频，
 * 条数/字数一多固件就超 Flash，而平台只会回一句「固件超大」。
 */
export async function compileProductJson(spec: any): Promise<CompiledProductJson> {
  const lib = await loadProductJsonLib();
  let doc: any;
  try {
    doc = lib.build(spec);
  } catch (err) {
    throw new ProductJsonCompileError(err instanceof Error ? err.message : String(err));
  }
  const report = await validateProductJsonDoc(doc);
  const items: ReportItem[] = [...report.items];
  let budget: ReturnType<typeof analyzeVoiceBudget> = null;
  try {
    budget = analyzeVoiceBudget(doc, lib);
    if (budget) items.push(...voiceBudgetItems(budget));
  } catch {
    // 体积估算失败不该挡住生成：平台构建时还有一次真实验证
    budget = null;
  }
  const errors = items.filter((item) => item.severity === "error").map(formatReportItem);
  const warnings = items.filter((item) => item.severity !== "error").map(formatReportItem);
  const summary = summarizeProductJson(doc);
  if (budget) {
    summary.voiceEntries = budget.entries;
    summary.voiceEstimatedKb = budget.estimatedKb;
    summary.voiceBudgetKb = budget.budgetKb;
  }
  return {
    doc,
    ok: report.ok && errors.length === 0,
    errors,
    warnings,
    items,
    summary,
  };
}

// ------------------------------------------------------------------ 产物落盘

const TASK_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function assertTaskId(taskId: string): string {
  const value = String(taskId ?? "");
  if (!TASK_ID_RE.test(value)) throw new Error("无效的任务 ID");
  return value;
}

export function productJsonArtifactPath(
  taskId: string,
  fileName = "product.json",
  settings: ProductJsonSettings = getProductJsonSettings(),
): string {
  const base = path.resolve(settings.artifactDir);
  const target = path.resolve(base, assertTaskId(taskId), fileName);
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error("非法的产物路径");
  return target;
}

/** 保存 spec / 产品版本 JSON / 校验报告，返回相对产物目录的路径与文件信息 */
export async function saveProductJsonArtifacts(input: {
  taskId: string;
  spec: any;
  doc: any;
  summary?: ProductJsonSummary;
  report: { ok: boolean; items: ReportItem[]; errors: string[]; warnings: string[] };
}): Promise<{
  dirName: string;
  productFile: string;
  filename: string;
  sizeBytes: number;
  sha256: string;
}> {
  const dir = path.dirname(productJsonArtifactPath(input.taskId));
  await fs.mkdir(dir, { recursive: true });
  const productText = `${JSON.stringify(input.doc, null, 2)}\n`;
  const buffer = Buffer.from(productText, "utf8");
  await fs.writeFile(path.join(dir, "product.json"), buffer);
  await fs.writeFile(
    path.join(dir, "spec.json"),
    `${JSON.stringify(input.spec, null, 2)}\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(dir, "report.json"),
    `${JSON.stringify(input.report, null, 2)}\n`,
    "utf8",
  );
  const summary = input.summary ?? summarizeProductJson(input.doc);
  return {
    dirName: path.basename(dir),
    productFile: path.join(path.basename(dir), "product.json").split(path.sep).join("/"),
    filename: productJsonFileName(summary, input.taskId),
    sizeBytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

/** 下载用的文件名：产品名 + 版本号，去掉路径/控制字符，兜底用任务 ID */
export function productJsonFileName(
  summary: Pick<ProductJsonSummary, "productName" | "version">,
  taskId: string,
): string {
  const base = [summary.productName, summary.version].filter(Boolean).join("-");
  const cleaned = String(base)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return cleaned ? `${cleaned}.json` : `${taskId}-product.json`;
}

export async function readProductJsonArtifact(taskId: string): Promise<string> {
  return fs.readFile(productJsonArtifactPath(taskId), "utf8");
}
