import crypto from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export const DEFAULT_SMS_API_URL = "https://api.ihuyi.com/sms/Submit.json";

export interface SmsSettingsRow {
  id: number;
  enabled: number;
  api_id: string;
  api_key: string;
  api_url: string;
  code_secret: string;
  code_ttl_seconds: number;
  code_cooldown_seconds: number;
  updated_at: string;
}

export interface SmsSettingsInput {
  enabled?: boolean;
  apiId?: string;
  apiKey?: string | null;
  apiUrl?: string;
  codeSecret?: string | null;
  codeTtlSeconds?: number;
  codeCooldownSeconds?: number;
}

function generateSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

export async function ensureSmsSettings(): Promise<void> {
  const pool = getPool();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM sms_settings WHERE id = 1`,
  );
  if (rows.length === 0) {
    await pool.execute(
      `INSERT IGNORE INTO sms_settings
        (id, enabled, api_id, api_key, api_url, code_secret, code_ttl_seconds, code_cooldown_seconds)
       VALUES (1, 1, '', '', ?, ?, 600, 60)`,
      [DEFAULT_SMS_API_URL, generateSecret()],
    );
  }

  const [current] = await pool.query<RowDataPacket[]>(
    `SELECT code_secret FROM sms_settings WHERE id = 1`,
  );
  if (current.length && !current[0].code_secret) {
    await pool.execute(
      `UPDATE sms_settings SET code_secret = ? WHERE id = 1`,
      [generateSecret()],
    );
  }
}

export async function getSmsSettings(): Promise<SmsSettingsRow> {
  await ensureSmsSettings();
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM sms_settings WHERE id = 1`,
  );
  const row = (rows as SmsSettingsRow[])[0];
  if (!row) throw new Error("短信配置不存在");
  return row;
}

export async function updateSmsSettings(
  input: SmsSettingsInput,
): Promise<SmsSettingsRow> {
  const current = await getSmsSettings();
  const enabled =
    input.enabled === undefined ? current.enabled : input.enabled ? 1 : 0;
  const apiId =
    input.apiId === undefined ? current.api_id : String(input.apiId).trim();
  const apiKey =
    input.apiKey === undefined || input.apiKey === null
      ? current.api_key
      : String(input.apiKey).trim();
  const apiUrl =
    input.apiUrl === undefined
      ? current.api_url
      : String(input.apiUrl).trim();
  const codeSecret =
    input.codeSecret === undefined || input.codeSecret === null || !input.codeSecret
      ? current.code_secret
      : String(input.codeSecret).trim();
  const ttl =
    input.codeTtlSeconds === undefined
      ? current.code_ttl_seconds
      : input.codeTtlSeconds;
  const cooldown =
    input.codeCooldownSeconds === undefined
      ? current.code_cooldown_seconds
      : input.codeCooldownSeconds;

  await getPool().execute(
    `UPDATE sms_settings
        SET enabled = ?, api_id = ?, api_key = ?, api_url = ?,
            code_secret = ?, code_ttl_seconds = ?, code_cooldown_seconds = ?
      WHERE id = 1`,
    [enabled, apiId, apiKey, apiUrl, codeSecret, ttl, cooldown],
  );
  return getSmsSettings();
}
