import mysql from "mysql2/promise";
import { getPool } from "./connection";

export interface ModuleChipRow {
  id: number;
  name: string;
  type: "module" | "chip";
  environment_id: string | null;
  description: string | null;
  capabilities_json: unknown;
  constraints_json: unknown;
  keywords: string | null;
  priority: number;
  enabled: number;
  cost_level: string | null;
  lifecycle: string | null;
  sort_order: number;
  created_at: string;
}

export interface ModuleChipInput {
  name: string;
  type: "module" | "chip";
  environment_id?: string | null;
  description?: string | null;
  capabilities_json?: unknown;
  constraints_json?: unknown;
  keywords?: string | null;
  priority?: number;
  enabled?: number | boolean;
  cost_level?: string | null;
  lifecycle?: string | null;
  sort_order?: number;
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

export async function listModuleChips(): Promise<ModuleChipRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM module_chips ORDER BY type ASC, priority ASC, sort_order ASC",
  );
  return rows as ModuleChipRow[];
}

export async function listEnabledModuleChips(): Promise<ModuleChipRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM module_chips WHERE enabled = 1 ORDER BY type ASC, priority ASC, sort_order ASC",
  );
  return rows as ModuleChipRow[];
}

export async function getModuleChipById(id: number): Promise<ModuleChipRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM module_chips WHERE id = ?",
    [id],
  );
  const list = rows as ModuleChipRow[];
  return list.length > 0 ? list[0] : null;
}

export async function getModuleChipByName(name: string): Promise<ModuleChipRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM module_chips WHERE name = ?",
    [name],
  );
  const list = rows as ModuleChipRow[];
  return list.length > 0 ? list[0] : null;
}

export async function createModuleChip(
  params: ModuleChipInput,
): Promise<ModuleChipRow> {
  const pool = getPool();
  const [result] = await pool.execute(
    `INSERT INTO module_chips
       (name, type, environment_id, description, capabilities_json, constraints_json,
        keywords, priority, enabled, cost_level, lifecycle, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.name,
      params.type,
      params.environment_id || null,
      params.description || null,
      serializeJson(params.capabilities_json),
      serializeJson(params.constraints_json),
      params.keywords || null,
      params.priority ?? 100,
      normalizeEnabled(params.enabled),
      params.cost_level || null,
      params.lifecycle || null,
      params.sort_order ?? 0,
    ],
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  const [rows] = await pool.execute(
    "SELECT * FROM module_chips WHERE id = ?",
    [insertId],
  );
  return (rows as ModuleChipRow[])[0];
}

export async function updateModuleChip(
  id: number,
  params: Partial<ModuleChipInput>,
): Promise<boolean> {
  const pool = getPool();
  const sets: string[] = [];
  const values: any[] = [];

  if (params.name !== undefined) { sets.push("name = ?"); values.push(params.name); }
  if (params.type !== undefined) { sets.push("type = ?"); values.push(params.type); }
  if (params.environment_id !== undefined) {
    sets.push("environment_id = ?");
    values.push(params.environment_id || null);
  }
  if (params.description !== undefined) {
    sets.push("description = ?");
    values.push(params.description || null);
  }
  if (params.capabilities_json !== undefined) {
    sets.push("capabilities_json = ?");
    values.push(serializeJson(params.capabilities_json));
  }
  if (params.constraints_json !== undefined) {
    sets.push("constraints_json = ?");
    values.push(serializeJson(params.constraints_json));
  }
  if (params.keywords !== undefined) {
    sets.push("keywords = ?");
    values.push(params.keywords || null);
  }
  if (params.priority !== undefined) {
    sets.push("priority = ?");
    values.push(params.priority);
  }
  if (params.enabled !== undefined) {
    sets.push("enabled = ?");
    values.push(normalizeEnabled(params.enabled));
  }
  if (params.cost_level !== undefined) {
    sets.push("cost_level = ?");
    values.push(params.cost_level || null);
  }
  if (params.lifecycle !== undefined) {
    sets.push("lifecycle = ?");
    values.push(params.lifecycle || null);
  }
  if (params.sort_order !== undefined) {
    sets.push("sort_order = ?");
    values.push(params.sort_order);
  }

  if (sets.length === 0) return true;
  values.push(id);

  const [r] = await pool.execute(
    `UPDATE module_chips SET ${sets.join(", ")} WHERE id = ?`,
    values,
  );
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}

export async function deleteModuleChip(id: number): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute("DELETE FROM module_chips WHERE id = ?", [id]);
  return (r as mysql.ResultSetHeader).affectedRows > 0;
}
