// 需求 → spec（产品版本配置意图）。
//
// 一次模型调用产出 spec，随后立刻用上游 build()+validate() 做确定性校验；
// 校验不过才带着「规则码 + 路径 + 原因」回模型修一次（默认最多 2 次尝试）。
// 引脚、发音人、枚举都来自能力字典，模型编造的会被校验器当场拦下。

import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";

import type { AppConfig } from "../../types";
import { invokeHardwareModel } from "../../hardware/model";
import type { HardwareTokenCall } from "../../hardware/modelUsage";
import { getModelConfigForScopeSync } from "../../db/modelConfigs";
import type { RequirementBrief } from "../../server/services/requirementBrief";

import { compileProductJson, type CompiledProductJson } from "./compile";
import { capabilityPromptText, getModuleCapability, type ProductJsonModule } from "./lib";

export class ProductJsonSpecError extends Error {
  errors: string[];

  constructor(message: string, errors: string[] = []) {
    super(message);
    this.name = "ProductJsonSpecError";
    this.errors = errors;
  }
}

const CONTROL_TABLE = [
  "控制项 controls[].type 只有这几种：",
  "- gpio：function、op 取 set/pulse/increase/decrease、voltage 取 high/low、duty、period、times",
  '- uart_send：data 是十六进制字符串（如 "AA 55 01 00 55 AA"），function 可省略（默认 UART1_TX）',
  "- uart_baud_sync：function 可省略",
  "- play：texts 是播报文本数组",
  "- sys：sys_type、sys_opr，只能取下面的白名单",
  "- var：name、op 取 set/increase/decrease、mode 取 data/param/var、data/param/var",
].join("\n");

const SYS_WHITELIST = [
  "sys_type 白名单：play / asr / timer / timers / process / doa / boot",
  "sys_opr 白名单（只列常用的）：user_player_stop、user_player_set_volume_min/max/mid/up/down、" +
    "user_player_speaker_mute/unmute、user_player_shutup_mode/exit、user_player_beep_mode、" +
    "user_player_normal_mode、user_asr_goto_sleep/goto_awakend、user_asr_recognize_enable/disable、" +
    "user_asr_word_enable/disable、user_asr_timeout_enable/disable、uni_reboot、watchDogReboot、" +
    "timer_start、timer_stop、goto_action",
].join("\n");

const SPEC_EXAMPLE = `{
  "product": {"name": "智能台灯", "language": "cn", "goods_name": "智能家居"},
  "version": {"mode": 2, "describe": "初版：开关灯 + 串口上报", "date": "20261203"},
  "wakeup": {"sensitive": "middle", "words": ["你好小美"], "replies": ["我在"]},
  "voice": {"welcome": {"enable": true, "text": "台灯已就绪"}},
  "pins": [],
  "behaviors": [
    {
      "action": "TurnOn",
      "trigger": ["cmd"],
      "words": ["打开台灯", "开灯"],
      "reply": "好的，已开灯",
      "controls": [
        {"type": "gpio", "function": "GPIO_A0", "op": "set", "voltage": "high"},
        {"type": "uart_send", "data": "AA 55 01 00 55 AA"}
      ]
    }
  ],
  "variables": [],
  "study": {"enable": false},
  "help": {"enable": false},
  "timers": []
}`;

