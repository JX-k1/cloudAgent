import { decisionPrompt, type RequirementIR } from "./requirement/ir";
import { disconnectedNets, betterRepairBase, footprintFailure, nextRouteStrategy, patchTargets, type RouteStrategy } from "./routeRepair";
import { reviewEngineering } from "./engineeringReview";
import { createHash } from "node:crypto";
import { betterCandidate, normalizePowerNetsYaml, repairEndpoints, ElectricalValidationError } from "./designQuality";
import type { AppConfig } from "../types";
import {
  generateKicadPreview,
  isPendingNote,
  RoutingTimeoutError, CommandTimeoutError, PatchRejectedError,
  readKicadPreviewReport,
  type KicadPreviewResult,
} from "./kicadPreview";
import { readDesignShape } from "./compileBudget";
import {
  generateKicadSpec,
  repairKicadSpec,
  type KicadSpecResult,
} from "./kicadSpec";
import { planFunctionalBlocks } from "./kicadSpecPlan";
import { HARDWARE_SCOPE_NOTE, HARDWARE_PROMPT_LIMIT } from "./requirementScope";
import type { HardwareTokenCall } from "./modelUsage";
import {
  assertNotCancelled,
  isHardwareCancelled,
} from "./cancellation";

export interface KicadAttempt {
  round: number;
  strategy?: RouteStrategy | "initial";
  durationMs?: number;
  failure?: "patch-rejected" | "routing-timeout" | "command-timeout" | "electrical" | "compile";
  previewId?: string;
  score?: number;
  inputSha256?: string;
  action: "initial" | "reroute" | "reposition" | "enlarge-board" | "ai-repair" | "compile-error";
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

function pendingWarning(preview: KicadPreviewResult) {
  return preview.warnings.filter(isPendingNote).join("；") || "需求待确认，仅供诊断，禁止投板。";
}

export function isReviewDraft(preview: KicadPreviewResult | null) {
  if (!preview?.pendingReview || preview.ok || preview.quality?.status !== "review") return false;
  const m = preview.metrics;
  return m.ercErrors === 0 && m.drcErrors === 0 && m.unconnected === 0 && !preview.quality.issues.length;
}

/** 已编译但需求待确认或工程检查未通过，保留诊断预览。 */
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
    warning: isReviewDraft(preview) ? pendingWarning(preview) :
      `未通过工程检查（ERC ${m.ercErrors} / DRC ${m.drcErrors} / 未连接 ${m.unconnected}），` +
      `返回最佳一版：${m.board.width}×${m.board.height}、${m.parts} 器件。仅供诊断，禁止投板。`,
  };
}

export interface KicadAutoHooks {
  onAcceptance?: (report: import("./requirement/acceptance").AcceptanceReport) => void;
  onRequirement?: (ir: RequirementIR) => void;
  /** 阶段回调：spec / compile / repair / done，供对话任务展示进度 */
  onPhase?: (phase: string) => void | Promise<void>;
  /** 每轮结束回调，供任务表记录尝试轨迹 */
  onAttempt?: (attempt: KicadAttempt, diagnosticPreviewId?: string) => void | Promise<void>;
  /** 生成过程日志（给用户看的流水）：Traceforge / kicad-cli 输出与关键步骤 */
  onLog?: (line: string) => void;
  /**
   * 每笔模型调用的用量回调。失败路径不会有返回值，调用方靠它拿到已消耗的 token，
   * 从而「失败也计次数和 token」。
   */
  onTokenUsage?: (call: HardwareTokenCall) => void;
  /** 用户选择的硬件设计模型标识；不传则用硬件场景默认模型 */
  modelName?: string;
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
  diagnosticPreviewId?: string,
): Promise<void> {
  try {
    await hooks?.onAttempt?.(attempt, diagnosticPreviewId);
  } catch {
    // 忽略
  }
}

/** 需求文本上限：generateKicadSpec 会拒绝超过 20k 字符的需求 */
export { HARDWARE_REQUIREMENT_LIMIT } from "./requirementScope";

