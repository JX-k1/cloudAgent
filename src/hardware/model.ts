import { modelPool } from "./concurrency";
// 硬件链路共用的模型调用封装：模型来源统一是管理后台的模型配置
// （scope="hardware" 的默认模型），KiCad design.yaml 生成与修复都走这里。

import { ChatOpenAI } from "@langchain/openai";
import {
  AIMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { AppConfig } from "../types";
import type { HardwareTokenCall } from "./modelUsage";
import {
  getModelConfigByModelNameSync,
  getModelConfigForScopeSync,
} from "../db/modelConfigs";
import { createChildLogger } from "../logger";
import {
  assertNotCancelled,
  HardwareJobCancelledError,
} from "./cancellation";

const log = createChildLogger("hardware-model");

/** 推理模型会先消耗推理 token；预算太小时最终 content 为空，需要放大后重试 */
const MIN_HARDWARE_MAX_TOKENS = 32768;
const MAX_RETRY_MAX_TOKENS = 65536;

function extractionStage(label?: string): boolean {
  return label === "kicad_plan" || label === "kicad_requirement_review";
}

function effectiveMaxTokens(value: number | undefined, label?: string): number {
  // Short structured extraction still needs headroom for reasoning tokens.
  const minimum = label === "kicad_plan" ? 16384 :
    label === "kicad_requirement_review" ? 24576 : MIN_HARDWARE_MAX_TOKENS;
  return Math.max(value ?? minimum, minimum);
}

export class HardwareGenerationError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HardwareGenerationError";
    this.status = status;
  }
}

export interface HardwareModelOptions {
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  preferredModel?: string;
  modelCandidates?: string[];
  modelLabel?: string;
  /** 用户停止任务时中断模型调用 */
  signal?: AbortSignal;
  /**
   * 每次模型调用一结束就回调一次用量（内容为空、后续重试的调用也算）。
   * 生成失败时返回值拿不到，调用方靠它把已消耗的 token 记进用量表。
   */
  onUsage?: (call: HardwareTokenCall) => void;
}

/**
 * 任务/请求指定的模型仍启用时沿用，否则回退硬件场景默认模型。
 * 生成链路统一走这里，避免排队期间模型被删除/停用后整条任务失败。
 */
export function resolveHardwareModelName(preferred?: string | null): string | undefined {
  const name = String(preferred ?? "").trim();
  if (name && getModelConfigByModelNameSync(name)) return name;
  return getModelConfigForScopeSync("hardware")?.modelName ?? undefined;
}

export function createModel(
  config: AppConfig,
  modelName?: string,
  options: HardwareModelOptions = {},
): ChatOpenAI {
  const modelConfig = modelName
    ? getModelConfigByModelNameSync(modelName)
    : getModelConfigForScopeSync("hardware");
  if (!modelConfig) {
    throw new Error("没有可用的模型配置，请在管理后台 → 平台配置 → 模型配置中添加并启用模型");
  }
  if (!modelConfig.apiKey) {
    throw new Error("模型尚未配置 API Key，请在管理后台 → 平台配置 → 模型配置中填写");
  }
  const configuredMaxOutput = Number(modelConfig.maxOutputTokens) || 0;
  const maxTokens =
    configuredMaxOutput > 0
      ? configuredMaxOutput
      : effectiveMaxTokens(options.maxTokens, options.modelLabel);
  return new ChatOpenAI(modelConfig.modelName, {
    apiKey: modelConfig.apiKey,
    temperature: options.temperature ?? 0.2,
    timeout: options.timeoutMs ?? 600_000,
    maxRetries: 0,
    maxTokens,
    ...(modelConfig.baseURL
      ? { configuration: { baseURL: modelConfig.baseURL } }
      : {}),
  });
}

