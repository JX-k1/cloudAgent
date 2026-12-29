import { parseDesignJson, type DesignPartJson } from "./kicadDesignBuild";
import { readCandidate } from "./kicadPartSearch";
import { controllerDiagnostic, lookupControllers } from "./requirement/controllerLibrary";
import { checkTargetModule, interfacePrompt, matchesController, parseInterfaceRequirements, type InterfaceRequirements } from "./interfaceRequirements";
import { SELECTION_ONLY } from "./designStages";
// 器件选型：让模型自己调工具（search_parts / get_part）——这是唯一的选型路径。
//
// 循环：模型 → tool_calls → 服务端执行（只读本机 KiCad 库）→ ToolMessage → 模型 …
// 收敛后模型输出设计 JSON，交给 kicadDesignBuild 回填与校验（服务端一次性检索已下线）。

import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { AppConfig } from "../types";
import {
  createModel,
  isTransientModelError,
  resolveHardwareModelName,
  tokenCallFromMessage,
} from "./model";
import type { HardwareTokenCall } from "./modelUsage";
import {
  createPartTools,
  fetchLcscPartTool,
  getPartTool,
  importPartTool,
  searchPartsMergedTool,
  type ToolCallRecord,
} from "./kicadPartTools";
import { type FunctionalBlock } from "./kicadSpecPlan";
import { boardRulesLines, genericPartLibIds, type DesignDomain } from "./designDomain";
import { renderModuleGuidance, type ModulePeripheralProfile } from "./moduleProfiles";
import { assertNotCancelled, HardwareJobCancelledError } from "./cancellation";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { parseCandidateId } from "./partSearchHuaqiu";
import { isPartImported } from "./partImportHuaqiu";

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentRunResult {
  content: string;
  model: string;
  usage: AgentUsage;
  steps: number;
  toolCalls: number;
  log: ToolCallRecord[];
}


