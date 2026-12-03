import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

export const PRODUCT_IMAGE_ROLES = ["cover", "gallery"] as const;
export type ProductImageRole = (typeof PRODUCT_IMAGE_ROLES)[number];

/** 封面图每产品最多 1 张；产品图（图集）数量上限 */
export const MAX_GALLERY_IMAGES = 8;

/** 图片对外访问前缀，前端直接拼在 <img src> 上，无需携带登录头 */
export const PRODUCT_MEDIA_PATH = "/api/products/media";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** 图片文件目录：默认 data/product-images，可用环境变量覆盖 */
export function getProductImageDir(): string {
  const custom = String(process.env.PRODUCT_IMAGE_DIR || "").trim();
  return path.resolve(custom || path.join("data", "product-images"));
}

function resolveImagePath(mediaKey: string, mime: string): string {
  const ext = MIME_EXT[mime] || "bin";
  return path.join(getProductImageDir(), `${mediaKey}.${ext}`);
}

export interface ProductImageRow {
  id: number;
  product_id: number;
  user_id: number;
  role: ProductImageRole;
  media_key: string;
  mime: string;
  size_bytes: number;
  caption: string | null;
  sort_order: number;
  created_at: string;
}

/** 对外暴露的图片结构（不含文件路径与用户信息） */
export interface ProductImage {
  id: number;
  role: ProductImageRole;
  url: string;
  caption: string | null;
  sizeBytes: number;
  createdAt: string;
}

function toProductImage(row: ProductImageRow): ProductImage {
  return {
    id: Number(row.id),
    role: row.role,
    url: `${PRODUCT_MEDIA_PATH}/${row.media_key}`,
    caption: row.caption,
    sizeBytes: Number(row.size_bytes) || 0,
    createdAt: row.created_at,
  };
}

const IMAGE_FIELDS = "id, product_id, user_id, role, media_key, mime, size_bytes, caption, sort_order, created_at";

export async function listProductImages(productId: number): Promise<ProductImage[]> {
  const [rows] = await getPool().execute(
    `SELECT ${IMAGE_FIELDS}
       FROM product_images
      WHERE product_id = ?
      ORDER BY FIELD(role, 'cover', 'gallery'), sort_order ASC, id ASC`,
    [productId],
  );
  return (rows as ProductImageRow[]).map(toProductImage);
}

export async function getProductImageByKey(
  mediaKey: string,
): Promise<{ mime: string; filePath: string; sizeBytes: number } | null> {
  if (!/^[a-f0-9]{32}$/.test(mediaKey)) return null;
  const [rows] = await getPool().execute(
    "SELECT media_key, mime, size_bytes FROM product_images WHERE media_key = ? LIMIT 1",
    [mediaKey],
  );
  const row = (rows as Array<{ media_key: string; mime: string; size_bytes: number }>)[0];
  if (!row || !MIME_EXT[row.mime]) return null;
  return {
    mime: row.mime,
    filePath: resolveImagePath(row.media_key, row.mime),
    sizeBytes: Number(row.size_bytes) || 0,
  };
}