export function specSystemPrompt(module: ProductJsonModule, capabilityText: string): string {
  return [
    "你是语音模组固件配置工程师，负责把用户需求转成平台可导入的「产品版本配置意图（spec）」。",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要注释。",
    "",
    `目标模组固定为 ${module.name}（module_id=${module.moduleId}，芯片 ${module.chipType}），不要换模组。`,
    "引脚功能名、发音人、枚举值只能来自下面的能力字典；禁止编造平台没有的项。",
    "",
    "JSON 结构（字段可省略，省略即用平台默认值）：",
    "{",
    '  "product": {"name": "产品名（≤20 字）", "language": "cn", "goods_name": "品类名（≤10 字）"},',
    '  "version": {"mode": 2, "describe": "本版说明（≤40 字）", "date": "YYYYMMDD"},',
    '  "wakeup": {"sensitive": "low|middle|high", "words": ["3-6 字中文唤醒词，不含数字"], "replies": ["应答语"]},',
    '  "voice": {"welcome": {"enable": true, "text": "开机播报"}, "exit": {"time": 15, "cmds": ["退出词"], "replies": ["退出应答"]}},',
    '  "pins": [],',
    '  "behaviors": [',
    '    {"action": "TurnOn", "trigger": ["cmd"], "words": ["打开台灯", "开灯"], "reply": "好的，已开灯",',
    '     "controls": [{"type": "gpio", "function": "GPIO_A0", "op": "set", "voltage": "high"}]}',
    "  ],",
    '  "variables": [], "study": {"enable": false}, "help": {"enable": false}, "timers": []',
    "}",
    "",
    CONTROL_TABLE,
    SYS_WHITELIST,
    "",
    "硬性规则：",
    "- action 必须匹配 ^[a-zA-Z$_][a-zA-Z\\d_]*$，长度 2–15，全局唯一；",
    "- 命令词是中文短语，多条写在 words 数组里（生成器自己用竖线连接）；reply 里不要写竖线；",
    "- 唤醒词 3–6 个中文字，不能含数字；",
    "- controls 里的 function 必须是能力字典里该模组存在的引脚功能名；用了哪个功能就不要再写 pins 覆盖；",
    "- 一个用户功能 = 一个 behavior：开关类用 gpio set，调光类用 gpio increase/decrease，",
    "  串口上报用 uart_send，纯语音播报用 play，重启等系统动作用 sys；",
    "- 串口收到指令再响应时 trigger 写 [\"uart_in\"]，并给 msgno（0–255）；",
    "- 总命令数不超过 150；",
    "- 退出相关的三项有固定默认，用户没明确要求就不要改、也不要自己另编：" +
      "超时退出时间 15 秒、退出回复「有需要再叫我」、退出词「退下」；" +
      "不写 voice.exit 就是用这三个默认值；",
    "- study/help 默认关闭；IoT、MCP、红外、自学习等平台未支持的能力不要硬写，用 GPIO/UART 动作近似实现；",
    "- 不要输出 firmware、代码、电路、外壳、BOM 等与配置无关的字段，也不要写 env（平台环境由服务端注入）；",
    "- 需求里没有提到的功能不要编造。",
    "",
    "模组能力字典：",
    capabilityText,
    "",
    "示例（只示意格式，不要照抄内容）：",
    SPEC_EXAMPLE,
  ].join("\n");
}

function briefBriefLines(brief: RequirementBrief): string[] {
  const lines = [
    brief.taskName ? `任务：${brief.taskName}` : "",
    brief.summary ? `摘要：${brief.summary}` : "",
    brief.softwareRequirement ? `软件需求：${brief.softwareRequirement}` : "",
    brief.goals.length ? `目标：${brief.goals.join("；")}` : "",
    brief.constraints.length ? `约束：${brief.constraints.join("；")}` : "",
    brief.acceptance.length ? `验收：${brief.acceptance.join("；")}` : "",
  ];
  return lines.filter(Boolean);
}

