/**
 * 产品图片 / 模板图片上传校验：只接受 PNG / JPEG / WebP 的 data URL，
 * 并按文件头（magic bytes）核对真实格式，避免伪装成图片的任意内容落盘。
 * 单张图片不超过 2MB（前端会先自动压缩）。
 */

export const MAX_PRODUCT_IMAGE_BYTES = 2 * 1024 * 1024;

/** 用户头像：前端会裁成 256×256 的 WebP，512KB 已足够宽松 */
export const MAX_AVATAR_BYTES = 512 * 1024;

const SUPPORTED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

const DATA_URL_PATTERN = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/\s=]+)$/i;

export class ProductImageError extends Error {}

export interface ParsedProductImage {
  buffer: Buffer;
  mime: string;
  sizeBytes: number;
}

/** 把字节上限说成人话：2MB / 512KB */
function formatLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)}MB`;
  }
  return `${Math.round(bytes / 1024)}KB`;
}

export function sniffImageMime(buffer: Buffer): string | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function normalizeDeclaredMime(raw: string): string {
  const value = raw.toLowerCase();
  return value === "jpg" ? "image/jpeg" : `image/${value}`;
}

/**
 * 解析并校验前端提交的图片 data URL（产品图 / 头像共用）。
 * 抛出 ProductImageError 时消息可直接展示给用户。
 */
export function parseImageDataUrl(
  input: unknown,
  options: { maxBytes?: number } = {},
): ParsedProductImage {
  const maxBytes = options.maxBytes ?? MAX_PRODUCT_IMAGE_BYTES;
  const limitText = formatLimit(maxBytes);
  if (typeof input !== "string" || !input.trim()) {
    throw new ProductImageError("请选择图片文件后再上传");
  }
  const raw = input.trim();
  const match = DATA_URL_PATTERN.exec(raw);
  if (!match) {
    throw new ProductImageError("仅支持 PNG / JPEG / WebP 图片");
  }

  const declaredMime = normalizeDeclaredMime(match[1]);
  const base64 = match[2].replace(/\s+/g, "");
  const maxEncodedChars = Math.ceil(maxBytes / 3) * 4;
  if (base64.length > maxEncodedChars) {
    throw new ProductImageError(`图片过大，请压缩到 ${limitText} 以内后再上传`);
  }
  if (!base64 || base64.length % 4 !== 0) {
    throw new ProductImageError("图片数据不完整，请重新选择图片");
  }

  const buffer = Buffer.from(base64, "base64");
  if (!buffer.length) {
    throw new ProductImageError("图片数据为空，请重新选择图片");
  }
  if (buffer.length > maxBytes) {
    throw new ProductImageError(`图片过大，请压缩到 ${limitText} 以内后再上传`);
  }

  const sniffed = sniffImageMime(buffer);
  if (!sniffed) {
    throw new ProductImageError("无法识别图片内容，请换一张 PNG / JPEG / WebP 图片");
  }
  if (!SUPPORTED_MIME.has(sniffed) || sniffed !== declaredMime) {
    throw new ProductImageError("图片格式与内容不一致，请重新导出后再上传");
  }

  return { buffer, mime: sniffed, sizeBytes: buffer.length };
}

/** 产品图 / 模板图上传：默认上限 2MB */
export function parseProductImageDataUrl(input: unknown): ParsedProductImage {
  return parseImageDataUrl(input, { maxBytes: MAX_PRODUCT_IMAGE_BYTES });
}

/** 图片说明：去空白、截断到 200 字；空字符串归一为 null */
export function normalizeImageCaption(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  const text = String(input).replace(/\s+/g, " ").trim();
  return text ? text.slice(0, 200) : null;
}