async function removeImageFile(mediaKey: string, mime: string): Promise<void> {
  try {
    await fs.unlink(resolveImagePath(mediaKey, mime));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

async function removeImagesRows(row: ProductImageRow): Promise<void> {
  await getPool().execute("DELETE FROM product_images WHERE id = ?", [row.id]);
  await removeImageFile(row.media_key, row.mime);
}

export interface AddProductImageInput {
  role: ProductImageRole;
  mime: string;
  buffer: Buffer;
  caption?: string | null;
}

/**
 * 保存一张产品图片。
 * - cover：覆盖已有封面（旧封面行与文件一并清理）
 * - gallery：追加到图集末尾，超过 MAX_GALLERY_IMAGES 抛错
 */
export async function addProductImage(
  userId: number,
  productId: number,
  input: AddProductImageInput,
): Promise<ProductImage> {
  if (!MIME_EXT[input.mime]) throw new Error("不支持的图片格式");
  if (!input.buffer.length) throw new Error("图片内容为空");

  let previous: ProductImageRow[] = [];
  let sortOrder = 0;

  if (input.role === "cover") {
    const [rows] = await getPool().execute(
      `SELECT ${IMAGE_FIELDS} FROM product_images
        WHERE product_id = ? AND role = 'cover' AND user_id = ?`,
      [productId, userId],
    );
    previous = rows as ProductImageRow[];
  } else {
    const [countRows] = await getPool().execute(
      "SELECT COUNT(*) AS total FROM product_images WHERE product_id = ? AND role = 'gallery'",
      [productId],
    );
    if (Number((countRows as Array<{ total: number }>)[0]?.total || 0) >= MAX_GALLERY_IMAGES) {
      throw new Error(`产品图最多添加 ${MAX_GALLERY_IMAGES} 张`);
    }
    const [maxRows] = await getPool().execute(
      "SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM product_images WHERE product_id = ?",
      [productId],
    );
    sortOrder = Number((maxRows as Array<{ max_order: number }>)[0]?.max_order || 0) + 1;
  }

  const mediaKey = crypto.randomBytes(16).toString("hex");
  const caption = input.caption ? input.caption.slice(0, 200) : null;
  const filePath = resolveImagePath(mediaKey, input.mime);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, input.buffer);

  let insertId = 0;
  try {
    const [result] = await getPool().execute<ResultSetHeader>(
      `INSERT INTO product_images
         (product_id, user_id, role, media_key, mime, size_bytes, caption, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [productId, userId, input.role, mediaKey, input.mime, input.buffer.length, caption, sortOrder],
    );
    insertId = result.insertId;
  } catch (err) {
    await removeImageFile(mediaKey, input.mime);
    throw err;
  }

  for (const row of previous) {
    try {
      await removeImagesRows(row);
    } catch {
      // 旧封面清理失败不影响新封面生效
    }
  }

  await getPool().execute(
    "UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [productId],
  );

  const [rows] = await getPool().execute(
    `SELECT ${IMAGE_FIELDS} FROM product_images WHERE id = ? LIMIT 1`,
    [insertId],
  );
  return toProductImage((rows as ProductImageRow[])[0]);
}

export async function deleteProductImage(
  userId: number,
  productId: number,
  imageId: number,
): Promise<boolean> {
  const [rows] = await getPool().execute(
    `SELECT ${IMAGE_FIELDS} FROM product_images
      WHERE id = ? AND product_id = ? AND user_id = ? LIMIT 1`,
    [imageId, productId, userId],
  );
  const row = (rows as ProductImageRow[])[0];
  if (!row) return false;
  await removeImagesRows(row);
  await getPool().execute(
    "UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [productId],
  );
  return true;
}

export async function updateProductImageCaption(
  userId: number,
  productId: number,
  imageId: number,
  caption: string | null,
): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE product_images SET caption = ?
      WHERE id = ? AND product_id = ? AND user_id = ?`,
    [caption, imageId, productId, userId],
  );
  if (result.affectedRows > 0) {
    await getPool().execute(
      "UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [productId],
    );
  }
  return result.affectedRows > 0;
}

/**
 * 产品被永久删除前先取文件标识，删除成功后再清理文件（数据行由外键级联删除），
 * 避免文件变成孤儿或产品删除失败却先丢掉图片。
 */
export async function collectProductImageFiles(
  productId: number,
): Promise<Array<{ media_key: string; mime: string }>> {
  const [rows] = await getPool().execute(
    "SELECT media_key, mime FROM product_images WHERE product_id = ?",
    [productId],
  );
  return rows as Array<{ media_key: string; mime: string }>;
}

export async function removeProductImageFiles(
  files: Array<{ media_key: string; mime: string }>,
): Promise<void> {
  await Promise.all(files.map((file) => removeImageFile(file.media_key, file.mime)));
}
