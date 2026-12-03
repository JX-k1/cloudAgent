import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export interface EdaChatSettings {
  dailyChatLimit: number;
  updatedAt?: string;
}

export const DEFAULT_EDA_DAILY_CHAT_LIMIT = 30;

function normalizeLimit(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return DEFAULT_EDA_DAILY_CHAT_LIMIT;
  }
  return Math.min(100_000, Math.floor(number));
}

let cached: EdaChatSettings = {
  dailyChatLimit: DEFAULT_EDA_DAILY_CHAT_LIMIT,
};

export async function ensureEdaSettingsTable(): Promise<void> {
  const pool = getPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS eda_settings (
      id INT NOT NULL PRIMARY KEY COMMENT '配置 ID（固定为 1）',
      daily_chat_limit INT NOT NULL DEFAULT 50 COMMENT '每个用户每日 EDA 对话次数上限，0 表示不限制',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间'
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='EDA 助手运行配置表'
  `);
  await pool.execute(`INSERT IGNORE INTO eda_settings (id) VALUES (1)`);
}

async function refreshCache(): Promise<EdaChatSettings> {
  await ensureEdaSettingsTable();
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT daily_chat_limit, updated_at FROM eda_settings WHERE id = 1`,
  );
  const row = (rows as Array<{ daily_chat_limit: number; updated_at: string }>)[0];
  if (row) {
    cached = {
      dailyChatLimit: normalizeLimit(row.daily_chat_limit),
      updatedAt: row.updated_at,
    };
  }
  return cached;
}

export async function getEdaChatSettings(): Promise<EdaChatSettings> {
  return refreshCache();
}

export function getEdaChatSettingsSync(): EdaChatSettings {
  return cached;
}

export async function updateEdaChatSettings(input: {
  dailyChatLimit: unknown;
}): Promise<EdaChatSettings> {
  await ensureEdaSettingsTable();
  await getPool().execute(
    `UPDATE eda_settings SET daily_chat_limit = ? WHERE id = 1`,
    [normalizeLimit(input.dailyChatLimit)],
  );
  return refreshCache();
}
