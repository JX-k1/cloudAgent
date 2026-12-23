import type { StructuredToolInterface } from "@langchain/core/tools";
import { recordToolAudit } from "../db/toolAudits";

export type ToolPermission = "read" | "write" | "dangerous";

export interface ToolInvocationContext {
  signal?: AbortSignal;
  userId?: number | null;
  conversationId?: number | null;
}

const TOOL_PERMISSIONS: Record<string, ToolPermission> = {
  web_search: "read",
  get_current_time: "read",
  search_software_knowledge: "read",
  get_software_skill: "read",
  // 文档站（芯片/软件/平台/硬件/示例）：只读检索
  list_chip_docs: "read",
  search_chip_docs: "read",
  read_chip_doc: "read",
};

export function getToolPermission(name: string): ToolPermission {
  return TOOL_PERMISSIONS[name] || "read";
}

function resultText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * 所有工具调用都经过这里：
 * - 读取类工具可直接执行
 * - 写入/危险工具当前一律拒绝，等待后续接入用户确认
 * - 成功、失败、拒绝都写审计
 */
export async function invokeToolWithPolicy(
  tool: StructuredToolInterface,
  args: Record<string, unknown>,
  context: ToolInvocationContext = {},
): Promise<string> {
  const permission = getToolPermission(tool.name);
  const started = Date.now();

  if (permission !== "read") {
    const message =
      `工具 ${tool.name} 属于 ${permission} 级操作，当前需要用户确认后才能执行；本次未执行。`;
    await recordToolAudit({
      userId: context.userId,
      conversationId: context.conversationId,
      toolName: tool.name,
      permission,
      args,
      status: "denied",
      error: message,
      durationMs: Date.now() - started,
    });
    return message;
  }

  try {
    const result = await tool.invoke(args, { signal: context.signal });
    const text = resultText(result);
    await recordToolAudit({
      userId: context.userId,
      conversationId: context.conversationId,
      toolName: tool.name,
      permission,
      args,
      result: text,
      status: "success",
      durationMs: Date.now() - started,
    });
    return text;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordToolAudit({
      userId: context.userId,
      conversationId: context.conversationId,
      toolName: tool.name,
      permission,
      args,
      status: "error",
      error: message,
      durationMs: Date.now() - started,
    });
    throw err;
  }
}
