// Per-project access grants.
//
// P1 uses only `projection` (read the stored snapshot) and reserves `files`
// and `write` for later phases. The owner receives a projection grant on import.

import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export type EdaGrantScope = "meta" | "projection" | "files" | "write";

export interface EdaGrantRow extends RowDataPacket {
  id: number;
  project_id: string;
  user_id: number;
  scope: EdaGrantScope;
  created_at: string;
}

export async function ensureEdaGrantTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_grants (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      project_id CHAR(26) NOT NULL,
      user_id BIGINT NOT NULL,
      scope ENUM('meta','projection','files','write') NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_eda_grant (project_id, user_id, scope)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function ensureGrant(
  projectId: string,
  userId: number,
  scope: EdaGrantScope,
): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `INSERT INTO eda_grants (project_id, user_id, scope) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE scope = VALUES(scope)`,
    [projectId, userId, scope],
  );
}

export async function hasGrant(
  projectId: string,
  userId: number,
  scope: EdaGrantScope,
): Promise<boolean> {
  const pool = getPool();
  const [rows] = await pool.execute<RowDataPacket[]>(
    "SELECT 1 FROM eda_grants WHERE project_id = ? AND user_id = ? AND scope = ? LIMIT 1",
    [projectId, userId, scope],
  );
  return rows.length > 0;
}

export async function listGrants(projectId: string, userId: number): Promise<EdaGrantScope[]> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaGrantRow[]>(
    "SELECT scope FROM eda_grants WHERE project_id = ? AND user_id = ?",
    [projectId, userId],
  );
  return rows.map((row) => row.scope);
}

export async function setGrant(
  projectId: string,
  userId: number,
  scope: EdaGrantScope,
  enabled: boolean,
): Promise<void> {
  const pool = getPool();
  if (enabled) {
    await ensureGrant(projectId, userId, scope);
    return;
  }
  await pool.execute(
    "DELETE FROM eda_grants WHERE project_id = ? AND user_id = ? AND scope = ?",
    [projectId, userId, scope],
  );
}

export async function deleteEdaGrants(projectId: string): Promise<void> {
  const pool = getPool();
  await pool.execute("DELETE FROM eda_grants WHERE project_id = ?", [projectId]);
}
