import mysql from "mysql2/promise";
import { getPool } from "./connection";
import type { TaskRow } from "../types";

export async function createTask(params: {
  taskId: string;
  conversationId: number;
  userId: number;
  taskName: string;
  taskDescription?: string;
  userMessage?: string;
}): Promise<TaskRow> {
  const pool = getPool();
  await pool.execute(
    `INSERT INTO tasks (task_id, conversation_id, user_id, task_name, task_description, user_message, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [params.taskId, params.conversationId, params.userId, params.taskName, params.taskDescription || null, params.userMessage || null]
  );
  const [rows] = await pool.execute("SELECT * FROM tasks WHERE task_id = ?", [params.taskId]);
  return (rows as TaskRow[])[0];
}

export async function updateTaskStatus(
  taskId: string,
  status: TaskRow["status"],
  result?: string,
  firmwareLink?: string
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
    `UPDATE tasks SET ${sets.join(", ")} WHERE task_id = ?`,
    params
  );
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
       AND updated_at < DATE_SUB(NOW(), INTERVAL ${seconds} SECOND)`
  );
  return (r as mysql.ResultSetHeader).affectedRows;
}

/**
 * 服务重启后内存中的任务流全部丢失，此时所有 pending/running 任务都是孤儿任务，
 * 直接标记为 timeout，避免前端反复重连、以及用户并发限制被永久占用。
 */
export async function timeoutOrphanTasks(): Promise<number> {
  const pool = getPool();
  const [r] = await pool.execute(
    `UPDATE tasks
     SET status = 'timeout', result = COALESCE(result, '服务中断，任务未完成')
     WHERE status IN ('pending', 'running')`
  );
  return (r as mysql.ResultSetHeader).affectedRows;
}

export async function countRunningTasksByUser(userId: number): Promise<number> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT COUNT(*) as cnt FROM tasks WHERE user_id = ? AND status IN ('pending', 'running')",
    [userId]
  );
  return (rows as any[])[0].cnt as number;
}

export async function getTask(taskId: string): Promise<TaskRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute("SELECT * FROM tasks WHERE task_id = ?", [taskId]);
  const list = rows as TaskRow[];
  if (!list.length) return null;

  const row = list[0];
  if (typeof row.phases === "string") {
    try {
      row.phases = JSON.parse(row.phases as unknown as string);
    } catch {
      row.phases = null;
    }
  }
  return row;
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

export async function listAllCodingTasks(
  page: number,
  pageSize: number,
  keyword?: string,
  status?: string,
  conversationId?: number
): Promise<{ list: TaskRow[]; total: number }> {
  const pool = getPool();
  const conditions: string[] = [];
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

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRows] = await pool.execute(
    `SELECT COUNT(*) as cnt FROM tasks t ${where}`,
    params
  );
  const total = (countRows as any[])[0].cnt as number;

  const offset = (page - 1) * pageSize;
  const [rows] = await pool.execute(
    `SELECT t.*, u.username FROM tasks t
     LEFT JOIN users u ON t.user_id = u.id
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
