import mysql from "mysql2/promise";
import { getPool } from "./connection";
import { ADMIN_HISTORY_START } from "./adminHistory";
import type { TaskRow } from "../types";

export async function createTask(params: {
  taskId: string;
  conversationId: number;
  userId: number;
  taskName: string;
  taskDescription?: string;
  userMessage?: string;
  /** 执行后端：默认 sf（productjson 本地链显式传 executor） */
  executor?: TaskRow["executor"];
  /** 远端任务标识（SF issueId 等） */
  externalId?: string | null;
}): Promise<TaskRow> {
  const pool = getPool();
  await pool.execute(
    `INSERT INTO tasks (task_id, conversation_id, user_id, task_name, task_description, user_message, status, executor, external_id)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      params.taskId,
      params.conversationId,
      params.userId,
      params.taskName,
      params.taskDescription || null,
      params.userMessage || null,
      params.executor || "sf",
      params.externalId ?? null,
    ]
  );
  const [rows] = await pool.execute("SELECT * FROM tasks WHERE task_id = ?", [params.taskId]);
  return (rows as TaskRow[])[0];
}

async function touchFirmwareProduct(taskId: string) {
  await getPool().execute(
    "UPDATE products p JOIN conversations c ON c.product_id = p.id JOIN tasks t ON t.conversation_id = c.id " +
    "SET p.updated_at = CURRENT_TIMESTAMP WHERE t.task_id = ? AND p.user_id = t.user_id",
    [taskId],
  );
}

export async function updateTaskStatus(
  taskId: string,
  status: TaskRow["status"],
  result?: string,
  firmwareLink?: string,
  onlyActive = false,
): Promise<boolean> {
  const pool = getPool();
  const sets = ["status = ?"];
  const params: any[] = [status];

  if (result !== undefined) {
    sets.push("result = ?");
    params.push(result);
  }
  if (firmwareLink !== undefined) {
    sets.push("firmware_link = ?");
    params.push(firmwareLink);
  }

  params.push(taskId);
  const [r] = await pool.execute(
    `UPDATE tasks SET ${sets.join(", ")} WHERE task_id = ?
     ${status === "timeout" || onlyActive ? "AND status IN ('pending', 'running')" : ""}`,
    params
  );
  if (firmwareLink && (r as mysql.ResultSetHeader).affectedRows) await touchFirmwareProduct(taskId);
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateTaskFirmwareLink(
  taskId: string,
  firmwareLink: string
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    "UPDATE tasks SET firmware_link = ? WHERE task_id = ? AND status <> 'failed'",
    [firmwareLink, taskId]
  );
  if (firmwareLink && (r as mysql.ResultSetHeader).affectedRows) await touchFirmwareProduct(taskId);
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateTaskPhases(
  taskId: string,
  phases: any[]
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    "UPDATE tasks SET phases = ? WHERE task_id = ?",
    [JSON.stringify(phases), taskId]
  );
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

/**
 * 将长时间处于 pending/running 的孤儿任务标记为 timeout。
 * 用于服务重启后或 SSE 异常中断导致的僵尸任务回收，避免阻塞用户并发限制。
 */
export async function timeoutStaleTasks(olderThanMs: number): Promise<number> {
  const pool = getPool();
  const seconds = Math.max(1, Math.floor(olderThanMs / 1000));
  const [r] = await pool.execute(
    `UPDATE tasks
     SET status = 'timeout', result = COALESCE(result, '任务超时或服务中断')
     WHERE status IN ('pending', 'running')
       AND (executor <> 'sf' OR NOT EXISTS (
         SELECT 1 FROM sf_task_links l WHERE l.task_id = tasks.task_id
       ))
       AND updated_at < DATE_SUB(NOW(), INTERVAL ${seconds} SECOND)`
  );
  return (r as mysql.ResultSetHeader).affectedRows;
}

export async function countRunningTasksByUser(userId: number, executor: "sf" | "productjson"): Promise<number> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT COUNT(*) as cnt FROM tasks WHERE user_id = ? AND executor = ? AND status IN ('pending', 'running')",
    [userId, executor]
  );
  return (rows as any[])[0].cnt as number;
}

/** 远端标识（SF issueId 等）：派发成功后回填，供取消/对账/排障使用 */
export async function updateTaskExternalId(
  taskId: string,
  externalId: string | null,
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute("UPDATE tasks SET external_id = ? WHERE task_id = ?", [
    externalId,
    taskId,
  ]);
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

/** 会话内未结束的任务（用户说“停一下”时用来定位要转交的远端任务） */
export async function listRunningTasksByConversation(conversationId: number): Promise<TaskRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM tasks WHERE conversation_id = ? AND status IN ('pending', 'running') ORDER BY created_at DESC",
    [conversationId]
  );
  const list = rows as TaskRow[];
  for (const row of list) {
    if (typeof row.phases === "string") {
      try {
        row.phases = JSON.parse(row.phases as unknown as string);
      } catch {
        row.phases = null;
      }
    }
  }
  return list;
}

function normalizeTaskRow(row: TaskRow): TaskRow {
  if (typeof row.phases === "string") {
    try {
      row.phases = JSON.parse(row.phases as unknown as string);
    } catch {
      row.phases = null;
    }
  }
  return row;
}

export async function getTask(taskId: string): Promise<TaskRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute("SELECT * FROM tasks WHERE task_id = ?", [taskId]);
  const list = rows as TaskRow[];
  if (!list.length) return null;
  return normalizeTaskRow(list[0]);
}

/**
 * 按远端标识（SF issueId / planId）反查本地任务。
 * 交互记录里 `task_id` 可能存的是远端 issue id，后台按它打开任务详情时需要这条兜底。
 */
export async function getTaskByExternalId(externalId: string): Promise<TaskRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM tasks WHERE external_id = ? ORDER BY created_at DESC LIMIT 1",
    [externalId]
  );
  const list = rows as TaskRow[];
  if (!list.length) return null;
  return normalizeTaskRow(list[0]);
}

export async function getTasksByConversation(conversationId: number): Promise<TaskRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC",
    [conversationId]
  );
  const list = rows as TaskRow[];
  for (const row of list) {
    if (typeof row.phases === "string") {
      try {
        row.phases = JSON.parse(row.phases as unknown as string);
      } catch {
        row.phases = null;
      }
    }
  }
  return list;
}

export async function getAdminCodingTask(id: string): Promise<TaskRow | null> {
  const [rows] = await getPool().execute(
    `SELECT * FROM tasks
     WHERE (task_id = ? OR external_id = ?) AND created_at >= ${ADMIN_HISTORY_START}
     ORDER BY (task_id = ?) DESC, created_at DESC LIMIT 1`,
    [id, id, id]
  );
  const task = (rows as TaskRow[])[0];
  return task ? normalizeTaskRow(task) : null;
}

export async function listAllCodingTasks(
  page: number,
  pageSize: number,
  keyword?: string,
  status?: string,
  conversationId?: number
): Promise<{ list: TaskRow[]; total: number }> {
  const pool = getPool();
  const conditions = [`t.created_at >= ${ADMIN_HISTORY_START}`];
  const params: any[] = [];

  if (keyword) {
    conditions.push("(t.task_name LIKE ? OR t.task_description LIKE ? OR t.task_id = ?)");
    const kw = `%${keyword}%`;
    const exactKw = keyword;
    params.push(kw, kw, exactKw);
  }
  if (status) {
    conditions.push("t.status = ?");
    params.push(status);
  }
  if (conversationId !== undefined) {
    conditions.push("t.conversation_id = ?");
    params.push(conversationId);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;

  const [countRows] = await pool.execute(
    `SELECT COUNT(*) as cnt FROM tasks t ${where}`,
    params
  );
  const total = (countRows as any[])[0].cnt as number;

  const offset = (page - 1) * pageSize;
  const [rows] = await pool.execute(
    `SELECT t.*, u.username, l.plan_id AS sf_plan_id
     FROM tasks t
     LEFT JOIN users u ON t.user_id = u.id
     LEFT JOIN sf_task_links l ON l.task_id = t.task_id
     ${where}
     ORDER BY t.created_at DESC
     LIMIT ${offset}, ${pageSize}`,
    params
  );
  const list = rows as (TaskRow & { username: string })[];
  for (const row of list) {
    if (typeof row.phases === "string") {
      try {
        row.phases = JSON.parse(row.phases as unknown as string);
      } catch {
        row.phases = null;
      }
    }
  }
  return { list, total };
}
