import { randomUUID } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { getPool } from "./connection";
import { checkPinPlan, type ProductPinPlan } from "../software/productjson/pinPlan";
import {
  normalizeBrief,
  type RequirementBrief,
  type RequirementBriefStatus,
  type RequirementFeasibilityLevel,
} from "../server/services/requirementBrief";

export interface RequirementBriefRecord {
  id: string;
  conversationId: number;
  productId: number | null;
  userId: number;
  messageId: number | null;
  status: RequirementBriefStatus;
  version: number;
  brief: RequirementBrief;
  taskId: string | null;
  executionStatus: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
}

export interface RequirementBriefEventRecord {
  id: number;
  briefId: string;
  conversationId: number;
  userId: number;
  eventType: string;
  version: number;
  actor: string;
  payload: unknown;
  createdAt: string;
}

export interface CreateRequirementBriefInput {
  brief: RequirementBrief;
  conversationId: number;
  userId: number;
  productId?: number | null;
  messageId?: number | null;
}

export interface AdminRequirementBriefSummary {
  id: string;
  messageId: number | null;
  conversationId: number;
  userId: number;
  username: string;
  conversationTitle: string;
  productId: number | null;
  productName: string | null;
  status: RequirementBriefStatus;
  version: number;
  feasibilityLevel: RequirementFeasibilityLevel;
  taskId: string | null;
  executionStatus: string | null;
  summary: string;
  taskName: string;
  questionCount: number;
  planCount: number;
  updatedAt: string;
  createdAt: string;
  confirmedAt: string | null;
}

export interface AdminRequirementBriefDetail
  extends AdminRequirementBriefSummary {
  brief: RequirementBrief;
  events: RequirementBriefEventRecord[];
}

export interface AdminRequirementBriefStats {
  clarifying: number;
  awaiting_confirmation: number;
  confirmed: number;
  cancelled: number;
  total: number;
}

const BRIEF_COLUMNS = `b.id, b.conversation_id, b.product_id, b.user_id, b.message_id,
  b.status, b.version, b.summary, b.hardware_requirement, b.software_requirement, b.voice_mode, b.pwm_brightness_memory,
  b.pin_plan_json, b.goals_json, b.constraints_json,
  b.assumptions_json, b.questions_json, b.plan_json, b.deliverables_json,
  b.acceptance_json, b.recommendations_json, b.gaps_json, b.task_name,
  b.task_description, b.user_message, b.confirmed_at, b.task_id,
  b.execution_status, b.created_at, b.updated_at`;

function parseJsonArray(value: unknown): string[] {
  const parsed = parseJson(value);
  return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
}

