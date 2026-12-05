// 文档站 MCP（SmartPi Code Documentation）的运行配置：管理后台可改，默认值内置在代码里。
//
// 设计约定与 softwareSettings 一致：数据库里存「显式配置」，
// 空串 / NULL 表示「使用默认值」；历史部署的 SMARTPI_DOCS_* 环境变量仍作为默认值兜底。
// 这样后台改完立即生效，又不会把老部署已经配好的地址悄悄覆盖掉。

import type { RowDataPacket } from "mysql2";

import { getPool } from "./connection";

export interface DocsSettingsRow {
  id: number;
  mcp_url: string | null;
  site_url: string | null;
  enabled: number | null;
  request_timeout_ms: number | null;
  init_timeout_ms: number | null;
  updated_at: string;
}

/** 管理后台保存的覆盖项；缺省字段回落到 .env / 内置默认。 */
export interface DocsSettingsOverride {
  /** 文档站 MCP 端点，例如 https://docs.example.com/mcp */
  url?: string;
  /** 文档站页面地址（后台“查看文档”跳转），留空则由 MCP 地址推导 */
  siteUrl?: string;
  enabled?: boolean;
  requestTimeoutMs?: number;
  initTimeoutMs?: number;
}

export interface DocsSettings extends DocsSettingsOverride {
  updatedAt?: string;
}

export interface DocsSettingsInput {
  url?: string | null;
  siteUrl?: string | null;
  /** null = 清除覆盖，跟随 .env；undefined = 不修改 */
  enabled?: boolean | null;
  requestTimeoutMs?: number | null;
  initTimeoutMs?: number | null;
}

export const DEFAULT_DOCS_REQUEST_TIMEOUT_MS = 20_000;
export const DEFAULT_DOCS_INIT_TIMEOUT_MS = 10_000;
export const MIN_DOCS_REQUEST_TIMEOUT_MS = 1_000;
export const MAX_DOCS_REQUEST_TIMEOUT_MS = 120_000;
export const MIN_DOCS_INIT_TIMEOUT_MS = 1_000;
export const MAX_DOCS_INIT_TIMEOUT_MS = 60_000;

const EMPTY: DocsSettings = {};

/** 去掉首尾空白与末尾斜杠；空串表示未配置 */
function cleanUrl(value: unknown): string {
  return String(value ?? "")
    .replace(/[\0\r\n]/g, "")
    .trim()
    .replace(/\/+$/, "");
}

function assertHttpUrl(url: string, label: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label}不是合法 URL，例如 https://docs.example.com/mcp`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label}只支持 http/https 协议`);
  }
}

/** 校验并归一化 MCP 地址（去掉末尾斜杠）；空串合法，表示跟随环境变量 */
export function normalizeDocsMcpUrl(value: unknown): string {
  const url = cleanUrl(value).slice(0, 500);
  if (!url) return "";
  assertHttpUrl(url, "文档站 MCP 地址");
  return url;
}

/** 校验并归一化文档站页面地址；空串合法，表示由 MCP 地址推导 */
export function normalizeDocsSiteUrl(value: unknown): string {
  const url = cleanUrl(value).slice(0, 500);
  if (!url) return "";
  assertHttpUrl(url, "文档站页面地址");
  return url;
}

