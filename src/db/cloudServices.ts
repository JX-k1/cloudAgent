import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

export interface CloudServiceRow {
  id: number;
  code: string;
  name: string;
  description: string | null;
  capabilities_json: unknown;
  constraints_json: unknown;
  keywords: string | null;
  priority: number;
  enabled: number;
  docs_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface CloudServiceInput {
  code: string;
  name: string;
  description?: string | null;
  capabilities_json?: unknown;
  constraints_json?: unknown;
  keywords?: string | null;
  priority?: number;
  enabled?: number | boolean;
  docs_url?: string | null;
}

function serializeJson(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") {
    const text = value.trim();
    return text || null;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

function normalizeEnabled(value: unknown): number {
  if (value === false || value === 0 || value === "0") return 0;
  return 1;
}

export async function listCloudServices(): Promise<CloudServiceRow[]> {
  const [rows] = await getPool().execute(
    "SELECT * FROM cloud_services ORDER BY priority ASC, id ASC",
  );
  return rows as CloudServiceRow[];
}

export async function listEnabledCloudServices(): Promise<CloudServiceRow[]> {
  const [rows] = await getPool().execute(
    "SELECT * FROM cloud_services WHERE enabled = 1 ORDER BY priority ASC, id ASC",
  );
  return rows as CloudServiceRow[];
}

export async function getCloudServiceById(id: number): Promise<CloudServiceRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM cloud_services WHERE id = ?",
    [id],
  );
  return (rows as CloudServiceRow[])[0] || null;
}

export async function getCloudServiceByCode(code: string): Promise<CloudServiceRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM cloud_services WHERE code = ?",
    [code],
  );
  return (rows as CloudServiceRow[])[0] || null;
}

export async function createCloudService(
  input: CloudServiceInput,
): Promise<CloudServiceRow> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO cloud_services
       (code, name, description, capabilities_json, constraints_json,
        keywords, priority, enabled, docs_url)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.code,
      input.name,
      input.description || null,
      serializeJson(input.capabilities_json),
      serializeJson(input.constraints_json),
      input.keywords || null,
      input.priority ?? 100,
      normalizeEnabled(input.enabled),
      input.docs_url || null,
    ],
  );
  const created = await getCloudServiceById(result.insertId);
  if (!created) throw new Error("云服务创建失败");
  return created;
}

export async function updateCloudService(
  id: number,
  input: Partial<CloudServiceInput>,
): Promise<CloudServiceRow | null> {
  const sets: string[] = [];
  const values: any[] = [];

  if (input.code !== undefined) { sets.push("code = ?"); values.push(input.code); }
  if (input.name !== undefined) { sets.push("name = ?"); values.push(input.name); }
  if (input.description !== undefined) {
    sets.push("description = ?");
    values.push(input.description || null);
  }
  if (input.capabilities_json !== undefined) {
    sets.push("capabilities_json = ?");
    values.push(serializeJson(input.capabilities_json));
  }
  if (input.constraints_json !== undefined) {
    sets.push("constraints_json = ?");
    values.push(serializeJson(input.constraints_json));
  }
  if (input.keywords !== undefined) {
    sets.push("keywords = ?");
    values.push(input.keywords || null);
  }
  if (input.priority !== undefined) {
    sets.push("priority = ?");
    values.push(input.priority);
  }
  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    values.push(normalizeEnabled(input.enabled));
  }
  if (input.docs_url !== undefined) {
    sets.push("docs_url = ?");
    values.push(input.docs_url || null);
  }

  if (!sets.length) return getCloudServiceById(id);
  values.push(id);
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE cloud_services SET ${sets.join(", ")} WHERE id = ?`,
    values,
  );
  if (result.affectedRows === 0) return getCloudServiceById(id);
  return getCloudServiceById(id);
}

export async function deleteCloudService(id: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM cloud_services WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}
