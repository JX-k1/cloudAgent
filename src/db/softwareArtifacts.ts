// 软件产物表：产品版本 JSON 与「协议文档」等本服务自己落盘、可鉴权下载的文件。
//
// 与 tasks.firmware_link 的分工：
//   * firmware_link 是厂商平台上的固件下载地址（在线链）；
//   * software_artifacts 是本服务自己落盘、可鉴权下载的文件（产品版本 JSON / 协议文档）。

import type { RowDataPacket } from "mysql2";

import { getPool } from "./connection";

export type SoftwareArtifactKind = "product_json" | "doc" | "doc_csv" | "doc_manual";

export interface SoftwareArtifactRow {
  id: number;
  task_id: string;
  user_id: number;
  conversation_id: number;
  kind: string;
  filename: string;
  storage_key: string;
  size_bytes: number;
  sha256: string | null;
  created_at: string;
}

export interface SoftwareArtifactInput {
  taskId: string;
  userId: number;
  conversationId: number;
  kind?: SoftwareArtifactKind;
  filename: string;
  /** 相对产物目录的路径，例如 <taskId>/product.json */
  storageKey: string;
  sizeBytes?: number;
  sha256?: string | null;
}

/** 幂等写入：同一任务同一类型的产物覆盖更新（重试/重跑不会重复建行） */
export async function upsertSoftwareArtifact(input: SoftwareArtifactInput): Promise<void> {
  await getPool().execute(
    `INSERT INTO software_artifacts
       (task_id, user_id, conversation_id, kind, filename, storage_key, size_bytes, sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       filename = VALUES(filename),
       storage_key = VALUES(storage_key),
       size_bytes = VALUES(size_bytes),
       sha256 = VALUES(sha256)`,
    [
      input.taskId,
      input.userId,
      input.conversationId,
      input.kind ?? "product_json",
      input.filename.slice(0, 255),
      input.storageKey.slice(0, 500),
      Math.max(0, Math.round(input.sizeBytes ?? 0)),
      input.sha256 ? input.sha256.slice(0, 64) : null,
    ],
  );
  await getPool().execute(
    "UPDATE products p JOIN conversations c ON c.product_id = p.id SET p.updated_at = CURRENT_TIMESTAMP WHERE c.id = ? AND p.user_id = ?",
    [input.conversationId, input.userId],
  );
}

export async function getSoftwareArtifactByTask(
  taskId: string,
  kind: SoftwareArtifactKind = "product_json",
): Promise<SoftwareArtifactRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    "SELECT * FROM software_artifacts WHERE task_id = ? AND kind = ?",
    [taskId, kind],
  );
  return (rows[0] as SoftwareArtifactRow) ?? null;
}

// 语音修改和重试只能继承本会话已完成的版本。失败任务也可能已写出 JSON。
export async function lastCompletedProductJson(userId: number, conversationId: number): Promise<SoftwareArtifactRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT a.* FROM software_artifacts a
       JOIN tasks t ON t.task_id = a.task_id AND t.user_id = a.user_id AND t.conversation_id = a.conversation_id
      WHERE a.user_id = ? AND a.conversation_id = ? AND a.kind = 'product_json' AND t.status = 'completed'
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1`,
    [userId, conversationId],
  );
  return (rows[0] as SoftwareArtifactRow) ?? null;
}

/**
 * 找「最近一份产品版本 JSON」：先看当前会话，再退到同一产品下的其它会话。
 * 文档任务要用它作为唯一数据源（远端执行器拿不到本地 JSON）。
 */
export async function findLatestProductJsonArtifact(input: {
  userId: number;
  conversationId: number;
  productId?: number | null;
}): Promise<SoftwareArtifactRow | null> {
  const [sameConversation] = await getPool().execute<RowDataPacket[]>(
    `SELECT * FROM software_artifacts
      WHERE user_id = ? AND conversation_id = ? AND kind = 'product_json'
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [input.userId, input.conversationId],
  );
  if (sameConversation[0]) return sameConversation[0] as SoftwareArtifactRow;
  if (!input.productId) return null;
  const [sameProduct] = await getPool().execute<RowDataPacket[]>(
    `SELECT s.* FROM software_artifacts s
       JOIN conversations c ON c.id = s.conversation_id
      WHERE s.user_id = ? AND c.product_id = ? AND s.kind = 'product_json'
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT 1`,
    [input.userId, input.productId],
  );
  return (sameProduct[0] as SoftwareArtifactRow) ?? null;
}
