import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { ensureChatUsageTable } from "./chatUsage";
import { ensureEdaChatUsageTable } from "./edaChatUsage";

export type ModelUsageScope = "chat" | "hardware" | "eda";

export const MODEL_USAGE_SCOPES: ModelUsageScope[] = ["chat", "hardware", "eda"];

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ScopeUsageTotals extends UsageTotals {
  scope: ModelUsageScope;
}

export interface ScopeUsageDetail extends UsageTotals {
  models: string[];
}

export interface ModelUsageByUser extends UsageTotals {
  userId: number | null;
  username: string;
  scopes: Record<ModelUsageScope, ScopeUsageDetail>;
}

export interface ModelUsageByModel extends UsageTotals {
  scope: ModelUsageScope;
  model: string;
  users: number;
}

export interface ModelUsageByUserModel extends UsageTotals {
  userId: number | null;
  username: string;
  scope: ModelUsageScope;
  model: string;
}

export interface ModelUsageDaily {
  date: string;
  calls: number;
  totalTokens: number;
  chatTokens: number;
  hardwareTokens: number;
  edaTokens: number;
}

export interface ModelUsageRecent {
  userId: number | null;
  username: string;
  scope: ModelUsageScope;
  model: string;
  kind: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  createdAt: string;
}

export interface ModelUsagePeriod {
  totals: UsageTotals;
  scopes: ScopeUsageTotals[];
}

export interface ModelUsageReport {
  days: number;
  generatedAt: string;
  today: ModelUsagePeriod;
  period: ModelUsagePeriod;
  byModel: ModelUsageByModel[];
  daily: ModelUsageDaily[];
}

export interface ModelUsageRecordQuery {
  days?: number;
  page?: number;
  pageSize?: number;
  scope?: string | null;
}

export interface ModelUsageRecordPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: ModelUsageRecent[];
}

export interface ModelUsageUserPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: ModelUsageByUser[];
}

export interface ModelUsageDetailPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: ModelUsageByUserModel[];
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isScope(value: unknown): value is ModelUsageScope {
  return value === "chat" || value === "hardware" || value === "eda";
}

