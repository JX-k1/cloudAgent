import { getPool } from "./connection";
import { ADMIN_HISTORY_START } from "./adminHistory";

export type InteractionChannel = "sf";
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

export function serializePayload(payload: unknown): string | null {
  if (payload == null) return null;
  try {
    const json = JSON.stringify(payload);
    if (!json) return null;
    const bytes = Buffer.byteLength(json);
    return bytes <= 2048 ? json : JSON.stringify({ truncated: true, bytes });
  } catch {
    return null;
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

export interface InteractionLogQuery {
  conversationId?: number;
  userId?: number;
  channel?: string;
  keyword?: string;
  /**
   * 精确任务过滤（走 `idx_il_task`，毫秒级）。
   * 同时传本地 `task_id` 与远端 `external_id`/issue id：SF 出站请求日志用本地 task_id，
   * 收件箱通知日志用远端 issue id，两者都要命中才不会漏记录。
   */
  taskIds?: Array<string | null | undefined>;
  /**
   * 关键词是否也匹配 payload。payload 是 MEDIUMTEXT（单条最大 20KB），
   * `LIKE '%…%'` 会退化成整表扫描（2 万行约 10s+），默认关闭。
   */
  includePayload?: boolean;
}

/**
 * 构建交互日志的 WHERE 子句（纯函数，便于单测）。
 *
 * 性能约束（实测 2 万行 / 280MB 的表）：
 *   1. `payload` 是 MEDIUMTEXT，`payload LIKE '%…%'` 会让 MySQL 扫完整张表
 *      （10s+），所以只有显式 includePayload 才匹配 payload；
 *   2. 关键词只匹配 `event_type` / `path` 两列，且**不要**在同一条件里 OR 上
 *      `task_id = ?`：有了 idx_il_kw_time(event_type, path, created_at) 时这两列的 LIKE 能走
 *      覆盖索引扫描（10~30ms），一旦 OR 进主键等值条件，优化器会退回全表扫描（3~10s）。
 *      任务 ID 检索请用 taskIds（精确、走 idx_il_task）。
 */
export function buildInteractionLogFilter(
  opts: InteractionLogQuery = {}
): { where: string; params: any[] } {
  const conditions = [`created_at >= ${ADMIN_HISTORY_START}`];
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

  const taskIds = Array.from(
    new Set(
      (opts.taskIds || [])
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter((id) => id.length > 0)
    )
  );
  if (taskIds.length) {
    conditions.push(`task_id IN (${taskIds.map(() => "?").join(", ")})`);
    params.push(...taskIds);
  }

  const keyword = (opts.keyword || "").trim();
  if (keyword) {
    const clauses = ["event_type LIKE ?", "path LIKE ?"];
    const kw = `%${keyword}%`;
    params.push(kw, kw);
    if (opts.includePayload) {
      clauses.push("payload LIKE ?");
      params.push(kw);
    }
    conditions.push(`(${clauses.join(" OR ")})`);
  }

  return { where: `WHERE ${conditions.join(" AND ")}`, params };
}

/**
 * 纯关键词检索时，分页查询要先用覆盖索引取本页 id 再回表。
 *
 * 直接 `... WHERE (event_type LIKE ? OR path LIKE ?) ORDER BY id DESC LIMIT 20`
 * 会让优化器为了免掉排序而倒序扫主键（= 扫整张聚簇索引，含 20KB payload）：
 * 命中多时很快，一个都命中不了时要扫到表尾，实测 18s+，前端 30s 就超时了。
 * 改成先从 idx_il_kw_time 覆盖索引里拿 20 个 id（10~60ms）再回表取整行。
 */
export function usesKeywordPageLookup(opts: InteractionLogQuery = {}): boolean {
  if (!(opts.keyword || "").trim()) return false;
  if (opts.includePayload) return false; // payload 不在索引里，回表过滤即可，保持单查询
  if ((opts.taskIds || []).some((id) => typeof id === "string" && id.trim())) return false;
  return opts.conversationId === undefined && opts.userId === undefined && !opts.channel;
}

export async function listInteractionLogs(
  opts: InteractionLogQuery & { page?: number; pageSize?: number }
): Promise<{ list: InteractionLogRow[]; total: number }> {
  const pool = getPool();
  const page = opts.page && opts.page > 0 ? opts.page : 1;
  const pageSize = opts.pageSize && opts.pageSize > 0 ? Math.min(opts.pageSize, 200) : 20;

  const { where, params } = buildInteractionLogFilter(opts);

  const [[{ total }]] = (await pool.query(
    `SELECT COUNT(*) as total FROM interaction_logs ${where}`,
    params
  )) as any;

  const offset = (page - 1) * pageSize;
  const columns = [
    "id",
    "conversation_id",
    "user_id",
    "task_id",
    "channel",
    "direction",
    "event_type",
    "method",
    "path",
    "status_code",
    "ok",
    "payload",
    "created_at",
  ];

  let rows: unknown[];
  if (usesKeywordPageLookup(opts)) {
    const buildKeywordPageSql = (hint: string) =>
      `SELECT ${columns.map((c) => `l.${c}`).join(", ")}
         FROM interaction_logs l
         JOIN (
           SELECT id FROM interaction_logs${hint}
           ${where}
           ORDER BY id DESC
           LIMIT ? OFFSET ?
         ) page ON page.id = l.id
        ORDER BY l.id DESC`;
    try {
      const [found] = await pool.query(
        buildKeywordPageSql(" FORCE INDEX (idx_il_kw_time)"),
        [...params, pageSize, offset]
      );
      rows = found as unknown[];
    } catch (err: any) {
      // 老库还没迁出 idx_il_kw_time（迁移失败/未执行）时退回无 hint 的查询，别让接口 500
      if (err?.code !== "ER_KEY_DOES_NOT_EXIST") throw err;
      const [found] = await pool.query(buildKeywordPageSql(""), [...params, pageSize, offset]);
      rows = found as unknown[];
    }
  } else {
    const [found] = await pool.query(
      `SELECT ${columns.join(", ")}
         FROM interaction_logs
         ${where}
         ORDER BY id DESC
         LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    rows = found as unknown[];
  }

  return { list: rows as InteractionLogRow[], total: total as number };
}

/**
 * 最近的收件箱通知（`event_type = notification.*`），给管理后台「收件箱通知流」面板用。
 */
export async function listRecentInboxNotifications(limit = 8): Promise<InteractionLogRow[]> {
  const pool = getPool();
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const [rows] = await pool.query(
    `SELECT id, conversation_id, user_id, task_id, channel, direction, event_type, method, path, status_code, ok, payload, created_at
     FROM interaction_logs
     WHERE channel = 'sf' AND event_type LIKE 'notification.%'
     ORDER BY id DESC
     LIMIT ${safeLimit}`
  );
  return rows as InteractionLogRow[];
}

/**
 * 按保留策略清理：先删超过 retentionDays 天的，再只保留最新 maxRows 条。
 */
export async function pruneInteractionLogs(
  retentionDays: number,
  maxRows: number,
  pool = getPool()
): Promise<number> {
  const batchSize = 500;
  let deleted = 0;
  async function drain(condition: string, order: string, value: number | string) {
    while (true) {
      const [result] = await pool.query(
        `DELETE FROM interaction_logs WHERE ${condition} ORDER BY ${order} LIMIT ${batchSize}`,
        [value]
      );
      const count = (result as { affectedRows: number }).affectedRows;
      deleted += count;
      if (count < batchSize) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  if (retentionDays > 0) {
    await drain("created_at < DATE_SUB(NOW(), INTERVAL ? DAY)", "created_at", retentionDays);
  }
  if (maxRows > 0) {
    const [rows] = await pool.query(
      "SELECT CAST(id AS CHAR) AS id FROM interaction_logs ORDER BY id DESC LIMIT 1 OFFSET ?",
      [maxRows - 1]
    );
    const cutoff = (rows as { id: string }[])[0]?.id;
    if (cutoff) await drain("id < CAST(? AS UNSIGNED)", "id", cutoff);
  }
  return deleted;
}
