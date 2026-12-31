import { isDeepStrictEqual } from "node:util";
import { ZodError } from "zod";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { applyReviewPolicy, batteryReviewPrompt, catalogEvidence, peripheralReviewPrompt } from "./requirement/reviewPolicy";
import { checkDedicated } from "./requirement/inventory";
import { sourceExcerpts } from "./requirement/evidence";
import { controllerOptions } from "./requirement/controllerModel";
import { modelCapability } from "./requirement/capabilities";
import { isBoardConnector } from "./connectors";
import { INVENTORY_PROMPT, parseInventory, cleanSource, type BoardKind } from "./requirement/inventory";
import { FACTS_PROMPT, reviewedRequirement, RequirementConflict, resolveRequirement, type RequirementIR } from "./requirement/ir";
import { regulatorDrives } from "./electricalGraph";
import { requestedAudioPhrases } from "./audioRequirements";
import { parseInterfaceRequirements, isImportedMic, isMicLandingConnector } from "./interfaceRequirements";
export { isMicNetName } from "./interfaceRequirements";
import { isStripDesign } from "./stripRequirements";
// 规划、覆盖检查与提示词（工具循环 P2 之外的共用部分）：
//   ① 规划：模型把需求拆成功能块，只给「检索词 + 最少引脚数」
//   ② 覆盖率：需求提到的功能块必须落到具体器件（按设计域区分要求）
//   ③ 提示词：板级约束、DRC 修复提示词（按设计域切换）
//
// 说明：服务端「一次性检索 + 一次性生成」的 P1 路径已下线——它没有 get_part、
// 引脚表还会被截断，语义校验失败时重来一遍只会更差，详见 kicadSpec.ts。

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { AppConfig } from "../types";
import { invokeHardwareModel, resolveHardwareModelName } from "./model";
import type { HardwareTokenCall } from "./modelUsage";
import { boardRulesLines, type DesignDomain } from "./designDomain";
import {
  adaptBlocksForModule,
  renderModuleGuidance,
  type ModulePeripheralProfile,
} from "./moduleProfiles";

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
  FACTS_PROMPT,
  "规则：",
  "- 只拆需要真实器件的功能块：主控/MCU、屏幕、麦克风/音频、传感器、舵机/电机、电源与电池充电、对外接口、人机交互等；",
  "- 电阻/电容/LED/按键/排针/测试点/电池本体/电池座这类通用件不要拆成功能块，生成阶段会按需补；",
  "- query 用英文，1-2 个词，优先用器件类别而不是冷门型号（OLED、servo、microphone MEMS、lithium charger、motor driver、USB-C receptacle、buck boost regulator）；只有很有把握 KiCad 库里有这个型号时才写具体型号；",
  "- minPins 是该功能块器件的最少引脚数。主控未指定最少引脚数时填 1，不能漏掉小封装主控；",
  "- 需求写「咪头/喇叭/串口走端子、排针、插座外接」时不要拆成器件功能块（连接器属于通用件）；只有需求要求板上放麦克风/功放/传感器本体时才拆；",
  "- 安装孔/机械孔不是功能块：不要为 mounting hole / 螺丝孔 / 安装孔 拆功能块（生成阶段用 board.mounting_holes 表达四角孔）；",
  "- 最多 8 个功能块，按重要性排序。",
].join("\n");

