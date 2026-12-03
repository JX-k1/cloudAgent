import mysql from "mysql2/promise";
import { getPool } from "./connection";

export const MAX_VERSION_LENGTH = 30;
export const MAX_VERSION_TITLE_LENGTH = 120;
export const MAX_VERSION_CONTENT_LENGTH = 10000;

export interface VersionUpdateRow {
  id: number;
  version: string;
  title: string;
  content: string;
  published_at: string;
  remind_from: string | null;
  remind_until: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
  /** 查询时附带：当前是否处于提醒有效期（1/0） */
  remind_active?: number;
  /** 管理后台查询时附带：已提醒用户数 */
  ack_count?: number;
}

export interface VersionUpdateInput {
  version?: string;
  title?: string;
  content?: string;
  publishedAt?: string | null;
  remindFrom?: string | null;
  remindUntil?: string | null;
  enabled?: boolean;
}

const VERSION_PATTERN = /^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/;

function normalizeVersion(value: unknown): string {
  const version = String(value ?? "").trim().replace(/^v/i, "");
  if (!version) throw new Error("版本号不能为空");
  if (version.length > MAX_VERSION_LENGTH) {
    throw new Error(`版本号不能超过 ${MAX_VERSION_LENGTH} 个字符`);
  }
  if (!VERSION_PATTERN.test(version)) {
    throw new Error("版本号格式无效，示例：1.2.0");
  }
  return version;
}

function normalizeTitle(value: unknown): string {
  const title = String(value ?? "").trim() || "版本更新";
  if (title.length > MAX_VERSION_TITLE_LENGTH) {
    throw new Error(`更新标题不能超过 ${MAX_VERSION_TITLE_LENGTH} 个字符`);
  }
  return title;
}

function normalizeContent(value: unknown): string {
  const content = String(value ?? "").trim();
  if (!content) throw new Error("重要更新内容不能为空");
  if (content.length > MAX_VERSION_CONTENT_LENGTH) {
    throw new Error(`重要更新内容不能超过 ${MAX_VERSION_CONTENT_LENGTH} 个字符`);
  }
  return content;
}

/** 接受 2026-11-04T14:30、2026-11-04 14:30:00 等格式，统一存为 MySQL DATETIME 字符串 */
export function normalizeDateTime(value: unknown, field: string): string | null {
  if (value === null || value === "") return null;
  if (value === undefined) return null;
  const raw = String(value).trim();
  const match = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (!match) throw new Error(`${field}格式无效`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6] ?? "0");
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new Error(`${field}格式无效`);
  }
  const check = new Date(year, month - 1, day);
  if (
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    throw new Error(`${field}不是有效日期`);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

function validateWindow(
  remindFrom: string | null | undefined,
  remindUntil: string | null | undefined,
): void {
  if (remindFrom && remindUntil && remindUntil <= remindFrom) {
    throw new Error("提醒截止时间必须晚于开始时间");
  }
}

export async function listVersionUpdates(): Promise<VersionUpdateRow[]> {
  const [rows] = await getPool().execute(
    `SELECT v.*,
            (SELECT COUNT(*) FROM version_update_acks a
              WHERE a.version_update_id = v.id) AS ack_count
       FROM version_updates v
      ORDER BY v.published_at DESC, v.id DESC`,
  );
  return rows as VersionUpdateRow[];
}

export async function getVersionUpdateById(
  id: number,
): Promise<VersionUpdateRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM version_updates WHERE id = ?",
    [id],
  );
  const list = rows as VersionUpdateRow[];
  return list.length > 0 ? list[0] : null;
}

/** 当前版本：已启用且已到发布时间的最新一条 */
export async function getLatestPublishedVersion(): Promise<VersionUpdateRow | null> {
  const [rows] = await getPool().execute(
    `SELECT v.*,
            CASE
              WHEN (v.remind_from IS NULL OR v.remind_from <= NOW())
               AND (v.remind_until IS NULL OR v.remind_until >= NOW())
              THEN 1 ELSE 0
            END AS remind_active
       FROM version_updates v
      WHERE v.enabled = 1 AND v.published_at <= NOW()
      ORDER BY v.published_at DESC, v.id DESC
      LIMIT 1`,
  );
  const list = rows as VersionUpdateRow[];
  return list.length > 0 ? list[0] : null;
}

