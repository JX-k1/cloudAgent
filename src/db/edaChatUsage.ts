import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export interface EdaChatUsageInput {
  projectId: string;
  userId: number;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  durationMs?: number | null;
}

export interface EdaChatStats {
  projectCount: number;
  messageCount: number;
  totalCalls: number;
  totalTokens: number;
  todayCalls: number;
  todayTokens: number;
}

export interface EdaChatTokenSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface EdaChatTokenDaily {
  date: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface EdaChatTokenByModel {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface EdaChatTokenByUser {
  userId: number | null;
  username: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface EdaChatTokenLog {
  id: number;
  userId: number;
  username: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface EdaChatTokenReport {
  days: number;
  today: EdaChatTokenSummary;
  period: EdaChatTokenSummary;
  daily: EdaChatTokenDaily[];
  byModel: EdaChatTokenByModel[];
  byUser: EdaChatTokenByUser[];
  recent: EdaChatTokenLog[];
}

export async function ensureEdaChatUsageTable(): Promise<void> {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS eda_chat_usage (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '用量记录 ID',
      project_id CHAR(26) NOT NULL COMMENT '所属 EDA 工程 ID',
      user_id BIGINT NOT NULL COMMENT '调用用户 ID',
      model VARCHAR(100) NULL COMMENT '使用的模型名称',
      input_tokens INT NULL COMMENT '输入 Token 数',
      output_tokens INT NULL COMMENT '输出 Token 数',
      total_tokens INT NULL COMMENT '总 Token 数',
      duration_ms INT NULL COMMENT '调用耗时（毫秒）',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      KEY idx_eda_usage_user (user_id, created_at),
      KEY idx_eda_usage_project (project_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='EDA 对话 Token 用量记录表'
  `);
}

export async function addEdaChatUsage(input: EdaChatUsageInput): Promise<void> {
  await ensureEdaChatUsageTable();
  await getPool().execute(
    `INSERT INTO eda_chat_usage
       (project_id, user_id, model, input_tokens, output_tokens, total_tokens, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.projectId,
      input.userId,
      input.model.slice(0, 100),
      input.inputTokens ?? null,
      input.outputTokens ?? null,
      input.totalTokens ?? null,
      input.durationMs ?? null,
    ],
  );
}

export async function countEdaChatsToday(userId: number): Promise<number> {
  await ensureEdaChatUsageTable();
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM eda_chat_usage
      WHERE user_id = ? AND created_at >= CURDATE()`,
    [userId],
  );
  return Number((rows as Array<{ total: number }>)[0]?.total ?? 0);
}

export async function getEdaChatStats(): Promise<EdaChatStats> {
  await ensureEdaChatUsageTable();
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT
       (SELECT COUNT(DISTINCT project_id) FROM eda_chat_messages) AS project_count,
       (SELECT COUNT(*) FROM eda_chat_messages) AS message_count,
       COUNT(*) AS total_calls,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COALESCE(SUM(CASE WHEN created_at >= CURDATE() THEN 1 ELSE 0 END), 0) AS today_calls,
       COALESCE(SUM(CASE WHEN created_at >= CURDATE() THEN total_tokens ELSE 0 END), 0) AS today_tokens
     FROM eda_chat_usage`,
  );
  const row = (rows as Array<Record<string, number>>)[0] ?? {};
  return {
    projectCount: Number(row.project_count ?? 0),
    messageCount: Number(row.message_count ?? 0),
    totalCalls: Number(row.total_calls ?? 0),
    totalTokens: Number(row.total_tokens ?? 0),
    todayCalls: Number(row.today_calls ?? 0),
    todayTokens: Number(row.today_tokens ?? 0),
  };
}

function tokenNum(value: unknown): number {
  return Number(value || 0);
}

function tokenSummaryFromRow(row: RowDataPacket | undefined): EdaChatTokenSummary {
  return {
    calls: tokenNum(row?.calls),
    inputTokens: tokenNum(row?.input_tokens),
    outputTokens: tokenNum(row?.output_tokens),
    totalTokens: tokenNum(row?.total_tokens),
    avgDurationMs:
      row?.avg_duration_ms === null || row?.avg_duration_ms === undefined
        ? null
        : Math.round(tokenNum(row.avg_duration_ms)),
  };
}

const TOKEN_SUMMARY_SELECT = `
  SELECT COUNT(*) AS calls,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         AVG(duration_ms) AS avg_duration_ms
    FROM eda_chat_usage
`;

export async function getEdaChatTokenUsage(
  days = 7,
): Promise<EdaChatTokenReport> {
  await ensureEdaChatUsageTable();
  const safeDays = Math.min(365, Math.max(1, Math.trunc(days) || 7));
  const pool = getPool();
  const [todayRows] = await pool.query<RowDataPacket[]>(
    `${TOKEN_SUMMARY_SELECT} WHERE created_at >= CURDATE()`,
  );
  const [periodRows] = await pool.query<RowDataPacket[]>(
    `${TOKEN_SUMMARY_SELECT}
      WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)`,
  );
  const [dailyRows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE(created_at) AS date,
            COUNT(*) AS calls,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM eda_chat_usage
      WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      GROUP BY DATE(created_at)
      ORDER BY date ASC`,
  );
  const [modelRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(NULLIF(model, ''), '未记录') AS model,
            COUNT(*) AS calls,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens,
            AVG(duration_ms) AS avg_duration_ms
       FROM eda_chat_usage
      WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      GROUP BY COALESCE(NULLIF(model, ''), '未记录')
      ORDER BY total_tokens DESC, calls DESC`,
  );
  const [userRows] = await pool.query<RowDataPacket[]>(
    `SELECT l.user_id,
            COALESCE(u.username, CONCAT('用户#', l.user_id)) AS username,
            COUNT(*) AS calls,
            COALESCE(SUM(l.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(l.output_tokens), 0) AS output_tokens,
            COALESCE(SUM(l.total_tokens), 0) AS total_tokens
       FROM eda_chat_usage l
       LEFT JOIN users u ON u.id = l.user_id
      WHERE l.created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      GROUP BY l.user_id, u.username
      ORDER BY total_tokens DESC, calls DESC
      LIMIT 30`,
  );
  const [recentRows] = await pool.query<RowDataPacket[]>(
    `SELECT l.id, l.user_id,
            COALESCE(u.username, CONCAT('用户#', l.user_id)) AS username,
            COALESCE(NULLIF(l.model, ''), '未记录') AS model,
            l.input_tokens, l.output_tokens, l.total_tokens,
            l.duration_ms, l.created_at
       FROM eda_chat_usage l
       LEFT JOIN users u ON u.id = l.user_id
      WHERE l.created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      ORDER BY l.id DESC
      LIMIT 50`,
  );

  return {
    days: safeDays,
    today: tokenSummaryFromRow(todayRows[0]),
    period: tokenSummaryFromRow(periodRows[0]),
    daily: dailyRows.map((row) => ({
      date: String(row.date),
      calls: tokenNum(row.calls),
      inputTokens: tokenNum(row.input_tokens),
      outputTokens: tokenNum(row.output_tokens),
      totalTokens: tokenNum(row.total_tokens),
    })),
    byModel: modelRows.map((row) => ({
      model: String(row.model),
      calls: tokenNum(row.calls),
      inputTokens: tokenNum(row.input_tokens),
      outputTokens: tokenNum(row.output_tokens),
      totalTokens: tokenNum(row.total_tokens),
      avgDurationMs:
        row.avg_duration_ms === null || row.avg_duration_ms === undefined
          ? null
          : Math.round(tokenNum(row.avg_duration_ms)),
    })),
    byUser: userRows.map((row) => ({
      userId: row.user_id === null ? null : tokenNum(row.user_id),
      username: String(row.username || "未知用户"),
      calls: tokenNum(row.calls),
      inputTokens: tokenNum(row.input_tokens),
      outputTokens: tokenNum(row.output_tokens),
      totalTokens: tokenNum(row.total_tokens),
    })),
    recent: recentRows.map((row) => ({
      id: tokenNum(row.id),
      userId: tokenNum(row.user_id),
      username: String(row.username || "未知用户"),
      model: String(row.model),
      inputTokens:
        row.input_tokens === null ? null : tokenNum(row.input_tokens),
      outputTokens:
        row.output_tokens === null ? null : tokenNum(row.output_tokens),
      totalTokens:
        row.total_tokens === null ? null : tokenNum(row.total_tokens),
      durationMs: row.duration_ms === null ? null : tokenNum(row.duration_ms),
      createdAt: String(row.created_at),
    })),
  };
}
