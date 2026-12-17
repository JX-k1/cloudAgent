// 执行后端注册表 DAO。
//
// SF 执行后端的注册/投影表：
// 若把 SF 塞进 sites 会静默抢占默认执行器。这里用显式 is_default。

import { getPool } from "./connection";

export type ExecutorBackendKind = "sf";

export interface ExecutorBackendOptions {
  /** 轮询间隔（毫秒），供管理台展示当前生效值 */
  pollIntervalMs?: number;
  [key: string]: unknown;
}

export interface ExecutorBackendRow {
  id: number;
  kind: ExecutorBackendKind;
  name: string;
  base_url: string;
  api_key_cipher: Buffer | null;
  ingress_token_cipher: Buffer | null;
  integration_id: string | null;
  options_json: ExecutorBackendOptions | null;
  status: string;
  is_default: number;
  last_check_at: string | null;
  created_at: string;
  updated_at: string;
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

function normalize(row: any): ExecutorBackendRow {
  return {
    ...row,
    options_json: parseJson<ExecutorBackendOptions | null>(row.options_json, null),
  };
}

export async function getDefaultBackend(
  kind: ExecutorBackendKind,
): Promise<ExecutorBackendRow | null> {
  const pool = getPool();
  const [rows] = await pool.query(
    `SELECT * FROM executor_backends WHERE kind = ? ORDER BY is_default DESC, id ASC LIMIT 1`,
    [kind],
  );
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

export async function listBackends(kind?: ExecutorBackendKind): Promise<ExecutorBackendRow[]> {
  const pool = getPool();
  const [rows] = kind
    ? await pool.query(`SELECT * FROM executor_backends WHERE kind = ? ORDER BY id ASC`, [kind])
    : await pool.query(`SELECT * FROM executor_backends ORDER BY kind, id`);
  return (rows as any[]).map(normalize);
}

export interface UpsertBackendInput {
  kind: ExecutorBackendKind;
  name: string;
  baseUrl: string;
  apiKeyCipher?: Buffer | null;
  ingressTokenCipher?: Buffer | null;
  integrationId?: string | null;
  options?: ExecutorBackendOptions | null;
  status?: string;
  isDefault?: boolean;
}

/**
 * 幂等写入默认后端：同 kind + base_url 已存在则更新（不覆盖未传的密钥），
 * 否则新建；isDefault 时把同 kind 的其他行降级。
 */
export async function ensureDefaultBackend(input: UpsertBackendInput): Promise<ExecutorBackendRow> {
  const pool = getPool();
  const [existing] = await pool.query(
    `SELECT * FROM executor_backends WHERE kind = ? AND base_url = ? LIMIT 1`,
    [input.kind, input.baseUrl],
  );
  const current = (existing as any[])[0];

  if (current) {
    const sets: string[] = ["name = ?", "options_json = ?", "status = ?"];
    const params: any[] = [
      input.name,
      input.options === undefined ? current.options_json : JSON.stringify(input.options),
      input.status ?? current.status,
    ];
    if (input.apiKeyCipher !== undefined) {
      sets.push("api_key_cipher = ?");
      params.push(input.apiKeyCipher);
    }
    if (input.ingressTokenCipher !== undefined) {
      sets.push("ingress_token_cipher = ?");
      params.push(input.ingressTokenCipher);
    }
    if (input.integrationId !== undefined) {
      sets.push("integration_id = ?");
      params.push(input.integrationId);
    }
    if (input.isDefault) sets.push("is_default = 1");
    params.push(current.id);
    await pool.execute(`UPDATE executor_backends SET ${sets.join(", ")} WHERE id = ?`, params);
    if (input.isDefault) {
      await pool.execute(
        `UPDATE executor_backends SET is_default = 0 WHERE kind = ? AND id <> ?`,
        [input.kind, current.id],
      );
    }
    return (await getDefaultBackend(input.kind))!;
  }

  await pool.execute(
    `INSERT INTO executor_backends
       (kind, name, base_url, api_key_cipher, ingress_token_cipher, integration_id, options_json, status, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.kind,
      input.name,
      input.baseUrl,
      input.apiKeyCipher ?? null,
      input.ingressTokenCipher ?? null,
      input.integrationId ?? null,
      input.options ? JSON.stringify(input.options) : null,
      input.status ?? "unknown",
      input.isDefault ? 1 : 0,
    ],
  );
  if (input.isDefault) {
    const created = await getDefaultBackend(input.kind);
    if (created) {
      await pool.execute(
        `UPDATE executor_backends SET is_default = 0 WHERE kind = ? AND id <> ?`,
        [input.kind, created.id],
      );
    }
  }
  return (await getDefaultBackend(input.kind))!;
}

export async function touchBackendStatus(
  id: number,
  status: string,
): Promise<void> {
  const pool = getPool();
  await pool.execute(`UPDATE executor_backends SET status = ?, last_check_at = NOW() WHERE id = ?`, [
    status,
    id,
  ]);
}
