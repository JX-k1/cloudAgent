// 后台可维护的硬件 Spec 器件目录。
//
// 数据来源两路：
//   - 后台导入 KiCad 官方库的 ingest 快照（scripts/kicad-catalog-ingest.ts）
//   - 手工新增（特殊器件、自建封装）
//
// 只有 enabled=1 的器件会写进 Spec 提示词（见 src/hardware/specCatalog.ts）。
// 进程内维护一份启用项缓存：SPEC 生成走同步路径，不能每次生成都查库。

import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { normalizePaging } from "./paging";

export interface SpecPartRow {
  id: number;
  kind: string;
  name: string;
  lib_id: string;
  footprint: string;
  description: string | null;
  keywords: string | null;
  /** 内部已集成/应用说明：硬件生成时注入，避免对模组内部已有功能重复设计 */
  integration: string | null;
  pins_json: unknown;
  source: string;
  source_ref: string | null;
  source_version: string | null;
  license: string | null;
  catalog_version: string | null;
  enabled: number;
  priority: number;
  sort_order: number;
  /** 最近一次试跑通过时间 */
  verified_at: string | null;
  /** 试跑状态：unknown / ok / failed */
  verify_status: string;
  verify_error: string | null;
  verify_metrics_json: unknown;
  created_at: string;
  updated_at: string;
}

export interface SpecPartPin {
  number: string;
  name?: string;
  type?: string;
}

export interface SpecPartInput {
  kind?: string;
  name: string;
  libId: string;
  footprint?: string | null;
  description?: string | null;
  keywords?: string | null;
  /** 内部已集成/应用说明（例如「内置麦克风与功放，不要外围咪头电路」） */
  integration?: string | null;
  pins?: SpecPartPin[];
  source?: string;
  sourceRef?: string | null;
  sourceVersion?: string | null;
  license?: string | null;
  catalogVersion?: string | null;
  enabled?: boolean | number;
  priority?: number;
  sortOrder?: number;
}

/** ingest 快照里的单条 entry（兼容我们自己的格式与手工粘贴） */
export interface SpecPartImportEntry {
  name?: string;
  libId?: string;
  symbol?: string;
  footprint?: string | null;
  description?: string;
  keywords?: string;
  pins?: SpecPartPin[];
  source?: string;
  sourceRef?: string | null;
  sourceVersion?: string | null;
  license?: string | null;
}

const MAX_PINS = 200;