export async function hasAcknowledgedVersion(
  userId: number,
  versionUpdateId: number,
): Promise<boolean> {
  const [rows] = await getPool().execute(
    `SELECT 1 FROM version_update_acks
      WHERE user_id = ? AND version_update_id = ? LIMIT 1`,
    [userId, versionUpdateId],
  );
  return (rows as unknown[]).length > 0;
}

export async function acknowledgeVersion(
  userId: number,
  versionUpdateId: number,
): Promise<void> {
  await getPool().execute(
    `INSERT IGNORE INTO version_update_acks (version_update_id, user_id)
     VALUES (?, ?)`,
    [versionUpdateId, userId],
  );
}

export async function createVersionUpdate(
  input: VersionUpdateInput,
): Promise<VersionUpdateRow> {
  const version = normalizeVersion(input.version);
  const title = normalizeTitle(input.title);
  const content = normalizeContent(input.content);
  const remindFrom = normalizeDateTime(input.remindFrom, "提醒开始时间");
  const remindUntil = normalizeDateTime(input.remindUntil, "提醒截止时间");
  validateWindow(remindFrom, remindUntil);

  const [result] = await getPool().execute(
    `INSERT INTO version_updates
       (version, title, content, published_at, remind_from, remind_until, enabled)
     VALUES (?, ?, ?, COALESCE(?, NOW()), ?, ?, ?)`,
    [
      version,
      title,
      content,
      normalizeDateTime(input.publishedAt, "发布时间"),
      remindFrom,
      remindUntil,
      input.enabled === false ? 0 : 1,
    ],
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  return (await getVersionUpdateById(insertId))!;
}

export async function updateVersionUpdate(
  id: number,
  input: VersionUpdateInput,
): Promise<boolean> {
  const sets: string[] = [];
  const values: Array<string | number | null> = [];

  if (input.version !== undefined) {
    sets.push("version = ?");
    values.push(normalizeVersion(input.version));
  }
  if (input.title !== undefined) {
    sets.push("title = ?");
    values.push(normalizeTitle(input.title));
  }
  if (input.content !== undefined) {
    sets.push("content = ?");
    values.push(normalizeContent(input.content));
  }
  if (input.publishedAt !== undefined) {
    const publishedAt = normalizeDateTime(input.publishedAt, "发布时间");
    if (!publishedAt) throw new Error("发布时间不能为空");
    sets.push("published_at = ?");
    values.push(publishedAt);
  }

  let remindFrom: string | null | undefined;
  let remindUntil: string | null | undefined;
  if (input.remindFrom !== undefined) {
    remindFrom = normalizeDateTime(input.remindFrom, "提醒开始时间");
    sets.push("remind_from = ?");
    values.push(remindFrom);
  }
  if (input.remindUntil !== undefined) {
    remindUntil = normalizeDateTime(input.remindUntil, "提醒截止时间");
    sets.push("remind_until = ?");
    values.push(remindUntil);
  }

  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    values.push(input.enabled ? 1 : 0);
  }

  if (sets.length === 0) return true;

  // 只提交了提醒时间的一侧时，结合库中现值校验区间
  if (remindFrom !== undefined || remindUntil !== undefined) {
    const existing = await getVersionUpdateById(id);
    if (!existing) return false;
    validateWindow(
      remindFrom !== undefined ? remindFrom : existing.remind_from,
      remindUntil !== undefined ? remindUntil : existing.remind_until,
    );
  }

  values.push(id);
  const [result] = await getPool().execute(
    `UPDATE version_updates SET ${sets.join(", ")} WHERE id = ?`,
    values,
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function deleteVersionUpdate(id: number): Promise<boolean> {
  const [result] = await getPool().execute(
    "DELETE FROM version_updates WHERE id = ?",
    [id],
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}