/** 范围说明与正文共享模型输入预算，不能截去正文末尾的工程参数。 */
export function composeHardwareRequirement(prompt: string): string {
  const base = String(prompt ?? "").trim();
  const budget = HARDWARE_PROMPT_LIMIT;
  if (base.length > budget) throw new Error("硬件需求过长，请整理到 " + budget + " 字以内后重试。");
  return [base, HARDWARE_SCOPE_NOTE].filter(Boolean).join("\n\n");
}

export async function autoGenerateKicad(
  config: AppConfig,
  prompt: string,
  providedYaml?: string,
  hooks?: KicadAutoHooks,
  deps = { generateKicadPreview, readKicadPreviewReport },
): Promise<KicadAutoResult> {
  let yaml = String(providedYaml ?? "").trim();
  let model = "provided";
  let requirementIR: RequirementIR | undefined;
  let documents: KicadSpecResult["documents"];
  let usage = addUsage(null, null);
  // 需求文本可能仍带软件描述（历史项目、用户手改）：统一补一条范围说明，
  // 避免 spec 规划把"网页 / App / 固件"当成要落地的功能块。
  assertNotCancelled(hooks?.signal);
  const requirement = composeHardwareRequirement(prompt);
  if (!yaml) {
    await reportPhase(hooks, "spec");
    reportLog(hooks, "解析需求，生成 design.yaml…");
    const spec = await generateKicadSpec(
      config,
      requirement,
      {
        onLog: (line) => reportLog(hooks, line),
        onRequirement: hooks?.onRequirement, onAcceptance: hooks?.onAcceptance,
        onTokenUsage: (call) => reportTokenUsage(hooks, call),
        signal: hooks?.signal,
      },
      hooks?.modelName,
    );
    requirementIR = spec.requirementIR;
    yaml = spec.yaml;
    documents = spec.documents;
    model = spec.model;
    usage = addUsage(spec.usage, null);
    reportLog(
      hooks,
      `design.yaml 已生成：${yaml.split("\n").length} 行，模型 ${model}`,
    );
  } else if (prompt.trim()) {
    // Only the requirement is sent for review. A plain YAML preview stays offline.
    await reportPhase(hooks, "spec");
    const plan = await planFunctionalBlocks(config, requirement, hooks?.signal,
      call => reportTokenUsage(hooks, call), undefined, hooks?.modelName, undefined, line => reportLog(hooks,line));
    requirementIR = plan.ir;
    for (const note of plan.ir.reviewPolicy?.notes ?? []) reportLog(hooks, note);
    hooks?.onRequirement?.(plan.ir);
    usage = addUsage(plan.usage, null);
  }
  const attempts: KicadAttempt[] = [];
  const attempted = new Set<string>();
  const maxRounds = autoRoundLimit();
  let best: { preview: KicadPreviewResult; yaml: string; model: string } | undefined;
  let repairBase: typeof best;
  let patch: {id: string; nets: string[]} | undefined;
  let retry: RouteStrategy | undefined;
  let repackNets: string[] = [];
  const tried = new Set<string>();
  let timeoutFallbackUsed = false;
  let error = "工程检查未通过";
  for (let round = 1; round <= maxRounds; round++) {
    assertNotCancelled(hooks?.signal);
    // 编译器只认 design.yaml；模型修复只改了引脚时，服务端也必须按新网表重算
    // PWR_FLAG 元数据（例如新增的 DW01 VCC 节点或接通的电池域地），否则会在
    // power_pin_not_driven 上原地打转。这里只补经真实供电路径证实的 power_nets。
    const powerFlags = normalizePowerNetsYaml(yaml);
    if (powerFlags.notes.length) {
      yaml = powerFlags.yaml;
      for (const note of powerFlags.notes) reportLog(hooks, `提示：${note}`);
    }
    const fingerprint = createHash("sha256").update(yaml.trim()).digest("hex") + ":" + (retry ?? "initial");
    if (attempted.has(fingerprint)) {
      reportLog(hooks, "电路和布线策略未改变，停止重复编译");
      break;
    }
    attempted.add(fingerprint);
    await reportPhase(hooks, "compile");
    reportLog(hooks, `第 ${round}/${maxRounds} 轮：编译并核对电气规则、网络一致性和铺铜`);
    const startedAt = Date.now();
    const attempt: KicadAttempt = {
      round, strategy: retry ?? "initial", action: retry === "patch" || retry === "fine" ? "reroute" : retry ? "reposition" :
        round === 1 ? "initial" : "ai-repair",
    };
    attempts.push(attempt);
    let electrical = "";
    let endpoints = new Set<string>();
    let drc = "";
    let repairRegressed = false;
    try {
      const preview = await deps.generateKicadPreview(yaml, {
        onLog: line => reportLog(hooks, line), signal: hooks?.signal,
        requirement, requirementIR, onAcceptance: hooks?.onAcceptance, routeRetry: retry, documents, patch, repackNets,
        keepSpacing: retry === "fine" && repairBase?.preview.quality?.build.retry === "space",
        review: providedYaml?.trim() ? undefined : (input, quality) =>
          reviewEngineering(config, model, requirementIR ? requirement + "\n" + decisionPrompt(requirementIR) : requirement, input, quality, call => {
            usage = addUsage(usage, call);
            reportTokenUsage(hooks, call);
          }, hooks?.signal),
      });
      const m = preview.metrics;
      Object.assign(attempt, {
        previewId: preview.id, board: describeBoard(preview), parts: m.parts,
        score: preview.quality?.score, inputSha256: preview.quality?.build?.inputSha256,
        ercErrors: m.ercErrors, drcErrors: m.drcErrors, unconnected: m.unconnected, ok: preview.ok,
      });
      const summary = `ERC ${m.ercErrors} / DRC ${m.drcErrors} / 未连接 ${m.unconnected} / 工程问题 ${preview.quality?.issues.length}`;
      reportLog(hooks, summary);
      const issues = preview.quality?.issues.filter(i => [
        "SPEC_NET", "NC_CONNECTED", "SUPPLY_SIGNAL", "GROUND_SIGNAL", "PIN_ROLE", "PIN_ALIAS",
        "BATTERY_DOMAIN", "SPLIT_SUPPLY", "SINGLE_PIN",
      ].includes(i.code)) ?? [];
      const electricalRegression = !!(retry && repairBase && (m.ercErrors || issues.length));
      const improved = !electricalRegression && (!best || betterCandidate(preview, best.preview));
      if (improved) {
        best = { preview, yaml, model };
        error = summary + " " + preview.warnings.slice(1, 4).join("；");
      }
      if (preview.ok) {
        await reportPhase(hooks, "done");
        return { ok: true, preview, yaml, model, usage, attempts };
      }
      if (isReviewDraft(preview)) {
        // A missing rating cannot be fixed by rerouting or changing the circuit.
        await reportPhase(hooks, "done");
        return buildDegradedResult(preview, yaml, model, usage, attempts, pendingWarning(preview));
      }
      // AI 修复后比已有最佳候选更差（典型：ERC 1 → 3 且没有减少工程问题），
      // 不允许继续拿更差的 YAML 连烧数轮模型调用；保留最佳一版并停止。
      if (attempt.action === "ai-repair" && best && !improved) repairRegressed = true;
      // 纯布线重试引入 ERC 时，继续从已通过电气检查的原候选布局，禁止据此改线。
      if (electricalRegression) {
        reportLog(hooks, "布线候选出现新的电气问题，回退到原候选，不修改电路");
      }
      if ((!m.ercErrors && !issues.length) || (retry && repairBase)) {
        // PCB-only failures never go to the language model. Keep BOM, pinout and board dimensions fixed.
        if (!repairBase || (!m.ercErrors && !issues.length && betterRepairBase(preview, repairBase.preview)))
          repairBase = { preview, yaml, model };
        const base = repairBase.preview;
        const types = base.quality!.drcTypes;
        const failure = footprintFailure(types);
        if (failure) {
          error += " " + failure;
          reportLog(hooks, failure);
          break;
        }
        if ((!m.drcErrors && !m.unconnected && !electricalRegression) || round === maxRounds || timeoutFallbackUsed) break;
        const report = base.metrics.unconnected ? await deps.readKicadPreviewReport(base.id, "drc") : "";
        const patchable = patchTargets(base, report);
        const nets = patchable.length ? patchable : disconnectedNets(base, report);
        retry = nextRouteStrategy(types, tried, nets, patchable.length > 0);
        if (!retry) break;
        tried.add(retry);
        yaml = repairBase.yaml;
        model = repairBase.model;
        patch = retry === "patch" ? {id: base.id, nets} : undefined;
        repackNets = retry === "targeted" ? nets : [];
        reportLog(hooks, patch ? "保留布局和已有走线，局部补线 " + nets.join("、") :
          retry === "targeted" ? "按断线网络重新布局并细化布线：" + nets.join("、") :
          retry === "repack" ? "优先放置核心器件，按原板框整板重排" :
          retry === "space" ? "按原板框恢复器件间距后重布" : "固定电路，细化布线网格后重试");
        continue;
      }
      const erc = await deps.readKicadPreviewReport(preview.id, "erc");
      drc = await deps.readKicadPreviewReport(preview.id, "drc");
      endpoints = repairEndpoints(issues, erc);
      electrical = issues.map(i => i.target + " " + i.detail).join("\n") + "\n" +
        erc.split(/(?=^\[)/m).filter(block => /;\s*error\b/i.test(block)).join("\n");
    } catch (err) {
      if (isHardwareCancelled(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      assertNotCancelled(hooks?.signal);
      attempt.failure = err instanceof PatchRejectedError ? "patch-rejected" :
        err instanceof RoutingTimeoutError ? "routing-timeout" :
        err instanceof CommandTimeoutError ? "command-timeout" :
        err instanceof ElectricalValidationError ? "electrical" : "compile";
      Object.assign(attempt, { action: "compile-error", error: message.slice(-1200), ok: false });
      reportLog(hooks, message.slice(-400));
      // 仅对明确的局部补线退化或布线超时切换策略。工具缺失、校验报告损坏等错误直接停止。
      if (repairBase && round < maxRounds) {
        let next: RouteStrategy | undefined;
        if (patch && err instanceof PatchRejectedError) {
          next = nextRouteStrategy(repairBase.preview.quality?.drcTypes ?? [], tried, patch.nets, false);
        } else if (retry && err instanceof RoutingTimeoutError && !timeoutFallbackUsed) {
          // fine 和 targeted 都使用细网格。超时后最多补一次常规网格尝试。
          next = (["space", "repack"] as const).find(strategy => !tried.has(strategy));
          timeoutFallbackUsed = true;
        }
        if (next) {
          tried.add(next);
          repackNets = next === "targeted" ? patch?.nets ?? [] : [];
          patch = undefined;
          retry = next;
          yaml = repairBase.yaml;
          model = repairBase.model;
          reportLog(hooks, "保留候选 " + repairBase.preview.id + "，切换布线策略 " + next);
          continue;
        }
      }
      error = best ? error + "；后续尝试中断：" + message.slice(-400) : message;
      // A timeout, unavailable CLI or malformed report is not evidence of a circuit error.
      if (!retry && err instanceof ElectricalValidationError) {
        electrical = message;
        endpoints = err.endpoints;
      }
    } finally {
      attempt.durationMs = Date.now() - startedAt;
      if (!hooks?.signal?.aborted) await reportAttempt(hooks, attempt, best && !best.preview.ok ? best.preview.id : undefined);
    }
    if (repairRegressed) {
      reportLog(hooks, "AI 修复后工程检查未改善，停止继续修复并保留最佳一版");
      break;
    }
    if (!endpoints.size || round === maxRounds) break;
    await reportPhase(hooks, "repair");
    try {
      const repaired = await repairKicadSpec(config, requirement, yaml,
        electrical.slice(0, 8000) + "\n--- PCB ---\n" + drc.slice(0, 4000),
        { signal: hooks?.signal, onAcceptance: hooks?.onAcceptance, onTokenUsage: call => reportTokenUsage(hooks, call) }, hooks?.modelName, endpoints, requirementIR);
      yaml = repaired.yaml;
      model = repaired.model;
      usage = addUsage(usage, repaired.usage);
      retry = undefined;
      repackNets = [];
      repairBase = undefined;
      patch = undefined;
      tried.clear();
    } catch (err) {
      if (isHardwareCancelled(err)) throw err;
      error = err instanceof Error ? err.message : "局部修复失败";
      reportLog(hooks, error);
      break;
    }
  }
  return buildDegradedResult(best?.preview ?? null, best?.yaml ?? yaml, best?.model ?? model, usage, attempts, error);
}
