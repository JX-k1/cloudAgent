// 软件固件产物表：目前只存「产品版本 JSON」，用于在产品 → 软件固件里列出并下载。
//
// 与 tasks.firmware_link 的分工：
//   * firmware_link 是厂商平台上的固件下载地址（在线链）；
//   * software_artifacts 是本服务自己落盘、可鉴权下载的文件（产品版本 JSON）。

import type { RowDataPacket } from "mysql2";

import { getPool } from "./connection";

export type SoftwareArtifactKind = "product_json";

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