function parseJson(value: unknown): unknown {
  // mysql2 默认将 JSON 列解析为对象，旧表的 LONGTEXT 列仍为字符串。
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toIso(value: unknown): string {
  const text = String(value || "");
  if (!text) return "";
  return text.includes("T") ? text : text.replace(" ", "T") + "Z";
}

function rowToRecord(row: RowDataPacket): RequirementBriefRecord {
  const brief = normalizeBrief({
    id: row.id,
    status: row.status,
    hardwareConfirmedFirst: row.execution_status === "hardware_confirmed",
    summary: row.summary,
    hardwareRequirement: row.hardware_requirement,
    softwareRequirement: row.software_requirement,
    voiceMode: row.voice_mode,
    pwmBrightnessMemory: row.pwm_brightness_memory,
    pinPlan: parseJson(row.pin_plan_json) ?? undefined,
    goals: parseJsonArray(row.goals_json),
    constraints: parseJsonArray(row.constraints_json),
    assumptions: parseJsonArray(row.assumptions_json),
    questions: parseJson(row.questions_json),
    plan: parseJsonArray(row.plan_json),
    deliverables: parseJsonArray(row.deliverables_json),
    acceptance: parseJsonArray(row.acceptance_json),
    recommendations: parseJson(row.recommendations_json) ?? [],
    gaps: parseJson(row.gaps_json) ?? [],
    taskName: row.task_name,
    taskDescription: row.task_description,
    userMessage: row.user_message,
    updatedAt: toIso(row.updated_at),
  });
  return {
    id: String(row.id),
    conversationId: Number(row.conversation_id),
    productId: row.product_id == null ? null : Number(row.product_id),
    userId: Number(row.user_id),
    messageId: row.message_id == null ? null : Number(row.message_id),
    status: String(row.status) as RequirementBriefStatus,
    version: Number(row.version || 1),
    brief,
    taskId: row.task_id ? String(row.task_id) : null,
    executionStatus: row.execution_status ? String(row.execution_status) : null,
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
    confirmedAt: row.confirmed_at ? String(row.confirmed_at) : null,
  };
}

async function insertEvent(
  briefId: string,
  conversationId: number,
  userId: number,
  eventType: string,
  version: number,
  actor: string,
  payload: unknown,
): Promise<void> {
  await getPool().execute(
    `INSERT INTO requirement_brief_events
      (brief_id, conversation_id, user_id, event_type, version, actor, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [briefId, conversationId, userId, eventType, version, actor, JSON.stringify(payload ?? null)],
  );
}

export async function createRequirementBrief(
  input: CreateRequirementBriefInput,
): Promise<RequirementBriefRecord> {
  const brief = { ...input.brief, id: input.brief.id || randomUUID() };
  await getPool().execute(
    `INSERT INTO requirement_briefs
      (id, conversation_id, product_id, user_id, message_id, status, version,
       summary, hardware_requirement, software_requirement, voice_mode, pwm_brightness_memory, pin_plan_json,
       goals_json, constraints_json, assumptions_json, questions_json,
       plan_json, deliverables_json, acceptance_json, recommendations_json, gaps_json,
       task_name, task_description, user_message, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      brief.id,
      input.conversationId,
      input.productId ?? null,
      input.userId,
      input.messageId ?? null,
      brief.status,
      brief.summary,
      brief.hardwareRequirement ?? "",
      brief.softwareRequirement ?? "",
      brief.voiceMode ?? null,
      brief.pwmBrightnessMemory ?? null,
      brief.pinPlan == null ? null : JSON.stringify(brief.pinPlan),
      JSON.stringify(brief.goals),
      JSON.stringify(brief.constraints),
      JSON.stringify(brief.assumptions),
      JSON.stringify(brief.questions),
      JSON.stringify(brief.plan),
      JSON.stringify(brief.deliverables),
      JSON.stringify(brief.acceptance),
      JSON.stringify(brief.recommendations || []),
      JSON.stringify(brief.gaps || []),
      brief.taskName,
      brief.taskDescription,
      brief.userMessage,
      brief.status === "confirmed" ? new Date() : null,
    ],
  );
  await insertEvent(
    brief.id,
    input.conversationId,
    input.userId,
    "created",
    1,
    "system",
    brief,
  );
  return (await getRequirementBrief(brief.id, input.userId))!;
}

export async function updateRequirementBrief(
  id: string,
  userId: number,
  next: RequirementBrief,
): Promise<RequirementBriefRecord | null> {
  const current = await getRequirementBrief(id, userId);
  if (!current) return null;
  const version = current.version + 1;
  const brief = {
    ...next,
    id,
    status: next.status === "confirmed" ? "confirmed" : next.status,
    updatedAt: new Date().toISOString(),
  } as RequirementBrief;

  await getPool().execute(
    `UPDATE requirement_briefs SET
       status = ?, version = ?, summary = ?, hardware_requirement = ?,
       software_requirement = ?, voice_mode = ?, pwm_brightness_memory = ?, pin_plan_json = ?,
       goals_json = ?, constraints_json = ?,
       assumptions_json = ?, questions_json = ?, plan_json = ?, deliverables_json = ?,
       acceptance_json = ?, recommendations_json = ?, gaps_json = ?, task_name = ?,
       task_description = ?, user_message = ?, confirmed_at = ?
     WHERE id = ?`,
    [
      brief.status,
      version,
      brief.summary,
      brief.hardwareRequirement ?? "",
      brief.softwareRequirement ?? "",
      brief.voiceMode ?? null,
      brief.pwmBrightnessMemory ?? null,
      brief.pinPlan == null ? null : JSON.stringify(brief.pinPlan),
      JSON.stringify(brief.goals),
      JSON.stringify(brief.constraints),
      JSON.stringify(brief.assumptions),
      JSON.stringify(brief.questions),
      JSON.stringify(brief.plan),
      JSON.stringify(brief.deliverables),
      JSON.stringify(brief.acceptance),
      JSON.stringify(brief.recommendations || []),
      JSON.stringify(brief.gaps || []),
      brief.taskName,
      brief.taskDescription,
      brief.userMessage,
      brief.status === "confirmed" ? new Date() : null,
      id,
    ],
  );
  await insertEvent(id, current.conversationId, userId, "updated", version, "system", brief);
  return getRequirementBrief(id, userId);
}

export async function getRequirementBrief(
  id: string,
  userId?: number,
): Promise<RequirementBriefRecord | null> {
  const [rows] = (await getPool().query(
    `SELECT ${BRIEF_COLUMNS}
       FROM requirement_briefs b
      WHERE b.id = ?${userId ? " AND b.user_id = ?" : ""}
      LIMIT 1`,
    userId ? [id, userId] : [id],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  return row ? rowToRecord(row) : null;
}

/** 失败重试只看最新简报。硬件接续按最后确认的版本定位，不能把后来未确认的改动当作已生成的固件。 */
export async function getConversationBriefState(conversationId: number, userId: number) {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT b.id, b.product_id, b.task_id, b.execution_status, h.id AS project_id,
            b.id = (SELECT r.id FROM requirement_briefs r
                     WHERE r.conversation_id = b.conversation_id AND r.user_id = b.user_id
                     ORDER BY r.created_at DESC, r.message_id DESC, r.id DESC LIMIT 1) AS is_latest
       FROM requirement_briefs b
       LEFT JOIN hardware_projects h ON h.source_brief_id = b.id AND h.user_id = b.user_id
      WHERE b.conversation_id = ? AND b.user_id = ? AND b.status = 'confirmed'
      ORDER BY b.confirmed_at DESC, b.created_at DESC, b.message_id DESC, b.id DESC, h.id DESC LIMIT 1`,
    [conversationId, userId],
  );
  const row = rows[0];
  if (!row) return { confirmed: null, recovery: null };
  const confirmed = {
    id: String(row.id),
    productId: row.product_id as number | null,
    taskId: row.task_id as string | null,
    executionStatus: row.execution_status as string | null,
    projectId: row.project_id as number | null,
  };
  const recovery = row.is_latest && ["failed", "timeout"].includes(row.execution_status)
    ? { id: confirmed.id, status: String(row.execution_status), projectId: confirmed.projectId }
    : null;
  return { recovery, confirmed };
}

export async function getActiveRequirementBrief(
  conversationId: number,
  userId: number,
): Promise<RequirementBriefRecord | null> {  const [rows] = (await getPool().execute(
    `SELECT ${BRIEF_COLUMNS}
       FROM requirement_briefs b
      WHERE b.conversation_id = ? AND b.user_id = ?
        AND b.status IN ('clarifying', 'awaiting_confirmation')
      ORDER BY b.updated_at DESC, b.created_at DESC
      LIMIT 1`,
    [conversationId, userId],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  return row ? rowToRecord(row) : null;
}

/** 任务 → 简报（异步终态时要回写 executionStatus，产品页据此判断“执行中/已完成”） */
export async function getRequirementBriefByTaskId(
  taskId: string,
): Promise<RequirementBriefRecord | null> {
  if (!taskId) return null;
  const [rows] = (await getPool().execute(
    `SELECT ${BRIEF_COLUMNS}
       FROM requirement_briefs b
      WHERE b.task_id = ?
      ORDER BY b.updated_at DESC, b.created_at DESC
      LIMIT 1`,
    [taskId],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  return row ? rowToRecord(row) : null;
}

/** 产品版本以最近一次确认的简报为准。草稿、已取消的简报和其他用户的记录不能覆盖接线。 */
export async function getConfirmedProductPinPlan(productId: number, userId: number) {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT pin_plan_json FROM requirement_briefs
      WHERE product_id = ? AND user_id = ? AND status = 'confirmed' AND pin_plan_json IS NOT NULL
      ORDER BY confirmed_at DESC, created_at DESC, id DESC LIMIT 1`, [productId, userId],
  );
  if (!rows[0]) return undefined;
  return checkPinPlan(parseJson(rows[0].pin_plan_json) as ProductPinPlan);
}

export async function getLatestRequirementBriefByProduct(
  productId: number,
  userId: number,
): Promise<RequirementBriefRecord | null> {
  const [rows] = (await getPool().execute(
    `SELECT ${BRIEF_COLUMNS}
       FROM requirement_briefs b
      WHERE b.product_id = ? AND b.user_id = ?
      ORDER BY b.updated_at DESC, b.created_at DESC
      LIMIT 1`,
    [productId, userId],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  return row ? rowToRecord(row) : null;
}

export type ProductBriefRole = "primary" | "change" | "pending" | "history";

/** 产品页使用的需求简报摘要：只保留可展示与可跳转的字段 */
export interface ProductBriefItem {
  id: string;
  conversationId: number;
  conversationTitle: string;
  status: RequirementBriefStatus;
  version: number;
  summary: string;
  goals: string[];
  constraints: string[];
  acceptance: string[];
  deliverables: string[];
  questionCount: number;
  planCount: number;
  taskName: string;
  taskId: string | null;
  executionStatus: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  isPrimary: boolean;
  role: ProductBriefRole;
}

export interface ProductBriefGroups {
  primary: ProductBriefItem | null;
  pending: ProductBriefItem[];
  changes: ProductBriefItem[];
  history: ProductBriefItem[];
  counts: {
    total: number;
    confirmed: number;
    pending: number;
    changes: number;
    cancelled: number;
  };
}

function countJsonArray(value: unknown): number {
  const parsed = parseJson(value);
  return Array.isArray(parsed) ? parsed.length : 0;
}

function byConfirmedAtAsc(a: ProductBriefItem, b: ProductBriefItem): number {
  const left = a.confirmedAt || a.createdAt;
  const right = b.confirmedAt || b.createdAt;
  return left.localeCompare(right) || a.id.localeCompare(b.id);
}

function byUpdatedAtDesc(a: ProductBriefItem, b: ProductBriefItem): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);
}

/**
 * 一个产品可以有多个对话，每个对话又会产出多份需求简报。
 * 产品页不展示「最新一条」，而是按「主需求 / 变更 / 待确认 / 历史」分组。
 * 主需求优先取 products.primary_brief_id，未设置时回退到最早确认的一份。
 */
export async function listProductBriefGroups(
  productId: number,
  userId: number,
  primaryBriefId?: string | null,
): Promise<ProductBriefGroups> {
  const [rows] = (await getPool().execute(
    `SELECT b.id, b.conversation_id, b.status, b.version, b.summary,
            b.goals_json, b.constraints_json, b.acceptance_json,
            b.deliverables_json, b.questions_json, b.plan_json,
            b.task_name, b.task_id, b.execution_status,
            b.created_at, b.updated_at, b.confirmed_at,
            c.title AS conversation_title
       FROM requirement_briefs b
       LEFT JOIN conversations c ON c.id = b.conversation_id
      WHERE b.product_id = ? AND b.user_id = ?
      ORDER BY b.created_at ASC, b.id ASC`,
    [productId, userId],
  )) as any;

  const items: ProductBriefItem[] = (rows as RowDataPacket[]).map((row) => ({
    id: String(row.id),
    conversationId: Number(row.conversation_id),
    conversationTitle: String(row.conversation_title || "未命名对话"),
    status: String(row.status) as RequirementBriefStatus,
    version: Number(row.version || 1),
    summary: String(row.summary || ""),
    goals: parseJsonArray(row.goals_json),
    constraints: parseJsonArray(row.constraints_json),
    acceptance: parseJsonArray(row.acceptance_json),
    deliverables: parseJsonArray(row.deliverables_json),
    questionCount: countJsonArray(row.questions_json),
    planCount: countJsonArray(row.plan_json),
    taskName: String(row.task_name || ""),
    taskId: row.task_id ? String(row.task_id) : null,
    executionStatus: row.execution_status ? String(row.execution_status) : null,
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
    confirmedAt: row.confirmed_at ? String(row.confirmed_at) : null,
    isPrimary: false,
    role: "history",
  }));

  const confirmed = items.filter((item) => item.status === "confirmed").sort(byConfirmedAtAsc);
  const pending = items
    .filter((item) => item.status === "clarifying" || item.status === "awaiting_confirmation")
    .sort(byUpdatedAtDesc);
  const cancelled = items.filter((item) => item.status === "cancelled").sort(byUpdatedAtDesc);

  const primary =
    (primaryBriefId ? confirmed.find((item) => item.id === primaryBriefId) : undefined) ||
    confirmed[0] ||
    null;
  if (primary) {
    primary.isPrimary = true;
    primary.role = "primary";
  }

  const changes: ProductBriefItem[] = confirmed
    .filter((item) => item.id !== primary?.id)
    .map((item) => ({ ...item, role: "change" }));
  const pendingItems: ProductBriefItem[] = pending.map((item) => ({
    ...item,
    role: "pending",
  }));
  const history: ProductBriefItem[] = cancelled.map((item) => ({
    ...item,
    role: "history",
  }));

  return {
    primary,
    pending: pendingItems,
    changes,
    history,
    counts: {
      total: items.length,
      confirmed: confirmed.length,
      pending: pending.length,
      changes: changes.length,
      cancelled: cancelled.length,
    },
  };
}

export async function setRequirementBriefMessage(
  id: string,
  messageId: number,
): Promise<void> {
  await getPool().execute(
    "UPDATE requirement_briefs SET message_id = ? WHERE id = ?",
    [messageId, id],
  );
}

export async function setRequirementBriefExecution(
  id: string,
  taskId: string,
  status: "running" | "completed" | "failed" | "timeout",
): Promise<void> {
  const current = await getRequirementBrief(id);
  if (!current) return;
  await getPool().execute(
    "UPDATE requirement_briefs SET task_id = ?, execution_status = ? WHERE id = ?",
    [taskId, status, id],
  );
  await insertEvent(
    id,
    current.conversationId,
    current.userId,
    `execution_${status}`,
    current.version,
    "system",
    { taskId, status },
  );
}

/**
 * 任务还没真正创建就失败时，保持简报为“已确认”，只标记执行失败。
 * 这样用户不能再点“确认并开始”或“取消需求”，只能走硬件兜底/重试软件。
 */
export async function markRequirementBriefExecutionFailed(
  id: string,
  error: string,
): Promise<RequirementBriefRecord | null> {
  const current = await getRequirementBrief(id);
  if (!current) return null;
  await getPool().execute(
    "UPDATE requirement_briefs SET execution_status = 'failed' WHERE id = ?",
    [id],
  );
  await insertEvent(
    id,
    current.conversationId,
    current.userId,
    "execution_failed",
    current.version,
    "system",
    { error },
  );
  return getRequirementBrief(id);
}

export async function setRequirementBriefStatus(
  id: string,
  status: RequirementBriefStatus,
  actor: "user" | "system" = "system",
  eventType = "status_changed",
  expectedVersion?: number,
): Promise<RequirementBriefRecord | null> {
  const current = await getRequirementBrief(id);
  if (!current) return null;
  const version = current.version + 1;
  // 先确认硬件时保留一次软件启动机会；版本检查防止重复提交。
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE requirement_briefs SET status = ?, version = ?, confirmed_at = ?,
       execution_status = CASE WHEN ? = 'hardware' THEN 'hardware_confirmed'
         WHEN execution_status = 'hardware_confirmed' THEN NULL ELSE execution_status END
     WHERE id = ? AND version = ?`,
    [status, version, status === "confirmed" ? new Date() : null, eventType, id, expectedVersion ?? current.version],
  );
  if (!result.affectedRows) return null;
  await insertEvent(
    id,
    current.conversationId,
    current.userId,
    eventType,
    version,
    actor,
    { status },
  );
  return getRequirementBrief(id);
}

export async function cancelRequirementBrief(
  id: string,
  userId: number,
): Promise<RequirementBriefRecord | null> {
  const current = await getRequirementBrief(id, userId);
  if (!current || current.status === "cancelled" || current.status === "confirmed") {
    return current;
  }
  return setRequirementBriefStatus(id, "cancelled", "user", "cancelled");
}

/** 仅补偿仍显示运行中的简报，保留已结束的记录。 */
export async function syncTerminalBriefExecutions(): Promise<number> {
  const [result] = await getPool().execute(
    `UPDATE requirement_briefs b
       JOIN tasks t ON t.task_id = b.task_id
        SET b.execution_status = t.status
      WHERE t.status IN ('timeout', 'completed', 'failed') AND b.execution_status = 'running'`,
  );
  return (result as { affectedRows?: number }).affectedRows ?? 0;
}

export async function listRequirementBriefEvents(
  briefId: string,
): Promise<RequirementBriefEventRecord[]> {
  const [rows] = (await getPool().execute(
    `SELECT id, brief_id, conversation_id, user_id, event_type, version, actor,
            payload_json, created_at
       FROM requirement_brief_events
      WHERE brief_id = ?
      ORDER BY version ASC, id ASC`,
    [briefId],
  )) as any;
  return (rows as RowDataPacket[]).map((row) => ({
    id: Number(row.id),
    briefId: String(row.brief_id),
    conversationId: Number(row.conversation_id),
    userId: Number(row.user_id),
    eventType: String(row.event_type),
    version: Number(row.version),
    actor: String(row.actor),
    payload: parseJson(row.payload_json),
    createdAt: String(row.created_at || ""),
  }));
}

/**
 * 把旧版聊天消息里的 requirement_brief 回填到正式表。
 * 幂等：已存在的 id 不重复插入，仅补 message_id。
 */
export async function backfillRequirementBriefsFromMessages(): Promise<number> {
  const [rows] = (await getPool().query(
    `SELECT m.id, m.conversation_id, m.content, m.created_at,
            c.user_id, c.product_id
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'system'
        AND m.content LIKE '%"requirement_brief"%'
      ORDER BY m.id ASC`,
  )) as any;

  let inserted = 0;
  for (const row of rows as RowDataPacket[]) {
    try {
      const data = JSON.parse(String(row.content || ""));
      if (data?.type !== "requirement_brief" || !data?.brief?.id) continue;
      const brief = normalizeBrief(data.brief);
      if (!brief.id) continue;
      const [existing] = (await getPool().execute(
        "SELECT id, message_id FROM requirement_briefs WHERE id = ?",
        [brief.id],
      )) as any;
      const found = (existing as RowDataPacket[])[0];
      if (found) {
        if (!found.message_id) {
          await setRequirementBriefMessage(brief.id, Number(row.id));
        }
        continue;
      }
      await getPool().execute(
        `INSERT INTO requirement_briefs
          (id, conversation_id, product_id, user_id, message_id, status, version,
           summary, hardware_requirement, software_requirement, voice_mode, pwm_brightness_memory, pin_plan_json,
           goals_json, constraints_json, assumptions_json, questions_json,
           plan_json, deliverables_json, acceptance_json, recommendations_json, gaps_json, task_name, task_description,
           user_message, confirmed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          brief.id,
          Number(row.conversation_id),
          row.product_id ?? null,
          Number(row.user_id),
          Number(row.id),
          brief.status,
          brief.summary,
          brief.hardwareRequirement ?? "",
          brief.softwareRequirement ?? "",
          brief.voiceMode ?? null,
          brief.pwmBrightnessMemory ?? null,
          brief.pinPlan == null ? null : JSON.stringify(brief.pinPlan),
          JSON.stringify(brief.goals),
          JSON.stringify(brief.constraints),
          JSON.stringify(brief.assumptions),
          JSON.stringify(brief.questions),
          JSON.stringify(brief.plan),
          JSON.stringify(brief.deliverables),
          JSON.stringify(brief.acceptance),
          JSON.stringify(brief.recommendations || []),
          JSON.stringify(brief.gaps || []),
          brief.taskName,
          brief.taskDescription,
          brief.userMessage,
          brief.status === "confirmed" ? new Date() : null,
          row.created_at || new Date(),
          row.created_at || new Date(),
        ],
      );
      await insertEvent(
        brief.id,
        Number(row.conversation_id),
        Number(row.user_id),
        "backfilled",
        1,
        "system",
        brief,
      );
      inserted += 1;
    } catch {
      // 单条历史消息格式异常时跳过，不阻塞启动
    }
  }
  return inserted;
}