export async function ensureHardwareSpecPartsTable(): Promise<void> {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS hardware_spec_parts (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '器件 ID',
      kind VARCHAR(32) NOT NULL DEFAULT 'other' COMMENT '分类：mcu/usb/power/sensor/connector/passive/other',
      name VARCHAR(120) NOT NULL COMMENT '展示名',
      lib_id VARCHAR(160) NOT NULL COMMENT 'KiCad symbol id（Library:Symbol）',
      footprint VARCHAR(160) NOT NULL DEFAULT '' COMMENT 'KiCad footprint id',
      description VARCHAR(500) NULL COMMENT '库里的描述',
      keywords VARCHAR(255) NULL COMMENT '检索关键词',
      integration VARCHAR(1000) NULL COMMENT '内部已集成/应用说明（硬件生成时注入，禁止重复设计）',
      pins_json JSON NULL COMMENT '引脚定义 [{number,name,type}]',
      source VARCHAR(16) NOT NULL DEFAULT 'manual' COMMENT '来源：kicad/lcsc/manual',
      source_ref VARCHAR(160) NULL COMMENT '来源引用（lib_id 或 LCSC 料号）',
      source_version VARCHAR(64) NULL COMMENT '来源版本（kicad-10.0.4 / easyeda2kicad-1.0.1）',
      license VARCHAR(64) NULL COMMENT '数据许可（CC-BY-SA-4.0 等）',
      catalog_version VARCHAR(32) NULL COMMENT 'derived 目录版本（快照 hash）',
      enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否启用（启用才会进 Spec 提示词）',
      priority INT NOT NULL DEFAULT 100 COMMENT '预筛优先级（越小越优先）',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '后台展示排序',
      verified_at DATETIME NULL COMMENT '最近一次试跑通过时间',
      verify_status VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT '试跑状态：unknown/ok/failed',
      verify_error VARCHAR(1000) NULL COMMENT '试跑失败原因',
      verify_metrics_json JSON NULL COMMENT '试跑指标（ERC/DRC 计数）',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      UNIQUE KEY uk_hw_spec_part (lib_id, footprint),
      INDEX idx_hw_spec_part_enabled (enabled, sort_order, priority)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  // 老库补列（MySQL 8 没有 ADD COLUMN IF NOT EXISTS，重复列错误忽略即可）
  const alters = [
    "ALTER TABLE hardware_spec_parts ADD COLUMN integration VARCHAR(1000) NULL COMMENT '内部已集成/应用说明（硬件生成时注入，禁止重复设计）' AFTER keywords",
    "ALTER TABLE hardware_spec_parts ADD COLUMN verified_at DATETIME NULL COMMENT '最近一次试跑通过时间' AFTER sort_order",
    "ALTER TABLE hardware_spec_parts ADD COLUMN verify_status VARCHAR(16) NOT NULL DEFAULT 'unknown' COMMENT '试跑状态：unknown/ok/failed' AFTER verified_at",
    "ALTER TABLE hardware_spec_parts ADD COLUMN verify_error VARCHAR(1000) NULL COMMENT '试跑失败原因' AFTER verify_status",
    "ALTER TABLE hardware_spec_parts ADD COLUMN verify_metrics_json JSON NULL COMMENT '试跑指标（ERC/DRC 计数）' AFTER verify_error",
  ];
  for (const sql of alters) {
    try {
      await getPool().query(sql);
    } catch (err) {
      if ((err as { code?: string }).code !== "ER_DUP_FIELDNAME") throw err;
    }
  }
}

function normalizePins(pins: unknown): string | null {
  if (!Array.isArray(pins)) return null;
  const normalized: Array<{ number: string; name: string; type: string }> = [];
  for (const raw of pins.slice(0, MAX_PINS)) {
    const pin = raw as { number?: unknown; name?: unknown; type?: unknown };
    const number = String(pin?.number ?? "").trim();
    if (!number) continue;
    normalized.push({
      number: number.slice(0, 40),
      name: String(pin?.name ?? "").trim().slice(0, 80),
      type: String(pin?.type ?? "").trim().slice(0, 30),
    });
  }
  return normalized.length ? JSON.stringify(normalized) : null;
}

/** 引脚指纹：兼容「数组」与「JSON 字符串」两种存储形态，用于判断引脚是否真的变化 */
export function pinsSignature(value: unknown): string {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return "";
    }
  }
  if (!Array.isArray(parsed)) return "";
  const pairs = parsed
    .map((raw) => {
      const pin = raw as { number?: unknown; name?: unknown };
      return {
        number: String(pin?.number ?? "").trim(),
        name: String(pin?.name ?? "").trim(),
      };
    })
    .filter((pin) => pin.number)
    .map((pin) => `${pin.number}:${pin.name}`)
    .sort();
  return pairs.join("|");
}

function normalizeEnabled(value: unknown): number {
  return value === true || value === 1 || value === "1" ? 1 : 0;
}