function cleanTimeout(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${label}必须是正整数（毫秒）`);
  }
  return Math.min(max, Math.max(min, Math.round(number)));
}

/** 单次 MCP 请求超时；null 表示跟随环境变量 */
export function normalizeDocsRequestTimeoutMs(value: unknown): number | null {
  return cleanTimeout(
    value,
    MIN_DOCS_REQUEST_TIMEOUT_MS,
    MAX_DOCS_REQUEST_TIMEOUT_MS,
    "文档站 MCP 请求超时",
  );
}

/** MCP 握手超时；null 表示跟随环境变量 */
export function normalizeDocsInitTimeoutMs(value: unknown): number | null {
  return cleanTimeout(
    value,
    MIN_DOCS_INIT_TIMEOUT_MS,
    MAX_DOCS_INIT_TIMEOUT_MS,
    "文档站 MCP 握手超时",
  );
}

function toSettings(row: DocsSettingsRow): DocsSettings {
  const settings: DocsSettings = { updatedAt: row.updated_at };
  // 库里存的是写入时校验过的值；为兼容手工改库，非法值按未配置处理（回落 .env）。
  const url = cleanUrl(row.mcp_url);
  if (url) {
    try {
      settings.url = normalizeDocsMcpUrl(url);
    } catch {
      /* 忽略非法历史值，回落环境变量 */
    }
  }
  const siteUrl = cleanUrl(row.site_url);
  if (siteUrl) {
    try {
      settings.siteUrl = normalizeDocsSiteUrl(siteUrl);
    } catch {
      /* 同上 */
    }
  }
  if (row.enabled !== null && row.enabled !== undefined) {
    settings.enabled = Number(row.enabled) !== 0;
  }
  const requestTimeout = Number(row.request_timeout_ms);
  if (Number.isFinite(requestTimeout) && requestTimeout > 0) {
    settings.requestTimeoutMs = Math.min(
      MAX_DOCS_REQUEST_TIMEOUT_MS,
      Math.max(MIN_DOCS_REQUEST_TIMEOUT_MS, Math.round(requestTimeout)),
    );
  }
  const initTimeout = Number(row.init_timeout_ms);
  if (Number.isFinite(initTimeout) && initTimeout > 0) {
    settings.initTimeoutMs = Math.min(
      MAX_DOCS_INIT_TIMEOUT_MS,
      Math.max(MIN_DOCS_INIT_TIMEOUT_MS, Math.round(initTimeout)),
    );
  }
  return settings;
}

// 工具构造、需求简报等同步代码路径要立即读到最新配置：
// 启动时加载，管理后台保存后刷新。
let cached: DocsSettings = { ...EMPTY };

async function fetchRow(): Promise<DocsSettingsRow | undefined> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT * FROM docs_settings WHERE id = 1",
  );
  return (rows as DocsSettingsRow[])[0];
}

async function refreshCache(): Promise<DocsSettings> {
  const row = await fetchRow();
  cached = row ? toSettings(row) : { ...EMPTY };
  return cached;
}

export async function ensureDocsSettings(): Promise<void> {
  await getPool().execute("INSERT IGNORE INTO docs_settings (id) VALUES (1)");
  await refreshCache();
}

export async function getDocsSettings(): Promise<DocsSettings> {
  await ensureDocsSettings();
  return cached;
}

/** 供同步代码路径读取（服务启动后已加载，后台保存后立即刷新） */
export function getDocsSettingsSync(): DocsSettings {
  return cached;
}

export async function updateDocsSettings(input: DocsSettingsInput): Promise<DocsSettings> {
  await ensureDocsSettings();
  const current = await fetchRow();

  const url =
    input.url === undefined ? current?.mcp_url ?? "" : normalizeDocsMcpUrl(input.url);
  const siteUrl =
    input.siteUrl === undefined
      ? current?.site_url ?? ""
      : normalizeDocsSiteUrl(input.siteUrl);
  const enabled =
    input.enabled === undefined
      ? current?.enabled ?? null
      : input.enabled === null
        ? null
        : input.enabled
          ? 1
          : 0;
  const requestTimeoutMs =
    input.requestTimeoutMs === undefined
      ? current?.request_timeout_ms ?? null
      : normalizeDocsRequestTimeoutMs(input.requestTimeoutMs);
  const initTimeoutMs =
    input.initTimeoutMs === undefined
      ? current?.init_timeout_ms ?? null
      : normalizeDocsInitTimeoutMs(input.initTimeoutMs);

  await getPool().execute(
    `UPDATE docs_settings
        SET mcp_url = ?,
            site_url = ?,
            enabled = ?,
            request_timeout_ms = ?,
            init_timeout_ms = ?
      WHERE id = 1`,
    [url, siteUrl, enabled, requestTimeoutMs, initTimeoutMs],
  );
  return refreshCache();
}