function adminBaseWhere(): string {
  return "1 = 1";
}

export async function listAdminRequirementBriefs(
  page = 1,
  pageSize = 20,
  status = "",
  keyword = "",
): Promise<{
  list: AdminRequirementBriefSummary[];
  total: number;
  page: number;
  pageSize: number;
  stats: AdminRequirementBriefStats;
}> {
  const pool = getPool();
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 20));
  const offset = (safePage - 1) * safePageSize;
  const clauses = [adminBaseWhere()];
  const params: unknown[] = [];

  if (status) {
    clauses.push("b.status = ?");
    params.push(status);
  }
  if (keyword.trim()) {
    const like = `%${keyword.trim()}%`;
    clauses.push("(b.summary LIKE ? OR b.task_name LIKE ? OR c.title LIKE ? OR u.username LIKE ?)");
    params.push(like, like, like, like);
  }
  const where = clauses.join(" AND ");

  const [[countRow]] = (await pool.query(
    `SELECT COUNT(*) AS total
       FROM requirement_briefs b
       JOIN conversations c ON c.id = b.conversation_id
       JOIN users u ON u.id = b.user_id
      WHERE ${where}`,
    params,
  )) as any;
  const total = Number(countRow?.total || 0);

  const [rows] = (await pool.query(
    `SELECT ${BRIEF_COLUMNS}, c.title AS conversation_title, u.username,
            p.name AS product_name
       FROM requirement_briefs b
       JOIN conversations c ON c.id = b.conversation_id
       JOIN users u ON u.id = b.user_id
       LEFT JOIN products p ON p.id = b.product_id
      WHERE ${where}
      ORDER BY b.updated_at DESC, b.id DESC
      LIMIT ? OFFSET ?`,
    [...params, safePageSize, offset],
  )) as any;

  const list = (rows as RowDataPacket[]).map((row) => {
    const record = rowToRecord(row);
    return {
      id: record.id,
      messageId: record.messageId,
      conversationId: record.conversationId,
      userId: record.userId,
      username: String(row.username || ""),
      conversationTitle: String(row.conversation_title || ""),
      productId: record.productId,
      productName: row.product_name ? String(row.product_name) : null,
      status: record.status,
      version: record.version,
      feasibilityLevel: record.brief.feasibility?.level || "ok",
      taskId: record.taskId,
      executionStatus: record.executionStatus,
      summary: record.brief.summary,
      taskName: record.brief.taskName,
      questionCount: record.brief.questions.length,
      planCount: record.brief.plan.length,
      updatedAt: record.updatedAt,
      createdAt: record.createdAt,
      confirmedAt: record.confirmedAt,
    };
  });

  const [statRows] = (await pool.query(
    `SELECT b.status, COUNT(*) AS count
       FROM requirement_briefs b
      GROUP BY b.status`,
  )) as any;
  const stats: AdminRequirementBriefStats = {
    clarifying: 0,
    awaiting_confirmation: 0,
    confirmed: 0,
    cancelled: 0,
    total: 0,
  };
  for (const row of statRows as RowDataPacket[]) {
    const key = String(row.status || "");
    const count = Number(row.count || 0);
    if (key in stats) {
      stats[key as keyof AdminRequirementBriefStats] = count;
    }
    stats.total += count;
  }

  return { list, total, page: safePage, pageSize: safePageSize, stats };
}