function normalizeInt(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function toRow(row: RowDataPacket): SpecPartRow {
  return row as SpecPartRow;
}

export async function listSpecParts(options: { enabledOnly?: boolean } = {}): Promise<SpecPartRow[]> {
  const where = options.enabledOnly ? "WHERE enabled = 1" : "";
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT * FROM hardware_spec_parts ${where} ORDER BY sort_order ASC, priority ASC, id ASC`,
  );
  return rows.map(toRow);
}

/**
 * 列表行：不带 pins_json（引脚数组可能很长），只给引脚数，减小分页响应体积。
 * 编辑时再按 id 拉详情。
 */
export interface SpecPartSummaryRow extends Omit<SpecPartRow, "pins_json"> {
  pin_count: number | null;
}

export interface SpecPartPage {
  items: SpecPartSummaryRow[];
  total: number;
  page: number;
  pageSize: number;
}

export type SpecPartStatusFilter = "enabled" | "disabled" | "verified" | "failed" | "unverified";

/** 后台分页列表：支持关键词（名称/symbol/footprint）、只看启用、按状态筛选 */
export async function listSpecPartsPage(
  options: {
    page?: unknown;
    pageSize?: unknown;
    keyword?: unknown;
    enabledOnly?: boolean;
    status?: unknown;
  } = {},
): Promise<SpecPartPage> {
  const { page, pageSize, offset } = normalizePaging(options);
  const keyword = String(options.keyword ?? "").trim();

  const where: string[] = [];
  const params: string[] = [];
  if (options.enabledOnly) where.push("enabled = 1");
  const status = String(options.status ?? "").trim() as SpecPartStatusFilter | "";
  if (status === "enabled") where.push("enabled = 1");
  else if (status === "disabled") where.push("enabled = 0");
  else if (status === "verified") where.push("verify_status = 'ok'");
  else if (status === "failed") where.push("verify_status = 'failed'");
  else if (status === "unverified") where.push("verify_status <> 'ok'");
  if (keyword) {
    where.push("(name LIKE ? OR lib_id LIKE ? OR footprint LIKE ?)");
    const like = `%${keyword}%`;
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [countRows] = await getPool().execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM hardware_spec_parts ${whereSql}`,
    params,
  );
  const total = Number((countRows[0] as { total?: number } | undefined)?.total ?? 0);

  // LIMIT/OFFSET 是 clamp 过的整数，直接拼接（无注入面）
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT id, kind, name, lib_id, footprint, description, keywords, integration,
            source, source_ref, source_version, license, catalog_version,
            enabled, priority, sort_order, verified_at, verify_status,
            verify_error, verify_metrics_json,
            JSON_LENGTH(pins_json) AS pin_count,
            created_at, updated_at
       FROM hardware_spec_parts
       ${whereSql}
      ORDER BY sort_order ASC, priority ASC, id ASC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params,
  );

  return {
    items: rows.map((row) => row as unknown as SpecPartSummaryRow),
    total,
    page,
    pageSize,
  };
}

export async function getSpecPart(id: number): Promise<SpecPartRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    "SELECT * FROM hardware_spec_parts WHERE id = ?",
    [id],
  );
  return rows.length ? toRow(rows[0]) : null;
}

export async function createSpecPart(input: SpecPartInput): Promise<SpecPartRow> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO hardware_spec_parts
       (kind, name, lib_id, footprint, description, keywords, integration, pins_json,
        source, source_ref, source_version, license, catalog_version,
        enabled, priority, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(input.kind || "other").slice(0, 32),
      String(input.name).slice(0, 120),
      String(input.libId).slice(0, 160),
      String(input.footprint || "").slice(0, 160),
      input.description ? String(input.description).slice(0, 500) : null,
      input.keywords ? String(input.keywords).slice(0, 255) : null,
      input.integration ? String(input.integration).slice(0, 1000) : null,
      normalizePins(input.pins),
      String(input.source || "manual").slice(0, 16),
      input.sourceRef ? String(input.sourceRef).slice(0, 160) : null,
      input.sourceVersion ? String(input.sourceVersion).slice(0, 64) : null,
      input.license ? String(input.license).slice(0, 64) : null,
      input.catalogVersion ? String(input.catalogVersion).slice(0, 32) : null,
      normalizeEnabled(input.enabled),
      normalizeInt(input.priority, 100),
      normalizeInt(input.sortOrder, 0),
    ],
  );
  const row = await getSpecPart(result.insertId);
  if (!row) throw new Error("器件创建失败");
  await refreshSpecPartsCache();
  return row;
}

