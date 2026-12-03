import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export interface PlatformSettingsRow {
  id: number;
  name: string;
  version_label: string;
  default_environment_id: string | null;
  capability_catalog_enabled: number;
  logo_data: string | null;
  logo_mime: string | null;
  updated_at: string;
}

export interface PlatformSettingsPublic {
  name: string;
  versionLabel: string;
  defaultEnvironmentId: string | null;
  capabilityCatalogEnabled: boolean;
  logoUrl: string | null;
  updatedAt?: string;
}

export const DEFAULT_PLATFORM_NAME = "Cloud Agent";
export const DEFAULT_VERSION_LABEL = "内测版";

/**
 * 执行器当前提供的环境标识建议。
 * 允许管理员在后台直接输入其他 environment_id，这里只作为下拉选项来源，
 * 避免模块/芯片尚未配置 environment_id 时默认执行环境为空。
 */
export const BUILTIN_EXECUTION_ENVIRONMENTS = [
  {
    value: "esp32",
    label: "ESP32 (blank)",
    description: "ESP-IDF 空白工具链环境，适合从零创建通用固件项目",
  },
  {
    value: "esp32-claw",
    label: "ESP32 (esp-claw)",
    description: "ESP32-S3 + esp-claw 基线环境，适合 ESP32-S3 固件生成",
  },
] as const;

function toPublic(row: PlatformSettingsRow): PlatformSettingsPublic {
  return {
    name: row.name || DEFAULT_PLATFORM_NAME,
    versionLabel: row.version_label || DEFAULT_VERSION_LABEL,
    defaultEnvironmentId: row.default_environment_id || null,
    capabilityCatalogEnabled: Number(row.capability_catalog_enabled ?? 1) !== 0,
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

export async function updatePlatformExecution(
  defaultEnvironmentId: string | null,
): Promise<PlatformSettingsPublic> {
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings
        SET default_environment_id = ?
      WHERE id = 1`,
    [defaultEnvironmentId || null],
  );
  return toPublic(await getPlatformSettings());
}

export async function updateCapabilityCatalogEnabled(
  enabled: boolean,
): Promise<PlatformSettingsPublic> {
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings
        SET capability_catalog_enabled = ?
      WHERE id = 1`,
    [enabled ? 1 : 0],
  );
  return toPublic(await getPlatformSettings());
}