function emptyTotals(): UsageTotals {
  return { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

function addTotals(target: UsageTotals, row: RowDataPacket): void {
  target.calls += num(row.calls);
  target.inputTokens += num(row.input_tokens);
  target.outputTokens += num(row.output_tokens);
  target.totalTokens += num(row.total_tokens);
}

/**
 * 三个场景的历史用量表结构不同，这里统一成同构视图后再聚合：
 * - 对话：chat_usage（本次新增，记录对话回复、需求简报、分类/意图识别）
 * - 硬件设计：hardware_generation_logs
 * - 工程问答：eda_chat_usage
 */
function usageUnion(filter: string): string {
  // 三张历史表建表时使用的排序规则不同（utf8mb4_general_ci / utf8mb4_unicode_ci），
  // UNION 前统一转换成同一排序规则，避免 "Illegal mix of collations"。
  const model = "CONVERT(model USING utf8mb4) COLLATE utf8mb4_unicode_ci";
  const kind = "CONVERT(kind USING utf8mb4) COLLATE utf8mb4_unicode_ci";
  return `
    SELECT 'chat' AS scope, user_id, ${model} AS model, ${kind} AS kind,
           input_tokens, output_tokens, total_tokens, created_at
      FROM chat_usage
     WHERE ${filter}
    UNION ALL
    SELECT 'hardware' AS scope, user_id, ${model} AS model, ${kind} AS kind,
           input_tokens, output_tokens, total_tokens, created_at
      FROM hardware_generation_logs
     WHERE ${filter}
    UNION ALL
    SELECT 'eda' AS scope, user_id, ${model} AS model,
           CONVERT('ask' USING utf8mb4) COLLATE utf8mb4_unicode_ci AS kind,
           input_tokens, output_tokens, total_tokens, created_at
      FROM eda_chat_usage
     WHERE ${filter}
  `;
}

function periodFilter(days: number): string {
  return `created_at >= DATE_SUB(CURDATE(), INTERVAL ${days - 1} DAY)`;
}

function scopeTotalsFromRows(rows: RowDataPacket[]): ScopeUsageTotals[] {
  const map = new Map<ModelUsageScope, ScopeUsageTotals>();
  for (const scope of MODEL_USAGE_SCOPES) {
    map.set(scope, { scope, ...emptyTotals() });
  }
  for (const row of rows) {
    const scope = String(row.scope);
    if (!isScope(scope)) continue;
    const entry = map.get(scope)!;
    addTotals(entry, row);
  }
  return MODEL_USAGE_SCOPES.map((scope) => map.get(scope)!);
}

function sumTotals(scopes: ScopeUsageTotals[]): UsageTotals {
  return scopes.reduce<UsageTotals>(
    (acc, item) => ({
      calls: acc.calls + item.calls,
      inputTokens: acc.inputTokens + item.inputTokens,
      outputTokens: acc.outputTokens + item.outputTokens,
      totalTokens: acc.totalTokens + item.totalTokens,
    }),
    emptyTotals(),
  );
}

function parseModels(value: unknown): string[] {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function emptyScopeDetail(): ScopeUsageDetail {
  return { ...emptyTotals(), models: [] };
}

export async function getModelUsageReport(days = 7): Promise<ModelUsageReport> {
  const safeDays = Math.min(365, Math.max(1, Math.trunc(days) || 7));
  await Promise.all([ensureChatUsageTable(), ensureEdaChatUsageTable()]);
  const pool = getPool();

  const period = periodFilter(safeDays);
  const todayFilter = "created_at >= CURDATE()";

  const [todayScopeRows] = await pool.query<RowDataPacket[]>(
    `SELECT scope, COUNT(*) AS calls,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM (${usageUnion(todayFilter)}) u
      GROUP BY scope`,
  );
  const [periodScopeRows] = await pool.query<RowDataPacket[]>(
    `SELECT scope, COUNT(*) AS calls,
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM (${usageUnion(period)}) u
      GROUP BY scope`,
  );

  const [modelRows] = await pool.query<RowDataPacket[]>(
    `SELECT u.scope,
            COALESCE(NULLIF(u.model, ''), '未记录') AS model,
            COUNT(DISTINCT u.user_id) AS users,
            COUNT(*) AS calls,
            COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
            COALESCE(SUM(u.total_tokens), 0) AS total_tokens
       FROM (${usageUnion(period)}) u
      GROUP BY u.scope, model
      ORDER BY total_tokens DESC`,
  );

  const [dailyRows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(DATE(created_at), '%Y-%m-%d') AS date,
            scope,
            COUNT(*) AS calls,
            COALESCE(SUM(total_tokens), 0) AS total_tokens
       FROM (${usageUnion(period)}) u
      GROUP BY date, scope
      ORDER BY date ASC`,
  );

  const todayScopes = scopeTotalsFromRows(todayScopeRows);
  const periodScopes = scopeTotalsFromRows(periodScopeRows);

  const dailyMap = new Map<string, ModelUsageDaily>();
  for (const row of dailyRows) {
    const date = String(row.date);
    const scope = String(row.scope);
    if (!isScope(scope)) continue;
    let entry = dailyMap.get(date);
    if (!entry) {
      entry = {
        date,
        calls: 0,
        totalTokens: 0,
        chatTokens: 0,
        hardwareTokens: 0,
        edaTokens: 0,
      };
      dailyMap.set(date, entry);
    }
    entry.calls += num(row.calls);
    entry.totalTokens += num(row.total_tokens);
    if (scope === "chat") entry.chatTokens += num(row.total_tokens);
    if (scope === "hardware") entry.hardwareTokens += num(row.total_tokens);
    if (scope === "eda") entry.edaTokens += num(row.total_tokens);
  }

  return {
    days: safeDays,
    generatedAt: new Date().toISOString(),
    today: { totals: sumTotals(todayScopes), scopes: todayScopes },
    period: { totals: sumTotals(periodScopes), scopes: periodScopes },
    byModel: modelRows.map((row) => ({
      scope: String(row.scope) as ModelUsageScope,
      model: String(row.model),
      users: num(row.users),
      calls: num(row.calls),
      inputTokens: num(row.input_tokens),
      outputTokens: num(row.output_tokens),
      totalTokens: num(row.total_tokens),
    })),
    daily: [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
}

function mapRecordRow(row: RowDataPacket): ModelUsageRecent {
  return {
    userId: row.user_id == null ? null : num(row.user_id),
    username: String(row.username || "未知用户"),
    scope: String(row.scope) as ModelUsageScope,
    model: String(row.model),
    kind: String(row.kind),
    inputTokens: row.input_tokens == null ? null : num(row.input_tokens),
    outputTokens: row.output_tokens == null ? null : num(row.output_tokens),
    totalTokens: row.total_tokens == null ? null : num(row.total_tokens),
    createdAt: String(row.created_at),
  };
}

/**
 * 用量明细记录分页查询。用量日志会随时间持续增长，因此按时间倒序做服务端分页，
 * 支持按场景过滤。
 */
export async function listModelUsageRecords(
  query: ModelUsageRecordQuery = {},
): Promise<ModelUsageRecordPage> {
  const days = Math.min(365, Math.max(1, Math.trunc(Number(query.days)) || 7));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(query.pageSize)) || 20));
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
  const scope = isScope(query.scope) ? query.scope : null;

  await Promise.all([ensureChatUsageTable(), ensureEdaChatUsageTable()]);
  const pool = getPool();
  const union = usageUnion(periodFilter(days));
  const where = scope ? "WHERE u.scope = ?" : "";
  const params: unknown[] = scope ? [scope] : [];

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM (${union}) u ${where}`,
    params,
  );
  const total = num(countRows[0]?.total);
  // 数据量变化后（比如切换时间范围）页码可能越界，回退到最后一页
  const safePage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const offset = (safePage - 1) * pageSize;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT u.user_id,
            COALESCE(CONVERT(us.username USING utf8mb4) COLLATE utf8mb4_unicode_ci,
                     CONCAT('用户#', u.user_id)) AS username,
            u.scope,
            COALESCE(NULLIF(u.model, ''), '未记录') AS model,
            COALESCE(NULLIF(u.kind, ''), 'call') AS kind,
            u.input_tokens,
            u.output_tokens,
            u.total_tokens,
            DATE_FORMAT(u.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
       FROM (${union}) u
       LEFT JOIN users us ON us.id = u.user_id
       ${where}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );

  return {
    days,
    page: safePage,
    pageSize,
    total,
    list: rows.map(mapRecordRow),
  };
}

function emptyUserUsage(userId: number | null, username: string): ModelUsageByUser {
  return {
    userId,
    username,
    ...emptyTotals(),
    scopes: {
      chat: emptyScopeDetail(),
      hardware: emptyScopeDetail(),
      eda: emptyScopeDetail(),
    },
  };
}

function applyScopeRow(user: ModelUsageByUser, row: RowDataPacket): void {
  const scope = String(row.scope);
  if (!isScope(scope)) return;
  const detail = user.scopes[scope];
  detail.calls += num(row.calls);
  detail.inputTokens += num(row.input_tokens);
  detail.outputTokens += num(row.output_tokens);
  detail.totalTokens += num(row.total_tokens);
  for (const model of parseModels(row.models)) {
    if (!detail.models.includes(model)) detail.models.push(model);
  }
}

/**
 * 用户总览分页：每个用户一行，附带三个场景各自的 Token 与所用模型。
 * 先按总 Token 分页取用户，再补充这些用户的场景明细。
 */
export async function listModelUsageUsers(
  query: ModelUsageRecordQuery = {},
): Promise<ModelUsageUserPage> {
  const days = Math.min(365, Math.max(1, Math.trunc(Number(query.days)) || 7));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(query.pageSize)) || 20));
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);

  await Promise.all([ensureChatUsageTable(), ensureEdaChatUsageTable()]);
  const pool = getPool();
  const union = usageUnion(periodFilter(days));

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(DISTINCT user_id) AS total FROM (${union}) u`,
  );
  const total = num(countRows[0]?.total);
  const safePage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const offset = (safePage - 1) * pageSize;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT u.user_id,
            COALESCE(CONVERT(us.username USING utf8mb4) COLLATE utf8mb4_unicode_ci,
                     CONCAT('用户#', u.user_id)) AS username,
            COUNT(*) AS calls,
            COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
            COALESCE(SUM(u.total_tokens), 0) AS total_tokens
       FROM (${union}) u
       LEFT JOIN users us ON us.id = u.user_id
      GROUP BY u.user_id, username
      ORDER BY total_tokens DESC, calls DESC, u.user_id ASC
      LIMIT ? OFFSET ?`,
    [pageSize, offset],
  );

  const list = rows.map((row) => {
    const user = emptyUserUsage(
      row.user_id == null ? null : num(row.user_id),
      String(row.username || "未知用户"),
    );
    user.calls = num(row.calls);
    user.inputTokens = num(row.input_tokens);
    user.outputTokens = num(row.output_tokens);
    user.totalTokens = num(row.total_tokens);
    return user;
  });

  const userIds = list
    .map((user) => user.userId)
    .filter((id): id is number => id !== null);
  if (userIds.length) {
    const placeholders = userIds.map(() => "?").join(", ");
    const [scopeRows] = await pool.query<RowDataPacket[]>(
      `SELECT u.user_id,
              u.scope,
              COUNT(*) AS calls,
              GROUP_CONCAT(DISTINCT NULLIF(u.model, '') ORDER BY u.model SEPARATOR ', ') AS models,
              COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
              COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
              COALESCE(SUM(u.total_tokens), 0) AS total_tokens
         FROM (${union}) u
        WHERE u.user_id IN (${placeholders})
        GROUP BY u.user_id, u.scope`,
      userIds,
    );
    const byId = new Map(list.map((user) => [String(user.userId), user]));
    for (const row of scopeRows) {
      const user = byId.get(String(row.user_id));
      if (user) applyScopeRow(user, row);
    }
  }

  return {
    days,
    page: safePage,
    pageSize,
    total,
    list,
  };
}

