// cloudAgent 用户 ↔ Software Factory 工作区/密钥的绑定 DAO。
//
// 安全约定：key_cipher 是密文（AES-256-GCM），DAO 层只做存取，
// 不负责加解密；对外接口只暴露 key_prefix。

import type { ResultSetHeader } from "mysql2";

import { getPool } from "./connection";

export type SfBindingState = "active" | "disabled" | "error";

export interface SfProjectEntry {
  project_id: string;
  lead_agent_id?: string;
  /** 协作交付默认指派的实施 Agent */
  impl_agent_id?: string;
  /** 项目总指挥（foreman / intakeAgentId）：计划模式拆解任务的角色 */
  coordinator_agent_id?: string;
}

export interface SfBindingRow {
  user_id: number;
  backend_id: number;
  sf_user_id: string;
  factory_id: string;
  default_project_id: string;
  project_map: Record<string, SfProjectEntry> | null;
  key_id: string | null;
  key_cipher: Buffer | null;
  key_prefix: string | null;
  scopes_json: string[] | null;
  state: SfBindingState;
  provisioned_at: string | null;
  rotated_at: string | null;
  last_checked_at: string | null;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

function normalize(row: any): SfBindingRow {
  return {
    user_id: Number(row.user_id),
    backend_id: Number(row.backend_id),
    sf_user_id: String(row.sf_user_id),
    factory_id: String(row.factory_id),
    default_project_id: String(row.default_project_id),
    project_map: parseJson<Record<string, SfProjectEntry> | null>(row.project_map, null),
    key_id: row.key_id ?? null,
    key_cipher: row.key_cipher ?? null,
    key_prefix: row.key_prefix ?? null,
    scopes_json: parseJson<string[] | null>(row.scopes_json, null),
    state: (row.state as SfBindingState) || "active",
    provisioned_at: row.provisioned_at ?? null,
    rotated_at: row.rotated_at ?? null,
    last_checked_at: row.last_checked_at ?? null,
  };
}

export async function getSfBinding(userId: number): Promise<SfBindingRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(`SELECT * FROM sf_bindings WHERE user_id = ? LIMIT 1`, [userId]);
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

export async function getSfBindingBySfUser(sfUserId: string): Promise<SfBindingRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(`SELECT * FROM sf_bindings WHERE sf_user_id = ? LIMIT 1`, [
    sfUserId,
  ]);
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

export async function listSfBindings(
  page: number,
  pageSize: number,
  keyword?: string,
): Promise<{ list: SfBindingRow[]; total: number }> {
  const pool = getPool();
  const offset = (Math.max(1, page) - 1) * pageSize;
  const kw = (keyword || "").trim();
  const where = kw ? `WHERE key_prefix LIKE ? OR sf_user_id LIKE ? OR CAST(user_id AS CHAR) = ?` : "";
  const params: any[] = kw ? [`%${kw}%`, `%${kw}%`, kw] : [];

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total FROM sf_bindings ${where}`,
    params,
  );
  const total = Number((countRows as any[])[0]?.total || 0);

  // LIMIT/OFFSET 用整数拼接：MySQL 8.0.22+ 的 prepared statement 不接受 double 类型的 LIMIT 参数
  const safeSize = Math.max(1, Math.floor(pageSize));
  const safeOffset = Math.max(0, Math.floor(offset));
  const [rows] = await pool.query(
    `SELECT * FROM sf_bindings ${where} ORDER BY user_id ASC LIMIT ${safeSize} OFFSET ${safeOffset}`,
    params,
  );
  return { list: (rows as any[]).map(normalize), total };
}

export interface UpsertSfBindingInput {
  userId: number;
  backendId: number;
  sfUserId: string;
  factoryId: string;
  defaultProjectId: string;
  projectMap?: Record<string, SfProjectEntry> | null;
  keyId?: string | null;
  keyCipher?: Buffer | null;
  keyPrefix?: string | null;
  scopes?: string[] | null;
  state?: SfBindingState;
}

/** 按 user_id 幂等写入（存在则更新 ID 与密钥，保留 project_map 中已缓存的 lead agent） */
export async function upsertSfBinding(input: UpsertSfBindingInput): Promise<SfBindingRow> {
  const pool = getPool();
  const existing = await getSfBinding(input.userId);
  const projectMap =
    input.projectMap === undefined ? existing?.project_map ?? null : input.projectMap;

  if (existing) {
    await pool.execute(
      `UPDATE sf_bindings
          SET backend_id = ?, sf_user_id = ?, factory_id = ?, default_project_id = ?,
              project_map = ?, key_id = ?, key_cipher = ?, key_prefix = ?, scopes_json = ?,
              state = ?, provisioned_at = COALESCE(provisioned_at, NOW())
        WHERE user_id = ?`,
      [
        input.backendId,
        input.sfUserId,
        input.factoryId,
        input.defaultProjectId,
        projectMap ? JSON.stringify(projectMap) : null,
        input.keyId ?? existing.key_id,
        input.keyCipher ?? existing.key_cipher,
        input.keyPrefix ?? existing.key_prefix,
        input.scopes ? JSON.stringify(input.scopes) : existing.scopes_json ? JSON.stringify(existing.scopes_json) : null,
        input.state ?? existing.state,
        input.userId,
      ],
    );
  } else {
    await pool.execute(
      `INSERT INTO sf_bindings
         (user_id, backend_id, sf_user_id, factory_id, default_project_id, project_map,
          key_id, key_cipher, key_prefix, scopes_json, state, provisioned_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        input.userId,
        input.backendId,
        input.sfUserId,
        input.factoryId,
        input.defaultProjectId,
        projectMap ? JSON.stringify(projectMap) : null,
        input.keyId ?? null,
        input.keyCipher ?? null,
        input.keyPrefix ?? null,
        input.scopes ? JSON.stringify(input.scopes) : null,
        input.state ?? "active",
      ],
    );
  }
  const saved = await getSfBinding(input.userId);
  if (!saved) throw new Error("写入 SF 绑定失败");
  return saved;
}

export async function updateSfBindingKey(
  userId: number,
  input: { keyId: string; keyPrefix: string; keyCipher: Buffer; scopes?: string[] | null },
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    `UPDATE sf_bindings
        SET key_id = ?, key_prefix = ?, key_cipher = ?, scopes_json = ?, rotated_at = NOW(), state = 'active'
      WHERE user_id = ?`,
    [
      input.keyId,
      input.keyPrefix,
      input.keyCipher,
      input.scopes ? JSON.stringify(input.scopes) : null,
      userId,
    ],
  );
  return (r as ResultSetHeader).affectedRows > 0;
}

export async function updateSfBindingProjects(
  userId: number,
  projectMap: Record<string, SfProjectEntry>,
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(`UPDATE sf_bindings SET project_map = ? WHERE user_id = ?`, [
    JSON.stringify(projectMap),
    userId,
  ]);
  return (r as ResultSetHeader).affectedRows > 0;
}

export async function setSfBindingState(
  userId: number,
  state: SfBindingState,
): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(`UPDATE sf_bindings SET state = ? WHERE user_id = ?`, [
    state,
    userId,
  ]);
  return (r as ResultSetHeader).affectedRows > 0;
}

export async function touchSfBindingChecked(userId: number): Promise<void> {
  const pool = getPool();
  await pool.execute(`UPDATE sf_bindings SET last_checked_at = NOW() WHERE user_id = ?`, [userId]);
}