/** 关掉工具循环：KICAD_SPEC_AGENT=0（不再有生成能力，调用方回退写死目录 catalog） */
export function agentEnabled(): boolean {
  const raw = String(process.env.KICAD_SPEC_AGENT ?? "").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

import type { BoardKind } from "./requirement/inventory";
function agentPromptLines(domain: DesignDomain, kind?: BoardKind): string[] {
  const mains = domain === "mains" && !kind;
  return [
    "你是资深硬件工程师，要为需求设计一块能编译、能过 ERC/DRC 的 KiCad 板子。",
    "",
    "你可以调用两个工具（服务端已装好 KiCad 官方库，检索是离线的）：",
    "- search_parts(query, limit?, minPins?)：按英文关键词找器件，返回 libId / 名称 / 封装 / 引脚数 / 简短描述；≤10 脚的小器件直接带引脚表，大器件需要 get_part 查；",
    "- get_part(libId)：看某个器件的完整引脚表；",
    "- fetch_lcsc_part(lcscId)：库里实在没有、但你知道 LCSC 料号时，现场转换入库（每次生成最多 2 次）。",
    "",
    "工作方式：",
    "0) 你的第一个动作必须是调用 search_parts——在至少完成一次检索之前，不要输出任何 JSON 或解释；",
    "1) 把需求拆成需要具体器件的功能块，逐个用 search_parts 检索（每个块 1 次；不限制工具调用次数，但整段选型有时间上限，超时会被中断）；提示词末尾给了功能块清单时，清单里每个块都必须落到 parts 里，缺一个都算不合格；",
    "2) 命中为空或明显不相关时，把具体型号换成更宽的类别词重搜（USB-C → usb receptacle；buck boost → regulator；具体麦克风型号 → MEMS microphone）；",
    "3) 写 pins 前先看 search_parts 是否带了引脚表；没带（大器件）就必须 get_part 拿完整引脚表，不要凭记忆写引脚号；",
    "4) 只用工具返回或下面通用件列表里的 libId，禁止发明器件：模型凭记忆写出的料号（如 L7812CV、AMS1117-3.3）在 KiCad 库里通常不存在，服务端会直接判失败；",
    "5) 收敛后输出一个 JSON 对象（不要再调工具），不要 Markdown、不要解释。",
    "",
    "选型输出示例（暂不连线）：",
    mains
      ? '{"name":"board-name","board":{"width":50,"height":50,"layers":2,"thickness":1.6,"corner_radius":2,"ground_plane":"GND","margin":3,"mounting_holes":2.2},'
      : '{"name":"board-name","board":{"width":100,"height":80,"layers":2,"thickness":1.6,"corner_radius":2,"ground_plane":"GND","margin":3,"mounting_holes":2.2},',
    mains
      ? ' "power_nets":["+24V","GND","PE"],"net_classes":{"Power":{"nets":["+24V","GND"],"track_width":0.8}},'
      : ' "power_nets":["+5V","VCC","GND"],"net_classes":{"Power":{"nets":["+5V","VCC","+3V3"],"track_width":0.8}},',
    mains
      ? ' "parts":[{"ref":"U2","libId":"Isolator:PC817","value":"PC817"}]}'
      : ' "parts":[{"ref":"U1","libId":"RF_Module:ESP32-S3-WROOM-1","value":"ESP32-S3-WROOM-1"}]}',
    "",
    "硬性规则：",
    "- 先核对所需信号的可用引脚数量和方向，不在选型阶段接线。",
    mains
      ? "- 电源网用 +24V / +12V / GND / PE 这类真实轨名，不要硬套 +5V/+3V3；"
      : "- 电源网按实际输入、稳压、隔离和电芯域分别命名，不得合并不同电源域；",
    mains
      ? "- 需求提到的输入端保护、整流滤波、隔离变压器、光耦反馈、输出整流滤波、L/N/PE 与 24V/GND 端子必须各自落到具体器件上；"
      : "- 需求提到的功能块必须落到具体器件上；电源输入按需求选 2P 端子/排针（Connector_Generic:Conn_01x02）或端子台，需求明确写了 USB 才用 usb receptacle；舵机接口用 servo 接口；",
    mains
      ? "- 板框严格按需求给的上限（如 50x50），不要自动放大；最多 48 个器件；"
      : "- 用户指定板框优先，未指定时器件 ≥28 个用 100x80，否则 80x60；最多 48 个器件；",
    "- 安装孔不要放进 parts：四角孔写 board.mounting_holes（M2=2.2、M2.5=2.7、M3=3.2，单位 mm，不是孔数量；固定四角各 1 个）；Mechanical:MountingHole 是 0 脚符号，MountingHole:* 是封装不是 symbol，也不要用 Connector_Generic:Conn_01x01 / MK1..MK4 冒充定位孔。",
    "- 咪头/喇叭/串口按需求走端子、排针、插座外接时（含「预留…连接通路」「引出」「接口」这类写法，例如「咪头接口使用 PH2.0/2P 端子」），只用 Connector_Generic:Conn_01x02 等通用连接器引出，不要为它们再放麦克风/功放器件；模拟咪头默认拆成外接咪头和板上 2P 咪头座，座子两脚分别接 MIC±/M± 的正负端，只有明确要求板载驻极体时才放 ECM 器件；麦克风只有在需求明确写 I2S/MEMS/数字麦克风时才用 Sensor_Audio:*（本机库里的真实符号有 Sensor_Audio:ICS-43434、SPH0645LM4H，libId 必须是 search_parts / get_part 实际返回过的）；凭记忆写的料号本机多数不存在，写错会让整轮选型失败；",
    ...(kind && kind !== "digital" ? [] : mains
      ? [
          "- 市电板禁止出现 USB-C / 锂电 / ESP32 等无关器件；",
          "- 隔离变压器用 Device:Transformer_1P_SS（定制件，服务端补占位封装），反馈用 Isolator:PC817 + Reference_Voltage:TL431DBZ；",
        ]
      : [
          "- 稳压器优先 SOT-23-5 的 LDO（如 AP2112K），避免带散热焊盘的 QFN/WSON；",
          "- 屏幕优先 4 脚 I2C OLED 模块（SCL/SDA/VCC/GND）；30 脚裸屏/并口屏需要额外驱动电路，不要选；",
        ]),
    "- 必须输出 parts 数组，不允许输出 blockers / status / design_notes / firmware 等字段。",
    "",
    `通用件（无需检索；封装由服务端回填，引脚号必须按下面「通用件引脚约定」写，记不准先 get_part）：${genericPartLibIds(domain).join("、")}`,
    "",
    ...boardRulesLines(domain, kind),
  ];
}

/** 系统提示词：工具调用次数/轮数不设上限，只受整段选型的时间上限约束 */
export function buildAgentSystemPrompt(
  domain: DesignDomain = "low-voltage",
  options: {
    kind?: BoardKind;
    huaqiuSearch?: boolean;
    /** 目标模组内部已集成的功能：放在提示词末尾，覆盖「麦克风→I2S MEMS」等默认规则 */
    moduleProfile?: ModulePeripheralProfile | null;
    /** 预规划的功能块清单：逐块检索并落地的硬性检查表 */
    blocks?: FunctionalBlock[];
  } = {},
): string {
  const lines = agentPromptLines(domain, options.kind);
  if (options.huaqiuSearch) {
    // 插在「硬性规则」之前：先讲清网络候选的用法，再给板级规则
    const anchor = lines.findIndex((line) => line.startsWith("硬性规则"));
    const extra = [
      "网络器件库（本机库里没有的料）：",
      "- search_parts 的结果里可能带 networkResults（candidateId、厂商、料号、封装、是否有 EDA 模型）；这些器件还没有下载到本机，不能直接写进 parts；",
      "- 确定要用时调用 import_part(candidateId)：会下载 KiCad 符号/封装、重建索引并试跑校验，成功返回 libId 和引脚表；",
      "- 每次生成有下载配额（管理后台可配），优先用本机库与通用件，配额留给确实搜不到的器件；",
      "- import_part 返回 libId 后，写 parts 时直接用它，引脚号以返回的引脚表为准。",
      "- parts 里的 libId 绝不能出现 `huaqiu:` 前缀（那是 networkResults 的 candidateId，不是器件名）；没导入的料要么先 import_part，要么换本机库/通用件。",
      "",
    ];
    lines.splice(anchor >= 0 ? anchor : lines.length, 0, ...extra);
  }
  // 模组集成信息放最后：它必须覆盖前面「需求提到麦克风就放 I2S MEMS」的硬规则
  const moduleGuidance = renderModuleGuidance(options.moduleProfile);
  if (moduleGuidance.length) lines.push("", ...moduleGuidance);
  // 功能块检查表放在最末尾：选型模型不看它就会漏块（真实翻车：规划出 microphone 块，
  // 选型阶段一次都没检索麦克风，覆盖率校验才发现，修复轮又没有检索工具）。
  const checklist = renderBlockChecklist(options.blocks);
  if (checklist) lines.push("", checklist);
  lines.push(SELECTION_ONLY);
  return lines.join("\n");
}

/** 低压缩略（默认域）的系统提示词，保持与既有调用/测试兼容 */
export const KICAD_AGENT_SYSTEM_PROMPT = buildAgentSystemPrompt("low-voltage");

function textOf(message: AIMessage): string {
  const content = message.content as unknown;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : (part as { text?: string })?.text ?? ""))
      .join("");
  }
  return "";
}

