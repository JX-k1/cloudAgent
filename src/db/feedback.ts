import mysql from "mysql2/promise";
import { getPool } from "./connection";
import type { FeedbackRow, FeedbackSummary } from "../types";

export async function upsertFeedback(
  messageId: number,
  userId: number,
  rating: number,
  comment?: string
): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `INSERT INTO feedback (message_id, user_id, rating, comment)
     VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE rating = VALUES(rating), comment = VALUES(comment)`,
    [messageId, userId, rating, comment || null]
  );
}

export async function getFeedback(
  messageId: number,
  userId: number
): Promise<FeedbackRow | undefined> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM feedback WHERE message_id = ? AND user_id = ?",
    [messageId, userId]
  );
  const list = rows as FeedbackRow[];
  return list.length > 0 ? list[0] : undefined;
}

export async function getFeedbackBatch(
  messageIds: number[],
  userId: number
): Promise<Map<number, FeedbackRow>> {
  if (!messageIds.length) return new Map();
  const pool = getPool();
  const placeholders = messageIds.map(() => "?").join(",");
  const [rows] = await pool.execute(
    `SELECT * FROM feedback WHERE message_id IN (${placeholders}) AND user_id = ?`,
    [...messageIds, userId]
  );
  const map = new Map<number, FeedbackRow>();
  for (const r of rows as FeedbackRow[]) {
    map.set(r.message_id, r);
  }
  return map;
}

export async function deleteFeedback(
  messageId: number,
  userId: number
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.query(
    "DELETE FROM feedback WHERE message_id = ? AND user_id = ?",
    [messageId, userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function listAllFeedback(
  page = 1,
  pageSize = 20,
  keyword = "",
  rating?: number
): Promise<{ list: FeedbackSummary[]; total: number }> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (keyword) {
    conditions.push("(u.username LIKE ? OR m.content LIKE ?)");
    params.push(like, like);
  }
  if (rating !== undefined && rating !== null) {
    conditions.push("f.rating = ?");
    params.push(rating);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const base = `FROM feedback f
     JOIN users u ON u.id = f.user_id
     JOIN messages m ON m.id = f.message_id ${where}`;

  const totalQuery = `SELECT COUNT(*) as total ${base}`;
  const [[{ total }]] = params.length
    ? await pool.query(totalQuery, params) as any
    : await pool.query(totalQuery) as any;

  const dataQuery = `SELECT f.*, u.username, SUBSTRING(m.content, 1, 80) as message_preview
     ${base}
     ORDER BY f.created_at DESC
     LIMIT ? OFFSET ?`;
  const dataParams = [...params, pageSize, offset];
  const [rows] = await pool.query(dataQuery, dataParams);
  return { list: rows as FeedbackSummary[], total: total as number };
}
