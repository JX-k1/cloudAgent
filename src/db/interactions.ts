import { getPool } from "./connection";

export type InteractionChannel = "omnihil" | "ws";
export type InteractionDirection = "out" | "in";

export interface InteractionLogEntry {
  conversationId?: number | null;
  userId?: number | null;
  taskId?: string | null;
  channel: InteractionChannel;
  direction: InteractionDirection;
  eventType: string;
  method?: string | null;
  path?: string | null;
  statusCode?: number | null;
  ok?: boolean | null;
  payload?: unknown;
}

export interface InteractionLogRow {
  id: number;
  conversation_id: number | null;
  user_id: number | null;
  task_id: string | null;
  channel: InteractionChannel;
  direction: InteractionDirection;
  event_type: string;
  method: string | null;
  path: string | null;
  status_code: number | null;
  ok: number | null;
  payload: string | null;
  created_at: string;
}

const PAYLOAD_MAX = 20000;

function serializePayload(payload: unknown): string | null {
  if (payload === undefined || payload === null) return null;
  try {
    const s = typeof payload === "string" ? payload : JSON.stringify(payload);
    if (s === undefined) return null;
    return s.length > PAYLOAD_MAX ? `${s.slice(0, PAYLOAD_MAX)}…(truncated, total ${s.length})` : s;
  } catch {
    return String(payload);
  }
}

/**
 * 写入一条交互日志。旁路观测用途，任何失败都静默忽略，绝不影响主流程。
 */
export async function insertInteractionLog(entry: InteractionLogEntry): Promise<void> {
  try {
    const pool = getPool();
    await pool.execute(
      `INSERT INTO interaction_logs
         (conversation_id, user_id, task_id, channel, direction, event_type, method, path, status_code, ok, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.conversationId ?? null,
        entry.userId ?? null,
        entry.taskId ?? null,
        entry.channel,
        entry.direction,
        entry.eventType.slice(0, 100),
        entry.method ?? null,
        entry.path ?? null,
        entry.statusCode ?? null,
        entry.ok === undefined || entry.ok === null ? null : entry.ok ? 1 : 0,
        serializePayload(entry.payload),
      ]
    );
  } catch {
    // 交互日志为旁路观测，失败不影响主流程
  }
}

export async function listInteractionLogs(opts: {
  page?: number;
  pageSize?: number;
  conversationId?: number;
  userId?: number;
  channel?: string;
  keyword?: string;
}): Promise<{ list: InteractionLogRow[]; total: number }> {
  const pool = getPool();
  const page = opts.page && opts.page > 0 ? opts.page : 1;
  const pageSize = opts.pageSize && opts.pageSize > 0 ? Math.min(opts.pageSize, 200) : 20;

  const conditions: string[] = [];
  const params: any[] = [];
  if (opts.conversationId !== undefined) {
    conditions.push("conversation_id = ?");
    params.push(opts.conversationId);
  }
  if (opts.userId !== undefined) {
    conditions.push("user_id = ?");
    params.push(opts.userId);
  }
  if (opts.channel) {
    conditions.push("channel = ?");
    params.push(opts.channel);
  }
  if (opts.keyword) {
    conditions.push("(event_type LIKE ? OR path LIKE ? OR payload LIKE ? OR task_id = ?)");
    const kw = `%${opts.keyword}%`;
    params.push(kw, kw, kw, opts.keyword);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [[{ total }]] = (await pool.query(
    `SELECT COUNT(*) as total FROM interaction_logs ${where}`,
    params
  )) as any;

  const offset = (page - 1) * pageSize;
  const [rows] = await pool.query(
    `SELECT id, conversation_id, user_id, task_id, channel, direction, event_type, method, path, status_code, ok, payload, created_at
     FROM interaction_logs
     ${where}
     ORDER BY id DESC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );

  return { list: rows as InteractionLogRow[], total: total as number };
}

/**
 * 按保留策略清理：先删超过 retentionDays 天的，再只保留最新 maxRows 条。
 */
export async function pruneInteractionLogs(
  retentionDays: number,
  maxRows: number
): Promise<number> {
  const pool = getPool();
  let deleted = 0;
  if (retentionDays > 0) {
    const [r] = await pool.query(
      "DELETE FROM interaction_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)",
      [retentionDays]
    );
    deleted += (r as any).affectedRows || 0;
  }
  if (maxRows > 0) {
    const [rows] = (await pool.query(
      "SELECT id FROM interaction_logs ORDER BY id DESC LIMIT 1 OFFSET ?",
      [maxRows - 1]
    )) as any;
    if (rows.length) {
      const [r] = await pool.execute("DELETE FROM interaction_logs WHERE id < ?", [rows[0].id]);
      deleted += (r as any).affectedRows || 0;
    }
  }
  return deleted;
}