function addUsage(total: AgentUsage, message: AIMessage): void {
  const usage = (message as unknown as { usage_metadata?: Record<string, unknown> }).usage_metadata ?? {};
  total.inputTokens += Number(usage.input_tokens ?? 0) || 0;
  total.outputTokens += Number(usage.output_tokens ?? 0) || 0;
  total.totalTokens += Number(usage.total_tokens ?? 0) || 0;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  state: {
    fetchCalls: number;
    maxFetches: number;
    /** 网络库下载配额（来自管理后台） */
    downloads: number;
    maxDownloads: number;
  },
): Promise<{ output: string; record: ToolCallRecord }> {
  try {
    if (name === "search_parts") {
      const output = await searchPartsMergedTool(
        String(args.query ?? ""),
        Number(args.limit ?? 5),
        Number(args.minPins ?? 0),
      );
      const parsed = JSON.parse(output) as {
        results?: unknown[];
        networkResults?: unknown[];
        networkError?: string;
      };
      const local = Array.isArray(parsed.results) ? parsed.results.length : 0;
      const network = Array.isArray(parsed.networkResults) ? parsed.networkResults.length : 0;
      const summary = [
        local ? `本地 ${local} 个` : "",
        network ? `网络 ${network} 个` : "",
        !local && !network ? "无命中，已给建议" : "",
        parsed.networkError ? `网络库：${parsed.networkError.slice(0, 40)}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        output,
        record: { name, args, ok: true, summary: summary || "无命中，已给建议" },
      };
    }
    if (name === "import_part") {
      const candidateId = String(args.candidateId ?? "");
      const parsedId = parseCandidateId(candidateId);
      // 已导入过的器件走缓存，不占下载配额
      const cached = parsedId ? isPartImported(parsedId.mpn) : false;
      if (!cached && state.downloads >= state.maxDownloads) {
        return {
          output: JSON.stringify({
            error:
              state.maxDownloads > 0
                ? `本次生成最多下载 ${state.maxDownloads} 颗网络器件（管理后台可调）；已导入过的器件重试不占配额`
                : "本次生成已禁止下载网络器件，请只用本机库里已有的器件",
          }),
          record: { name, args, ok: false, summary: "超出下载配额" },
        };
      }
      const output = await importPartTool(candidateId);
      const parsed = JSON.parse(output) as {
        ok?: boolean;
        error?: string;
        libId?: string;
        fromCache?: boolean;
      };
      if (parsed.ok && !parsed.fromCache) state.downloads += 1;
      return {
        output,
        record: {
          name,
          args,
          ok: Boolean(parsed.ok),
          summary: parsed.ok
            ? `已导入 ${parsed.libId ?? candidateId}${parsed.fromCache ? "（缓存）" : ""}`
            : (parsed.error ?? "导入失败").slice(0, 80),
        },
      };
    }
    if (name === "fetch_lcsc_part") {
      const lcscId = String(args.lcscId ?? "");
      if (state.fetchCalls >= state.maxFetches) {
        return {
          output: JSON.stringify({ error: `本次生成最多转换 ${state.maxFetches} 个 LCSC 料号` }),
          record: { name, args, ok: false, summary: "超出转换预算" },
        };
      }
      state.fetchCalls += 1;
      const output = await fetchLcscPartTool(lcscId);
      const parsed = JSON.parse(output) as { ok?: boolean; error?: string; libId?: string };
      return {
        output,
        record: {
          name,
          args,
          ok: Boolean(parsed.ok),
          summary: parsed.ok ? `已入库 ${parsed.libId ?? lcscId}` : (parsed.error ?? "转换失败").slice(0, 80),
        },
      };
    }
    if (name === "get_part") {
      const output = getPartTool(String(args.libId ?? ""));
      const parsed = JSON.parse(output) as { error?: string; pinCount?: number };
      return {
        output,
        record: {
          name,
          args,
          ok: !parsed.error,
          summary: parsed.error ? parsed.error.slice(0, 80) : `引脚 ${parsed.pinCount ?? "?"} 个`,
        },
      };
    }
    return {
      output: JSON.stringify({ error: `未知工具 ${name}` }),
      record: { name, args, ok: false, summary: "未知工具" },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      output: JSON.stringify({ error: `工具执行失败：${message}` }),
      record: { name, args, ok: false, summary: message.slice(0, 80) },
    };
  }
}

export interface AgentOptions {
  kind?: BoardKind;
  decisions?: string;
  interfaces?: InterfaceRequirements;
  /** 整个工具循环的墙钟上限，超时抛错（不再回退一次性检索，默认 5 分钟） */
  deadlineMs?: number;
  onTool?: (record: ToolCallRecord) => void;
  /** 预规划出来的功能块清单：作为必须覆盖的检查表塞进系统提示词 */
  blocks?: FunctionalBlock[];
  /** 设计域：市电板与低压板的板级规则、通用件、电源网完全不同 */
  domain?: DesignDomain;
  /** 目标模组内部已集成的功能：用于收敛功能块与提示词，避免外围重复设计 */
  moduleProfile?: ModulePeripheralProfile | null;
  /** 用户选择的硬件设计模型标识；不传则用硬件场景默认模型 */
  modelName?: string;
  /** 器件选型过程日志：同时打到服务端控制台和硬件任务日志（给用户看） */
  onLog?: (line: string) => void;
  /** 每步模型调用的用量回调：选型超时/失败时也靠它把已消耗的 token 记下来 */
  onUsage?: (call: HardwareTokenCall) => void;
  /** 用户停止任务时中断模型调用与工具循环 */
  signal?: AbortSignal;
}

/** 把功能块清单渲染成「必须逐个检索并落地」的检查表 */
export function renderBlockChecklist(blocks: FunctionalBlock[] | undefined): string {
  if (!blocks?.length) return "";
  const lines = [
    "本次需求必须覆盖的功能块（逐块检索并落地，缺一个都算不合格）：",
    ...blocks.map(
      (block, index) =>
        `${index + 1}. ${block.block} —— ${block.need}（建议检索词：${block.query}，至少 ${block.minPins} 脚）`,
    ),
    "每块至少 search_parts 一次；如果命中为空，换更宽的类别词再搜；确认引脚用 get_part。",
  ];
  return lines.join("\n");
}

/** 检索没发生过时最多催几次（每次都会强制模型先调 search_parts） */
export const MAX_SEARCH_NUDGES = 2;
/** 收尾输出不是 JSON 时最多催几次 */
export const MAX_JSON_NUDGES = 2;
export const JSON_NUDGE_MESSAGE = [
  "请只输出最终设计 JSON：必须以 { 开头、以 } 结尾，不要 Markdown、表格或解释。",
  '结构示例：{"name":"x","board":{"width":80,"height":60},"power_nets":["+5V","GND"],"parts":[{"ref":"U1","libId":"Real:Part","value":"x"}]}',
  "器件只能来自你检索到的候选或通用件；引脚号必须真实存在。",
].join("\n");

/** 是否还需要催模型去检索：一次都没搜过、且还没催到上限 */
export function shouldNudgeForSearch(state: { searchCalls: number; nudges: number }): boolean {
  return state.searchCalls === 0 && state.nudges < MAX_SEARCH_NUDGES;
}

/** 是否还需要催模型输出 JSON：内容里没有 { 且还没催到上限 */
export function shouldNudgeForJson(content: string, nudges: number): boolean {
  return nudges < MAX_JSON_NUDGES && !String(content ?? "").includes("{");
}

/** 催检索的提示词（作为 HumanMessage 追加到对话里） */
export const SEARCH_NUDGE_MESSAGE = [
  "你还没有调用过 search_parts，不能直接输出设计。",
  "请立刻调用 search_parts，按上面列出的功能块逐个检索（英文类别词），拿到真实 libId 和引脚后再继续。",
].join("\n");

export function compactSearchResults(
  found: { results?: Array<{ libId?: string }>; networkResults?: Array<{ candidateId?: string }> },
  seen: Set<string>,
) {
  function compact<T>(item: T, key: "libId" | "candidateId", id?: string) {
    if (!id) return item;
    const fingerprint = JSON.stringify(item);
    if (seen.has(fingerprint)) return { [key]: id, repeated: true };
    seen.add(fingerprint);
    return item;
  }
  return {
    ...found,
    results: found.results?.map(item => compact(item, "libId", item.libId)),
    networkResults: found.networkResults?.map(item => compact(item, "candidateId", item.candidateId)),
  };
}

/**
 * 跑一轮「模型 + 工具」的选型对话，返回模型最终文本（期望是设计 JSON）。
 *
 * 强制第一步检索：
 *   - 第一次调用用 tool_choice 强制 search_parts（模型若不支持会降级为普通 bindTools）；
 *   - 运行中若一直没检索就想收尾，追加「先检索」提示最多 MAX_SEARCH_NUDGES 次；
 *   - 催完仍不检索则抛错（本次生成失败，不再回退一次性检索）。
 */
export async function runPartSelectionAgent(
  config: AppConfig,
  requirement: string,
  options: AgentOptions = {},
): Promise<AgentRunResult> {
  const modelName = resolveHardwareModelName(options.modelName);
  if (!modelName) {
    throw new Error("没有可用的硬件模型，请先在管理后台启用模型");
  }
  // 墙钟上限来自管理后台「运行配置」；未显式传 deadlineMs 时用配置值（默认 600 秒）
  const settings = getHardwareSettingsSync();
  const configuredDeadlineMs = Math.max(
    60_000,
    Math.min(1_800_000, settings.specAgentDeadlineSeconds * 1000),
  );
  const startedAt = Date.now();
  const deadlineMs = Math.max(60_000, options.deadlineMs ?? configuredDeadlineMs);
  const deadline = startedAt + deadlineMs;
  const elapsedSeconds = (): number => Math.round((Date.now() - startedAt) / 1000);
  /** 同时打控制台与任务日志：用户能在「生成日志」里看到选型过程 */
  const emitLog = (message: string, level: "info" | "warn" = "info"): void => {
    const line = `[kicad-agent] ${message}`;
    if (level === "warn") console.warn(line);
    else console.log(line);
    try {
      options.onLog?.(message);
    } catch {
      // 日志失败不影响生成
    }
  };

  const tools = createPartTools();
  const baseLlm = createModel(config, modelName, { temperature: 0, maxTokens: 8000 });
  const autoBound = baseLlm.bindTools(tools);
  // 强制 search_parts：不支持 tool_choice 的服务端会报错，下面会降级
  const forcedBound = baseLlm.bindTools(tools, {
    tool_choice: { type: "function", function: { name: "search_parts" } },
  } as never);

  const interfaces = options.interfaces ?? parseInterfaceRequirements(requirement);
  // Tools may have imported a symbol since the initial local lookup.
  const selectionError = (reason: string) => {
    if (!interfaces.controller || interfaces.controllerMatch === "family") return new Error(reason);
    const [row] = lookupControllers([{model:interfaces.controller,match:"exact"}]);
    return new Error(row && row.status !== "found" ? "器件选型未完成。"+controllerDiagnostic(row)+"。"+reason : reason);
  };
  const messages: BaseMessage[] = [
    new SystemMessage(
      buildAgentSystemPrompt(options.domain ?? "low-voltage", {
        kind: options.kind,
        huaqiuSearch: settings.huaqiuSearchEnabled && settings.partDownloadQuota > 0,
        moduleProfile: options.moduleProfile,
        blocks: options.blocks,
      }) + "\n" + interfacePrompt(interfaces) + "\n" + (options.decisions ?? ""),
    ),
    new HumanMessage(`用户需求：\n${requirement}`),
  ];

  const usage: AgentUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const log: ToolCallRecord[] = [];
  let toolCalls = 0;
  let searchCalls = 0;
  let nudges = 0;
  let jsonNudges = 0;
  let missingNudges = 0;
  let retriedTarget = false;
  let forceNext = true;
  // 不同检索词常返回相同候选。完整引脚表和封装只发送一次，后续保留可引用的 ID。
  const seenCandidates = new Set<string>();
  const previousSearches = new Map<string, number>();
  const fetchState = {
    fetchCalls: 0,
    maxFetches: 2,
    downloads: 0,
    maxDownloads: settings.huaqiuSearchEnabled ? settings.partDownloadQuota : 0,
  };

  const invokeOnce = async (force: boolean): Promise<AIMessage> => {
    const runner = force ? forcedBound : autoBound;
    assertNotCancelled(options.signal);
    try {
      return (await runner.invoke(messages, { signal: options.signal })) as AIMessage;
    } catch (err) {
      if (options.signal?.aborted) throw new HardwareJobCancelledError();
      if (!isTransientModelError(err)) throw err;
      await sleep(1000);
      return (await runner.invoke(messages, { signal: options.signal })) as AIMessage;
    }
  };

  for (let step = 1; ; step += 1) {
    assertNotCancelled(options.signal);
    if (Date.now() > deadline) {
      throw new Error(
        `器件选型超时（已用 ${elapsedSeconds()}s，上限 ${Math.round(deadlineMs / 1000)}s）：可在管理后台调大「选型时间上限」后重试`,
      );
    }
    let response: AIMessage;
    if (forceNext) {
      try {
        response = await invokeOnce(true);
      } catch (err) {
        if (options.signal?.aborted || err instanceof HardwareJobCancelledError) throw err;
        // 有些网关不支持 tool_choice，降级为普通调用（后面还有 nudge 兜底）
        emitLog(
          `器件选型：模型不支持强制工具调用，已降级为普通调用：${err instanceof Error ? err.message : err}`,
          "warn",
        );
        response = await invokeOnce(false);
      }
      forceNext = false;
    } else {
      response = await invokeOnce(false);
    }
    addUsage(usage, response);
    try {
      // 逐步记账：工具循环后面超时/不收敛也不会把这几十步的 token 丢掉
      options.onUsage?.(tokenCallFromMessage(response, "kicad_part_selection", modelName));
    } catch {
      // 记账失败不影响选型
    }
    messages.push(response);

    const calls = response.tool_calls ?? [];
    emitLog(
      `器件选型第 ${step} 步：调用 ${calls.length} 个工具，已用 ${elapsedSeconds()}s`,
    );

    if (!calls.length) {
      if (shouldNudgeForSearch({ searchCalls, nudges })) {
        nudges += 1;
        emitLog(`器件选型：模型未检索就想收尾，已提醒第 ${nudges} 次`, "warn");
        messages.push(new HumanMessage(SEARCH_NUDGE_MESSAGE));
        continue;
      }
      if (searchCalls === 0) {
        throw selectionError("器件检索始终没有有效命中，无法完成选型");
      }
      // 收尾输出不是 JSON（模型爱写方案/表格）时，先把格式掰回来再决定是否回退
      if (shouldNudgeForJson(textOf(response), jsonNudges)) {
        jsonNudges += 1;
        emitLog(`器件选型：模型输出不是 JSON，已提醒第 ${jsonNudges} 次`, "warn");
        messages.push(new HumanMessage(JSON_NUDGE_MESSAGE));
        continue;
      }
      // Resolve the actual selection against the library before leaving the search loop.
      const selection = parseDesignJson(textOf(response)).design;
      if (selection && Array.isArray(selection.parts)) {
        const mismatch = checkTargetModule(interfaces, selection.parts as DesignPartJson[]);
        if (mismatch.length) {
          if (retriedTarget) throw selectionError(mismatch[0]);
          retriedTarget = true;
          emitLog(mismatch[0], "warn");
          messages.push(new HumanMessage(mismatch[0] + " 请重新精确检索并提交完整选型。"));
          continue;
        }
        const missing = (selection.parts as DesignPartJson[]).flatMap(p => {
          const id = String(p?.libId ?? p?.symbol ?? "");
          const entry = readCandidate(id);
          return entry?.pins.length && entry.footprint ? [] : [id || String(p?.ref ?? "?")];
        });
        if (missing.length && missingNudges < 2) {
          missingNudges++;
          emitLog("缺引脚表或可用封装，回到检索 · " + missing.slice(0, 8).join("、"), "warn");
          messages.push(new HumanMessage("请检索或导入以下缺少有效引脚表或封装的器件，然后重交完整选型清单。" +
            JSON.stringify(missing.slice(0, 8))));
          continue;
        }
        if (missing.length && interfaces.controller && (selection.parts as DesignPartJson[]).some(p=>
          missing.includes(String(p.libId ?? p.symbol)) && matchesController(p,interfaces.controller!,interfaces.controllerMatch)))
          throw selectionError("主控引脚表或封装仍不完整，未开始接线。");
      }
      return {
        content: textOf(response),
        model: modelName,
        usage,
        steps: step,
        toolCalls,
        log,
      };
    }

    for (const call of calls) {
      toolCalls += 1;
      const { output, record } = await runTool(call.name, (call.args ?? {}) as Record<string, unknown>, fetchState);
      let content = output;
      if (call.name === "search_parts" && record.ok) {
        const found = JSON.parse(output);
        if (found.results?.length || found.networkResults?.length) {
          searchCalls += 1;
          const previous = previousSearches.get(output);
          if (previous) {
            content = JSON.stringify({ duplicateOfStep: previous, note: "候选与前次完全相同，请使用已有结果或更换检索词" });
          } else {
            previousSearches.set(output, step);
            content = JSON.stringify(compactSearchResults(found, seenCandidates));
          }
        }
      }
      log.push(record);
      try {
        options.onTool?.(record);
      } catch {
        // 回调失败不影响主流程
      }
      messages.push(
        new ToolMessage({
          content,
          tool_call_id: call.id ?? `tool-${toolCalls}`,
          name: call.name,
        }),
      );
    }
  }

      throw new Error(`模型在时间上限内没有收敛（工具调用 ${toolCalls} 次）`);
}
