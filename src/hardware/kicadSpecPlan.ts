// 规划、覆盖检查与提示词（工具循环 P2 之外的共用部分）：
//   ① 规划：模型把需求拆成功能块，只给「检索词 + 最少引脚数」
//   ② 覆盖率：需求提到的功能块必须落到具体器件（按设计域区分要求）
//   ③ 提示词：板级约束、DRC 修复提示词（按设计域切换）
//
// 说明：服务端「一次性检索 + 一次性生成」的 P1 路径已下线——它没有 get_part、
// 引脚表还会被截断，语义校验失败时重来一遍只会更差，详见 kicadSpec.ts。

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { AppConfig } from "../types";
import { getModelConfigForScopeSync } from "../db/modelConfigs";
import { invokeHardwareModel } from "./model";
import type { HardwareTokenCall } from "./modelUsage";
import { boardRulesLines, type DesignDomain } from "./designDomain";

export interface FunctionalBlock {
  block: string;
  need: string;
  query: string;
  minPins: number;
}

const MAX_BLOCKS = 8;

export const KICAD_PLAN_SYSTEM_PROMPT = [
  "你是硬件方案规划器。把用户需求拆成「需要具体器件才能落地的功能块」，并给出到 KiCad 官方库里检索的英文关键词。",
  "只输出一个 JSON 对象，不要 Markdown、不要解释：",
  '{"blocks":[{"block":"display","need":"0.96 寸 I2C OLED","query":"OLED","minPins":4}]}',
  "规则：",
  "- 只拆需要真实器件的功能块：主控/MCU、屏幕、麦克风/音频、传感器、舵机/电机、电源与电池充电、对外接口、人机交互等；",
  "- 电阻/电容/LED/按键/排针/测试点/电池本体/电池座这类通用件不要拆成功能块，生成阶段会按需补；",
  "- query 用英文，1-2 个词，优先用器件类别而不是冷门型号（OLED、servo、microphone MEMS、lithium charger、motor driver、USB-C receptacle、buck boost regulator）；只有很有把握 KiCad 库里有这个型号时才写具体型号；",
  "- minPins 是该功能块器件的最少引脚数（连接器类填 2-3，主控填 8）；",
  "- 最多 8 个功能块，按重要性排序。",
].join("\n");

