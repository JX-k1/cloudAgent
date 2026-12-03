import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

/** 模板封面图 / 样例图的公开访问前缀 */
export const TEMPLATE_MEDIA_PATH = "/api/product-templates/media";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const KEY_PATTERN = /^[a-f0-9]{32}$/;
const URL_KEY_PATTERN = new RegExp(
  `${TEMPLATE_MEDIA_PATH.replace(/\//g, "\\/")}\\/([a-f0-9]{32})`,
  "g",
);

/** 模板图片目录：默认 data/product-template-images，可用环境变量覆盖 */
export function getTemplateImageDir(): string {
  const custom = String(process.env.PRODUCT_TEMPLATE_IMAGE_DIR || "").trim();
  return path.resolve(custom || path.join("data", "product-template-images"));
}

function resolveImagePath(mediaKey: string, mime: string): string {
  const ext = MIME_EXT[mime] || "bin";
  return path.join(getTemplateImageDir(), `${mediaKey}.${ext}`);
}

async function removeImageFile(mediaKey: string, mime: string): Promise<void> {
  try {
    await fs.unlink(resolveImagePath(mediaKey, mime));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** 从封面 URL / 图集 JSON 中提取本站上传的 media_key */
export function extractTemplateMediaKeys(value: unknown): string[] {
  if (value == null) return [];
  let text = "";
  try {
    text = JSON.stringify(value);
  } catch {
    return [];
  }
  const keys = new Set<string>();
  for (const match of text.matchAll(URL_KEY_PATTERN)) {
    keys.add(match[1]);
  }
  return Array.from(keys);
}

export interface TemplateMediaAsset {
  mediaKey: string;
  url: string;
  mime: string;
  sizeBytes: number;
}

/** 保存一张模板图片（文件落盘 + 元数据入库），返回可直接写入 cover_url / gallery_json 的地址 */
export async function addTemplateMedia(
  mime: string,
  buffer: Buffer,
): Promise<TemplateMediaAsset> {
  if (!MIME_EXT[mime]) throw new Error("不支持的图片格式");
  if (!buffer.length) throw new Error("图片内容为空");

  const mediaKey = crypto.randomBytes(16).toString("hex");
  const filePath = resolveImagePath(mediaKey, mime);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, buffer);

  try {
    await getPool().execute<ResultSetHeader>(
      `INSERT INTO product_template_media (media_key, mime, size_bytes)
       VALUES (?, ?, ?)`,
      [mediaKey, mime, buffer.length],
    );
  } catch (err) {
    await removeImageFile(mediaKey, mime);
    throw err;
  }

  return {
    mediaKey,
    url: `${TEMPLATE_MEDIA_PATH}/${mediaKey}`,
    mime,
    sizeBytes: buffer.length,
  };
}

export async function getTemplateMediaByKey(
  mediaKey: string,
): Promise<{ mime: string; filePath: string } | null> {
  if (!KEY_PATTERN.test(mediaKey)) return null;
  const [rows] = await getPool().execute(
    "SELECT media_key, mime FROM product_template_media WHERE media_key = ? LIMIT 1",
    [mediaKey],
  );
  const row = (rows as Array<{ media_key: string; mime: string }>)[0];
  if (!row || !MIME_EXT[row.mime]) return null;
  return {
    mime: row.mime,
    filePath: resolveImagePath(row.media_key, row.mime),
  };
}

/**
 * 清理未被任何模板（含历史版本快照）引用的上传图片。
 * 只处理超过 olderThanHours 的文件，避免删掉正在编辑、尚未保存的草稿图片。
 * 服务启动时调用一次即可（模板图片数量很少）。
 */
export async function pruneOrphanTemplateMedia(options: {
  olderThanHours?: number;
  limit?: number;
} = {}): Promise<number> {
  const olderThanHours = Math.max(1, Math.floor(options.olderThanHours ?? 24));
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 200)));

  const [templateRows] = await getPool().query(
    "SELECT cover_url, gallery_json FROM product_templates",
  );
  const referenced = new Set<string>();
  for (const row of templateRows as Array<{
    cover_url: string | null;
    gallery_json: unknown;
  }>) {
    for (const key of extractTemplateMediaKeys(row.cover_url)) referenced.add(key);
    for (const key of extractTemplateMediaKeys(row.gallery_json)) referenced.add(key);
  }

  const [mediaRows] = await getPool().execute(
    `SELECT id, media_key, mime
       FROM product_template_media
      WHERE TIMESTAMPDIFF(HOUR, created_at, NOW()) >= ?
      ORDER BY id ASC
      LIMIT ${limit}`,
    [olderThanHours],
  );

  let removed = 0;
  for (const row of mediaRows as Array<{ id: number; media_key: string; mime: string }>) {
    if (referenced.has(row.media_key)) continue;
    const [versionRows] = await getPool().execute(
      "SELECT 1 FROM product_template_versions WHERE snapshot_json LIKE ? LIMIT 1",
      [`%${TEMPLATE_MEDIA_PATH}/${row.media_key}%`],
    );
    if ((versionRows as unknown[]).length) continue;
    await getPool().execute("DELETE FROM product_template_media WHERE id = ?", [row.id]);
    await removeImageFile(row.media_key, row.mime);
    removed += 1;
  }
  return removed;
}