function designModel(preferred?: string): { modelName: string } {
  const modelName = resolveHardwareModelName(preferred);
  if (!modelName) {
    throw new Error("没有可用的硬件模型，请先在管理后台启用模型");
  }
  return { modelName };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

// Only retry an omitted direct battery feed or an optional socket. Neither
// conflicting paths nor missing parameters can be resolved by this retry.
function canRecheckOmission(review: NonNullable<RequirementConflict["review"]>, source: string) {
  const { inventory, facts, issues } = review;
  if (inventory.unresolved.length) return false;
  return issues.every(issue => {
    if (issue.startsWith("喇叭座要求不一致"))
      return !facts.speaker2P && /喇叭.{0,8}或\s*2P\s*喇叭插座/i.test(source);
    if (!issue.startsWith("供电或充电路径不一致")) return false;
    const paths = inventory.powerPaths ?? [];
    const planned = facts.powerPaths ?? [];
    const direct = planned.find(p => p.source === "battery" && p.to === "controller");
    const keys = (items: typeof paths) => items.map(p => [p.source,p.to,p.chargeMa].join("/")).sort().join(",");
    return !!direct && /电池(?:正极)?直(?:连|供)(?:主控|模组)/.test(direct.evidence) &&
      !paths.some(p => p.source === "battery") && keys([...paths, direct]) === keys(planned);
  });
}

export async function planFunctionalBlocks(
  config: AppConfig,
  requirement: string,
  signal?: AbortSignal,
  onUsage?: (call: HardwareTokenCall) => void,
  moduleProfile?: ModulePeripheralProfile | null,
  preferredModel?: string,
  deps = { invoke: invokeHardwareModel, resolveModel: designModel },
  onLog?: (message: string) => void,
): Promise<{ ir: RequirementIR; blocks: FunctionalBlock[]; model: string; usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } }> {
  const { modelName } = deps.resolveModel(preferredModel);
  const mode = getHardwareSettingsSync().reviewMode;
  const source = cleanSource(requirement);
  const excerpts = sourceExcerpts(requirement);
  const input = {requirement:excerpts, controllerOptions:controllerOptions(source)};
  const catalog = mode === "strict" ? [] : catalogEvidence(source);
  const reviewPrompt = mode === "strict" ? INVENTORY_PROMPT : INVENTORY_PROMPT +
    "\n仅复核用户需求。catalog 是按原文型号检索的已验证器件数据，不是额外需求。已核实的引脚、焊盘及天线标注无需用户重复提供。" +
    "pins 仅给出引脚名称，no_connect 列出经符号核实必须悬空的脚号。即使名称像 GPIO，要求这些脚悬空也与器件一致，要求接线则必须报冲突。" +
    "未指定的普通阻容封装、通用连接器选型和自由板框由设计阶段按规格和布局决定。保留真实缺失、冲突、截断、负载和安全问题。" +
    batteryReviewPrompt(source) + peripheralReviewPrompt(source);
  // 模组内部已集成的功能不要再拆成功能块（否则工具循环会被迫去检索一颗重复的麦克风/功放）
  const planSystem = [KICAD_PLAN_SYSTEM_PROMPT, ...renderModuleGuidance(moduleProfile)]
    .filter(Boolean)
    .join("\n\n");
  let reason = "";
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let plan: ReturnType<typeof parsePlan> | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await deps.invoke(
      config,
      [new SystemMessage(planSystem), new HumanMessage(JSON.stringify({ ...input, formatError: reason }))],
      { temperature: 0, maxTokens: 3000, timeoutMs: 180_000, modelCandidates: [modelName],
        modelLabel: "kicad_plan", signal, onUsage },
    );
    usage.inputTokens += result.usage.inputTokens ?? 0;
    usage.outputTokens += result.usage.outputTokens ?? 0;
    usage.totalTokens += result.usage.totalTokens ?? 0;
    try {
      plan = parsePlan(result.content, requirement, moduleProfile);
      if (attempt) onLog?.("重新规划已通过格式校验" + (plan.ir.interfaces.controller ? "，主控型号为 " + plan.ir.interfaces.controller : ""));
      break;
    } catch (error) {
      if (attempt || error instanceof RequirementConflict) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      onLog?.("模型首次返回的规划格式有误，正在按原文自动重试，无需操作。" + detail.slice(0, 300));
      reason = "\n上次规划无效，请重读原文并返回完整 JSON。不得猜测以消除冲突。诊断：" + detail.slice(0, 500);
    }
  }
  if (!plan) throw new Error("硬件规划失败");
  const notes = new Set<string>();
  let diagnosticOnly = false;
  const withPolicy = (ir: RequirementIR): RequirementIR => {
    if (!notes.size) return ir;
    const reviewPolicy = Object.freeze({ mode, notes: [...notes], diagnosticOnly });
    Object.freeze(reviewPolicy.notes);
    return Object.freeze({ ...ir, reviewPolicy });
  };
  let previous: RequirementConflict | undefined;
  let recheckOmission = false;
  // Blind pass: neither the draft nor module guidance is visible to the reviewer.
  reason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await deps.invoke(config, [
      new SystemMessage(reviewPrompt),
      new HumanMessage(JSON.stringify({ ...input, formatError: reason, ...(catalog.length ? {catalog} : {}) })),
    ], { temperature: 0, maxTokens: 3200, timeoutMs: 300_000, modelCandidates: [modelName],
      modelLabel: "kicad_requirement_review", signal, onUsage });
    usage.inputTokens += result.usage.inputTokens ?? 0;
    usage.outputTokens += result.usage.outputTokens ?? 0;
    usage.totalTokens += result.usage.totalTokens ?? 0;
    try {
      const raw = parseInventory(result.content, requirement);
      const policy = applyReviewPolicy(raw, mode, catalog, source);
      const { inventory } = policy;
      if (policy.notes.length) {
        checkDedicated(source, inventory.dedicated);
        policy.notes.forEach(note => notes.add(note));
        diagnosticOnly ||= policy.diagnosticOnly;
      }
      const first = previous?.review?.inventory;
      if (first && recheckOmission) {
        reviewedRequirement(plan.ir, inventory);
        const added = inventory.powerPaths?.filter(p => p.source === "battery" && p.to === "controller" &&
          /电池(?:正极)?直(?:连|供)(?:主控|模组)/.test(p.evidence)) ?? [];
        const issues = previous!.review!.issues;
        const ir = reviewedRequirement(plan.ir, {
          ...first,
          powerPaths: issues.some(i => i.startsWith("供电或充电路径"))
            ? [...(first.powerPaths ?? []), ...added] : first.powerPaths,
          peripherals: issues.some(i => i.startsWith("喇叭座"))
            ? { ...first.peripherals, speaker2P: inventory.peripherals.speaker2P } : first.peripherals,
        });
        return { ...plan, ir: withPolicy(ir), model: modelName, usage };
      }
      if (first && previous) {
        // A second pass may reclassify display-only signals. Preserve unrelated
        // interfaces, their electrical constraints, and every dedicated connection.
        const remaining = [...inventory.interfaces];
        for (const p of first.interfaces) {
          const same = remaining.findIndex(q => q.type === p.type && q.owner === p.owner &&
            q.direction === p.direction && q.voltage === p.voltage && q.quantity === p.quantity &&
            q.independent === p.independent && q.ground === p.ground);
          if (same >= 0) { remaining.splice(same, 1); continue; }
          if (!inventory.dedicated?.spiDisplay || !["SPI","GPIO","PWM_OR_GPIO","PWM"].includes(p.type) ||
              !/屏|显示|LCD|TFT|背光|ST7789/i.test(p.evidence) || /独立|另行|额外|预留.*(?:GPIO|SPI|PWM)/i.test(p.evidence))
            throw previous;
        }
        for (const key of ["swd4P","relayComNo","spiDisplay"] as const)
          if (first.dedicated?.[key] && !inventory.dedicated?.[key]) throw previous;
      }
      const checked = reviewedRequirement(plan.ir, inventory);
      // Only import the corrected connections; preserve the first review's
      // supply, board, controller, and peripheral evidence (including ratings).
      const ir = first ? reviewedRequirement(plan.ir, {
        ...first, dedicated: inventory.dedicated, interfaces: inventory.interfaces,
      }) : checked;
      return { ...plan, ir: withPolicy(ir), model: modelName, usage };
    } catch (error) {
      if (error instanceof RequirementConflict) {
        const review = error.review;
        // One bounded planner correction. The independent inventory stays fixed.
        // Only additions are permitted, never drop or replace an existing constraint.
        if (!attempt && mode !== "strict" && review?.code === "EXTRACTION_MISMATCH" &&
            review.issues.every(i => /^(麦克风方案|喇叭座要求|按键要求|屏幕排母要求|烧录口要求)不一致/.test(i))) {
          const { facts, inventory } = review;
          const p = inventory.peripherals;
          const additions = new Set<string>();
          if (!facts.microphone && p.microphone !== "none") additions.add("microphone");
          if (!facts.speaker2P && p.speaker2P) additions.add("speaker2P");
          if (facts.button === "unspecified" && p.button !== "unspecified") additions.add("button");
          if (!facts.display && p.displayHeader) additions.add("display");
          if (!facts.programming && p.programming) additions.add("programming");
          if (!additions.size) throw error;
          const correction = await deps.invoke(config, [
            new SystemMessage(planSystem),
            new HumanMessage(JSON.stringify({ ...input, previousFacts: plan.ir.facts,
              correction: "重读原文，核对可能遗漏的 " + [...additions].join("、") +
                "。仅补全原文明确要求，保留其他字段和功能块，返回完整 JSON。" })),
          ], { temperature: 0, maxTokens: 3000, timeoutMs: 180_000, modelCandidates: [modelName],
            modelLabel: "kicad_plan", signal, onUsage });
          usage.inputTokens += correction.usage.inputTokens ?? 0;
          usage.outputTokens += correction.usage.outputTokens ?? 0;
          usage.totalTokens += correction.usage.totalTokens ?? 0;
          let fixed: typeof plan;
          try { fixed = parsePlan(correction.content, requirement, moduleProfile); }
          catch { throw error; }
          const unchanged = (value: typeof facts) => Object.entries(value).filter(([k]) => !additions.has(k));
          if (!isDeepStrictEqual(unchanged(facts), unchanged(fixed.ir.facts))) throw error;
          const ir = reviewedRequirement(fixed.ir, inventory);
          notes.add("已按原文补全外设要求并通过独立复核");
          const original = plan.blocks;
          const blocks = [...original, ...fixed.blocks.filter(b => !original.some(old => old.query === b.query))].slice(0, MAX_BLOCKS);
          return { blocks, ir: withPolicy(ir), model: modelName, usage };
        }
        if (!attempt && review && canRecheckOmission(review, cleanSource(requirement))) {
          previous = error;
          recheckOmission = true;
          reason = "独立重读原文，逐条核对充电路径和主控取电路径，区分可选与强制接口。保留原文编号和全部未决问题。";
          continue;
        }
        // Blind retry only for signal ownership. Never reveal the expected counts.
        if (attempt || review?.code !== "EXTRACTION_MISMATCH" ||
            !review.issues.every(i => /^(接口类型或数量|专用接口不一致|规划遗漏控制输出|控制输出或参考地遗漏)/.test(i)))
          throw error;
        previous = error;
        reason = "仅重新核对接口归属。逐项区分独立引出与外设专用信号，不遗漏独立控制端子或调试座，不改动电气要求。";
        continue;
      }
      const detail = error instanceof ZodError ? error.issues.map(issue =>
        issue.path.join(".") + " " + (issue.code === "invalid_type" ? `应为 ${issue.expected}，实际为 ${issue.received}` : issue.message)
      ).join("；") : String(error);
      reason = "上次独立复核输出无效，请严格按系统提示返回完整 JSON，只使用规定字段，不得新增字段或遗漏必填字段；" +
        "不得猜测以消除冲突。诊断：" + detail.slice(0, 500);
      if (!attempt) onLog?.("首次独立复核格式校验未通过，将按原文重试。原因 " + reason.slice(0, 300));
    }
  }
  if (previous) throw previous;
  throw new Error("需求独立复核格式无效，未开始选型：" + reason);
}

