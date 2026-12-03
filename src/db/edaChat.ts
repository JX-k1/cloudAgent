// Project-scoped chat history for the KiCad assistant.
//
// Kept separate from `conversations` so that project Q&A does not pollute the
// main product/software conversation list.

import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { ensureEdaChatUsageTable } from "./edaChatUsage";

export type EdaChatRole = "human" | "ai";

export interface EdaChatRow extends RowDataPacket {
  id: number;
  project_id: string;
  user_id: number;
  role: EdaChatRole;
  content: string;
  created_at: string;
}

export async function ensureEdaChatTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_chat_messages (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      project_id CHAR(26) NOT NULL,
      user_id BIGINT NOT NULL,
      role ENUM('human','ai') NOT NULL,
      content MEDIUMTEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      KEY idx_eda_chat_project (project_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function addEdaChatMessage(
  projectId: string,
  userId: number,
  role: EdaChatRole,
  content: string,
): Promise<void> {
  const pool = getPool();
  await pool.query<ResultSetHeader>(
    "INSERT INTO eda_chat_messages (project_id, user_id, role, content) VALUES (?, ?, ?, ?)",
    [projectId, userId, role, content],
  );
}

export async function listEdaChatMessages(
  projectId: string,
  limit = 50,
): Promise<EdaChatRow[]> {
  const pool = getPool();
  const [rows] = await pool.query<EdaChatRow[]>(
    `SELECT * FROM (
       SELECT * FROM eda_chat_messages WHERE project_id = ? ORDER BY id DESC LIMIT ?
     ) AS recent ORDER BY id ASC`,
    [projectId, limit],
  );
  return rows;
}

export async function clearEdaChatMessages(projectId: string, userId: number): Promise<void> {
  const pool = getPool();
  await pool.execute("DELETE FROM eda_chat_messages WHERE project_id = ? AND user_id = ?", [
    projectId,
    userId,
  ]);
}

export interface AdminEdaChatProject extends RowDataPacket {
  id: string;
  name: string;
  device_id: string;
  user_id: number;
  username: string | null;
  product_id: number | null;
  product_name: string | null;
  message_count: number;
  call_count: number;
  total_tokens: number;
  last_message_at: string | null;
}

export async function listAdminEdaChatProjects(
  page: number,
  pageSize: number,
  keyword = "",
): Promise<{ list: AdminEdaChatProject[]; total: number }> {
  await ensureEdaChatUsageTable();
  const pool = getPool();
  const like = `%${keyword}%`;
  const offset = (page - 1) * pageSize;

  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(DISTINCT p.id) AS total
       FROM eda_projects p
       JOIN eda_chat_messages m ON m.project_id = p.id
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN products pr ON pr.id = p.product_id
      WHERE ? = '' OR p.name LIKE ? OR u.username LIKE ? OR pr.name LIKE ?`,
    [keyword, like, like, like],
  );

  // LIMIT/OFFSET 用 query（文本协议）；execute 的预处理参数在 MySQL 8 下
  // 可能报 "Incorrect arguments to mysqld_stmt_execute"。
  const [rows] = await pool.query<AdminEdaChatProject[]>(
    `SELECT p.id, p.name, p.device_id, p.user_id, p.product_id, pr.name AS product_name,
            u.username,
            COUNT(m.id) AS message_count, MAX(m.created_at) AS last_message_at,
            (SELECT COUNT(*) FROM eda_chat_usage x WHERE x.project_id = p.id) AS call_count,
            (SELECT COALESCE(SUM(x.total_tokens), 0) FROM eda_chat_usage x WHERE x.project_id = p.id) AS total_tokens
       FROM eda_projects p
       JOIN eda_chat_messages m ON m.project_id = p.id
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN products pr ON pr.id = p.product_id
      WHERE ? = '' OR p.name LIKE ? OR u.username LIKE ? OR pr.name LIKE ?
      GROUP BY p.id, p.name, p.device_id, p.user_id, p.product_id, pr.name, u.username
      ORDER BY last_message_at DESC
      LIMIT ? OFFSET ?`,
    [keyword, like, like, like, pageSize, offset],
  );

  return {
    list: rows,
    total: Number(countRows[0]?.total ?? 0),
  };
}

export async function listAdminEdaChatMessages(
  projectId: string,
): Promise<EdaChatRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaChatRow[]>(
    "SELECT * FROM eda_chat_messages WHERE project_id = ? ORDER BY id ASC LIMIT 500",
    [projectId],
  );
  return rows;
}
