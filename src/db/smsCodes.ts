import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export type SmsPurpose = "register" | "reset_password";

export interface SmsCodeRow {
  id: number;
  phone: string;
  purpose: SmsPurpose;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  attempts: number;
  request_ip: string | null;
  created_at: string;
  expired: number;
}

export async function createSmsCode(input: {
  phone: string;
  purpose: SmsPurpose;
  codeHash: string;
  expiresAt: Date;
  requestIp: string | null;
}): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `INSERT INTO sms_verification_codes
      (phone, purpose, code_hash, expires_at, request_ip)
     VALUES (?, ?, ?, ?, ?)`,
    [input.phone, input.purpose, input.codeHash, input.expiresAt, input.requestIp],
  );
}

export async function getLatestSmsCode(
  phone: string,
  purpose: SmsPurpose,
): Promise<SmsCodeRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT *, (expires_at <= NOW()) AS expired
       FROM sms_verification_codes
      WHERE phone = ? AND purpose = ?
      ORDER BY id DESC
      LIMIT 1`,
    [phone, purpose],
  );
  return (rows as SmsCodeRow[])[0] || null;
}

export async function countSmsCodesForPhoneSince(
  phone: string,
  since: Date,
): Promise<number> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM sms_verification_codes
      WHERE phone = ? AND created_at >= ?`,
    [phone, since],
  );
  return Number((rows[0] as { total?: number })?.total || 0);
}

export async function countSmsCodesForIpSince(
  ip: string,
  since: Date,
): Promise<number> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM sms_verification_codes
      WHERE request_ip = ? AND created_at >= ?`,
    [ip, since],
  );
  return Number((rows[0] as { total?: number })?.total || 0);
}

export async function markSmsCodeUsed(id: number): Promise<void> {
  await getPool().execute(
    `UPDATE sms_verification_codes SET used_at = NOW() WHERE id = ?`,
    [id],
  );
}

export async function incrementSmsCodeAttempts(id: number): Promise<number> {
  const pool = getPool();
  await pool.execute(
    `UPDATE sms_verification_codes SET attempts = attempts + 1 WHERE id = ?`,
    [id],
  );
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT attempts FROM sms_verification_codes WHERE id = ?`,
    [id],
  );
  return Number((rows[0] as { attempts?: number })?.attempts || 0);
}

export async function pruneSmsCodes(): Promise<void> {
  await getPool().execute(
    `DELETE FROM sms_verification_codes
      WHERE created_at < DATE_SUB(NOW(), INTERVAL 2 DAY)`,
  );
}
