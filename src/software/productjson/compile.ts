import { verifyDog } from "./mechanicalDog";
import { verifyPinPlan } from "./pinPlan";
import { configureJl, prepareJlSpec } from "./jlFeatures";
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
import { analyzeVoiceBudget, collectVoiceTexts, voiceBudgetItems } from "./voiceBudget";
import { englishVoiceSpec } from "./englishVoice";
import { checkEditorActions, syncDeviceVolume } from "./platformVoice";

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
  wakeupSensitive: "low" | "middle" | "high";
  wakeReplies: string[];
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

function isPythonIntLiteral(value: unknown): boolean {
  if (typeof value === "number") return Number.isSafeInteger(value);
  if (typeof value !== "string") return false;
  const text = value.trim();
  return /^[+-]?\d+(?:_\d+)*$/.test(text) && Number.isSafeInteger(Number(text.replace(/_/g, "")));
}

function firstPresentKey(
  row: any,
  keys: string[],
): { key: string; value: unknown } | null {
  for (const key of keys) {
    if (row && Object.prototype.hasOwnProperty.call(row, key)) {
      return { key, value: row[key] };
    }
  }
  return null;
}

/**
 * 在进入上游 build() 前找出会被 int() 转换的非数字字段。
 *
 * 上游对 duty/period/times/voice.brightness 等直接 int(value)，模型一旦把
 * “last_brightness”这类变量名填进去，只会抛出一句没有字段路径的
 * `invalid literal for int() with base 10`，修复轮不知道改哪里。这里提前给出
 * spec 内的具体路径，供修复提示直接定位。
 */