export async function updateSpecPart(
  id: number,
  input: Partial<SpecPartInput>,
): Promise<boolean> {
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  const push = (column: string, value: string | number | null) => {
    sets.push(`${column} = ?`);
    params.push(value);
  };

  if (input.kind !== undefined) push("kind", String(input.kind).slice(0, 32));
  if (input.name !== undefined) push("name", String(input.name).slice(0, 120));
  if (input.libId !== undefined) push("lib_id", String(input.libId).slice(0, 160));
  if (input.footprint !== undefined) push("footprint", String(input.footprint || "").slice(0, 160));
  if (input.description !== undefined) {
    push("description", input.description ? String(input.description).slice(0, 500) : null);
  }
  if (input.keywords !== undefined) {
    push("keywords", input.keywords ? String(input.keywords).slice(0, 255) : null);
  }
  if (input.integration !== undefined) {
    push("integration", input.integration ? String(input.integration).slice(0, 1000) : null);
  }
  if (input.pins !== undefined) push("pins_json", normalizePins(input.pins));
  if (input.source !== undefined) push("source", String(input.source).slice(0, 16));
  if (input.sourceRef !== undefined) {
    push("source_ref", input.sourceRef ? String(input.sourceRef).slice(0, 160) : null);
  }
  if (input.sourceVersion !== undefined) {
    push("source_version", input.sourceVersion ? String(input.sourceVersion).slice(0, 64) : null);
  }
  if (input.license !== undefined) {
    push("license", input.license ? String(input.license).slice(0, 64) : null);
  }
  if (input.catalogVersion !== undefined) {
    push("catalog_version", input.catalogVersion ? String(input.catalogVersion).slice(0, 32) : null);
  }
  if (input.enabled !== undefined) push("enabled", normalizeEnabled(input.enabled));
  if (input.priority !== undefined) push("priority", normalizeInt(input.priority, 100));
  if (input.sortOrder !== undefined) push("sort_order", normalizeInt(input.sortOrder, 0));

  // 引脚/封装**真的变了**才作废试跑结论：管理后台二次保存同样的引脚、种子脚本重复导入，
  // 都不应该把已经通过的器件打回 unknown（否则会被能力目录/生成流程当成未验证）。
  if (input.pins !== undefined || input.footprint !== undefined) {
    const current = await getSpecPart(id);
    const pinsChanged =
      input.pins !== undefined &&
      pinsSignature(current?.pins_json) !== pinsSignature(input.pins);
    const footprintChanged =
      input.footprint !== undefined &&
      String(current?.footprint ?? "") !== String(input.footprint ?? "");
    if (pinsChanged || footprintChanged) {
      push("verify_status", "unknown");
      push("verify_error", null);
    }
  }

  if (!sets.length) return Boolean(await getSpecPart(id));

  params.push(id);
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE hardware_spec_parts SET ${sets.join(", ")} WHERE id = ?`,
    params,
  );
  await refreshSpecPartsCache();
  return result.affectedRows > 0;
}

export async function deleteSpecPart(id: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM hardware_spec_parts WHERE id = ?",
    [id],
  );
  await refreshSpecPartsCache();
  return result.affectedRows > 0;
}

/** 单次批量操作的上限（防止误传超大数组把连接打满） */
export const MAX_BATCH_DELETE = 200;

/** id 列表去重 + 过滤非法值 + 截断到上限 */
export function normalizeIdList(ids: unknown): number[] {
  const list = Array.isArray(ids) ? ids : [];
  return [
    ...new Set(
      list
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  ].slice(0, MAX_BATCH_DELETE);
}

/** 批量删除，返回实际删除条数 */
export async function deleteSpecParts(ids: unknown): Promise<number> {
  const unique = normalizeIdList(ids);
  if (!unique.length) return 0;
  const placeholders = unique.map(() => "?").join(",");
  const [result] = await getPool().execute<ResultSetHeader>(
    `DELETE FROM hardware_spec_parts WHERE id IN (${placeholders})`,
    unique,
  );
  await refreshSpecPartsCache();
  return result.affectedRows;
}

export interface SpecPartStats {
  total: number;
  enabled: number;
  verified: number;
  failed: number;
}

/** 器件目录总览：总数 / 已启用 / 试跑通过 / 试跑失败（全量，不受分页影响） */
export async function getSpecPartStats(): Promise<SpecPartStats> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total,
            SUM(enabled = 1) AS enabled,
            SUM(verify_status = 'ok') AS verified,
            SUM(verify_status = 'failed') AS failed
       FROM hardware_spec_parts`,
  );
  const row = (rows[0] ?? {}) as Record<string, unknown>;
  const read = (value: unknown): number => {
    const number = Number(value ?? 0);
    return Number.isFinite(number) ? number : 0;
  };
  return {
    total: read(row.total),
    enabled: read(row.enabled),
    verified: read(row.verified),
    failed: read(row.failed),
  };
}

