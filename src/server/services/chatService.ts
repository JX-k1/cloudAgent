import type { BaseMessage, AIMessageChunk } from "@langchain/core/messages";
import { SystemMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import type { ChatOpenAI } from "@langchain/openai";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { getLangChainTools } from "../../mcp/index.js";
import { invokeToolWithPolicy } from "../../mcp/policy.js";
import { trimHistory } from "../../agent";

export interface ChatStreamConfig {
  model: ChatOpenAI;
  signal?: AbortSignal;
  systemPrompt: string;
  maxHistoryTokens: number;
  history: BaseMessage[];
  input: string;
  /** 视觉模型的多模态内容块（图片）；为空时按纯文本发送 */
  imageParts?: Array<{ type: "image_url"; image_url: { url: string } }>;
  contextPrefix?: string;
  maxIterations?: number;
  userId?: number | null;
  conversationId?: number | null;
  /** Optional per-context tool set (e.g. project-scoped EDA tools). */
  tools?: StructuredToolInterface[];
}

export interface StreamCallbacks {
  onText: (text: string) => void | Promise<void>;
  onToolCall?: (toolNames: string[]) => void | Promise<void>;
  /** Fired for each model iteration, so callers can sum usage across tool calls. */
  onUsage?: (usage: Record<string, any>) => void | Promise<void>;
}

export async function streamChat(
  config: ChatStreamConfig,
  callbacks: StreamCallbacks
): Promise<{ fullContent: string; usage: Record<string, any> | null }> {
  const trimmed = trimHistory(config.history, config.maxHistoryTokens);
  const tools = config.tools ?? (await getLangChainTools());

  const inputText = config.contextPrefix
    ? `${config.input}\n\n---\n${config.contextPrefix}`
    : config.input;
  // 有图片时用多模态内容块：文本 + image_url（data URL 内联）。
  // 没有图片时保持原来的纯字符串形式，避免影响纯文本模型的请求格式。
  const userMessage = config.imageParts?.length
    ? new HumanMessage({
        content: [
          { type: "text", text: inputText },
          ...config.imageParts,
        ] as any,
      })
    : new HumanMessage(inputText);

  const messages: BaseMessage[] = [
    new SystemMessage(config.systemPrompt),
    ...trimmed,
    userMessage,
  ];

  let fullContent = "";
  let combinedUsage: Record<string, any> | null = null;
  let usageTotals: { input: number; output: number; total: number } | null = null;
  const maxIters = config.maxIterations ?? 10;

  for (let iteration = 0; iteration < maxIters; iteration++) {
    config.signal?.throwIfAborted();
    const modelWithTools = tools.length ? config.model.bindTools(tools) : config.model;

    const chunks: AIMessageChunk[] = [];
    let hasToolCalls = false;

    const stream = await modelWithTools.stream(messages, { signal: config.signal });
    for await (const chunk of stream) {
      config.signal?.throwIfAborted();
      const typed = chunk as AIMessageChunk;
      chunks.push(typed);

      const text = typeof typed.content === "string" ? typed.content : "";
      if (text) {
        fullContent += text;
        await callbacks.onText(text);
      }

      if ((typed as any).tool_call_chunks?.length > 0) {
        hasToolCalls = true;
      }
    }

    if (chunks.length === 0) break;

    let combined: AIMessageChunk = chunks[0];
    for (let j = 1; j < chunks.length; j++) {
      combined = combined.concat(chunks[j]) as AIMessageChunk;
    }
    messages.push(combined);

    if (combined.usage_metadata) {
      const usage = combined.usage_metadata as Record<string, any>;
      combinedUsage = usage;
      // 多轮工具调用会各自返回用量，这里累计成整轮对话的真实消耗
      usageTotals ??= { input: 0, output: 0, total: 0 };
      usageTotals.input += Number(usage.input_tokens ?? 0) || 0;
      usageTotals.output += Number(usage.output_tokens ?? 0) || 0;
      usageTotals.total += Number(usage.total_tokens ?? 0) || 0;
      await callbacks.onUsage?.(usage);
    }

    if (!hasToolCalls) break;

    const tc = (combined as any).tool_calls;
    if (tc && tc.length > 0) {
      const names = tc.map((t: any) => t.name);
      if (callbacks.onToolCall) {
        await callbacks.onToolCall(names);
      }

      for (const call of tc) {
        config.signal?.throwIfAborted();
        const tool = tools.find((t) => t.name === call.name);
        if (tool) {
          try {
            const args =
              typeof call.args === "string"
                ? JSON.parse(call.args)
                : call.args;
            const result = await invokeToolWithPolicy(tool, args, {
              signal: config.signal,
              userId: config.userId,
              conversationId: config.conversationId,
            });
            messages.push(
              new ToolMessage({
                content: result,
                tool_call_id: call.id || "",
              })
            );
          } catch (err) {
            config.signal?.throwIfAborted();
            console.error("[chatService] 工具调用失败:", err instanceof Error ? err.message : err);
            messages.push(
              new ToolMessage({
                content: `工具调用出错: ${
                  err instanceof Error ? err.message : String(err)
                }`,
                tool_call_id: call.id || "",
              })
            );
          }
        }
      }
    }
  }

  config.signal?.throwIfAborted();
  return {
    fullContent,
    usage: usageTotals
      ? {
          input_tokens: usageTotals.input,
          output_tokens: usageTotals.output,
          total_tokens: usageTotals.total,
        }
      : combinedUsage,
  };
}
