// 软件固件分支（产品版本 JSON）的运行配置：管理后台可改，默认值内置在代码里。
//
// 设计约定：数据库里存「显式配置」，空串/0 表示「使用默认值」；
// 历史部署的 PRODUCTJSON_* / SOFTWARE_PRODUCTJSON_* 环境变量仍作为默认值兜底。
// 这样既能在后台改，也不会把老部署已经配好的值悄悄覆盖掉。

import type { RowDataPacket } from "mysql2";

import { getPool } from "./connection";

export type ProductJsonModeSetting = "" | "off" | "auto" | "force";
export type ProductJsonLiveSetting = "" | "off" | "auto" | "required";

export interface SoftwareSettingsRow {
  productjson_mode: string | null;
  productjson_live: string | null;
  productjson_base: string | null;
  productjson_user: string | null;
  productjson_pwd: string | null;
  generator_dir: string | null;
  artifact_dir: string | null;
  train_timeout_seconds: number | null;
  firmware_timeout_seconds: number | null;
  poll_interval_seconds: number | null;
  spec_attempts: number | null;
  updated_at: string;
}

export interface SoftwareSettings {
  productJsonMode: ProductJsonModeSetting;
  productJsonLive: ProductJsonLiveSetting;
  productJsonBase: string;
  productJsonUser: string;
  /** 仅服务端使用；对外只回传 hasPassword */
  productJsonPassword: string;
  generatorDir: string;
  artifactDir: string;
  trainTimeoutSeconds: number;
  firmwareTimeoutSeconds: number;
  pollIntervalSeconds: number;
  specAttempts: number;
  updatedAt?: string;
}

export interface SoftwareSettingsInput {
  productJsonMode?: string;
  productJsonLive?: string;
  productJsonBase?: string;
  productJsonUser?: string;
  /** 留空表示不修改；清空要看 clearPassword */
  productJsonPassword?: string;
  clearPassword?: boolean;
  generatorDir?: string;
  artifactDir?: string;
  trainTimeoutSeconds?: number;
  firmwareTimeoutSeconds?: number;
  pollIntervalSeconds?: number;
  specAttempts?: number;
}

export const PRODUCTJSON_MODES: ProductJsonModeSetting[] = ["", "off", "auto", "force"];
export const PRODUCTJSON_LIVE_MODES: ProductJsonLiveSetting[] = ["", "off", "auto", "required"];

export const MIN_TIMEOUT_SECONDS = 60;
export const MAX_TIMEOUT_SECONDS = 7200;
export const MIN_POLL_SECONDS = 2;
export const MAX_POLL_SECONDS = 300;
export const MIN_SPEC_ATTEMPTS = 1;
export const MAX_SPEC_ATTEMPTS = 4;

const EMPTY: SoftwareSettings = {
  productJsonMode: "",
  productJsonLive: "",
  productJsonBase: "",
  productJsonUser: "",
  productJsonPassword: "",
  generatorDir: "",
  artifactDir: "",
  trainTimeoutSeconds: 0,
  firmwareTimeoutSeconds: 0,
  pollIntervalSeconds: 0,
  specAttempts: 0,
};

function cleanText(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\0\r\n]/g, "")
    .trim()
    .slice(0, max);
}

function cleanMode(value: unknown): ProductJsonModeSetting {
  const text = String(value ?? "").trim().toLowerCase();
  return (PRODUCTJSON_MODES as string[]).includes(text)
    ? (text as ProductJsonModeSetting)
    : "";
}

function cleanLive(value: unknown): ProductJsonLiveSetting {
  const text = String(value ?? "").trim().toLowerCase();
  return (PRODUCTJSON_LIVE_MODES as string[]).includes(text)
    ? (text as ProductJsonLiveSetting)
    : "";
}

