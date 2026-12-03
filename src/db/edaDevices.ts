// EDA connector devices and one-time pairing codes.
//
// Security notes:
// - the device token is returned exactly once (claim) and only its SHA-256 is stored
// - the pairing code is stored hashed as well; the plaintext exists only in the UI
// - claim is a transaction with FOR UPDATE so a code can never be used twice

import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export type EdaDeviceStatus = "active" | "revoked";

export interface EdaDeviceRow extends RowDataPacket {
  id: string;
  user_id: number;
  name: string;
  platform: string | null;
  kicad_version: string | null;
  connector_version: string | null;
  status: EdaDeviceStatus;
  last_seen_at: string | null;
  created_at: string;
}

export interface EdaPairingRow extends RowDataPacket {
  id: string;
  user_id: number;
  device_name: string;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}

export interface ClaimedDevice {
  device: EdaDeviceRow;
  token: string;
}

const PAIRING_TTL_MINUTES = 10;
// No 0/O/1/I: these are read aloud and typed by humans.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newId(): string {
  return crypto.randomBytes(13).toString("hex");
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function generatePairingCode(): string {
  let code = "";
  for (let i = 0; i < 8; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

export async function ensureEdaTables(): Promise<void> {
  const pool = getPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_devices (
      id CHAR(26) NOT NULL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      name VARCHAR(120) NOT NULL,
      platform VARCHAR(40) DEFAULT NULL,
      kicad_version VARCHAR(40) DEFAULT NULL,
      connector_version VARCHAR(20) DEFAULT NULL,
      token_hash CHAR(64) NOT NULL,
      status ENUM('active','revoked') NOT NULL DEFAULT 'active',
      last_seen_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      KEY idx_eda_devices_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_pairings (
      id CHAR(26) NOT NULL PRIMARY KEY,
      user_id BIGINT NOT NULL,
      device_name VARCHAR(120) NOT NULL,
      code_hash CHAR(64) NOT NULL,
      expires_at DATETIME NOT NULL,
      used_at DATETIME DEFAULT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_eda_pair_code (code_hash),
      KEY idx_eda_pair_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function createPairing(
  userId: number,
  deviceName: string,
): Promise<{ code: string; expiresAt: string }> {
  const pool = getPool();
  const code = generatePairingCode();
  const id = newId();

  await pool.execute(
    `INSERT INTO eda_pairings (id, user_id, device_name, code_hash, expires_at)
     VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))`,
    [id, userId, deviceName, sha256(code), PAIRING_TTL_MINUTES],
  );

  const [rows] = await pool.execute<EdaPairingRow[]>(
    "SELECT expires_at FROM eda_pairings WHERE id = ?",
    [id],
  );

  return { code, expiresAt: rows[0]?.expires_at ?? "" };
}

export interface ClaimMeta {
  name?: string;
  platform?: string;
  kicadVersion?: string;
  connectorVersion?: string;
}

export async function claimPairing(
  code: string,
  meta: ClaimMeta = {},
): Promise<ClaimedDevice | null> {
  if (!/^[A-Z2-9]{8}$/.test(code)) return null;

  const pool = getPool();
  const conn = await pool.getConnection();

  try {
    await conn.beginTransaction();

    const [rows] = await conn.execute<EdaPairingRow[]>(
      `SELECT * FROM eda_pairings
        WHERE code_hash = ? AND used_at IS NULL AND expires_at > NOW()
        FOR UPDATE`,
      [sha256(code)],
    );
    const pairing = rows[0];
    if (!pairing) {
      await conn.rollback();
      return null;
    }

    await conn.execute("UPDATE eda_pairings SET used_at = NOW() WHERE id = ?", [pairing.id]);

    const id = newId();
    const token = crypto.randomBytes(32).toString("hex");
    const name = (meta.name || pairing.device_name || "KiCad 连接器").slice(0, 120);

    await conn.execute<ResultSetHeader>(
      `INSERT INTO eda_devices
         (id, user_id, name, platform, kicad_version, connector_version, token_hash, status, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NOW())`,
      [
        id,
        pairing.user_id,
        name,
        meta.platform?.slice(0, 40) ?? null,
        meta.kicadVersion?.slice(0, 40) ?? null,
        meta.connectorVersion?.slice(0, 20) ?? null,
        sha256(token),
      ],
    );

    await conn.commit();

    const device: EdaDeviceRow = {
      id,
      user_id: pairing.user_id,
      name,
      platform: meta.platform ?? null,
      kicad_version: meta.kicadVersion ?? null,
      connector_version: meta.connectorVersion ?? null,
      status: "active",
      last_seen_at: null,
      created_at: new Date().toISOString(),
    } as EdaDeviceRow;

    return { device, token };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

export async function authenticateDevice(
  deviceId: string,
  token: string,
): Promise<EdaDeviceRow | null> {
  if (!deviceId || !token) return null;

  const pool = getPool();
  const [rows] = await pool.execute<EdaDeviceRow[]>(
    "SELECT * FROM eda_devices WHERE id = ? AND status = 'active'",
    [deviceId],
  );
  const device = rows[0];
  if (!device) return null;

  // Compare fixed-length digests in constant time.
  const expected = Buffer.from(device.token_hash, "hex");
  const actual = Buffer.from(sha256(token), "hex");
  if (expected.length !== actual.length) return null;
  if (!crypto.timingSafeEqual(expected, actual)) return null;
  return device;
}

export async function listDevices(userId: number): Promise<EdaDeviceRow[]> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaDeviceRow[]>(
    `SELECT id, user_id, name, platform, kicad_version, connector_version, status, last_seen_at, created_at
       FROM eda_devices WHERE user_id = ? ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

export async function getDevice(userId: number, deviceId: string): Promise<EdaDeviceRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute<EdaDeviceRow[]>(
    "SELECT * FROM eda_devices WHERE id = ? AND user_id = ?",
    [deviceId, userId],
  );
  return rows[0] ?? null;
}

export async function touchDevice(
  deviceId: string,
  meta: { platform?: string; kicadVersion?: string; connectorVersion?: string } = {},
): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `UPDATE eda_devices
        SET last_seen_at = NOW(),
            platform = COALESCE(?, platform),
            kicad_version = COALESCE(?, kicad_version),
            connector_version = COALESCE(?, connector_version)
      WHERE id = ?`,
    [
      meta.platform?.slice(0, 40) ?? null,
      meta.kicadVersion?.slice(0, 40) ?? null,
      meta.connectorVersion?.slice(0, 20) ?? null,
      deviceId,
    ],
  );
}

export async function revokeDevice(userId: number, deviceId: string): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    "UPDATE eda_devices SET status = 'revoked' WHERE id = ? AND user_id = ?",
    [deviceId, userId],
  );
  return result.affectedRows > 0;
}

export async function deleteRevokedDevice(
  userId: number,
  deviceId: string,
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute<ResultSetHeader>(
    "DELETE FROM eda_devices WHERE id = ? AND user_id = ? AND status = 'revoked'",
    [deviceId, userId],
  );
  return result.affectedRows > 0;
}