/**
 * 用户 · 场景 · 模型明细分页：按用户分组排序，服务端分页。
 */
export async function listModelUsageDetails(
  query: ModelUsageRecordQuery = {},
): Promise<ModelUsageDetailPage> {
  const days = Math.min(365, Math.max(1, Math.trunc(Number(query.days)) || 7));
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(query.pageSize)) || 20));
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);

  await Promise.all([ensureChatUsageTable(), ensureEdaChatUsageTable()]);
  const pool = getPool();
  const union = usageUnion(periodFilter(days));

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM (
       SELECT 1
         FROM (${union}) u
        GROUP BY u.user_id, u.scope, COALESCE(NULLIF(u.model, ''), '未记录')
     ) AS grouped`,
  );
  const total = num(countRows[0]?.total);
  const safePage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const offset = (safePage - 1) * pageSize;

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT u.user_id,
            COALESCE(CONVERT(us.username USING utf8mb4) COLLATE utf8mb4_unicode_ci,
                     CONCAT('用户#', u.user_id)) AS username,
            u.scope,
            COALESCE(NULLIF(u.model, ''), '未记录') AS model,
            COUNT(*) AS calls,
            COALESCE(SUM(u.input_tokens), 0) AS input_tokens,
            COALESCE(SUM(u.output_tokens), 0) AS output_tokens,
            COALESCE(SUM(u.total_tokens), 0) AS total_tokens
       FROM (${union}) u
       LEFT JOIN users us ON us.id = u.user_id
      GROUP BY u.user_id, username, u.scope, model
      ORDER BY u.user_id ASC, total_tokens DESC
      LIMIT ? OFFSET ?`,
    [pageSize, offset],
  );

  return {
    days,
    page: safePage,
    pageSize,
    total,
    list: rows
      .filter((row) => isScope(String(row.scope)))
      .map((row) => ({
        userId: row.user_id == null ? null : num(row.user_id),
        username: String(row.username || "未知用户"),
        scope: String(row.scope) as ModelUsageScope,
        model: String(row.model),
        calls: num(row.calls),
        inputTokens: num(row.input_tokens),
        outputTokens: num(row.output_tokens),
        totalTokens: num(row.total_tokens),
      })),
  };
}
