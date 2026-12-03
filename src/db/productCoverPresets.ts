// 内置产品封面（产品封面预设）。
//
// 仓库里自带一组封面图（assets/product-covers），服务启动时播种到
// product_cover_presets；后台「产品封面」可以停用 / 改排序 / 上传自定义图。
// 新建产品时如果用户没有配封面，随机挑一张启用中的预设复制成产品封面
// （落到 product_images，走原有的封面读取与替换逻辑）。

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { addProductImage } from "./productImages";

/** 封面预设图片的公开访问前缀（随机 media_key，不可枚举） */
export const PRODUCT_COVER_MEDIA_PATH = "/api/product-covers/media";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

const KEY_PATTERN = /^[a-f0-9]{32}$/;

/** 封面预设运行时目录：默认 data/product-covers，可用环境变量覆盖 */
export function getProductCoverDir(): string {
  const custom = String(process.env.PRODUCT_COVER_DIR || "").trim();
  return path.resolve(custom || path.join("data", "product-covers"));
}

/** 随版本发布的内置封面目录（源文件，启动时复制到运行时目录） */
export function getBuiltinProductCoverDir(): string {
  const custom = String(process.env.PRODUCT_COVER_ASSET_DIR || "").trim();
  return path.resolve(custom || path.join("assets", "product-covers"));
}

function resolveCoverPath(mediaKey: string, mime: string): string {
  const ext = MIME_EXT[mime] || "bin";
  return path.join(getProductCoverDir(), `${mediaKey}.${ext}`);
}