function numberOrNull(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function readTokenCall(
  response: AIMessage,
  label: string,
  model: string,
): HardwareTokenCall {
  const raw = response as unknown as {
    usage_metadata?: Record<string, unknown>;
    response_metadata?: {
      tokenUsage?: Record<string, unknown>;
      usage?: Record<string, unknown>;
    };
  };
  const usage = raw.usage_metadata ?? {};
  const tokenUsage = raw.response_metadata?.tokenUsage ?? {};
  const responseUsage = raw.response_metadata?.usage ?? {};
  const inputTokens = numberOrNull(
    usage.input_tokens ??
      tokenUsage.promptTokens ??
      tokenUsage.prompt_tokens ??
      responseUsage.prompt_tokens ??
      responseUsage.input_tokens,
  );
  const outputTokens = numberOrNull(
    usage.output_tokens ??
      tokenUsage.completionTokens ??
      tokenUsage.completion_tokens ??
      responseUsage.completion_tokens ??
      responseUsage.output_tokens,
  );
  const totalTokens =
    numberOrNull(
      usage.total_tokens ??
        tokenUsage.totalTokens ??
        tokenUsage.total_tokens ??
        responseUsage.total_tokens,
    ) ??
    (inputTokens !== null && outputTokens !== null
      ? inputTokens + outputTokens
      : null);

  return { label, model, inputTokens, outputTokens, totalTokens };
}

/** 工具循环自己直连模型，这里暴露同一套用量解析，保证记账口径一致 */
export function tokenCallFromMessage(
  response: AIMessage,
  label: string,
  model: string,
): HardwareTokenCall {
  return readTokenCall(response, label, model);
}

/** 用量回调失败不能影响生成本身 */
function reportUsage(options: HardwareModelOptions, call: HardwareTokenCall): void {
  try {
    options.onUsage?.(call);
  } catch {
    // 记账是旁路，失败静默
  }
}

/** 网络抖动（ECONNRESET / fetch failed / 超时）值得重试一次；鉴权、参数错误不重试 */
export function isTransientModelError(err: unknown): boolean {
  const value = err as { code?: unknown; name?: unknown; message?: unknown; cause?: { code?: unknown } };
  const text = [
    value?.code,
    value?.name,
    value?.message,
    value?.cause?.code,
  ]
    .map((item) => String(item ?? ""))
    .join(" ")
    .toLowerCase();
  return /econnreset|etimedout|econnrefused|eai_again|fetch failed|connection error|socket hang up|network error|timeout/.test(
    text,
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 部分 OpenAI 兼容网关会把 content 返回成 content block 数组，这里统一取文本 */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .join("");
  }
  return "";
}

export async function invokeHardwareModel(
  config: AppConfig,
  messages: BaseMessage[],
  options: HardwareModelOptions = {},
  factory: typeof createModel = createModel,
): Promise<{ content: string; model: string; usage: HardwareTokenCall }> {
  const preferred = options.preferredModel?.trim();
  const candidates = (
    options.modelCandidates?.length ? options.modelCandidates : [preferred]
  )
    .filter(
      (model): model is string =>
        typeof model === "string" && !!model && model.trim().length > 0,
    )
    .filter((model, index, list) => list.indexOf(model) === index);
  if (!candidates.length) {
    throw new Error("没有可用的硬件模型，请在管理后台配置模型");
  }
  let lastError: unknown = null;

  for (const modelName of candidates) {
    assertNotCancelled(options.signal);
    // 管理后台按模型配置的 maxOutputTokens 优先；0=按阶段自动设置
    const configuredMaxOutput =
      Number(getModelConfigByModelNameSync(modelName)?.maxOutputTokens) || 0;
    let maxTokens =
      configuredMaxOutput > 0
        ? configuredMaxOutput
        : effectiveMaxTokens(options.maxTokens, options.modelLabel);
    const maxTokenCeiling =
      configuredMaxOutput > 0 ? configuredMaxOutput :
        extractionStage(options.modelLabel) ? MIN_HARDWARE_MAX_TOKENS : MAX_RETRY_MAX_TOKENS;
    let transportRetries = 0;
    let budgetRetries = 0;
    let retriedEmptyStop = false;

    for (;;) {
      try {
        const model = factory(config, modelName, { ...options, maxTokens });
        const response = await modelPool.run(() => model.invoke(messages, { signal: options.signal }), options.signal);
        const call = readTokenCall(response, options.modelLabel || "model", modelName);
        // 先记账再看内容：内容为空 / 被截断后重试的调用同样烧了 token，
        // 生成失败时这些用量也必须能写进 hardware_generation_logs
        reportUsage(options, call);
        const content = messageText(response.content);
        if (content.trim()) {
          return { content, model: modelName, usage: call };
        }

        const meta = (response.response_metadata ?? {}) as {
          finish_reason?: unknown;
          stop_reason?: unknown;
          tokenUsage?: Record<string, unknown>;
          usage?: Record<string, unknown>;
        };
        const usage = meta.tokenUsage ?? meta.usage ?? {};
        const finishReason = String(meta.finish_reason ?? meta.stop_reason ?? "");
        const outputTokens = numberOrNull(
          usage.completion_tokens ?? usage.completionTokens,
        );
        const details = (usage.completion_tokens_details ?? {}) as {
          reasoning_tokens?: unknown;
        };
        const usageMeta = (response.usage_metadata ?? {}) as {
          output_token_details?: { reasoning?: unknown };
        };
        const reasoningTokens = numberOrNull(
          details.reasoning_tokens ?? usageMeta.output_token_details?.reasoning,
        );
        lastError = new Error(
          `${modelName} 未返回有效内容（finish_reason=${finishReason || "unknown"}，输出 ${
            outputTokens ?? "?"
          } tokens${reasoningTokens ? `，其中推理 ${reasoningTokens}` : ""}）`,
        );
        log.warn(
          {
            model: modelName,
            finishReason,
            outputTokens,
            reasoningTokens,
            maxTokens,
            contentBlocks: Array.isArray(response.content)
              ? response.content.length
              : 0,
          },
          "硬件模型返回空内容",
        );

        if (finishReason === "stop" && !retriedEmptyStop && !options.signal?.aborted) {
          retriedEmptyStop = true;
          continue;
        }
        const truncated =
          finishReason === "length" ||
          (outputTokens !== null && outputTokens >= maxTokens - 64);
        if (
          truncated &&
          budgetRetries < 2 &&
          maxTokens < maxTokenCeiling
        ) {
          maxTokens = Math.min(
            maxTokenCeiling,
            Math.max(MIN_HARDWARE_MAX_TOKENS, maxTokens * 2),
          );
          budgetRetries += 1;
          continue;
        }
        break;
      } catch (err) {
        lastError = err;
        if (options.signal?.aborted) throw new HardwareJobCancelledError();
        if (transportRetries >= 1 || !isTransientModelError(err)) break;
        transportRetries += 1;
        await sleep(1000 * transportRetries);
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error("硬件模型调用失败");
}
