import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export interface PlatformSettingsRow {
  id: number;
  name: string;
  version_label: string;
  logo_data: string | null;
  logo_mime: string | null;
  updated_at: string;
}

export interface PlatformSettingsPublic {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  updatedAt?: string;
}

export const DEFAULT_PLATFORM_NAME = "Cloud Agent";
export const DEFAULT_VERSION_LABEL = "内测版";

function toPublic(row: PlatformSettingsRow): PlatformSettingsPublic {
  return {
    name: row.name || DEFAULT_PLATFORM_NAME,
    versionLabel: row.version_label || DEFAULT_VERSION_LABEL,
    logoUrl: row.logo_data || null,
    updatedAt: row.updated_at,
  };
}

export async function ensurePlatformSettings(): Promise<void> {
  await getPool().execute(
    `INSERT IGNORE INTO platform_settings (id, name, version_label)
     VALUES (1, ?, ?)`,
    [DEFAULT_PLATFORM_NAME, DEFAULT_VERSION_LABEL],
  );
}

export async function getPlatformSettings(): Promise<PlatformSettingsRow> {
  await ensurePlatformSettings();
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT * FROM platform_settings WHERE id = 1`,
  );
  const row = (rows as PlatformSettingsRow[])[0];
  if (!row) {
    throw new Error("平台配置不存在");
  }
  return row;
}

export async function getPublicPlatformSettings(): Promise<PlatformSettingsPublic> {
  return toPublic(await getPlatformSettings());
}

export async function updatePlatformIdentity(
  name: string,
  versionLabel: string,
): Promise<PlatformSettingsPublic> {
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings
        SET name = ?, version_label = ?
      WHERE id = 1`,
    [name, versionLabel],
  );
  return toPublic(await getPlatformSettings());
}

export async function updatePlatformLogo(
  logoData: string | null,
  logoMime: string | null,
): Promise<PlatformSettingsPublic> {
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings
        SET logo_data = ?, logo_mime = ?
      WHERE id = 1`,
    [logoData, logoMime],
  );
  return toPublic(await getPlatformSettings());
}

