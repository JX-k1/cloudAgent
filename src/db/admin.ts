import mysql from "mysql2/promise";
import { getPool } from "./connection";
import type { UserSummary, ConversationSummary } from "../types";
import { hashPassword } from "./users";

export async function listAllUsers(
  page = 1,
  pageSize = 20,
  keyword = ""
): Promise<{ list: UserSummary[]; total: number }> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;

  const [[{ total }]] = keyword
    ? await pool.query(
        "SELECT COUNT(*) as total FROM users WHERE username LIKE ? OR phone LIKE ?",
        [like, like]
      ) as any
    : await pool.query("SELECT COUNT(*) as total FROM users") as any;

  const [rows] = keyword
    ? await pool.query(
        `SELECT u.id, u.username, u.phone, u.is_admin, u.created_at,
                COUNT(DISTINCT c.id) as conversation_count,
                COUNT(m.id) as message_count
         FROM users u
         LEFT JOIN conversations c ON c.user_id = u.id
         LEFT JOIN messages m ON m.conversation_id = c.id
         WHERE u.username LIKE ? OR u.phone LIKE ?
         GROUP BY u.id, u.username, u.phone, u.is_admin, u.created_at
         ORDER BY u.created_at DESC
         LIMIT ? OFFSET ?`,
        [like, like, pageSize, offset]
      )
    : await pool.query(
        `SELECT u.id, u.username, u.phone, u.is_admin, u.created_at,
                COUNT(DISTINCT c.id) as conversation_count,
                COUNT(m.id) as message_count
         FROM users u
         LEFT JOIN conversations c ON c.user_id = u.id
         LEFT JOIN messages m ON m.conversation_id = c.id
         GROUP BY u.id, u.username, u.phone, u.is_admin, u.created_at
         ORDER BY u.created_at DESC
         LIMIT ? OFFSET ?`,
        [pageSize, offset]
      );
  return { list: rows as UserSummary[], total: total as number };
}

export async function adminDeleteUser(userId: number): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "DELETE FROM users WHERE id = ?",
    [userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function listAllConversations(
  page = 1,
  pageSize = 20,
  keyword = ""
): Promise<{ list: (ConversationSummary & { username: string })[]; total: number }> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;

  const [[{ total }]] = keyword
    ? await pool.query(
        `SELECT COUNT(*) as total
           FROM conversations c
           JOIN users u ON u.id = c.user_id
           LEFT JOIN products pr ON pr.id = c.product_id
          WHERE c.title LIKE ? OR u.username LIKE ? OR pr.name LIKE ?`,
        [like, like, like]
      ) as any
    : await pool.query("SELECT COUNT(*) as total FROM conversations") as any;

  const [rows] = keyword
    ? await pool.query(
        `SELECT c.id, c.user_id, c.title, c.category, c.product_id, pr.name AS product_name,
                c.created_at, c.updated_at,
                u.username,
                COUNT(DISTINCT m.id) as message_count,
                COUNT(DISTINCT t.id) as task_count,
                mc.name as module_chip_name,
                mc.type as module_chip_type
         FROM conversations c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN products pr ON pr.id = c.product_id
         LEFT JOIN messages m ON m.conversation_id = c.id
         LEFT JOIN tasks t ON t.conversation_id = c.id
         LEFT JOIN module_chips mc ON mc.id = c.module_chip_id
         WHERE c.title LIKE ? OR u.username LIKE ? OR pr.name LIKE ?
         GROUP BY c.id, c.user_id, c.title, c.category, c.product_id, pr.name, c.created_at, c.updated_at, u.username, mc.name, mc.type
         ORDER BY c.updated_at DESC
         LIMIT ? OFFSET ?`,
        [like, like, like, pageSize, offset]
      )
    : await pool.query(
        `SELECT c.id, c.user_id, c.title, c.category, c.product_id, pr.name AS product_name,
                c.created_at, c.updated_at,
                u.username,
                COUNT(DISTINCT m.id) as message_count,
                COUNT(DISTINCT t.id) as task_count,
                mc.name as module_chip_name,
                mc.type as module_chip_type
         FROM conversations c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN products pr ON pr.id = c.product_id
         LEFT JOIN messages m ON m.conversation_id = c.id
         LEFT JOIN tasks t ON t.conversation_id = c.id
         LEFT JOIN module_chips mc ON mc.id = c.module_chip_id
         GROUP BY c.id, c.user_id, c.title, c.category, c.product_id, pr.name, c.created_at, c.updated_at, u.username, mc.name, mc.type
         ORDER BY c.updated_at DESC
         LIMIT ? OFFSET ?`,
        [pageSize, offset]
      );
  return { list: rows as (ConversationSummary & { username: string })[], total: total as number };
}

export async function adminDeleteConversation(id: number): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "DELETE FROM conversations WHERE id = ?",
    [id]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function getStats(): Promise<{
  userCount: number;
  conversationCount: number;
  messageCount: number;
}> {
  const pool = getPool();
  const [[{ userCount }]] = await pool.query("SELECT COUNT(*) as userCount FROM users") as any;
  const [[{ convCount }]] = await pool.query("SELECT COUNT(*) as convCount FROM conversations") as any;
  const [[{ msgCount }]] = await pool.query("SELECT COUNT(*) as msgCount FROM messages") as any;
  return {
    userCount: userCount as number,
    conversationCount: convCount as number,
    messageCount: msgCount as number,
  };
}

export async function getTaskStats(): Promise<{
  total: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
}> {
  const pool = getPool();
  const [[rows]] = await pool.query(
    `SELECT
       COUNT(*) as total,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
       SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) as running,
       SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
       SUM(CASE WHEN status IN ('failed', 'timeout') THEN 1 ELSE 0 END) as failed
     FROM tasks`
  ) as any;
  return {
    total: (rows.total as number) ?? 0,
    pending: (rows.pending as number) ?? 0,
    running: (rows.running as number) ?? 0,
    completed: (rows.completed as number) ?? 0,
    failed: (rows.failed as number) ?? 0,
  };
}

export async function updateUserPassword(
  userId: number,
  newPassword: string
): Promise<boolean> {
  const pool = getPool();
  const passwordHash = hashPassword(newPassword);
  const [result] = await pool.execute(
    "UPDATE users SET password_hash = ? WHERE id = ?",
    [passwordHash, userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}
