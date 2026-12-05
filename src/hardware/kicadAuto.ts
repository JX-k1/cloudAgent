import type { AppConfig } from "../types";
import {
  generateKicadPreview,
  readKicadPreviewReport,
  type KicadPreviewResult,
} from "./kicadPreview";
import { readDesignShape } from "./compileBudget";
import {
  generateKicadSpec,
  repairKicadSpec,
  type KicadSpecResult,
} from "./kicadSpec";
import { HARDWARE_SCOPE_NOTE } from "./requirementScope";
import type { HardwareTokenCall } from "./modelUsage";
import {
  assertNotCancelled,
  isHardwareCancelled,
} from "./cancellation";

export interface KicadAttempt {
  round: number;
  action: "initial" | "enlarge-board" | "ai-repair" | "compile-error";
  board?: string;
  parts?: number;
  ercErrors?: number;
  drcErrors?: number;
  unconnected?: number;
  ok?: boolean;
  error?: string;
}

export interface KicadAutoResult {
  ok: boolean;
  preview: KicadPreviewResult | null;
  yaml: string;
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  attempts: KicadAttempt[];
  error?: string;
  /** 没有全部通过 ERC/DRC，但返回了可用的最佳一版（preview 非空） */
  degraded?: boolean;
  /** 给用户看的降级说明 */
  warning?: string;
}

function addUsage(
  left: KicadSpecResult["usage"],
  right: KicadSpecResult["usage"],
): KicadAutoResult["usage"] {
  return {
    inputTokens: (left?.inputTokens ?? 0) + (right?.inputTokens ?? 0),
    outputTokens: (left?.outputTokens ?? 0) + (right?.outputTokens ?? 0),
    totalTokens: (left?.totalTokens ?? 0) + (right?.totalTokens ?? 0),
  };
}

function isRoutingIssue(text: string): boolean {
  return /track_dangling|no path|unconnected|clearance|short|hole_clearance|collision|annular_width/i.test(
    text,
  );
}

/** 板框阶梯：60×40 → 80×60 → 100×80 → 110×90 → 130×110 → 150×120（到顶后改走 AI 修复） */
const BOARD_LADDER: Array<{ width: number; height: number }> = [
  { width: 60, height: 40 },
  { width: 80, height: 60 },
  { width: 100, height: 80 },
  { width: 110, height: 90 },
  { width: 130, height: 110 },
  { width: 150, height: 120 },
];

/** 器件数 ≥36 的板子别再一格一格试：直接跳到 130×110 起 */
const CROWDED_BOARD_PARTS = 36;
const CROWDED_BOARD_MIN_WIDTH = 130;

/** 编译/修复轮次上限：默认 5 轮（板框扩档 + AI 修复交错，最多 4 次补救机会） */
export const DEFAULT_AUTO_ROUNDS = 5;
export const MIN_AUTO_ROUNDS = 2;
export const MAX_AUTO_ROUNDS = 8;

/**
 * 轮次上限：KICAD_AUTO_ROUNDS 可覆盖（夹在 2–8）。
 * 每轮最坏 = 一次编译（按器件数 2–5 分钟）+ 一次 AI 修复，轮次直接对应最坏耗时。
 */
export function autoRoundLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.KICAD_AUTO_ROUNDS ?? "").trim();
  const value = Number(raw);
  if (raw && Number.isFinite(value) && value >= MIN_AUTO_ROUNDS) {
    return Math.min(Math.round(value), MAX_AUTO_ROUNDS);
  }
  return DEFAULT_AUTO_ROUNDS;
}

function readBoardSize(yaml: string): { width: number; height: number } {
  const width = Number(/(\n\s+width:\s*)(\d+(?:\.\d+)?)/.exec(yaml)?.[2] ?? 0);
  const height = Number(/(\n\s+height:\s*)(\d+(?:\.\d+)?)/.exec(yaml)?.[2] ?? 0);
  return { width, height };
}

