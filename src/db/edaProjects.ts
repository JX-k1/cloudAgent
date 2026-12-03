// Imported EDA projects: a local KiCad project bound to one device.
//
// The projection (sheets/components/nets/BOM) is stored as a bounded JSON
// snapshot. Raw project files never leave the user's machine in P1.

import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export interface EdaProjectRow extends RowDataPacket {
  id: string;
  user_id: number;
  device_id: string;
  product_id: number | null;
  auto_apply: number;
  path_hash: string;
  name: string;
  kicad_version: string | null;
  sheet_count: number;
  component_count: number;
  net_count: number;
  projection_json: string | null;
  last_opened_at: string | null;
  created_at: string;
}

export interface EdaProjectInput {
  deviceId: string;
  pathHash: string;
  name: string;
  kicadVersion?: string | null;
  projection: {
    counts?: { sheets?: number; components?: number; nets?: number; bomLines?: number };
    [key: string]: unknown;
  };
}

function newId(): string {
  return crypto.randomBytes(13).toString("hex");
}

export async function ensureEdaProjectTables(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_projects (
      id CHAR(26) NOT NULL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      device_id CHAR(26) NOT NULL,
      path_hash CHAR(64) NOT NULL,
      name VARCHAR(200) NOT NULL,
      kicad_version VARCHAR(40) DEFAULT NULL,
      sheet_count INT NOT NULL DEFAULT 0,
      component_count INT NOT NULL DEFAULT 0,
      net_count INT NOT NULL DEFAULT 0,
      projection_json MEDIUMTEXT,
      last_opened_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_eda_project_device_path (device_id, path_hash),
      KEY idx_eda_projects_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  const [columns] = await pool.query(
    "SHOW COLUMNS FROM eda_projects LIKE 'product_id'",
  );
  if (!(columns as RowDataPacket[]).length) {
    await pool.query(
      "ALTER TABLE eda_projects ADD COLUMN product_id BIGINT DEFAULT NULL COMMENT '关联的产品项目 ID' AFTER device_id, ADD KEY idx_eda_projects_product (product_id)",
    );
  }

  const [autoApplyColumns] = await pool.query(
    "SHOW COLUMNS FROM eda_projects LIKE 'auto_apply'",
  );
  if (!(autoApplyColumns as RowDataPacket[]).length) {
    await pool.query(
      "ALTER TABLE eda_projects ADD COLUMN auto_apply TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否自动应用 AI 修改：1=是，0=否' AFTER product_id",
    );
  }
}

export async function upsertEdaProject(
  userId: number,
  input: EdaProjectInput & { productId?: number | null },
): Promise<EdaProjectRow> {
  const pool = getPool();
  const counts = input.projection?.counts ?? {};
  const projectionJson = JSON.stringify(input.projection ?? {});

  await pool.execute(
    `INSERT INTO eda_projects
       (id, user_id, device_id, product_id, path_hash, name, kicad_version,
        sheet_count, component_count, net_count, projection_json, last_opened_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
     ON DUPLICATE KEY UPDATE
       name = VALUES(name),
       product_id = COALESCE(VALUES(product_id), product_id),
       kicad_version = VALUES(kicad_version),
       sheet_count = VALUES(sheet_count),
       component_count = VALUES(component_count),
       net_count = VALUES(net_count),
       projection_json = VALUES(projection_json),
       last_opened_at = NOW()`,
    [
      newId(),
      userId,
      input.deviceId,
      input.productId ?? null,
      input.pathHash,
      input.name.slice(0, 200),
      input.kicadVersion ?? null,
      counts.sheets ?? 0,
      counts.components ?? 0,
      counts.nets ?? 0,
      projectionJson,
    ],
  );

  const [rows] = await pool.execute<EdaProjectRow[]>(
    "SELECT * FROM eda_projects WHERE device_id = ? AND path_hash = ?",
    [input.deviceId, input.pathHash],
  );
  return rows[0];
}

export async function listEdaProjects(
  userId: number,
  deviceId?: string,
): Promise<EdaProjectRow[]> {
  const pool = getPool();
  const [rows] = deviceId
    ? await pool.execute<EdaProjectRow[]>(
        `SELECT id, user_id, device_id, product_id, auto_apply, path_hash, name, kicad_version,
                sheet_count, component_count, net_count, last_opened_at, created_at
           FROM eda_projects WHERE user_id = ? AND device_id = ?
          ORDER BY last_opened_at DESC`,
        [userId, deviceId],
      )
    : await pool.execute<EdaProjectRow[]>(
        `SELECT id, user_id, device_id, product_id, auto_apply, path_hash, name, kicad_version,
                sheet_count, component_count, net_count, last_opened_at, created_at
           FROM eda_projects WHERE user_id = ?
          ORDER BY last_opened_at DESC`,
        [userId],
      );
  return rows;
}

/** 产品页只取该产品关联的 EDA 工程，避免全量拉取后再在前端过滤 */
export async function listEdaProjectsByProduct(
  userId: number,
  productId: number,
): Promise<EdaProjectRow[]> {
  const [rows] = await getPool().execute<EdaProjectRow[]>(
    `SELECT id, user_id, device_id, product_id, auto_apply, path_hash, name, kicad_version,
            sheet_count, component_count, net_count, last_opened_at, created_at
       FROM eda_projects WHERE user_id = ? AND product_id = ?
      ORDER BY last_opened_at DESC`,
    [userId, productId],
  );
  return rows;
}

export async function setEdaProjectProduct(  userId: number,
  projectId: string,
  productId: number | null,
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    "UPDATE eda_projects SET product_id = ? WHERE id = ? AND user_id = ?",
    [productId, projectId, userId],
  );
  return result.affectedRows > 0;
}

export async function setEdaProjectAutoApply(
  userId: number,
  projectId: string,
  autoApply: boolean,
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    "UPDATE eda_projects SET auto_apply = ? WHERE id = ? AND user_id = ?",
    [autoApply ? 1 : 0, projectId, userId],
  );
  return result.affectedRows > 0;
}

export async function getEdaProject(
  userId: number,
  projectId: string,
): Promise<EdaProjectRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaProjectRow[]>(
    "SELECT * FROM eda_projects WHERE id = ? AND user_id = ?",
    [projectId, userId],
  );
  return rows[0] ?? null;
}

export async function deleteEdaProject(userId: number, projectId: string): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    "DELETE FROM eda_projects WHERE id = ? AND user_id = ?",
    [projectId, userId],
  );
  return result.affectedRows > 0;
}
