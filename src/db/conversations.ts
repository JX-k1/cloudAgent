import mysql from "mysql2/promise";
import { getPool } from "./connection";
import { deleteChatAttachmentsForConversation } from "./chatAttachments";
import type {
  ConversationCategory,
  ConversationRow,
  ConversationSummary,
  MessageAttachment,
  MessageRow,
} from "../types";

export async function createConversation(
  userId: number,
  title?: string,
  productId?: number | null
): Promise<ConversationRow> {
  const pool = getPool();
  const [result] = await pool.execute(
    "INSERT INTO conversations (user_id, title, product_id) VALUES (?, ?, ?)",
    [userId, title || "新对话", productId || null]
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
  content: string,
  attachments?: MessageAttachment[] | null,
): Promise<MessageRow> {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [result] = await conn.execute(
      "INSERT INTO messages (conversation_id, role, content, attachments) VALUES (?, ?, ?, ?)",
      [
        conversationId,
        role,
        content,
        attachments && attachments.length ? JSON.stringify(attachments) : null,
      ]
    );
    const insertId = (result as mysql.ResultSetHeader).insertId;
    // 新消息也是会话的一次更新：同步刷新 conversations.updated_at，
    // 后台会话列表才能按最近活跃时间排序。
    await conn.execute(
      "UPDATE conversations SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [conversationId]
    );
    await conn.commit();
    return {
      id: insertId,
      conversation_id: conversationId,
      role,
      content,
      attachments: attachments && attachments.length ? attachments : null,
      created_at: new Date().toISOString(),
    };
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

/** 给已经落库的消息补写附件快照（发送流程里先建消息、再绑定附件） */
export async function updateMessageAttachments(
  id: number,
  attachments: MessageAttachment[],
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    "UPDATE messages SET attachments = ? WHERE id = ?",
    [attachments.length ? JSON.stringify(attachments) : null, id],
  );
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

/**
 * MySQL 的 JSON 列在不同驱动/版本下可能是字符串也可能是对象，
 * 统一解析成数组，老数据（无该列）返回 null。
 */
export function parseMessageAttachments(raw: unknown): MessageAttachment[] | null {
  if (raw == null) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value)) return null;
  const list = value.filter(
    (item): item is MessageAttachment =>
      Boolean(item) && typeof item === "object" && typeof (item as any).id === "string",
  );
  return list.length ? list : null;
}

export async function updateMessage(
  id: number,
  content: string
): Promise<boolean> {
  const pool = getPool();
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.execute(
      "UPDATE messages SET content = ? WHERE id = ?",
      [content, id]
    );
    if ((r as mysql.ResultSetHeader).affectedRows > 0) {
      // 消息内容被改写（如流式回复收尾）同样算会话更新。
      await conn.execute(
        `UPDATE conversations c
            JOIN messages m ON m.conversation_id = c.id
             SET c.updated_at = CURRENT_TIMESTAMP
           WHERE m.id = ?`,
        [id]
      );
    }
    await conn.commit();
    return (r as mysql.ResultSetHeader).affectedRows > 0;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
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
    `SELECT c.id, c.user_id, c.title, c.product_id, c.category, c.created_at, c.updated_at,
            COUNT(m.id) as message_count
     FROM conversations c
     LEFT JOIN messages m ON m.conversation_id = c.id
     WHERE c.user_id = ?
     GROUP BY c.id, c.user_id, c.title, c.product_id, c.category, c.created_at, c.updated_at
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
    `SELECT c.id, c.user_id, c.title, c.product_id, c.category, c.created_at, c.updated_at,
            COUNT(m.id) as message_count
     FROM conversations c
     LEFT JOIN messages m ON m.conversation_id = c.id
     WHERE c.user_id = ? AND c.product_id = ?
     GROUP BY c.id, c.user_id, c.title, c.product_id, c.category, c.created_at, c.updated_at
     ORDER BY c.created_at DESC, c.id DESC`,
    [userId, productId]
  );
  return rows as ConversationSummary[];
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
  const removed = (result as mysql.ResultSetHeader).affectedRows > 0;
  if (removed) {
    // 附件文件不随外键级联删除，单独清理（失败不影响删除结果）
    await deleteChatAttachmentsForConversation(id).catch(() => {});
  }
  return removed;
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
