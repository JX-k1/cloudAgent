import { getPool } from "./connection";

export type ChatUsageKind = "reply" | "brief" | "classify" | "intent" | "sf_review";

export interface ChatUsageInput {
  userId: number;
  conversationId?: number | null;
  model: string;
  kind?: ChatUsageKind;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  durationMs?: number | null;
}

let tableReady = false;

export async function ensureChatUsageTable(): Promise<void> {
  if (tableReady) return;
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS chat_usage (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '用量记录 ID',
      user_id BIGINT NOT NULL COMMENT '调用用户 ID',
      conversation_id BIGINT NULL COMMENT '所属对话 ID',
      model VARCHAR(100) NULL COMMENT '使用的模型名称',
      kind VARCHAR(20) NOT NULL DEFAULT 'reply' COMMENT '调用类型：reply=对话回复，brief=需求简报，classify=任务分类，intent=硬件意图识别',
      input_tokens INT NULL COMMENT '输入 Token 数',
      output_tokens INT NULL COMMENT '输出 Token 数',
      total_tokens INT NULL COMMENT '总 Token 数',
      duration_ms INT NULL COMMENT '调用耗时（毫秒）',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      KEY idx_chat_usage_user (user_id, created_at),
      KEY idx_chat_usage_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='对话 Token 用量记录表'
  `);
  tableReady = true;
}

/**
 * 写入一条对话模型用量。用量统计属于旁路观测，任何失败都静默忽略，
 * 不影响对话主流程。
 */
export async function addChatUsage(input: ChatUsageInput): Promise<void> {
  try {
    await ensureChatUsageTable();
    await getPool().execute(
      `INSERT INTO chat_usage
         (user_id, conversation_id, model, kind, input_tokens, output_tokens, total_tokens, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.userId,
        input.conversationId ?? null,
        String(input.model || "").slice(0, 100) || null,
        input.kind || "reply",
        input.inputTokens ?? null,
        input.outputTokens ?? null,
        input.totalTokens ?? null,
        input.durationMs ?? null,
      ],
    );
  } catch {
    // 用量记录失败不影响对话
  }
}