function designModel(): { modelName: string } {
  const model = getModelConfigForScopeSync("hardware");
  if (!model?.modelName) {
    throw new Error("没有可用的硬件模型，请先在管理后台启用模型");
  }
  return { modelName: model.modelName };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export async function planFunctionalBlocks(
  config: AppConfig,
  requirement: string,
  signal?: AbortSignal,
  onUsage?: (call: HardwareTokenCall) => void,
): Promise<{ blocks: FunctionalBlock[]; model: string; usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } }> {
  const { modelName } = designModel();
  const result = await invokeHardwareModel(
    config,
    [new SystemMessage(KICAD_PLAN_SYSTEM_PROMPT), new HumanMessage(`用户需求：\n${requirement}`)],
    {
      temperature: 0,
      maxTokens: 1500,
      modelCandidates: [modelName],
      modelLabel: "kicad_plan",
      signal,
      onUsage,
    },
  );
  const raw = String(result.content ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("方案规划未返回 JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch (err) {
    throw new Error(`方案规划 JSON 解析失败：${err instanceof Error ? err.message : err}`);
  }
  const items = Array.isArray(asRecord(parsed).blocks) ? (asRecord(parsed).blocks as unknown[]) : [];
  const blocks: FunctionalBlock[] = [];
  for (const item of items.slice(0, MAX_BLOCKS)) {
    const entry = asRecord(item);
    const query = String(entry.query ?? "").trim();
    if (!query) continue;
    blocks.push({
      block: String(entry.block ?? query).trim().slice(0, 40),
      need: String(entry.need ?? query).trim().slice(0, 120),
      query: query.slice(0, 60),
      minPins: Math.max(0, Number(entry.minPins) || 0),
    });
  }
  if (!blocks.length) throw new Error("方案规划没有给出任何功能块");
  return { blocks, model: result.model, usage: result.usage };
}

/** 需求里的功能块关键词 → 必须覆盖的器件类别（板级常识，不随器件增加） */
const BLOCK_HINTS: Array<{ test: RegExp; block: FunctionalBlock }> = [
  { test: /oled|屏幕|lcd|显示屏|显示|display/i, block: { block: "display", need: "显示屏（I2C OLED 模块）", query: "OLED", minPins: 4 } },
  { test: /麦克风|语音|拾音|microphone|\bmic\b/i, block: { block: "microphone", need: "麦克风", query: "microphone", minPins: 2 } },
  { test: /舵机|伺服|servo|马达|电机/i, block: { block: "servo", need: "舵机 3 线接口", query: "servo", minPins: 3 } },
  { test: /锂电|电池|充电|battery|charger|lipoly|lipo/i, block: { block: "charger", need: "单节锂电充电", query: "lithium charger", minPins: 5 } },
];

/** 驻极体/ECM 与 MEMS 是两类麦，覆盖检查与检索词都要跟着需求走 */
export function isEcmRequirement(text: string): boolean {
  return /ECM|驻极体|电容咪|condenser|electret/i.test(String(text ?? ""));
}

/** 规划结果可能漏掉需求里明确提到的功能块，用关键词补齐（只补类别，不指定器件） */
export function augmentBlocks(blocks: FunctionalBlock[], requirement: string): FunctionalBlock[] {
  const text = String(requirement ?? "");
  const existing = new Set(blocks.map((block) => block.block.toLowerCase()));
  const result = [...blocks];
  for (const hint of BLOCK_HINTS) {
    if (!hint.test.test(text)) continue;
    if ([...existing].some((name) => name.includes(hint.block.block) || hint.block.block.includes(name))) {
      continue;
    }
    // 驻极体咪头是 2 脚 ECM/Device:Microphone，不是 I2S MEMS
    const block =
      hint.block.block === "microphone" && isEcmRequirement(text)
        ? { ...hint.block, need: "驻极体咪头（ECM）+偏置", query: "electret microphone", minPins: 2 }
        : hint.block;
    result.push(block);
    existing.add(block.block);
  }
  return result.slice(0, 10);
}

/**
 * 器件覆盖检查：需求提到的功能块必须在最终 parts 里有对应类别的器件，
 * 且用了 +3V3 却没有稳压器时直接报错（KiCad ERC 会报 power_pin_not_driven）。
 *
 * 按设计域区分：低压板要求“电源输入连接器/电池/电源管理”之一（端子、排针、USB、电池都算），
 * 市电板要求交流输入端子 + 保险丝 + 隔离器件，不能反过来逼着 220VAC 板上加一颗 USB-C 座。
 */
export function checkDesignCoverage(
  parts: Array<{ ref: string; libId: string; pins?: Array<{ net: string }> }>,
  yaml: string,
  blocks: FunctionalBlock[],
  domain: DesignDomain = "low-voltage",
): string[] {
  const errors: string[] = [];
  const libIds = parts.map((part) => part.libId);
  const has = (pattern: RegExp) => libIds.some((libId) => pattern.test(libId));

  const rules: Array<{ block: string; pattern: RegExp; label: string }> = [
    { block: "display", pattern: /^Display_/, label: "显示屏（Display_*）" },
    { block: "servo", pattern: /^Motor:/, label: "舵机接口（Motor:*）" },
    { block: "charger", pattern: /^(Battery_Management|Power_Management):/, label: "锂电充电/电源管理" },
  ];

  // 麦克风分两类：MEMS（I2S，Sensor_Audio:*）与驻极体 ECM（2 脚；官方 Device:Microphone 没有封装，
  // 必须用 search_parts 找到带封装的 ECM 并 import_part 下载，落到 huaqiu_*）
  const micBlock = blocks.find((block) => /microphone|麦克风|咪头/i.test(block.block));
  if (micBlock) {
    const ecm = isEcmRequirement(`${micBlock.block} ${micBlock.need} ${micBlock.query}`);
    const covered = libIds.some((libId) =>
      /^Sensor_Audio:/.test(libId) || (ecm && /^huaqiu_/.test(libId)),
    );
    if (!covered) {
      errors.push(
        ecm
          ? "缺少「驻极体咪头」对应的器件：用 search_parts 检索 electret microphone，再 import_part 下载带封装的 ECM（huaqiu_*）；Device:Microphone 官方库没有封装，不要直接用"
          : "缺少「MEMS 麦克风」对应的器件：必须用 Sensor_Audio:* 里的候选落地",
      );
    }
  }

  for (const block of blocks) {
    const name = block.block.toLowerCase();
    const rule = rules.find((item) => name.includes(item.block) || item.block.includes(name));
    if (!rule) continue;
    if (!has(rule.pattern)) {
      errors.push(
        `缺少「${block.need}」对应的器件：需求要求 ${block.block}，必须用 ${rule.label} 里的候选落地`,
      );
    }
  }

  if (domain === "mains") {
    // 市电板：安规件是硬性要求，缺了不能出板；但绝不能要求 USB-C/电池
    if (!has(/^(Connector:Screw_Terminal|Connector:Conn_01x0|TerminalBlock)/)) {
      errors.push("市电输入没有对外端子：必须用 Connector:Screw_Terminal_01x03（L/N/PE）落地");
    }
    if (!has(/^Device:(Fuse|Polyfuse)/)) {
      errors.push("没有输入保险丝（Device:Fuse）：市电输入侧必须有保险丝");
    }
    if (!has(/^(Isolator:|Device:Transformer|Transformer)/)) {
      errors.push("没有隔离器件：初-次级之间必须靠变压器（Device:Transformer_1P_SS）或光耦（Isolator:*）跨越");
    }
    return errors;
  }

  const regulatorOn3V3 = parts.some(
    (part) =>
      /^Regulator_/.test(part.libId) &&
      Array.isArray(part.pins) &&
      part.pins.some((pin) => pin.net === "+3V3"),
  );
  if (yaml.includes('"+3V3"') && !regulatorOn3V3) {
    errors.push("用了 +3V3 但没有稳压器（Regulator_*）输出到该网络，ERC 会报 power_pin_not_driven");
  }
  // 低压板要有人给 +5V/VCC 供电：端子/排针/端子台/USB/电池/电源管理都算，
  // 不再硬性要求 USB-C（需求写“5VDC 经 2P 端子输入”时必须允许 Conn_01x02）。
  if (!has(/^(Connector:|Connector_Generic:|TerminalBlock|Power_Management:|Battery_Management:)/)) {
    errors.push(
      "没有电源输入连接器（2P 端子/排针 Connector_Generic:Conn_01x02 等）或电池/电源管理器件，+5V/VCC 无人供电",
    );
  }
  return errors;
}

export function buildAutonomousRepairPrompt(domain: DesignDomain = "low-voltage"): string {
  return [
    "你在修复一份已经通过器件校验的 design.yaml。",
    "只输出修复后的完整 YAML，不要 Markdown、解释或 diff。",
    "修复规则：",
    "- 器件 symbol / footprint / 引脚号一律保持不变，只允许改网络、连接、板框尺寸与位置；",
    "- 不允许新增或删除器件；确实需要时，只能换成 YAML 里已有的器件；",
    "- parts 下每个器件只允许 ref / symbol / footprint / value / pins / nc 六个键，禁止写 position、rotation、reference_offset、layer 等布局字段；",
    ...boardRulesLines(domain),
  ].join("\n");
}