/** 按 id 取多条记录（删除前先取 lib_id/footprint 用于清理库文件） */
export async function getSpecPartsByIds(ids: unknown): Promise<SpecPartRow[]> {
  const list = normalizeIdList(ids);
  if (!list.length) return [];
  const placeholders = list.map(() => "?").join(",");
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT * FROM hardware_spec_parts WHERE id IN (${placeholders})`,
    list,
  );
  return rows as SpecPartRow[];
}

/** 记录一次试跑结果（ok / failed），返回更新后的行 */
export async function markSpecPartVerified(
  id: number,
  outcome: { ok: boolean; error?: string | null; metrics?: unknown },
): Promise<SpecPartRow | null> {
  await getPool().execute(
    `UPDATE hardware_spec_parts
        SET verify_status = ?,
            verify_error = ?,
            verify_metrics_json = ?,
            verified_at = IF(? = 1, NOW(), verified_at)
      WHERE id = ?`,
    [
      outcome.ok ? "ok" : "failed",
      outcome.error ? String(outcome.error).slice(0, 1000) : null,
      outcome.metrics ? JSON.stringify(outcome.metrics) : null,
      outcome.ok ? 1 : 0,
      id,
    ],
  );
  return getSpecPart(id);
}

/**
 * 导入 ingest 快照。
 * 已存在的 (lib_id, footprint) 只更新元数据，不改 enabled —— 避免重复导入把人工启用状态冲掉。
 */
export async function importSpecParts(
  entries: SpecPartImportEntry[],
  options: { enabled?: boolean; source?: string; catalogVersion?: string | null } = {},
): Promise<{ inserted: number; updated: number; skipped: number }> {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const entry of entries) {
    const libId = String(entry.libId ?? entry.symbol ?? "").trim();
    const name = String(entry.name ?? libId.split(":").pop() ?? "").trim();
    const footprint = String(entry.footprint ?? "").trim();
    const pins = normalizePins(entry.pins);
    if (!libId || !name || !footprint || !pins) {
      skipped += 1;
      continue;
    }
    // 单条可覆盖来源：LCSC 通道的器件 source=lcsc、source_ref=料号
    const entrySource = String(entry.source || options.source || "kicad").slice(0, 16);
    // 重新导入一律重置试跑状态：定义可能变了，旧结论不能复用（启用状态保留）
    const [result] = await getPool().execute<ResultSetHeader>(
      `INSERT INTO hardware_spec_parts
         (kind, name, lib_id, footprint, description, keywords, pins_json,
          source, source_ref, source_version, license, catalog_version, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         verify_status = 'unknown',
         verify_error = NULL,
         name = VALUES(name),
         description = VALUES(description),
         keywords = VALUES(keywords),
         pins_json = VALUES(pins_json),
         source = VALUES(source),
         source_ref = VALUES(source_ref),
         source_version = VALUES(source_version),
         license = VALUES(license),
         catalog_version = VALUES(catalog_version)`,
      [
        "other",
        name.slice(0, 120),
        libId.slice(0, 160),
        footprint.slice(0, 160),
        entry.description ? String(entry.description).slice(0, 500) : null,
        entry.keywords ? String(entry.keywords).slice(0, 255) : null,
        pins,
        entrySource,
        String(entry.sourceRef || libId).slice(0, 160),
        entry.sourceVersion ? String(entry.sourceVersion).slice(0, 64) : null,
        entry.license ? String(entry.license).slice(0, 64) : null,
        options.catalogVersion ? String(options.catalogVersion).slice(0, 32) : null,
        normalizeEnabled(options.enabled),
      ],
    );
    if (result.affectedRows === 2) updated += 1;
    else if (result.affectedRows === 1) inserted += 1;
    else updated += 1; // 值相同：MySQL 返回 0，但记录确实存在
  }

  await refreshSpecPartsCache();
  return { inserted, updated, skipped };
}

// ---------------------------------------------------------------- 同步缓存

let cachedEnabled: SpecPartRow[] = [];

/** 供生成链路同步读取（服务启动时加载，后台改动后立即刷新） */
export function getEnabledSpecPartsSync(): SpecPartRow[] {
  return cachedEnabled;
}

export async function refreshSpecPartsCache(): Promise<SpecPartRow[]> {
  try {
    cachedEnabled = await listSpecParts({ enabledOnly: true });
  } catch {
    // 表还没建好（首次启动）时保持空缓存，生成链路按内置目录工作
    cachedEnabled = [];
  }
  return cachedEnabled;
}
