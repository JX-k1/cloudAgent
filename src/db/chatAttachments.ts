// 对话附件：图片与普通文件。
//
// 做法和头像/产品图一致：文件落盘，库里只存随机 key + 元数据，
// 前端用只读地址直接引用（key 随机、不可枚举，因此读取不要求登录头）。
// 与头像不同的是这里要保留原始文件名和大小，方便在消息里还原“发了什么”。

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import type { MessageAttachment } from "../types";

/** 附件内容只读地址前缀（无需登录头，key 随机不可枚举） */
export const CHAT_ATTACHMENT_MEDIA_PATH = "/api/chat-attachments";

/** 单张图片上限：base64 后约 1.33 倍，前端同样按这个值先拦一遍 */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
/** 单个普通文件上限 */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 一条消息最多带几个附件 */
export const MAX_ATTACHMENTS_PER_MESSAGE = 6;

const IMAGE_MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** 附件文件目录：默认 data/chat-attachments，可用环境变量覆盖 */
export function getChatAttachmentDir(): string {
  const custom = String(process.env.CHAT_ATTACHMENT_DIR || "").trim();
  return path.resolve(custom || path.join("data", "chat-attachments"));
}

export function isSupportedImageMime(mime: string): boolean {
  return Boolean(IMAGE_MIME_EXT[normalizeMime(mime)]);
}

function normalizeMime(mime: string): string {
  return String(mime || "").split(";")[0].trim().toLowerCase();
}

/** 按 MIME 判定附件类型：只有受支持的图片类型算 image，其余都按普通文件处理 */
export function attachmentKindForMime(mime: string): "image" | "file" {
  return isSupportedImageMime(mime) ? "image" : "file";
}

/**
 * 校验一次上传：返回可读的错误文案，null 表示通过。
 * 纯函数，便于单测覆盖各种越界情况。
 */