export async function getAdminRequirementBrief(
  id: string,
): Promise<AdminRequirementBriefDetail | null> {
  const [rows] = (await getPool().query(
    `SELECT ${BRIEF_COLUMNS}, c.title AS conversation_title, u.username,
            p.name AS product_name
       FROM requirement_briefs b
       JOIN conversations c ON c.id = b.conversation_id
       JOIN users u ON u.id = b.user_id
       LEFT JOIN products p ON p.id = b.product_id
      WHERE b.id = ?
      LIMIT 1`,
    [id],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  if (!row) return null;
  const record = rowToRecord(row);
  return {
    id: record.id,
    messageId: record.messageId,
    conversationId: record.conversationId,
    userId: record.userId,
    username: String(row.username || ""),
    conversationTitle: String(row.conversation_title || ""),
    productId: record.productId,
    productName: row.product_name ? String(row.product_name) : null,
    status: record.status,
    version: record.version,
    feasibilityLevel: record.brief.feasibility?.level || "ok",
    taskId: record.taskId,
    executionStatus: record.executionStatus,
    summary: record.brief.summary,
    taskName: record.brief.taskName,
    questionCount: record.brief.questions.length,
    planCount: record.brief.plan.length,
    updatedAt: record.updatedAt,
    createdAt: record.createdAt,
    confirmedAt: record.confirmedAt,
    brief: record.brief,
    events: await listRequirementBriefEvents(record.id),
  };
}
