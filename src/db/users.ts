import crypto from "crypto";
import mysql from "mysql2/promise";
import { getPool } from "./connection";
import type { UserRow } from "../types";

const SALT_LENGTH = 16;
const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SALT_LENGTH).toString("hex");
  const hash = crypto.scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  const verify = crypto.scryptSync(password, salt, KEY_LENGTH).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(verify));
}

export async function registerUser(
  username: string,
  password: string,
  isAdmin?: boolean,
  phone: string | null = null,
): Promise<UserRow> {
  const pool = getPool();
  const passwordHash = hashPassword(password);

  // 未显式指定角色时，沿用“首个注册用户自动成为管理员”的引导逻辑
  let admin: boolean;
  if (isAdmin === undefined) {
    const [countResult] = await pool.query("SELECT COUNT(*) as cnt FROM users");
    admin = ((countResult as { cnt: number }[])[0].cnt) === 0;
  } else {
    admin = isAdmin;
  }

  const [result] = await pool.execute(
    "INSERT INTO users (username, phone, password_hash, is_admin) VALUES (?, ?, ?, ?)",
    [username, phone || null, passwordHash, admin ? 1 : 0]
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  const [rows] = await pool.execute(
    "SELECT * FROM users WHERE id = ?",
    [insertId]
  );
  return (rows as UserRow[])[0];
}

export async function countAdmins(): Promise<number> {
  const pool = getPool();
  const [rows] = await pool.query(
    "SELECT COUNT(*) as cnt FROM users WHERE is_admin = 1"
  );
  return (rows as { cnt: number }[])[0].cnt;
}

export async function setUserAdmin(
  id: number,
  isAdmin: boolean
): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.execute(
    "UPDATE users SET is_admin = ? WHERE id = ?",
    [isAdmin ? 1 : 0, id]
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function findUserByUsername(
  username: string
): Promise<UserRow | undefined> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM users WHERE username = ?",
    [username]
  );
  const list = rows as UserRow[];
  return list.length > 0 ? list[0] : undefined;
}

export async function findUserByPhone(
  phone: string
): Promise<UserRow | undefined> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM users WHERE phone = ? LIMIT 1",
    [phone]
  );
  const list = rows as UserRow[];
  return list.length > 0 ? list[0] : undefined;
}

export async function findUserById(
  id: number
): Promise<UserRow | undefined> {
  const pool = getPool();
  const [rows] = await pool.execute(
    "SELECT * FROM users WHERE id = ?",
    [id]
  );
  const list = rows as UserRow[];
  return list.length > 0 ? list[0] : undefined;
}

export async function loginUserByPhone(
  phone: string,
  password: string
): Promise<UserRow | null> {
  const user = await findUserByPhone(phone);
  if (!user) return null;
  if (!verifyPassword(password, user.password_hash)) return null;
  return user;
}

/**
 * 兼容旧账号：优先手机号，其次用户名；用户名仅用于没有手机号的迁移前账号。
 * 新注册账号必须使用手机号登录。
 */
export async function loginUser(
  identifier: string,
  password: string
): Promise<UserRow | null> {
  const byPhone = await findUserByPhone(identifier);
  if (byPhone) {
    return verifyPassword(password, byPhone.password_hash) ? byPhone : null;
  }
  const byName = await findUserByUsername(identifier);
  if (!byName || byName.phone) return null;
  return verifyPassword(password, byName.password_hash) ? byName : null;
}

/**
 * 管理员登录允许手机号或用户名；用于兼容迁移前的管理员账号。
 */
export async function loginUserByIdentifier(
  identifier: string,
  password: string
): Promise<UserRow | null> {
  const user =
    (await findUserByPhone(identifier)) || (await findUserByUsername(identifier));
  if (!user) return null;
  return verifyPassword(password, user.password_hash) ? user : null;
}

export async function updateUserProfile(
  id: number,
  input: { username: string; phone: string | null },
): Promise<boolean> {
  const [result] = await getPool().execute(
    "UPDATE users SET username = ?, phone = ? WHERE id = ?",
    [input.username, input.phone || null, id],
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateUserPasswordByPhone(
  phone: string,
  newPassword: string,
): Promise<boolean> {
  const [result] = await getPool().execute(
    "UPDATE users SET password_hash = ? WHERE phone = ?",
    [hashPassword(newPassword), phone],
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function updateUserPasswordById(
  id: number,
  newPassword: string,
): Promise<boolean> {
  const [result] = await getPool().execute(
    "UPDATE users SET password_hash = ? WHERE id = ?",
    [hashPassword(newPassword), id],
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}