export function validateChatAttachment(input: {
  mime: string;
  size: number;
  fileName: string;
}): string | null {
  const mime = normalizeMime(input.mime);
  if (!mime) return "缺少文件类型";
  if (!Number.isFinite(input.size) || input.size <= 0) return "文件内容为空";
  const name = String(input.fileName || "").trim();
  if (!name) return "缺少文件名";
  if (name.length > 200) return "文件名过长（最多 200 个字符）";
  const image = isSupportedImageMime(mime);
  const limit = image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (input.size > limit) {
    return image
      ? `图片不能超过 ${formatBytes(limit)}`
      : `文件不能超过 ${formatBytes(limit)}`;
  }
  return null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * 校验声明的图片类型与真实字节是否一致。
 * 只认 PNG/JPEG/WebP/GIF 的文件头，避免把 HTML/SVG 之类的东西伪装成图片，
 * 也避免浏览器按内容嗅探执行上传内容。
 */
export function sniffImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 8) {
    const png = buffer.subarray(0, 8);
    if (png.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return "image/png";
    }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (buffer.length >= 6) {
    const head = buffer.subarray(0, 6).toString("ascii");
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (buffer.length >= 12) {
    const riff = buffer.subarray(0, 4).toString("ascii");
    const webp = buffer.subarray(8, 12).toString("ascii");
    if (riff === "RIFF" && webp === "WEBP") return "image/webp";
  }
  return null;
}

export interface ChatAttachmentRow {
  id: string;
  userId: number;
  conversationId: number | null;
  messageId: number | null;
  kind: "image" | "file";
  fileName: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
}

function attachmentFilePath(id: string): string {
  return path.join(getChatAttachmentDir(), id);
}

/** 行 → 前端/消息快照用的结构 */
export function attachmentSnapshot(row: ChatAttachmentRow): MessageAttachment {
  return {
    id: row.id,
    kind: row.kind,
    name: row.fileName,
    mime: row.mime,
    size: row.sizeBytes,
    url: `${CHAT_ATTACHMENT_MEDIA_PATH}/${row.id}`,
  };
}

function rowToRecord(row: any): ChatAttachmentRow {
  const kind = String(row.kind) === "image" ? "image" : "file";
  return {
    id: String(row.id),
    userId: Number(row.user_id),
    conversationId: row.conversation_id == null ? null : Number(row.conversation_id),
    messageId: row.message_id == null ? null : Number(row.message_id),
    kind,
    fileName: String(row.file_name),
    mime: String(row.mime),
    sizeBytes: Number(row.size_bytes),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

/**
 * 保存一次上传：先校验（类型、体积、文件头），再落盘，最后写库。
 * 写库失败时把刚写入的文件删掉，避免孤儿文件。
 */
export async function saveChatAttachment(input: {
  userId: number;
  fileName: string;
  mime: string;
  buffer: Buffer;
}): Promise<ChatAttachmentRow> {
  const mime = normalizeMime(input.mime) || "application/octet-stream";
  const error = validateChatAttachment({
    mime,
    size: input.buffer.length,
    fileName: input.fileName,
  });
  if (error) throw new Error(error);

  const kind = attachmentKindForMime(mime);
  if (kind === "image") {
    const sniffed = sniffImageMime(input.buffer);
    if (!sniffed || sniffed !== mime) {
      throw new Error("图片内容与文件类型不一致，请换一张图片重试");
    }
  }

  const id = crypto.randomBytes(16).toString("hex");
  const filePath = attachmentFilePath(id);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, input.buffer);

  try {
    await getPool().execute(
      `INSERT INTO chat_attachments (id, user_id, kind, file_name, mime, size_bytes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, input.userId, kind, String(input.fileName).slice(0, 255), mime, input.buffer.length],
    );
  } catch (err) {
    await fs.unlink(filePath).catch(() => {});
    throw err;
  }

  return {
    id,
    userId: input.userId,
    conversationId: null,
    messageId: null,
    kind,
    fileName: String(input.fileName),
    mime,
    sizeBytes: input.buffer.length,
    createdAt: new Date().toISOString(),
  };
}

export async function getChatAttachment(id: string): Promise<ChatAttachmentRow | null> {
  if (!/^[a-f0-9]{32}$/.test(String(id || ""))) return null;
  const [rows] = (await getPool().execute(
    `SELECT id, user_id, conversation_id, message_id, kind, file_name, mime, size_bytes, created_at
       FROM chat_attachments WHERE id = ? LIMIT 1`,
    [id],
  )) as any;
  const row = (rows as RowDataPacket[])[0];
  return row ? rowToRecord(row) : null;
}

export async function readChatAttachmentBytes(
  id: string,
): Promise<{ record: ChatAttachmentRow; bytes: Buffer } | null> {
  const record = await getChatAttachment(id);
  if (!record) return null;
  try {
    const bytes = await fs.readFile(attachmentFilePath(record.id));
    return { record, bytes };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * 发送消息时把本次上传的附件绑定到该消息。
 * 只接受“自己的、还没绑定过”的附件；有任何一个不合法就整体失败，
 * 避免把别人的附件挂到自己的消息上。
 */
export async function bindChatAttachments(input: {
  ids: string[];
  userId: number;
  conversationId: number;
  messageId: number;
}): Promise<ChatAttachmentRow[]> {
  const ids = [...new Set(input.ids.filter((id) => /^[a-f0-9]{32}$/.test(id)))];
  if (!ids.length) return [];
  if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`一条消息最多带 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`);
  }

  const placeholders = ids.map(() => "?").join(",");
  const [rows] = (await getPool().execute(
    `SELECT id, user_id, conversation_id, message_id, kind, file_name, mime, size_bytes, created_at
       FROM chat_attachments
      WHERE id IN (${placeholders}) AND user_id = ? AND message_id IS NULL`,
    [...ids, input.userId],
  )) as any;
  const found = (rows as RowDataPacket[]).map(rowToRecord);
  if (found.length !== ids.length) {
    throw new Error("附件不存在或已被使用，请重新上传");
  }

  const [result] = (await getPool().execute(
    `UPDATE chat_attachments
        SET conversation_id = ?, message_id = ?
      WHERE id IN (${placeholders}) AND user_id = ? AND message_id IS NULL`,
    [input.conversationId, input.messageId, ...ids, input.userId],
  )) as any;
  if (Number((result as ResultSetHeader).affectedRows) !== ids.length) {
    throw new Error("附件绑定失败，请重试");
  }

  // 保持与用户选择一致的顺序
  const byId = new Map(found.map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)!).filter(Boolean);
}

/** 删除没有随消息发出的残留附件（服务启动/定时清理） */
export async function pruneOrphanChatAttachments(maxAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
  const seconds = Math.max(1, Math.floor(maxAgeMs / 1000));
  const [rows] = (await getPool().query(
    `SELECT id FROM chat_attachments
      WHERE message_id IS NULL AND created_at < DATE_SUB(NOW(), INTERVAL ${seconds} SECOND)
      LIMIT 500`,
  )) as any;
  const ids = (rows as Array<{ id: string }>).map((row) => String(row.id));
  if (!ids.length) return 0;

  for (const id of ids) {
    await fs.unlink(attachmentFilePath(id)).catch(() => {});
  }
  const placeholders = ids.map(() => "?").join(",");
  const [result] = (await getPool().execute(
    `DELETE FROM chat_attachments WHERE message_id IS NULL AND id IN (${placeholders})`,
    ids,
  )) as any;
  return Number((result as ResultSetHeader).affectedRows) || 0;
}

/** 删除对话时一并清理它的附件（文件 + 元数据），避免落盘文件泄漏 */
export async function deleteChatAttachmentsForConversation(
  conversationId: number,
): Promise<number> {
  if (!Number.isFinite(conversationId)) return 0;
  const [rows] = (await getPool().execute(
    `SELECT id FROM chat_attachments WHERE conversation_id = ? LIMIT 2000`,
    [conversationId],
  )) as any;
  const ids = (rows as Array<{ id: string }>).map((row) => String(row.id));
  for (const id of ids) {
    await fs.unlink(attachmentFilePath(id)).catch(() => {});
  }
  const [result] = (await getPool().execute(
    `DELETE FROM chat_attachments WHERE conversation_id = ?`,
    [conversationId],
  )) as any;
  return Number((result as ResultSetHeader).affectedRows) || 0;
}