export function findInvalidSpecIntegerFields(spec: any): string[] {
  const issues: string[] = [];
  const check = (path: string, value: unknown, hint = "必须填整数"): void => {
    if (isPythonIntLiteral(value)) return;
    issues.push(
      `${path} 当前为 ${JSON.stringify(value)?.slice(0, 80)}，${hint}；不能填变量名或表达式`,
    );
  };

  const voice = spec?.voice;
  if (voice && typeof voice === "object") {
    for (const key of ["volume", "speed", "brightness", "pitch"]) {
      if (Object.prototype.hasOwnProperty.call(voice, key)) {
        check(
          `voice.${key}`,
          voice[key],
          key === "brightness"
            ? "必须是 0–100 的整数（这是播报音色参数，不是灯亮度）"
            : "必须是 0–100 的整数",
        );
      }
    }
    if (voice.exit && Object.prototype.hasOwnProperty.call(voice.exit, "time")) {
      check("voice.exit.time", voice.exit.time, "必须是正整数（秒）");
    }
  }

  if (Array.isArray(spec?.pins)) {
    spec.pins.forEach((pin: any, index: number) => {
      if (!/^PWM/i.test(pin?.function) || pin.params?.frequency === undefined) return;
      const hz = pin.params.frequency;
      if (!Number.isSafeInteger(hz) || hz <= 0) {
        issues.push(`pins[${index}].params.frequency 必须是以 Hz 为单位的正整数，例如 500`);
      }
    });
  }

  const behaviors = Array.isArray(spec?.behaviors) ? spec.behaviors : [];
  behaviors.forEach((behavior: any, bi: number) => {
    const controls = Array.isArray(behavior?.controls) ? behavior.controls : [];
    controls.forEach((control: any, ci: number) => {
      const base = `behaviors[${bi}].controls[${ci}]`;
      if (control?.type === "gpio") {
        for (const key of ["duty", "period", "times"]) {
          if (Object.prototype.hasOwnProperty.call(control, key)) {
            check(
              `${base}.${key}`,
              control[key],
              key === "duty"
                ? control.op === "increase" || control.op === "decrease"
                  ? "必须是固定整数步长（如 20）"
                  : "必须是目标占空比整数（关灯用 0，开灯用约定档位，无法直接引用亮度变量）"
                : "必须是整数",
            );
          }
        }
      }
      if (
        control?.type === "sys" &&
        control?.sys_opr === "timer_start"
      ) {
        const duration = firstPresentKey(control, ["time", "duration", "arg2"]);
        if (duration && duration.value !== null && duration.value !== undefined) {
          check(`${base}.${duration.key}`, duration.value, "必须是整数毫秒数");
        }
      }
    });
  });

  const timers = Array.isArray(spec?.timers) ? spec.timers : [];
  timers.forEach((timer: any, ti: number) => {
    const duration = firstPresentKey(timer, ["time", "duration"]);
    if (duration && duration.value !== null && duration.value !== undefined) {
      check(`timers[${ti}].${duration.key}`, duration.value, "必须是整数毫秒数");
    }
  });

  return issues;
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

function checkEnglishVoice(doc: any, items: ReportItem[]) {
  if (doc?.p_language !== "en" || !Array.isArray(doc._ver_list)) return;
  const ci = /^CI-/i.test(doc._module_name_) || /^qytl/.test(doc._p_system_);
  const pattern = ci ? /^[A-Z]+(?:-[A-Z]+)*$/ : /^[A-Za-z]+(?: [A-Za-z]+)*$/;
  doc._ver_list.forEach((version: any, index: number) => {
    const report = (path: string, message: string, severity = "error") =>
      items.push({ severity, layer: "L2", code: "M6", path: "$._ver_list[" + index + "]." + path, message });
    const check = (raw: unknown, path: string) => {
      for (const word of String(raw ?? "").split("|")) {
        if (!pattern.test(word)) report(path, "英文识别词" + (ci ? "须全大写，单词用短横线连接" : "须用空格分词") + "：" + word);
      }
    };
    const wake = safeJsonParse(version?.wakeup)?.wakeupWord;
    if (Array.isArray(wake)) wake.forEach((entry, i) => {
      const path = "wakeup.wakeupWord[" + i + "].word";
      check(entry?.word, path);
      const words = String(entry?.word ?? "").toUpperCase().split(/[- ]/);
      if (words.length < 2 || words.length > 4 || new Set(words).size !== words.length ||
          words.some(w => ["HI", "HELLO", "HEY"].includes(w))) {
        report(path, "英文唤醒词建议 2–4 个单词、4–6 个音节，避免日常问候和叠词", "warning");
      }
    });
    const cmd = safeJsonParse(version?.cmd);
    const natural = String(safeJsonParse(version?.signal)?.zi_ran_shuo) === "1";
    if (Array.isArray(cmd?.cmdWord)) cmd.cmdWord.forEach((row: any, i: number) => {
      if (row?.word) check(row.word, "cmd.cmdWord[" + i + "].word");
      if (natural && String(row?.word ?? "").includes("|"))
        report("cmd.cmdWord[" + i + "].word", "开启自然说后每个行为只能设置一条命令词");
    });
    if (cmd?.cmdWrong?.word) check(cmd.cmdWrong.word, "cmd.cmdWrong.word");
    const exit = safeJsonParse(version?.other_config)?.exitCmd;
    if (Array.isArray(exit)) exit.forEach((word, i) => check(word, "other_config.exitCmd[" + i + "]"));
    for (const { text, path } of collectVoiceTexts({ _ver_list: [version] })) {
      if (text.split("|").some(part => part.length > 500 || !/^[A-Za-z ,.?]+$/.test(part))) {
        report(path.replace(/^_ver_list\[0\]\./, ""), "英文播报每条最多 500 字符，仅用英文字母、空格和英文逗号、句号、问号，数字请拼写为英文：" + text);
      }
    }
  });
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
  if (doc?._p_system_==="jl_ac791n") {
    const online=doc._ver_list?.some((v:any)=>{
      const cmd=safeJsonParse(v?.cmd);
      return cmd?.iot?.iotserver==="enable" || cmd?.agent?.agentserver==="enable" || cmd?.mcp?.is_publish===true;
    });
    if (Number(doc.module_id)!==52 || (Number(doc.scene_id)!==2 && (online || Number(doc.scene_id)!==1)))
      items.push({severity:"error",layer:"业务",code:"JL_SCENE",path:"$.scene_id",message:"JL-17T 联网产品需要大模型场景（2），请检查模组与场景"});
  }
  if (Array.isArray(doc?._ver_list)) doc._ver_list.forEach((version: any, index: number) => {
    try {
      checkEditorActions(version);
    } catch (err) {
      items.push({ severity: "error", layer: "业务", code: "EDITOR_ACTIONS",
        path: `$._ver_list[${index}].action_config`, message: (err as Error).message });
    }
  });
  checkEnglishVoice(doc, items);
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
    commands: commands.filter((x:any)=>x.isCMD!==false).length,
    pins: pins.length,
    wakeupWords,
    wakeupSensitive: wakeup?.wakeupSensitive ?? "middle",
    wakeReplies: Array.isArray(wakeup?.wakeReply) ? wakeup.wakeReply : [],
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
  const numericIssues = findInvalidSpecIntegerFields(spec);
  if (numericIssues.length) {
    throw new ProductJsonCompileError(
      `spec 数值字段不合法：\n${numericIssues.map((line) => `- ${line}`).join("\n")}`,
    );
  }
  const lib = await loadProductJsonLib();
  let doc: any;
  try {
    doc = lib.build(spec.product?.module === "JL-17T" ? prepareJlSpec(spec) : englishVoiceSpec(spec));
    if (doc._p_system_ === "jl_ac791n" && spec.jl) configureJl(doc,spec.jl,spec.dog);
    if (spec.voice?.volume !== undefined) syncDeviceVolume(doc);
    if (spec.dog) verifyDog(doc, spec.dog, spec.jl.voiceChat);
    if (spec.pinPlan) verifyPinPlan(doc, spec.pinPlan);
  } catch (err) {
    throw new ProductJsonCompileError(err instanceof Error ? err.message : String(err));
  }
  return assessProductJson(doc);
}

/** 导入的模板已包含平台动作与触发条件，直接验证最终文档，避免转换为简化 spec 时丢失控制逻辑。 */
export async function assessProductJson(doc: any): Promise<CompiledProductJson> {
  const lib = await loadProductJsonLib();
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

export interface SpecAttempt {
  attempt: number;
  model: string;
  stage: "parse" | "capability" | "compile" | "validate" | "passed";
  content: string;
  spec?: unknown;
  errors: string[];
}

/** 仅随任务保存诊断信息，不注册为用户下载产物。 */
export async function saveSpecAttempt(taskId: string, record: SpecAttempt, settings: ProductJsonSettings) {
  const file = productJsonArtifactPath(taskId, `spec-attempt-${record.attempt}.json`, settings);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(record, null, 2), { mode: 0o600 });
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
  const pinPlan = input.spec.dog?.pinPlan ?? input.spec.pinPlan;
  if (pinPlan) {
    verifyPinPlan(input.doc, pinPlan);
    await fs.writeFile(path.join(dir,"pin-plan.json"), JSON.stringify({
      ...pinPlan, taskId:input.taskId,
      activeLow:input.spec.dog?.activeLow, productHash:createHash("sha256").update(buffer).digest("hex"),
    },null,2),"utf8");
  }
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
