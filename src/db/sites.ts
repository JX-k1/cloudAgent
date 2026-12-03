import { getPool } from "./connection";
import type { SiteRow } from "../types";

export async function listSites(page: number = 1, pageSize: number = 20, keyword: string = ""): Promise<{ list: SiteRow[]; total: number }> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const like = `%${keyword}%`;
  const where = keyword ? `WHERE name LIKE ? OR omnihil_url LIKE ?` : "";
  const params: string[] = keyword ? [like, like] : [];

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) as total FROM sites ${where}`, params) as any;
  const [rows] = await pool.query(`SELECT * FROM sites ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
  return { list: rows as SiteRow[], total: total as number };
}

export async function getSite(id: number): Promise<SiteRow | null> {
  const pool = getPool();
  const [rows] = await pool.query("SELECT * FROM sites WHERE id = ?", [id]);
  return (rows as SiteRow[])[0] || null;
}

export async function getSiteCount(): Promise<number> {
  const pool = getPool();
  const [[{ total }]] = await pool.query("SELECT COUNT(*) as total FROM sites") as any;
  return total as number;
}

export async function createSite(name: string, omnihilUrl: string, omnihilApikey: string): Promise<SiteRow> {
  const pool = getPool();
  const [result] = await pool.query(
    "INSERT INTO sites (name, omnihil_url, omnihil_apikey) VALUES (?, ?, ?)",
    [name, omnihilUrl, omnihilApikey]
  );
  return (await getSite((result as any).insertId))!;
}

export async function updateSite(id: number, fields: { name?: string; omnihil_url?: string; omnihil_apikey?: string; status?: string; last_check_at?: string }): Promise<boolean> {
  const pool = getPool();
  const sets: string[] = [];
  const params: any[] = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined) { sets.push(`${k} = ?`); params.push(v); }
  }
  if (!sets.length) return false;
  params.push(id);
  const [result] = await pool.query(`UPDATE sites SET ${sets.join(", ")} WHERE id = ?`, params);
  return (result as any).affectedRows > 0;
}

export async function deleteSite(id: number): Promise<boolean> {
  const pool = getPool();
  const [result] = await pool.query("DELETE FROM sites WHERE id = ?", [id]);
  return (result as any).affectedRows > 0;
}

export async function ensureDefaultSite(name: string, url: string, apikey: string): Promise<void> {
  const pool = getPool();
  const [rows] = await pool.query("SELECT id FROM sites WHERE omnihil_url = ?", [url]);
  if ((rows as any[]).length === 0) {
    await pool.query("INSERT INTO sites (name, omnihil_url, omnihil_apikey, status) VALUES (?, ?, ?, 'connected')", [name, url, apikey]);
  }
}