/**
 * 布线拥塞时把板框放大一档。
 * 实测 20 个器件在 80×60 会有 5-6 个 clearance/短路，放到 100×80 直接 0 错误；
 * 比让模型改网络更划算（也改不了——design.yaml 不支持指定器件位置）。
 *
 * 器件多的板子直接跳到 130×110 起：41 器件在 100×80 上要白烧一轮编译（每轮 2-3 分钟），
 * 而且扩板后每一轮都更慢，紧贴着超时预算跑。
 */
export function enlargeBoard(yaml: string, options: { parts?: number } = {}): string {
  const index = yaml.indexOf("board:");
  if (index < 0) return yaml;
  const current = readBoardSize(yaml);
  const parts = options.parts ?? readDesignShape(yaml).parts;
  const minWidth = parts >= CROWDED_BOARD_PARTS ? CROWDED_BOARD_MIN_WIDTH : 0;
  const next =
    BOARD_LADDER.find((size) => size.width > current.width && size.width >= minWidth) ?? null;
  if (!next) return yaml;
  const head = yaml.slice(0, index);
  let tail = yaml.slice(index);
  tail = tail
    .replace(/(\n\s+width:\s*)\d+(\.\d+)?/, (_match, prefix: string) => `${prefix}${next.width}`)
    .replace(/(\n\s+height:\s*)\d+(\.\d+)?/, (_match, prefix: string) => `${prefix}${next.height}`)
    .replace(/(\n\s+margin:\s*)\d+(\.\d+)?/, (_match, prefix: string) => `${prefix}4`);
  return `${head}${tail}`;
}

function describeBoard(preview: KicadPreviewResult): string {
  return `${preview.metrics.board.width}×${preview.metrics.board.height}`;
}

/**
 * 降级结果：没有全部通过 ERC/DRC，但前面某一轮编译成功过。
 * 与其让用户等十几分钟拿到空白，不如返回最佳一版并明确标注，由工程师复核。
 */
export function buildDegradedResult(
  preview: KicadPreviewResult | null,
  yaml: string,
  model: string,
  usage: KicadAutoResult["usage"],
  attempts: KicadAttempt[],
  error: string,
): KicadAutoResult {
  if (!preview) return { ok: false, preview: null, yaml, model, usage, attempts, error };
  const m = preview.metrics;
  return {
    ok: false,
    preview,
    yaml,
    model,
    usage,
    attempts,
    error,
    degraded: true,
    warning:
      `未通过 ERC/DRC（ERC ${m.ercErrors} / DRC ${m.drcErrors} / 未连接 ${m.unconnected}），` +
      `返回最佳一版：${m.board.width}×${m.board.height}、${m.parts} 器件。请工程师复核后再投产。`,
  };
}

export interface KicadAutoHooks {
  /** 阶段回调：spec / compile / repair / done，供对话任务展示进度 */
  onPhase?: (phase: string) => void | Promise<void>;
  /** 每轮结束回调，供任务表记录尝试轨迹 */
  onAttempt?: (attempt: KicadAttempt) => void | Promise<void>;
  /** 生成过程日志（给用户看的流水）：Traceforge / kicad-cli 输出与关键步骤 */
  onLog?: (line: string) => void;
  /**
   * 每笔模型调用的用量回调。失败路径不会有返回值，调用方靠它拿到已消耗的 token，
   * 从而「失败也计次数和 token」。
   */
  onTokenUsage?: (call: HardwareTokenCall) => void;
  /** 用户停止任务时中断生成（模型调用与 KiCad 子进程） */
  signal?: AbortSignal;
}

async function reportPhase(
  hooks: KicadAutoHooks | undefined,
  phase: string,
): Promise<void> {
  try {
    await hooks?.onPhase?.(phase);
  } catch {
    // 进度上报失败不能影响生成
  }
}

function reportLog(hooks: KicadAutoHooks | undefined, line: string): void {
  try {
    hooks?.onLog?.(line);
  } catch {
    // 日志失败不影响生成
  }
}

function reportTokenUsage(
  hooks: KicadAutoHooks | undefined,
  call: HardwareTokenCall,
): void {
  try {
    hooks?.onTokenUsage?.(call);
  } catch {
    // 记账是旁路，失败静默
  }
}