export function parsePlan(raw: string, requirement: string, profile?: ModulePeripheralProfile | null) {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("方案规划未返回 JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch (err) {
    throw new Error(`方案规划 JSON 解析失败：${err instanceof Error ? err.message : err}`);
  }
  const ir = resolveRequirement(asRecord(parsed).facts, requirement, profile);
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
  if (!blocks.length && !ir.interfaces.controller) throw new Error("方案规划没有给出任何功能块");
  return { blocks, ir };
}

/** 需求里的功能块关键词 → 必须覆盖的器件类别（板级常识，不随器件增加） */
const BLOCK_HINTS: Array<{ test: RegExp; block: FunctionalBlock }> = [
  { test: /oled|屏幕|lcd|显示屏|显示|display/i, block: { block: "display", need: "显示屏（I2C OLED 模块）", query: "OLED", minPins: 4 } },
  // 咪头/麦克风要「有实际接口/输入」才算功能块：单纯写「麦克风避让区」是机械 keep-out，不该逼着放麦克风
  {
    test: /(麦克风|咪头|拾音)[^。；;\n]{0,12}(输入|接口|接入|接|座|端子|采集|偏置|ECM)|(I2S|MEMS|DMIC|PDM)[^。；;\n]{0,8}(麦克风|咪头|microphone)|microphone[^。；;\n]{0,12}(input|connector)|mic[-_\s]?(input|in\b)/i,
    block: { block: "microphone", need: "麦克风", query: "microphone", minPins: 2 },
  },
  { test: /舵机|伺服|servo|马达|电机/i, block: { block: "servo", need: "舵机 3 线接口", query: "servo", minPins: 3 } },
  { test: /锂电|电池|充电|battery|charger|lipoly|lipo/i, block: { block: "charger", need: "单节锂电充电", query: "lithium charger", minPins: 5 } },
];

