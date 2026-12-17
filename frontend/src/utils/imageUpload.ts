/**
 * 产品图 / 模板图上传前的本地处理：
 * - 只接受 PNG / JPEG / WebP
 * - 结果不超过 2MB：小图直接上传；大图按最长边 1600px 缩放并转 WebP
 *   （浏览器不支持时退回 JPEG），仍超过 2MB 时逐步降低质量/尺寸直到达标
 */

const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_EDGE = 1600;
/** 上传结果上限：2MB */
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
/** 允许选择的原图上限（超过会在浏览器内压缩） */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const MIN_EDGE = 480;

export interface PreparedImage {
  dataUrl: string;
  mime: string;
  bytes: number;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败，请重试"));
    reader.readAsDataURL(file);
  });
}

function estimateDataUrlBytes(dataUrl: string): number {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1).replace(/\s+/g, "");
  return Math.floor((base64.length * 3) / 4);
}

async function decodeImage(
  file: File,
): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch {
      // 某些浏览器/格式不支持 createImageBitmap，退回 <img> 解码
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("图片解码失败，请换一张图片"));
      element.src = objectUrl;
    });
    return {
      source: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      release: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

function encodeCanvas(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): PreparedImage {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前浏览器无法处理图片，请换一个浏览器再试");
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  let dataUrl = canvas.toDataURL("image/webp", quality);
  let mime = "image/webp";
  if (!dataUrl.startsWith("data:image/webp")) {
    dataUrl = canvas.toDataURL("image/jpeg", quality);
    mime = "image/jpeg";
  }
  return { dataUrl, mime, bytes: estimateDataUrlBytes(dataUrl) };
}

/**
 * 压缩到 2MB 以内：先降质量，再缩小尺寸；仍不达标则报错提示换图。
 * 尺寸已按最长边 1600px 限制，正常照片 1 次到 2 次即可达标。
 */
function compressToLimit(
  source: CanvasImageSource,
  width: number,
  height: number,
): PreparedImage {
  const longest = Math.max(width, height);
  let scale = Math.min(1, MAX_EDGE / longest);
  let quality = 0.9;
  let encoded = encodeCanvas(source, width * scale, height * scale, quality);

  for (let attempt = 0; attempt < 10 && encoded.bytes > MAX_UPLOAD_BYTES; attempt += 1) {
    if (quality > 0.55) {
      quality = Math.max(0.55, quality - 0.1);
    } else {
      scale *= 0.85;
    }
    if (longest * scale < MIN_EDGE) break;
    encoded = encodeCanvas(source, width * scale, height * scale, quality);
  }

  if (encoded.bytes > MAX_UPLOAD_BYTES) {
    throw new Error("图片压缩后仍超过 2MB，请换一张图片或先手动压缩");
  }
  return encoded;
}

export async function prepareImageUpload(file: File): Promise<PreparedImage> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error("仅支持 PNG / JPEG / WebP 图片");
  }
  if (!file.size) {
    throw new Error("图片文件为空，请重新选择");
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error("图片不能超过 20MB，请先压缩后再上传");
  }

  const original = await readAsDataUrl(file);
  if (!original.startsWith("data:image/")) {
    throw new Error("无法读取图片，请重新选择");
  }

  const decoded = await decodeImage(file);
  try {
    const longestEdge = Math.max(decoded.width, decoded.height);
    if (longestEdge <= MAX_EDGE && file.size <= MAX_UPLOAD_BYTES) {
      return {
        dataUrl: original,
        mime: file.type,
        bytes: estimateDataUrlBytes(original),
      };
    }
    return compressToLimit(decoded.source, decoded.width, decoded.height);
  } finally {
    decoded.release();
  }
}

/** 头像边长：256px 在 2 倍屏上也够清晰，单张约 20–40KB */
const AVATAR_EDGE = 256;

/**
 * 头像上传前的本地处理：居中裁成正方形 → 缩到 256×256 → WebP（不支持时 JPEG）。
 * 头像不需要原始分辨率，统一裁方也让列表/菜单里的圆形头像不变形。
 */
export async function prepareAvatarUpload(file: File): Promise<PreparedImage> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error("仅支持 PNG / JPEG / WebP 图片");
  }
  if (!file.size) {
    throw new Error("图片文件为空，请重新选择");
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error("图片不能超过 20MB，请先压缩后再上传");
  }

  const decoded = await decodeImage(file);
  try {
    const side = Math.min(decoded.width, decoded.height);
    if (!side) throw new Error("图片解码失败，请换一张图片");
    const sourceX = Math.max(0, (decoded.width - side) / 2);
    const sourceY = Math.max(0, (decoded.height - side) / 2);

    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_EDGE;
    canvas.height = AVATAR_EDGE;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("当前浏览器无法处理图片，请换一个浏览器再试");
    context.imageSmoothingQuality = "high";
    context.drawImage(
      decoded.source,
      sourceX,
      sourceY,
      side,
      side,
      0,
      0,
      AVATAR_EDGE,
      AVATAR_EDGE,
    );

    let dataUrl = canvas.toDataURL("image/webp", 0.88);
    let mime = "image/webp";
    if (!dataUrl.startsWith("data:image/webp")) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.88);
      mime = "image/jpeg";
    }
    return { dataUrl, mime, bytes: estimateDataUrlBytes(dataUrl) };
  } finally {
    decoded.release();
  }
}