/** 0 表示未配置（跟随默认值）；否则夹到允许范围 */
function cleanSeconds(value: unknown, min: number, max: number): number {
  if (value === null || value === undefined || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function cleanAttempts(value: unknown): number {
  if (value === null || value === undefined || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.min(MAX_SPEC_ATTEMPTS, Math.max(MIN_SPEC_ATTEMPTS, Math.round(number)));
}

function toSettings(row: SoftwareSettingsRow): SoftwareSettings {
  return {
    productJsonMode: cleanMode(row.productjson_mode),
    productJsonLive: cleanLive(row.productjson_live),
    productJsonBase: cleanText(row.productjson_base, 500),
    productJsonUser: cleanText(row.productjson_user, 200),
    productJsonPassword: cleanText(row.productjson_pwd, 500),
    generatorDir: cleanText(row.generator_dir, 500),
    artifactDir: cleanText(row.artifact_dir, 500),
    trainTimeoutSeconds: cleanSeconds(row.train_timeout_seconds, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS),
    firmwareTimeoutSeconds: cleanSeconds(
      row.firmware_timeout_seconds,
      MIN_TIMEOUT_SECONDS,
      MAX_TIMEOUT_SECONDS,
    ),
    pollIntervalSeconds: cleanSeconds(row.poll_interval_seconds, MIN_POLL_SECONDS, MAX_POLL_SECONDS),
    specAttempts: cleanAttempts(row.spec_attempts),
    updatedAt: row.updated_at,
  };
}

// 同步代码路径（分支判定、生成流程）需要立即读到最新配置：
// 启动时加载，管理后台保存后刷新。
let cached: SoftwareSettings = { ...EMPTY };

async function refreshCache(): Promise<SoftwareSettings> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT * FROM software_generation_settings WHERE id = 1",
  );
  const row = (rows as SoftwareSettingsRow[])[0];
  cached = row ? toSettings(row) : { ...EMPTY };
  return cached;
}

export async function ensureSoftwareSettings(): Promise<void> {
  await getPool().execute("INSERT IGNORE INTO software_generation_settings (id) VALUES (1)");
  await refreshCache();
}

export async function getSoftwareSettings(): Promise<SoftwareSettings> {
  await ensureSoftwareSettings();
  return cached;
}

/** 供同步代码路径读取（服务启动后已加载，后台保存后立即刷新） */
export function getSoftwareSettingsSync(): SoftwareSettings {
  return cached;
}

export async function updateSoftwareSettings(
  input: SoftwareSettingsInput,
): Promise<SoftwareSettings> {
  await ensureSoftwareSettings();
  const current = cached;
  const next: SoftwareSettings = {
    productJsonMode:
      input.productJsonMode === undefined
        ? current.productJsonMode
        : cleanMode(input.productJsonMode),
    productJsonLive:
      input.productJsonLive === undefined
        ? current.productJsonLive
        : cleanLive(input.productJsonLive),
    productJsonBase:
      input.productJsonBase === undefined
        ? current.productJsonBase
        : cleanText(input.productJsonBase, 500),
    productJsonUser:
      input.productJsonUser === undefined
        ? current.productJsonUser
        : cleanText(input.productJsonUser, 200),
    productJsonPassword: resolvePassword(input, current),
    generatorDir:
      input.generatorDir === undefined
        ? current.generatorDir
        : cleanText(input.generatorDir, 500),
    artifactDir:
      input.artifactDir === undefined
        ? current.artifactDir
        : cleanText(input.artifactDir, 500),
    trainTimeoutSeconds:
      input.trainTimeoutSeconds === undefined
        ? current.trainTimeoutSeconds
        : cleanSeconds(input.trainTimeoutSeconds, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS),
    firmwareTimeoutSeconds:
      input.firmwareTimeoutSeconds === undefined
        ? current.firmwareTimeoutSeconds
        : cleanSeconds(input.firmwareTimeoutSeconds, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS),
    pollIntervalSeconds:
      input.pollIntervalSeconds === undefined
        ? current.pollIntervalSeconds
        : cleanSeconds(input.pollIntervalSeconds, MIN_POLL_SECONDS, MAX_POLL_SECONDS),
    specAttempts:
      input.specAttempts === undefined ? current.specAttempts : cleanAttempts(input.specAttempts),
  };

  await getPool().execute(
    `UPDATE software_generation_settings
        SET productjson_mode = ?,
            productjson_live = ?,
            productjson_base = ?,
            productjson_user = ?,
            productjson_pwd = ?,
            generator_dir = ?,
            artifact_dir = ?,
            train_timeout_seconds = ?,
            firmware_timeout_seconds = ?,
            poll_interval_seconds = ?,
            spec_attempts = ?
      WHERE id = 1`,
    [
      next.productJsonMode,
      next.productJsonLive,
      next.productJsonBase,
      next.productJsonUser,
      next.productJsonPassword,
      next.generatorDir,
      next.artifactDir,
      next.trainTimeoutSeconds,
      next.firmwareTimeoutSeconds,
      next.pollIntervalSeconds,
      next.specAttempts,
    ],
  );
  return refreshCache();
}

function resolvePassword(input: SoftwareSettingsInput, current: SoftwareSettings): string {
  if (input.clearPassword) return "";
  if (input.productJsonPassword === undefined) return current.productJsonPassword;
  const text = cleanText(input.productJsonPassword, 500);
  // 空串 = 保持原值（管理接口不回传明文，前端留空提交是常态）
  return text || current.productJsonPassword;
}
