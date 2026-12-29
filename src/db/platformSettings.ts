import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";
import {
  DEFAULT_PLATFORM_SCOPE,
  normalizePlatformScope,
  parsePlatformScopeItems,
  type PlatformScope,
} from "../platformScope";
import {
  DEFAULT_HOME_STARTER_IDEAS,
  normalizeHomeStarterIdeas,
  type HomeStarterIdea,
} from "../homeStarterIdeas";

export interface PlatformSettingsRow {
  id: number;
  name: string;
  version_label: string;
  logo_data: string | null;
  logo_mime: string | null;
  scope_title: string | null;
  scope_intro: string | null;
  scope_can: string | null;
  scope_cannot: string | null;
  home_starter_ideas: unknown;
  updated_at: string;
}

export interface PlatformSettingsPublic {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  scope: PlatformScope;
  homeStarterIdeas: HomeStarterIdea[];
  updatedAt?: string;
}

export const DEFAULT_PLATFORM_NAME = "Cloud Agent";
export const DEFAULT_VERSION_LABEL = "内测版";

/** NULL（或历史空列表）回退到内置默认文案；导语空字符串表示后台显式留空。 */
function scopeFromRow(row: PlatformSettingsRow): PlatformScope {
  const can = row.scope_can == null ? [] : parsePlatformScopeItems(row.scope_can);
  const cannot =
    row.scope_cannot == null ? [] : parsePlatformScopeItems(row.scope_cannot);
  return {
    title: row.scope_title?.trim() || DEFAULT_PLATFORM_SCOPE.title,
    intro:
      row.scope_intro == null
        ? DEFAULT_PLATFORM_SCOPE.intro
        : row.scope_intro.trim(),
    can: can.length ? can : [...DEFAULT_PLATFORM_SCOPE.can],
    cannot: cannot.length ? cannot : [...DEFAULT_PLATFORM_SCOPE.cannot],
  };
}

function starterIdeasFromRow(row: PlatformSettingsRow): HomeStarterIdea[] {
  if (row.home_starter_ideas == null) {
    return DEFAULT_HOME_STARTER_IDEAS.map((item) => ({ ...item }));
  }
  let parsed: unknown = row.home_starter_ideas;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return DEFAULT_HOME_STARTER_IDEAS.map((item) => ({ ...item }));
    }
  }
  try {
    return normalizeHomeStarterIdeas(parsed);
  } catch {
    return DEFAULT_HOME_STARTER_IDEAS.map((item) => ({ ...item }));
  }
}

function toPublic(row: PlatformSettingsRow): PlatformSettingsPublic {
  return {
    name: row.name || DEFAULT_PLATFORM_NAME,
    versionLabel: row.version_label || DEFAULT_VERSION_LABEL,
    logoUrl: row.logo_data || null,
    scope: scopeFromRow(row),
    homeStarterIdeas: starterIdeasFromRow(row),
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

export async function updatePlatformScope(
  input: unknown,
): Promise<PlatformSettingsPublic> {
  const scope = normalizePlatformScope(input);
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings
        SET scope_title = ?, scope_intro = ?, scope_can = ?, scope_cannot = ?
      WHERE id = 1`,
    [
      scope.title,
      scope.intro,
      scope.can.join("\n"),
      scope.cannot.join("\n"),
    ],
  );
  return toPublic(await getPlatformSettings());
}

export async function updatePlatformStarterIdeas(
  input: unknown,
): Promise<PlatformSettingsPublic> {
  const ideas = normalizeHomeStarterIdeas(input);
  await ensurePlatformSettings();
  await getPool().execute(
    `UPDATE platform_settings SET home_starter_ideas = ? WHERE id = 1`,
    [JSON.stringify(ideas)],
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
