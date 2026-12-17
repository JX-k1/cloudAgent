import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

export interface HardwareArtifactRow {
  id: number;
  design_id: number;
  type: string;
  filename: string;
  storage_key: string;
  sha256: string;
  size: number;
  created_at: string;
}

export interface HardwareArtifactInput {
  designId: number;
  type: string;
  filename: string;
  storageKey: string;
  sha256: string;
  size: number;
}

export async function createHardwareArtifact(
  input: HardwareArtifactInput,
  db: Pick<import("mysql2/promise").Pool, "execute"> = getPool(),
): Promise<HardwareArtifactRow> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO hardware_artifacts (design_id, type, filename, storage_key, sha256, size)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [input.designId, input.type, input.filename, input.storageKey, input.sha256, input.size],
  );
  const [rows] = await db.execute(
    `SELECT * FROM hardware_artifacts WHERE id = ?`,
    [result.insertId],
  );
  return (rows as HardwareArtifactRow[])[0];
}

export async function listHardwareArtifacts(designId: number): Promise<HardwareArtifactRow[]> {
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_artifacts WHERE design_id = ? ORDER BY created_at DESC, id DESC`,
    [designId],
  );
  return rows as HardwareArtifactRow[];
}

export async function getHardwareArtifactForUser(
  userId: number,
  artifactId: number,
): Promise<HardwareArtifactRow | null> {
  const [rows] = await getPool().execute(
    `SELECT a.*
       FROM hardware_artifacts a
       JOIN hardware_designs d ON d.id = a.design_id
       JOIN hardware_projects p ON p.id = d.project_id
      WHERE a.id = ? AND p.user_id = ? AND p.status <> 'archived'`,
    [artifactId, userId],
  );
  return (rows as HardwareArtifactRow[])[0] || null;
}