/** 驻极体/ECM 与 MEMS 是两类麦，覆盖检查与检索词都要跟着需求走 */
export function isEcmRequirement(text: string): boolean {
  return /ECM|驻极体|电容咪|condenser|electret/i.test(String(text ?? ""));
}

/** 规划结果可能漏掉需求里明确提到的功能块，用关键词补齐（只补类别，不指定器件） */
export function augmentBlocks(
  blocks: FunctionalBlock[],
  requirement: string,
  moduleProfile?: ModulePeripheralProfile | null,
  /** 功能块被收敛（例如咪头/喇叭改走端子）时给用户看的日志 */
  onChange?: (line: string) => void,
  interfaces = parseInterfaceRequirements(requirement),
  ir?: RequirementIR,
): FunctionalBlock[] {
  const text = String(requirement ?? "");
  const existing = new Set(blocks.map((block) => block.block.toLowerCase()));
  const result = [...blocks];
  if (interfaces.microphone === "external2P" && !blocks.some(b => /microphone|麦克风|咪头|语音输入/i.test(b.block))) {
    result.unshift({block:"microphone connector", need:"外接咪头 + 板上 2P 咪头座", query:"Conn_01x02", minPins:2});
  } else if (ir && interfaces.microphone !== "unspecified" && !blocks.some(b => /microphone|麦克风|咪头|语音输入/i.test(b.block))) {
    const digital = interfaces.microphone === "digital";
    result.unshift({ block: "microphone", need: digital ? "数字麦克风" : "驻极体咪头 ECM",
      query: digital ? "MEMS microphone" : "electret microphone", minPins: digital ? 4 : 2 });
  }
  for (const hint of ir ? [] : BLOCK_HINTS) {
    if (hint.block.block === "microphone") {
      if (result.some(({ block }) => /语音输入|咪头|麦克风|microphone/i.test(block))) continue;
      if (!requestedAudioPhrases(text).some((phrase) => hint.test.test(phrase))) continue;
    } else if (!hint.test.test(text)) continue;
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
  // 模组已集成的麦克风/功放不要去检索：直接去掉对应功能块；外接 ECM 时改写成 ECM 直连，
  // 咪头走端子外接时改写成 2P 端子（都不应该再逼模型找一颗麦克风器件）
  if (ir?.facts.dedicated?.swd4P && !result.some(b => /SWD/i.test(b.block)))
    result.unshift({block:"SWD", need:"SWDIO、SWCLK、3V3、GND 调试座", query:"Conn_01x04", minPins:4});
  if (ir?.facts.dedicated?.relayComNo && !result.some(b => /relay|继电器/i.test(b.block)))
    result.unshift({block:"relay", need:"继电器及 COM/NO 负载端子，核对直流额定值", query:"Relay", minPins:4});
  const size = interfaces.display?.size;
  if (size) {
    const header = {
      block: "screen_header", need: size + "P 排母插接成品屏幕，按需求连接电源、地和显示信号",
      query: "Conn_01x" + String(size).padStart(2, "0"), minPins: size,
    };
    const other = result.filter(b => !/display|屏幕|显示屏|lcd|oled|screen_header/i.test(b.block));
    result.splice(0, result.length, header, ...other);
  }
  const adapted = adaptBlocksForModule(result, moduleProfile, text, ir?.interfaces);
  if (interfaces.microphone === "external2P") {
    const sockets = adapted.blocks.filter(b => b.block === "microphone connector");
    if (sockets.length) adapted.blocks = [sockets[0], ...adapted.blocks.filter(b => b.block !== "microphone connector")];
  }
  if (ir && interfaces.controller) {
    const id = interfaces.controller;
    // 规划器有时只返回外围器件。指定主控必须保留在检索清单首位。
    const normalized = (s: string) => s.toUpperCase().replace(/[-_ ]/g, "");
    const other = adapted.blocks.filter(b =>
      normalized(b.query) !== normalized(id) && !["main", "mcu", "controller", "主控", "主控模组"].includes(b.block.toLowerCase()));
    const query = modelCapability(id)?.symbol.split(":")[1] ?? id;
    adapted.blocks = [{ block: "controller", need: "指定主控 " + id, query, minPins: 1 }, ...other];
  }
  for (const line of adapted.changes) {
    try {
      onChange?.(line);
    } catch {
      // 日志失败不影响生成
    }
  }
  if (isStripDesign(text) && !/舵机|伺服|servo/i.test(text)) {
    adapted.blocks = adapted.blocks.filter(b => !/舵机|伺服|servo/i.test([b.block, b.need, b.query].join(" ")));
  }
  if (ir) {
    const seen = new Set<string>();
    adapted.blocks = adapted.blocks.filter(b => {
      if (b.block !== "microphone connector" && b.block !== "speaker connector") return true;
      if (seen.has(b.block)) return false;
      seen.add(b.block);
      return true;
    });
  }
  return adapted.blocks.slice(0, 10);
}

/**
 * 器件覆盖检查：需求提到的功能块必须在最终 parts 里有对应类别的器件，
 * 且用了 +3V3 却没有稳压器时直接报错（KiCad ERC 会报 power_pin_not_driven）。
 *
 * 按设计域区分：低压板要求“电源输入连接器/电池/电源管理”之一（端子、排针、USB、电池都算），
 * 市电板要求交流输入端子 + 保险丝 + 隔离器件，不能反过来逼着 220VAC 板上加一颗 USB-C 座。
 */
export function checkDesignCoverage(
  parts: Array<{ ref: string; libId: string; pins?: Array<{ net: string; name?: string }> }>,
  yaml: string,
  blocks: FunctionalBlock[],
  domain: DesignDomain = "low-voltage",
  /** 目标模组自带 3V3 输出（SU-03T 脚 3）时，+3V3 由模组驱动，不需要再补 LDO */
  module3V3 = false,
  options: {
    /**
     * 需求没点名「板载咪头」时，2P 咪头座（Connector_Generic:Conn_01x02 接 MIC±/GND）
     * 也是驻极体 ECM 的合法落地点——模组资料就写着「ECM 咪头（或 2P 咪头座）」。
     * 需求明确要求板载咪头时置 false，必须真的放一颗带封装的 ECM 器件。
     */
    kind?: BoardKind;
    allowMicConnector?: boolean;
    externalMicChecked?: boolean;
  } = {},
): string[] {
  const errors: string[] = [];
  const libIds = parts.map((part) => part.libId);
  const has = (pattern: RegExp) => libIds.some((libId) => pattern.test(libId));
  const allowMicConnector = options.allowMicConnector !== false;

  const rules: Array<{ block: string; pattern: RegExp; label: string }> = [
    { block: "display", pattern: /^Display_/, label: "显示屏（Display_*）" },
    { block: "servo", pattern: /^Motor:/, label: "舵机接口（Motor:*）" },
    { block: "charger", pattern: /^(Battery_Management|Power_Management):/, label: "锂电充电/电源管理" },
  ];

  // 麦克风分三类：MEMS（I2S，Sensor_Audio:*）、驻极体 ECM（2 脚；官方 Device:Microphone 没有封装，
  // 要用带封装的 ECM，落到 huaqiu_*）、以及「咪头/喇叭走端子外接」——需求写了 PH2.0/2P 端子时，
  // 端子就是落地点，不需要也不允许再放麦克风器件。
  // 注意：模组资料里 ECM 的落地点本来就写成「ECM 咪头（或 2P 咪头座）」，所以需求没点名板载咪头时，
  // 一颗真正接在 MIC±/GND 上的 2P 连接器就算覆盖——上一版只认 huaqiu_* 器件，把修复轮补的
  // 「MIC_P + GND」2P 咪头座判成不合格，整轮白白失败。
  const micBlock = blocks.find((block) => /microphone|语音输入|麦克风|咪头/i.test(block.block));
  if (micBlock && !options.externalMicChecked) {
    const micText = `${micBlock.block} ${micBlock.need} ${micBlock.query}`;
    const ecm = isEcmRequirement(micText);
    const viaTerminal = /端子|排针|排母|插座|连接器|connector|terminal|header/i.test(micText);
    // ECM 本来就可以「板载器件」或「2P 咪头座」二选一；MEMS/I2S 麦不能被咪头座顶替
    const micConnector =
      ecm && allowMicConnector && parts.some((part) => isMicLandingConnector(part));
    const covered =
      micConnector ||
      (viaTerminal ? parts.some(isMicLandingConnector)
        : ecm ? parts.some(isImportedMic) : has(/^Sensor_Audio:/));
    if (!covered) {
      errors.push(
        viaTerminal
          ? "缺少「咪头接口」对应的端子：需求要求咪头走端子外接，用 Connector_Generic:Conn_01x02（PH2.0/2P）把模组 MIC± 引出，不要放麦克风器件"
          : ecm
            ? allowMicConnector
              ? "缺少「驻极体咪头」落地点：要么用 Connector_Generic:Conn_01x02 把模组 MIC±/M± 引出（一脚信号、一脚 GND，2P 咪头座），要么放一颗带封装的 2 脚 ECM（libId 形如 huaqiu_*）；Device:Microphone 官方库没有封装，不要直接用"
              : "缺少「板载驻极体咪头」对应的器件：需求点名板载 ECM，必须放一颗带封装的 2 脚 ECM（先 search_parts 检索 electret microphone，再 import_part 入库，libId 形如 huaqiu_*）；Device:Microphone 官方库没有封装，不要直接用，也不能用连接器顶替"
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
    if (!parts.some(p => isBoardConnector(p) && !/USB/i.test(p.libId) && (p.pins?.length ?? 2) >= 2)) {
      errors.push("市电回路缺少实际输入端子");
    }
    if (!has(/^Device:(Fuse|Polyfuse)/)) {
      errors.push("没有输入保险丝（Device:Fuse）：市电输入侧必须有保险丝");
    }
    const relay = options.kind === "mains_switch" && has(/^Relay:/);
    if (!relay && !has(/^(Isolator:|Device:Transformer|Transformer)/)) {
      errors.push("没有隔离器件：初-次级之间必须靠变压器（Device:Transformer_1P_SS）或光耦（Isolator:*）跨越");
    }
    return errors;
  }

  const regulatorOn3V3 = regulatorDrives(parts, "+3V3");
  if (yaml.includes('"+3V3"') && !regulatorOn3V3 && !module3V3) {
    errors.push("用了 +3V3 但没有稳压器（Regulator_*）输出到该网络，ERC 会报 power_pin_not_driven");
  }
  // 低压板要有人给 +5V/VCC 供电：端子/排针/端子台/USB/电池/电源管理都算，
  // 不再硬性要求 USB-C（需求写“5VDC 经 2P 端子输入”时必须允许 Conn_01x02）。
  if (!parts.some(isBoardConnector) && !has(/^(Power_Management:|Battery_Management:)/)) {
    errors.push(
      "没有电源输入连接器（2P 端子/排针 Connector_Generic:Conn_01x02 等）或电池/电源管理器件，+5V/VCC 无人供电",
    );
  }
  return errors;
}

/**
 * 需求里「明确点名、但功能块规划容易漏」的器件覆盖检查。
 * 目前只有按键：规划器只拆「需要选型的功能块」，按键属于通用件，经常整块被漏掉，
 * 而覆盖率检查也没有对应规则 → 生成出来的板子上没有按键（实测翻车过）。
 */
export function checkRequirementCoverage(
  parts: Array<{ ref: string; libId: string }>,
  requirement: string,
  options: { keyOnExternalMcu?: boolean; button?: RequirementIR["facts"]["button"] } = {},
): { errors: string[]; notes: string[] } {
  const text = String(requirement ?? "");
  const errors: string[] = [];
  const notes: string[] = [];
  if (options.button) {
    const installed = parts.some(p => p.libId.startsWith("Switch:SW_Push"));
    if (options.button === "required" && !installed) errors.push("本板缺少指定的实体按键");
    if (options.button === "forbidden" && installed) errors.push("需求禁止板载按键");
    return { errors, notes };
  }
  const wantsButton = /(按键|按钮|复位|配网|BOOT\s*键|\bbutton\b|\breset\b)/i.test(text);
  const noButton = /(?:(?:不放|不要|无需|不需要|不设|不设计|不配置|不布置|不含|不提供|不带|禁止|取消)[^。；;\n]{0,12}(?:按键|按钮|button|开关)|(?:无|没有)\s*(?:任何)?\s*(?:板载)?(?:按键|按钮|button))/i.test(text);
  if (wantsButton && !noButton && !parts.some((part) => /^Switch:/.test(part.libId))) {
    if (options.keyOnExternalMcu) {
      // 语音模组这类没有可用 GPIO 的器件：按键只能放外部 MCU 侧，不硬性要求板载
      notes.push(
        "需求提到按键，但目标模组没有可用 GPIO：按键放外部 MCU 侧（本板只留 4P 串口）；如确需板载按键，请在需求里指明接到哪个引脚",
      );
    } else {
      errors.push(
        "需求要求按键（复位/配网），但 parts 里没有按键器件：加 Switch:SW_Push（1 接 GPIO、2 接 GND，配 10k 上拉 + 100nF 消抖）",
      );
    }
  }
  return { errors, notes };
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