/** 从模型输出里取出第一段平衡的 JSON 对象（容忍 ```json 围栏和前后废话） */
export function extractJsonObject(text: string): { value: any; raw: string } | null {
  const source = String(text ?? "");
  const start = source.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const raw = source.slice(start, i + 1);
        try {
          return { value: JSON.parse(raw), raw };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function todayStamp(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${now.getFullYear()}${month}${day}`;
}

function uniqueStrings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = String(item ?? "").trim();
    if (text && !out.includes(text)) out.push(text.slice(0, max));
  }
  return out;
}

/**
 * 把模型给的 spec 收敛到「模组固定 + 语言合法 + 版本号存在」：
 * 只做机械纠正，业务合法性交给 validate()。
 */
export function normalizeSpec(spec: any, module: ProductJsonModule): any {
  const source = spec && typeof spec === "object" ? spec : {};
  const product = source.product && typeof source.product === "object" ? { ...source.product } : {};
  const version = source.version && typeof source.version === "object" ? { ...source.version } : {};
  const wakeup = source.wakeup && typeof source.wakeup === "object" ? { ...source.wakeup } : {};

  product.module = module.name;
  const languages = module.languages.length ? module.languages : ["cn"];
  if (!languages.includes(String(product.language ?? ""))) {
    product.language = languages[0];
  }
  product.name = String(product.name ?? "").trim().slice(0, 40) || "未命名产品";
  product.goods_name = String(product.goods_name ?? "").trim().slice(0, 20) || product.name;

  version.mode = Number(version.mode) === 1 ? 1 : 2;
  // 版本号由平台按 date + 序号生成（20261203001）；日期统一用今天，
  // 避免模型抄示例里的旧日期（20250101）把版本号也带歪。
  version.date = todayStamp();
  version.describe = String(version.describe ?? "").trim().slice(0, 60) || "AI 生成";

  const words = uniqueStrings(wakeup.words, 8).map((word) => word.replace(/[0-9０-９]/g, "").trim());
  wakeup.words = words.filter(Boolean).slice(0, 3);
  if (Array.isArray(wakeup.replies)) {
    wakeup.replies = uniqueStrings(wakeup.replies, 20).slice(0, 3);
  }

  // env 交给生成器用能力字典的 default_env：货物/场景 id 由平台字典决定，避免模型乱填
  const { env: _env, ...rest } = source;
  const normalized: any = {
    ...rest,
    product,
    version,
    wakeup,
  };
  if (!Array.isArray(normalized.behaviors)) normalized.behaviors = [];
  if (!Array.isArray(normalized.pins)) normalized.pins = [];
  if (!Array.isArray(normalized.variables)) normalized.variables = [];
  if (!Array.isArray(normalized.timers)) normalized.timers = [];
  return normalized;
}

function repairMessage(previous: any, errors: string[]): BaseMessage {
  return new HumanMessage(
    [
      "上一次输出的 spec 没通过平台校验。只输出修正后的完整 JSON，结构不变，只改被指出的地方。",
      "不要解释，不要 Markdown。",
      "",
      "当前 spec：",
      JSON.stringify(previous).slice(0, 12_000),
      "",
      "校验错误：",
      errors.slice(0, 12).map((line) => `- ${line}`).join("\n"),
    ].join("\n"),
  );
}

function specModelName(): string | null {
  return (
    getModelConfigForScopeSync("chat")?.modelName ??
    getModelConfigForScopeSync("hardware")?.modelName ??
    null
  );
}

export interface BuildProductJsonSpecInput {
  config: AppConfig;
  module: ProductJsonModule;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本（composeSoftwareTaskContent 的产物） */
  requirement: string;
  attempts?: number;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  onUsage?: (call: HardwareTokenCall) => void;
}

export interface BuildProductJsonSpecResult {
  spec: any;
  compiled: CompiledProductJson;
  model: string;
  attempts: number;
}

/**
 * 生成 spec 并编译成产品版本 JSON。校验失败会带着报告让模型修一次；
 * 仍然失败抛 ProductJsonSpecError（带可读的错误清单）。
 */
export async function buildProductJsonSpec(
  input: BuildProductJsonSpecInput,
): Promise<BuildProductJsonSpecResult> {
  const log = (line: string): void => {
    try {
      input.onLog?.(line);
    } catch {
      // 日志失败不影响生成
    }
  };
  const modelName = specModelName();
  if (!modelName) throw new ProductJsonSpecError("没有可用模型，请先在管理后台启用模型");

  const capability = await getModuleCapability(input.module.name);
  const capabilityText = capabilityPromptText(capability, input.module);
  const messages: BaseMessage[] = [
    new SystemMessage(specSystemPrompt(input.module, capabilityText)),
    new HumanMessage(
      [
        ...briefBriefLines(input.brief),
        "",
        "仅软件范围的需求：",
        input.requirement.slice(0, 12_000),
        "",
        `目标模组：${input.module.name}`,
      ].join("\n"),
    ),
  ];

  const maxAttempts = Math.max(1, Math.min(4, input.attempts ?? 2));
  let lastSpec: any = null;
  let lastErrors: string[] = [];
  let lastContent = "";

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (input.signal?.aborted) throw new Error("已取消");
    const response = await invokeHardwareModel(input.config, messages, {
      temperature: 0,
      maxTokens: 8000,
      modelCandidates: [modelName],
      modelLabel: "productjson_spec",
      signal: input.signal,
      onUsage: (call) => {
        try {
          input.onUsage?.(call);
        } catch {
          // 记账旁路
        }
      },
    });
    lastContent = response.content;
    const parsed = extractJsonObject(response.content);
    if (!parsed) {
      lastErrors = ["输出里没有 JSON 对象"];
      log(`第 ${attempt} 次：模型输出不是 JSON，已提示重试`);
      messages.push(new HumanMessage("上一次输出不是 JSON。只输出一个 JSON 对象，不要任何解释。"));
      continue;
    }

    const spec = normalizeSpec(parsed.value, input.module);
    lastSpec = spec;
    let compiled: CompiledProductJson;
    try {
      compiled = await compileProductJson(spec);
    } catch (err) {
      lastErrors = [err instanceof Error ? err.message : String(err)];
      log(`第 ${attempt} 次：spec 编译失败：${lastErrors[0].slice(0, 200)}`);
      messages.push(repairMessage(spec, lastErrors));
      continue;
    }

    if (compiled.ok) {
      log(
        `spec 校验通过：${compiled.summary.productName} · ${compiled.summary.commands} 条命令 · ` +
          `${compiled.summary.actions} 个行为 · ${compiled.summary.pins} 个引脚配置`,
      );
      return { spec, compiled, model: response.model, attempts: attempt };
    }

    lastErrors = compiled.errors;
    log(`第 ${attempt} 次：校验未通过（${compiled.errors.length} 个错误），带报告重试`);
    messages.push(repairMessage(spec, compiled.errors));
  }

  const detail = lastErrors.slice(0, 8).map((line) => `- ${line}`).join("\n");
  throw new ProductJsonSpecError(
    [
      `产品版本配置未通过校验（${maxAttempts} 次尝试）`,
      detail,
      lastContent ? `模型最后输出：${lastContent.replace(/\s+/g, " ").slice(0, 300)}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
    lastErrors,
  );
}
