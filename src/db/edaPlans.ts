// Edit plans: a dry-run diff that must be confirmed before execution.

import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export type EdaPlanStatus = "proposed" | "applied" | "rejected" | "failed";
export type EdaPlanChannel = "schematic" | "pcb";

export interface EdaPlanRow extends RowDataPacket {
  id: string;
  project_id: string;
  user_id: number;
  channel: EdaPlanChannel;
  ops_json: string;
  diff_json: string | null;
  revision: string | null;
  status: EdaPlanStatus;
  backup_id: string | null;
  result_json: string | null;
  created_at: string;
  applied_at: string | null;
  expires_at: string;
}

function newId(): string {
  return crypto.randomBytes(13).toString("hex");
}

export async function ensureEdaPlanTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_plans (
      id CHAR(26) NOT NULL PRIMARY KEY,
      project_id CHAR(26) NOT NULL,
      user_id BIGINT NOT NULL,
      channel ENUM('schematic','pcb') NOT NULL DEFAULT 'schematic',
      ops_json JSON NOT NULL,
      diff_json JSON,
      revision CHAR(64) DEFAULT NULL,
      status ENUM('proposed','applied','rejected','failed') NOT NULL DEFAULT 'proposed',
      backup_id CHAR(32) DEFAULT NULL,
      result_json JSON,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      applied_at DATETIME DEFAULT NULL,
      expires_at DATETIME NOT NULL,
      KEY idx_eda_plan_project (project_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [columns] = await pool.query<RowDataPacket[]>(
    "SHOW COLUMNS FROM eda_plans LIKE 'channel'",
  );
  if (!columns.length) {
    await pool.query(
      "ALTER TABLE eda_plans ADD COLUMN channel ENUM('schematic','pcb') NOT NULL DEFAULT 'schematic' COMMENT '修改通道：schematic=原理图，pcb=PCB' AFTER user_id",
    );
  }
}

export async function createEdaPlan(
  userId: number,
  projectId: string,
  ops: unknown,
  diff: unknown,
  revision: string | null,
  channel: EdaPlanChannel = "schematic",
): Promise<EdaPlanRow> {
  const pool = getPool();
  const id = newId();
  await pool.execute<ResultSetHeader>(
    `INSERT INTO eda_plans (id, project_id, user_id, channel, ops_json, diff_json, revision, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))`,
    [id, projectId, userId, channel, JSON.stringify(ops), JSON.stringify(diff), revision],
  );
  const row = await getEdaPlan(userId, projectId, id);
  if (!row) throw new Error("创建计划失败");
  return row;
}

export async function getEdaPlan(
  userId: number,
  projectId: string,
  planId: string,
): Promise<EdaPlanRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaPlanRow[]>(
    "SELECT * FROM eda_plans WHERE id = ? AND project_id = ? AND user_id = ?",
    [planId, projectId, userId],
  );
  return rows[0] ?? null;
}

export async function markPlanApplied(
  planId: string,
  backupId: string | null,
  result: unknown,
): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `UPDATE eda_plans SET status = 'applied', backup_id = ?, result_json = ?, applied_at = NOW()
      WHERE id = ?`,
    [backupId, JSON.stringify(result), planId],
  );
}

export async function markPlanFailed(planId: string, result: unknown): Promise<void> {
  const pool = getPool();
  await pool.execute(
    "UPDATE eda_plans SET status = 'failed', result_json = ? WHERE id = ?",
    [JSON.stringify(result), planId],
  );
}

export async function deleteEdaPlans(projectId: string): Promise<void> {
  const pool = getPool();
  await pool.execute("DELETE FROM eda_plans WHERE project_id = ?", [projectId]);
}
