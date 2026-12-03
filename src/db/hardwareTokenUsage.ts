import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export interface HardwareTokenSummary {
  calls: number;
  generateCalls: number;
  repairCalls: number;
  /** 其中结果失败的任务数（失败同样计次数与 token） */
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface HardwareTokenDaily {
  date: string;
  calls: number;
  generateCalls: number;
  repairCalls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface HardwareTokenByModel {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface HardwareTokenByUser {
  userId: number | null;
  username: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface HardwareTokenLog {
  id: number;
  userId: number;
  username: string;
  model: string;
  kind: string;
  /** success=产出可用设计，failed=失败（同样计次数与 token） */
  status: string;
  error: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface HardwareTokenUsageReport {
  days: number;
  today: HardwareTokenSummary;
  period: HardwareTokenSummary;
  daily: HardwareTokenDaily[];
  byModel: HardwareTokenByModel[];
  byUser: HardwareTokenByUser[];
  recent: HardwareTokenLog[];
}

function num(value: unknown): number {
  return Number(value || 0);
}

function summaryFromRow(row: RowDataPacket | undefined): HardwareTokenSummary {
  return {
    calls: num(row?.calls),
    generateCalls: num(row?.generate_calls),
    repairCalls: num(row?.repair_calls),
    failedCalls: num(row?.failed_calls),
    inputTokens: num(row?.input_tokens),
    outputTokens: num(row?.output_tokens),
    totalTokens: num(row?.total_tokens),
    avgDurationMs:
      row?.avg_duration_ms === null || row?.avg_duration_ms === undefined
        ? null
        : Math.round(num(row.avg_duration_ms)),
  };
}

const SUMMARY_SELECT = `
  SELECT COUNT(*) AS calls,
         COALESCE(SUM(kind = 'generate'), 0) AS generate_calls,
         COALESCE(SUM(kind = 'repair'), 0) AS repair_calls,
         COALESCE(SUM(status = 'failed'), 0) AS failed_calls,
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         AVG(duration_ms) AS avg_duration_ms
    FROM hardware_generation_logs
`;

export async function getHardwareTokenUsage(
  days = 7,
): Promise<HardwareTokenUsageReport> {
  const safeDays = Math.min(365, Math.max(1, Math.trunc(days) || 7));
  const pool = getPool();
  const [todayRows] = await pool.query<RowDataPacket[]>(
    `${SUMMARY_SELECT} WHERE created_at >= CURDATE()`,
  );
  const [periodRows] = await pool.query<RowDataPacket[]>(
    `${SUMMARY_SELECT}
      WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)`,
  );
  const [dailyRows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE(created_at) AS date,
            COUNT(*) AS calls,
            COALESCE(SUM(kind = 'generate'), 0) AS generate_calls,
            COALESCE(SUM(kind = 'repair'), 0) AS repair_calls,
            COALESCE(SUM(status = 'failed'), 0) AS failed_calls,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM hardware_generation_logs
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
       FROM hardware_generation_logs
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
       FROM hardware_generation_logs l
       LEFT JOIN users u ON u.id = l.user_id
      WHERE l.created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      GROUP BY l.user_id, u.username
      ORDER BY total_tokens DESC, calls DESC
      LIMIT 30`,
  );
  const [recentRows] = await pool.query<RowDataPacket[]>(
    `SELECT l.id, l.user_id, COALESCE(u.username, CONCAT('用户#', l.user_id)) AS username,
            COALESCE(NULLIF(l.model, ''), '未记录') AS model,
            l.kind, l.status, l.error,
            l.input_tokens, l.output_tokens, l.total_tokens,
            l.duration_ms, l.created_at
       FROM hardware_generation_logs l
       LEFT JOIN users u ON u.id = l.user_id
      WHERE l.created_at >= DATE_SUB(CURDATE(), INTERVAL ${safeDays - 1} DAY)
      ORDER BY l.id DESC
      LIMIT 50`,
  );

  return {
    days: safeDays,
    today: summaryFromRow(todayRows[0]),
    period: summaryFromRow(periodRows[0]),
    daily: dailyRows.map((row) => ({
      date: String(row.date),
      calls: num(row.calls),
      generateCalls: num(row.generate_calls),
      repairCalls: num(row.repair_calls),
      failedCalls: num(row.failed_calls),
      inputTokens: num(row.input_tokens),
      outputTokens: num(row.output_tokens),
      totalTokens: num(row.total_tokens),
    })),
    byModel: modelRows.map((row) => ({
      model: String(row.model),
      calls: num(row.calls),
      inputTokens: num(row.input_tokens),
      outputTokens: num(row.output_tokens),
      totalTokens: num(row.total_tokens),
      avgDurationMs:
        row.avg_duration_ms === null || row.avg_duration_ms === undefined
          ? null
          : Math.round(num(row.avg_duration_ms)),
    })),
    byUser: userRows.map((row) => ({
      userId: row.user_id === null ? null : num(row.user_id),
      username: String(row.username || "未知用户"),
      calls: num(row.calls),
      inputTokens: num(row.input_tokens),
      outputTokens: num(row.output_tokens),
      totalTokens: num(row.total_tokens),
    })),
    recent: recentRows.map((row) => ({
      id: num(row.id),
      userId: num(row.user_id),
      username: String(row.username || "未知用户"),
      model: String(row.model),
      kind: String(row.kind || "generate"),
      status: String(row.status || "success"),
      error: row.error == null ? null : String(row.error),
      inputTokens: row.input_tokens === null ? null : num(row.input_tokens),
      outputTokens: row.output_tokens === null ? null : num(row.output_tokens),
      totalTokens: row.total_tokens === null ? null : num(row.total_tokens),
      durationMs: row.duration_ms === null ? null : num(row.duration_ms),
      createdAt: String(row.created_at),
    })),
  };
}
