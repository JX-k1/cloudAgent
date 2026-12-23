// Detects whether a chat message asks to change the hardware design that is
// already associated with the conversation.

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { ChatOpenAI } from "@langchain/openai";
import { createChildLogger } from "../logger";
import type { TokenUsage } from "../types";

const log = createChildLogger("hardware-intent");

const SYSTEM = `你是硬件设计对话的意图分类器。当前会话已经有一块正在设计的电路板。

判断【用户最新消息】是否在要求修改/调整这块电路板的设计。只有明确涉及以下内容才算：
- 器件（增减、替换、型号、数量、参数）
- 连接/网络/引脚
- 电源、接口、外设
- 板框尺寸、层数、布局、安装孔
- BOM、封装、制造要求
- 明确要求重新生成/换方案

以下不算：询问进度或价格、问原理、聊软件/固件功能、闲聊、确认收到。

如果算修改，把用户要求改写成一句可直接执行的修改指令（补全“它/这个”等指代，保留数值与型号）；如果不算，instruction 留空。

只输出 JSON，不要解释：
{"edit": true|false, "instruction": "修改指令"}`;

export interface HardwareEditIntent {
  edit: boolean;
  instruction: string;
}

export async function detectHardwareEditIntent(input: {
  model: ChatOpenAI;
  signal?: AbortSignal;
  message: string;
  projectContext: string;
  conversation?: string;
  /** 意图识别调用的 token 用量，供用量统计使用 */
  onUsage?: (usage: TokenUsage) => void;
}): Promise<HardwareEditIntent> {
  try {
    const response = await input.model.invoke([
      new SystemMessage(SYSTEM),
      new HumanMessage(
        [
          `【当前硬件项目】\n${input.projectContext}`,
          input.conversation ? `【最近对话】\n${input.conversation}` : "",
          `【用户最新消息】\n${input.message.slice(0, 2000)}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      ),
    ], { signal: input.signal });
    input.signal?.throwIfAborted();
    const usageMeta = (response as { usage_metadata?: Record<string, unknown> })
      .usage_metadata;
    if (usageMeta) {
      input.onUsage?.({
        inputTokens: Number(usageMeta.input_tokens ?? 0) || 0,
        outputTokens: Number(usageMeta.output_tokens ?? 0) || 0,
        totalTokens: Number(usageMeta.total_tokens ?? 0) || 0,
      });
    }
    const raw = typeof response.content === "string" ? response.content.trim() : "";
    const jsonStart = raw.indexOf("{");
    const jsonEnd = raw.lastIndexOf("}");
    if (jsonStart < 0 || jsonEnd <= jsonStart) return { edit: false, instruction: "" };
    const parsed = JSON.parse(raw.slice(jsonStart, jsonEnd + 1)) as {
      edit?: unknown;
      instruction?: unknown;
    };
    const edit = parsed.edit === true;
    const instruction = typeof parsed.instruction === "string" ? parsed.instruction.trim() : "";
    return { edit: edit && !!instruction, instruction: instruction.slice(0, 2000) };
  } catch (err) {
    input.signal?.throwIfAborted();
    log.warn({ err }, "硬件修改意图识别失败，按普通对话处理");
    return { edit: false, instruction: "" };
  }
}