async function removeCoverFile(mediaKey: string, mime: string): Promise<void> {
  try {
    await fs.unlink(resolveCoverPath(mediaKey, mime));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** 图片文件名 → MIME；不支持的扩展名返回 null（用于筛选内置封面） */
export function coverMimeFromFileName(fileName: string): string | null {
  const ext = path.extname(String(fileName || "")).replace(".", "").toLowerCase();
  return EXT_MIME[ext] || null;
}

/** 内置封面的稳定标识：取文件名（不含扩展名） */
export function coverPresetKeyFromFileName(fileName: string): string {
  return path.parse(String(fileName || "")).name.trim().slice(0, 64);
}

/**
 * 后台展示名：`cover-01` → 「预设封面 01」，其它文件名原样返回。
 * 内置图用固定命名，编号让运营一眼能对上。
 */
export function coverPresetLabelFromKey(key: string): string {
  const match = /^cover[-_ ]?(\d{1,3})$/i.exec(String(key || "").trim());
  if (!match) return String(key || "").trim().slice(0, 60);
  return `预设封面 ${match[1].padStart(2, "0")}`;
}

/**
 * 过滤 + 自然排序内置封面文件：只留 png/jpg/jpeg/webp，
 * cover-2 排在 cover-10 前面（按文件名里的数字段比较）。
 */
export function builtinCoverFileNames(names: string[]): string[] {
  return names
    .filter((name) => Boolean(coverMimeFromFileName(name)) && !name.startsWith("."))
    .sort((left, right) =>
      left.localeCompare(right, "zh-CN", { numeric: true, sensitivity: "base" }),
    );
}

export interface ProductCoverPresetRow {
  id: number;
  preset_key: string | null;
  label: string;
  media_key: string;
  mime: string;
  size_bytes: number;
  builtin: number;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface ProductCoverPreset {
  id: number;
  label: string;
  url: string;
  mime: string;
  sizeBytes: number;
  /** 内置封面（来自 assets，只能停用不能删除） */
  builtin: boolean;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
}

const PRESET_FIELDS =
  "id, preset_key, label, media_key, mime, size_bytes, builtin, enabled, sort_order, created_at, updated_at";

function toPreset(row: ProductCoverPresetRow): ProductCoverPreset {
  return {
    id: Number(row.id),
    label: String(row.label || ""),
    url: `${PRODUCT_COVER_MEDIA_PATH}/${row.media_key}`,
    mime: String(row.mime || ""),
    sizeBytes: Number(row.size_bytes) || 0,
    builtin: Number(row.builtin) === 1,
    enabled: Number(row.enabled) === 1,
    sortOrder: Number(row.sort_order) || 0,
    createdAt: String(row.created_at || ""),
  };
}

export async function ensureProductCoverPresetsTable(): Promise<void> {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS product_cover_presets (
      id INT AUTO_INCREMENT PRIMARY KEY COMMENT '封面预设 ID',
      preset_key VARCHAR(64) NULL COMMENT '内置封面标识（文件名）；自定义上传为 NULL',
      label VARCHAR(60) NOT NULL DEFAULT '' COMMENT '后台展示名称',
      media_key CHAR(32) NOT NULL COMMENT '图片访问标识（拼接在 /api/product-covers/media/ 后）',
      mime VARCHAR(20) NOT NULL COMMENT '图片 MIME 类型（image/png、image/jpeg、image/webp）',
      size_bytes INT NOT NULL DEFAULT 0 COMMENT '图片字节数',
      builtin TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否随版本内置：1=内置（只能停用），0=后台上传',
      enabled TINYINT(1) NOT NULL DEFAULT 1 COMMENT '是否参与随机分配：1=启用，0=停用',
      sort_order INT NOT NULL DEFAULT 0 COMMENT '后台排序值，越小越靠前',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      UNIQUE INDEX uq_product_cover_presets_key (preset_key),
      UNIQUE INDEX uq_product_cover_presets_media (media_key),
      INDEX idx_product_cover_presets_enabled (enabled, sort_order)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

/**
 * 播种内置封面：把 assets/product-covers 里新出现的图片复制进运行时目录并入库。
 * 幂等：已存在的 preset_key 跳过（运营停用/改名的记录不会被覆盖）。
 */
export async function seedBuiltinProductCoverPresets(): Promise<number> {
  const dir = getBuiltinProductCoverDir();
  let names: string[] = [];
  try {
    names = builtinCoverFileNames(await fs.readdir(dir));
  } catch {
    // 没有 assets 目录（例如精简部署）时跳过，后台仍可自行上传封面
    return 0;
  }
  if (!names.length) return 0;

  const [rows] = await getPool().query(
    "SELECT preset_key FROM product_cover_presets WHERE preset_key IS NOT NULL",
  );
  const known = new Set(
    (rows as Array<{ preset_key: string }>).map((row) => String(row.preset_key)),
  );

  let added = 0;
  for (const [index, fileName] of names.entries()) {
    const presetKey = coverPresetKeyFromFileName(fileName);
    const mime = coverMimeFromFileName(fileName);
    if (!presetKey || !mime || known.has(presetKey)) continue;

    let buffer: Buffer;
    try {
      buffer = await fs.readFile(path.join(dir, fileName));
    } catch {
      continue;
    }
    if (!buffer.length) continue;

    const mediaKey = crypto.randomBytes(16).toString("hex");
    const target = resolveCoverPath(mediaKey, mime);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, buffer);
    try {
      await getPool().execute<ResultSetHeader>(
        `INSERT INTO product_cover_presets
           (preset_key, label, media_key, mime, size_bytes, builtin, enabled, sort_order)
         VALUES (?, ?, ?, ?, ?, 1, 1, ?)`,
        [
          presetKey,
          coverPresetLabelFromKey(presetKey),
          mediaKey,
          mime,
          buffer.length,
          index * 10,
        ],
      );
    } catch (err) {
      await removeCoverFile(mediaKey, mime).catch(() => {});
      throw err;
    }
    added += 1;
  }
  return added;
}

/** 启动时调用：建表 + 播种内置封面 */
export async function ensureProductCoverPresets(): Promise<number> {
  await ensureProductCoverPresetsTable();
  return seedBuiltinProductCoverPresets();
}

export async function listProductCoverPresets(): Promise<ProductCoverPreset[]> {
  const [rows] = await getPool().query(
    `SELECT ${PRESET_FIELDS} FROM product_cover_presets
      ORDER BY sort_order ASC, id ASC`,
  );
  return (rows as ProductCoverPresetRow[]).map(toPreset);
}

export async function getProductCoverPresetById(
  id: number,
): Promise<ProductCoverPreset | null> {
  const [rows] = await getPool().execute(
    `SELECT ${PRESET_FIELDS} FROM product_cover_presets WHERE id = ? LIMIT 1`,
    [id],
  );
  const row = (rows as ProductCoverPresetRow[])[0];
  return row ? toPreset(row) : null;
}

/** 公开读取：按 media_key 取文件（与产品图片一样不可枚举） */
export async function getProductCoverAssetByKey(
  mediaKey: string,
): Promise<{ mime: string; filePath: string } | null> {
  if (!KEY_PATTERN.test(mediaKey)) return null;
  const [rows] = await getPool().execute(
    "SELECT media_key, mime FROM product_cover_presets WHERE media_key = ? LIMIT 1",
    [mediaKey],
  );
  const row = (rows as Array<{ media_key: string; mime: string }>)[0];
  if (!row || !MIME_EXT[row.mime]) return null;
  return { mime: row.mime, filePath: resolveCoverPath(row.media_key, row.mime) };
}

export interface CreateProductCoverPresetInput {
  label?: string | null;
  mime: string;
  buffer: Buffer;
}

/** 后台上传一张自定义封面（参与随机分配，可删除） */
export async function createProductCoverPreset(
  input: CreateProductCoverPresetInput,
): Promise<ProductCoverPreset> {
  if (!MIME_EXT[input.mime]) throw new Error("不支持的图片格式");
  if (!input.buffer.length) throw new Error("图片内容为空");

  const [maxRows] = await getPool().query(
    "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM product_cover_presets",
  );
  const sortOrder =
    Number((maxRows as Array<{ max_order: number }>)[0]?.max_order || 0) + 10;

  const mediaKey = crypto.randomBytes(16).toString("hex");
  const filePath = resolveCoverPath(mediaKey, input.mime);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, input.buffer);

  let insertId = 0;
  try {
    const [result] = await getPool().execute<ResultSetHeader>(
      `INSERT INTO product_cover_presets
         (preset_key, label, media_key, mime, size_bytes, builtin, enabled, sort_order)
       VALUES (NULL, ?, ?, ?, ?, 0, 1, ?)`,
      [
        String(input.label ?? "").trim().slice(0, 60) || "自定义封面",
        mediaKey,
        input.mime,
        input.buffer.length,
        sortOrder,
      ],
    );
    insertId = result.insertId;
  } catch (err) {
    await removeCoverFile(mediaKey, input.mime);
    throw err;
  }

  const created = await getProductCoverPresetById(insertId);
  if (!created) throw new Error("保存封面失败");
  return created;
}

export async function updateProductCoverPreset(
  id: number,
  patch: { label?: string; enabled?: boolean; sortOrder?: number },
): Promise<ProductCoverPreset | null> {
  const sets: string[] = [];
  const params: Array<string | number> = [];

  if (patch.label !== undefined) {
    const label = String(patch.label ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    if (!label) throw new Error("封面名称不能为空");
    sets.push("label = ?");
    params.push(label);
  }
  if (patch.enabled !== undefined) {
    sets.push("enabled = ?");
    params.push(patch.enabled ? 1 : 0);
  }
  if (patch.sortOrder !== undefined) {
    const value = Math.trunc(Number(patch.sortOrder));
    if (!Number.isFinite(value)) throw new Error("排序值必须是整数");
    sets.push("sort_order = ?");
    params.push(Math.max(-9999, Math.min(9999, value)));
  }
  if (!sets.length) return getProductCoverPresetById(id);

  params.push(id);
  await getPool().execute(
    `UPDATE product_cover_presets SET ${sets.join(", ")} WHERE id = ?`,
    params,
  );
  return getProductCoverPresetById(id);
}

/** 删除自定义封面；内置封面只能停用（否则下次启动会被重新播种） */
export async function deleteProductCoverPreset(id: number): Promise<boolean> {
  const [rows] = await getPool().execute(
    "SELECT id, media_key, mime, builtin FROM product_cover_presets WHERE id = ? LIMIT 1",
    [id],
  );
  const row = (rows as Array<{ id: number; media_key: string; mime: string; builtin: number }>)[0];
  if (!row) return false;
  if (Number(row.builtin) === 1) {
    throw new Error("内置封面不能删除，可以停用后不再参与随机分配");
  }
  await getPool().execute("DELETE FROM product_cover_presets WHERE id = ?", [row.id]);
  await removeCoverFile(row.media_key, row.mime).catch(() => {});
  return true;
}

/**
 * 给产品随机分配一张启用中的封面。
 * 复制文件成产品自己的封面（走 addProductImage 的统一写入），
 * 预设改图/删除都不影响已经分配出去的产品。
 */
export async function assignRandomProductCover(
  userId: number,
  productId: number,
): Promise<boolean> {
  // 取几张候选：某张文件被删/写库失败时还能换下一张
  const [rows] = await getPool().query(
    `SELECT id, media_key, mime FROM product_cover_presets
      WHERE enabled = 1
      ORDER BY RAND()
      LIMIT 5`,
  );
  for (const row of rows as Array<{ id: number; media_key: string; mime: string }>) {
    try {
      const buffer = await fs.readFile(resolveCoverPath(row.media_key, row.mime));
      if (!buffer.length) continue;
      await addProductImage(userId, productId, {
        role: "cover",
        mime: row.mime,
        buffer,
      });
      return true;
    } catch {
      // 换下一张候选
    }
  }
  return false;
}

/**
 * 给「还没有封面」的产品批量补一张随机封面（后台手动触发）。
 * 老产品是功能上线前创建的，创建时不会自动分配。
 */
export async function backfillProductCovers(
  limit = 200,
): Promise<{ assigned: number; total: number }> {
  const safeLimit = Math.max(1, Math.min(1000, Math.trunc(limit) || 200));
  const [rows] = await getPool().query(
    `SELECT p.id, p.user_id
       FROM products p
      WHERE NOT EXISTS (
        SELECT 1 FROM product_images pi
         WHERE pi.product_id = p.id AND pi.role = 'cover'
      )
      ORDER BY p.updated_at DESC
      LIMIT ${safeLimit}`,
  );
  const targets = rows as Array<{ id: number; user_id: number }>;
  let assigned = 0;
  for (const row of targets) {
    if (await assignRandomProductCover(Number(row.user_id), Number(row.id))) {
      assigned += 1;
    }
  }
  return { assigned, total: targets.length };
}