async function reportAttempt(
  hooks: KicadAutoHooks | undefined,
  attempt: KicadAttempt,
): Promise<void> {
  try {
    await hooks?.onAttempt?.(attempt);
  } catch {
    // 忽略
  }
}

/** 需求文本上限：generateKicadSpec 会拒绝超过 20k 字符的需求 */
export const HARDWARE_REQUIREMENT_LIMIT = 20_000;

/**
 * 组装真正送给 spec 生成的需求：用户需求 + 范围说明，并保证总长不超过 20k。
 * 范围说明本身占 75 字符，所以用户可输入的上限是 19923；超出部分截断，
 * 避免"恰好写满 2 万字"时反而报「需求过长」。
 */
export function composeHardwareRequirement(prompt: string): string {
  const note = HARDWARE_SCOPE_NOTE;
  const budget = Math.max(0, HARDWARE_REQUIREMENT_LIMIT - note.length - 2);
  const base = String(prompt ?? "").trim().slice(0, budget);
  return [base, note]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, HARDWARE_REQUIREMENT_LIMIT);
}

export async function autoGenerateKicad(
  config: AppConfig,
  prompt: string,
  providedYaml?: string,
  hooks?: KicadAutoHooks,
): Promise<KicadAutoResult> {
  let yaml = String(providedYaml ?? "").trim();
  let model = "provided";
  let usage = addUsage(null, null);
  // 需求文本可能仍带软件描述（历史项目、用户手改）：统一补一条范围说明，
  // 避免 spec 规划把"网页 / App / 固件"当成要落地的功能块。
  assertNotCancelled(hooks?.signal);
  const requirement = composeHardwareRequirement(prompt);
  if (!yaml) {
    await reportPhase(hooks, "spec");
    reportLog(hooks, "解析需求，生成 design.yaml…");
    const spec = await generateKicadSpec(config, requirement, {
      onLog: (line) => reportLog(hooks, line),
      onTokenUsage: (call) => reportTokenUsage(hooks, call),
      signal: hooks?.signal,
    });
    yaml = spec.yaml;
    model = spec.model;
    usage = addUsage(spec.usage, null);
    reportLog(
      hooks,
      `design.yaml 已生成：${yaml.split("\n").length} 行，模型 ${model}`,
    );
  }
  const attempts: KicadAttempt[] = [];
  let lastPreview: KicadPreviewResult | null = null;
  const maxRounds = autoRoundLimit();

  let lastDrcErrors: number | null = null;
  let enlargeCount = 0;
  for (let round = 1; round <= maxRounds; round += 1) {
    assertNotCancelled(hooks?.signal);
    let preview: KicadPreviewResult;
    await reportPhase(hooks, "compile");
    reportLog(hooks, `第 ${round}/${maxRounds} 轮：编译 KiCad 工程、跑 ERC/DRC`);
    try {
      preview = await generateKicadPreview(yaml, {
        onLog: (line) => reportLog(hooks, line),
        signal: hooks?.signal,
      });
    } catch (err) {
      if (isHardwareCancelled(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      reportLog(hooks, `编译失败：${message.slice(0, 300)}`);
      const failedAttempt: KicadAttempt = {
        round,
        action: "compile-error",
        error: message.slice(-1200),
      };
      attempts.push(failedAttempt);
      await reportAttempt(hooks, failedAttempt);
      if (round >= maxRounds) {
        // 最后一轮编译失败（常见是超时）：前面编译成功过就返回最佳一版，别把整轮成果丢掉
        return buildDegradedResult(lastPreview, yaml, model, usage, attempts, message);
      }
      try {
        await reportPhase(hooks, "repair");
        reportLog(hooks, "AI 修复 design.yaml（编译错误）…");
        const repaired = await repairKicadSpec(config, requirement, yaml, message, {
          signal: hooks?.signal,
          onTokenUsage: (call) => reportTokenUsage(hooks, call),
        });
        yaml = repaired.yaml;
        model = repaired.model;
        usage = addUsage(usage, repaired.usage);
        attempts[attempts.length - 1].action = "ai-repair";
        await reportAttempt(hooks, attempts[attempts.length - 1]);
        reportLog(hooks, "修复完成，重新编译");
        continue;
      } catch (repairErr) {
        if (isHardwareCancelled(repairErr)) throw repairErr;
        return {
          ok: false,
          preview: null,
          yaml,
          model,
          usage,
          attempts,
          error:
            repairErr instanceof Error
              ? repairErr.message
              : "AI 修复失败",
        };
      }
    }

    lastPreview = preview;
    const drcText = await readKicadPreviewReport(preview.id, "drc").catch(() => "");
    const metrics = preview.metrics;
    reportLog(
      hooks,
      `第 ${round} 轮结果：${metrics.parts} 器件 · 板框 ${describeBoard(preview)} · ERC ${metrics.ercErrors} error/${metrics.ercWarnings} warning · DRC ${metrics.drcErrors} error/${metrics.drcWarnings} warning · 未连接 ${metrics.unconnected}`,
    );
    attempts.push({
      round,
      action: "initial",
      board: describeBoard(preview),
      parts: metrics.parts,
      ercErrors: metrics.ercErrors,
      drcErrors: metrics.drcErrors,
      unconnected: metrics.unconnected,
      ok: preview.ok,
    });
    await reportAttempt(hooks, attempts[attempts.length - 1]);

    if (preview.ok) {
      await reportPhase(hooks, "done");
      reportLog(hooks, "ERC/DRC 全部通过，生成完成");
      return { ok: true, preview, yaml, model, usage, attempts };
    }

    // 布线类问题优先放大板框；但只在「上一轮确实有改善」时继续扩，
    // 否则一直扩板（80×60→150×120）既浪费时间又会把板子撑爆需求上限。
    const improved = lastDrcErrors === null || metrics.drcErrors < lastDrcErrors;
    const canEnlarge =
      round < maxRounds &&
      metrics.ercErrors === 0 &&
      enlargeCount < 2 &&
      improved &&
      isRoutingIssue(drcText);
    lastDrcErrors = metrics.drcErrors;
    if (canEnlarge) {
      const nextYaml = enlargeBoard(yaml, { parts: metrics.parts });
      if (nextYaml !== yaml) {
        enlargeCount += 1;
        attempts[attempts.length - 1].action = "enlarge-board";
        await reportAttempt(hooks, attempts[attempts.length - 1]);
        yaml = nextYaml;
        reportLog(hooks, `检测到布线/间距问题，板框放大一档后重新编译（第 ${round + 1} 轮）`);
        continue;
      }
    }

    if (round < maxRounds) {
      attempts[attempts.length - 1].action = "ai-repair";
      await reportAttempt(hooks, attempts[attempts.length - 1]);
      try {
        await reportPhase(hooks, "repair");
        reportLog(
          hooks,
          `AI 按 DRC 报告修复 design.yaml（第 ${round} 轮）：${drcText.replace(/\s+/g, " ").slice(0, 160)}`,
        );
        const repaired = await repairKicadSpec(config, requirement, yaml, drcText, {
          signal: hooks?.signal,
          onTokenUsage: (call) => reportTokenUsage(hooks, call),
        });
        yaml = repaired.yaml;
        model = repaired.model;
        usage = addUsage(usage, repaired.usage);
        continue;
      } catch (err) {
        if (isHardwareCancelled(err)) throw err;
        // AI 修复失败，但本轮预览是完整的：降级返回，别让用户白等
        return buildDegradedResult(
          preview,
          yaml,
          model,
          usage,
          attempts,
          err instanceof Error ? err.message : "AI 修复失败",
        );
      }
    }
  }

  if (lastPreview?.ok) {
    return { ok: true, preview: lastPreview, yaml, model, usage, attempts };
  }
  return buildDegradedResult(
    lastPreview,
    yaml,
    model,
    usage,
    attempts,
    "多轮尝试后仍有 DRC/ERC 问题",
  );
}
