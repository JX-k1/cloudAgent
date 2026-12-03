import mysql from "mysql2/promise";
import { getPool } from "./connection";
import type { ConversationCategory, ConversationRow, ConversationSummary, MessageRow } from "../types";

export async function createConversation(
  userId: number,
  title?: string,
  moduleChipId?: number | null,
  productId?: number | null
): Promise<ConversationRow> {
  const pool = getPool();
  const [result] = await pool.execute(
    "INSERT INTO conversations (user_id, title, module_chip_id, product_id) VALUES (?, ?, ?, ?)",
    [userId, title || "新对话", moduleChipId || null, productId || null]
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  const [rows] = await pool.execute(
    "SELECT * FROM conversations WHERE id = ?",
    [insertId]
  );
  return (rows as ConversationRow[])[0];
}

export async function addMessage(
  conversationId: number,
  role: string,
  content: string
): Promise<MessageRow> {
  const pool = getPool();
  const [result] = await pool.execute(
    "INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)",
    [conversationId, role, content]
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  return {
    id: insertId,
    conversation_id: conversationId,
    role,
    content,
    created_at: new Date().toISOString(),
  };
}

export async function updateMessage(
  id: number,
  content: string
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    "UPDATE messages SET content = ? WHERE id = ?",
    [content, id]
  );
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

export async function getMessages(conversationId: number): Promise<MessageRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC",
    [conversationId]
  );
  return rows as MessageRow[];
}

/** 当前会话最后一条消息的 ID，用于记录需求简报在时间线中的挂载位置 */
export async function getLatestMessageId(
  conversationId: number
): Promise<number | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT MAX(id) AS id FROM messages WHERE conversation_id = ?",
    [conversationId]
  );
  const list = rows as Array<{ id: number | null }>;
  const id = list[0]?.id;
  return id == null ? null : Number(id);
}

export async function getMessageById(messageId: number): Promise<MessageRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM messages WHERE id = ?",
    [messageId]
  );
  const list = rows as MessageRow[];
  return list.length > 0 ? list[0] : null;
}

export async function listConversations(
  userId: number
): Promise<ConversationSummary[]> {
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT c.id, c.user_id, c.title, c.module_chip_id, c.product_id, c.category, c.created_at, c.updated_at,
            COUNT(m.id) as message_count,
            mc.name as module_chip_name,
            mc.type as module_chip_type
     FROM conversations c
     LEFT JOIN messages m ON m.conversation_id = c.id
     LEFT JOIN module_chips mc ON mc.id = c.module_chip_id
     WHERE c.user_id = ?
     GROUP BY c.id, c.user_id, c.title, c.module_chip_id, c.product_id, c.category, c.created_at, c.updated_at, mc.name, mc.type
     ORDER BY c.created_at DESC, c.id DESC`,
    [userId]
  );
  return rows as ConversationSummary[];
}

export async function listConversationsByProduct(
  userId: number,
  productId: number
): Promise<ConversationSummary[]> {
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT c.id, c.user_id, c.title, c.module_chip_id, c.product_id, c.category, c.created_at, c.updated_at,
            COUNT(m.id) as message_count,
            mc.name as module_chip_name,
            mc.type as module_chip_type
     FROM conversations c
     LEFT JOIN messages m ON m.conversation_id = c.id
     LEFT JOIN module_chips mc ON mc.id = c.module_chip_id
     WHERE c.user_id = ? AND c.product_id = ?
     GROUP BY c.id, c.user_id, c.title, c.module_chip_id, c.product_id, c.category, c.created_at, c.updated_at, mc.name, mc.type
     ORDER BY c.created_at DESC, c.id DESC`,
    [userId, productId]
  );
  return rows as ConversationSummary[];
}

export async function updateConversationChip(
  userId: number,
  id: number,
  moduleChipId: number | null
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "UPDATE conversations SET module_chip_id = ? WHERE id = ? AND user_id = ?",
    [moduleChipId, id, userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateConversationProduct(
  userId: number,
  id: number,
  productId: number | null
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "UPDATE conversations SET product_id = ? WHERE id = ? AND user_id = ?",
    [productId, id, userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateConversationTitle(
  id: number,
  title: string
): Promise<void> {
  const pool = getPool();
  await pool.execute(
    "UPDATE conversations SET title = ? WHERE id = ?",
    [title, id]
  );
}

/**
 * 更新对话类型，遵循“最高优先级不降级”规则：code > chat > none。
 * 仅当新类型优先级严格高于当前类型时才写入。
 */
export async function updateConversationCategory(
  id: number,
  category: ConversationCategory
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    `UPDATE conversations
     SET category = ?
     WHERE id = ?
       AND FIELD(category, 'none', 'chat', 'code') < FIELD(?, 'none', 'chat', 'code')`,
    [category, id, category]
  );
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

export async function deleteConversation(
  userId: number,
  id: number
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "DELETE FROM conversations WHERE id = ? AND user_id = ?",
    [id, userId]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function getConversation(
  userId: number,
  id: number
): Promise<ConversationRow | undefined> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
    [id, userId]
  );
  const list = rows as ConversationRow[];
  return list.length > 0 ? list[0] : undefined;
}
