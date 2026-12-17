import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_AVATAR_BYTES,
  MAX_PRODUCT_IMAGE_BYTES,
  normalizeImageCaption,
  parseImageDataUrl,
  parseProductImageDataUrl,
  ProductImageError,
  sniffImageMime,
} from "../src/server/services/productImageData";

function pngBytes(): Buffer {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([header, Buffer.alloc(32, 1)]);
}

function jpegBytes(): Buffer {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  return Buffer.concat([header, Buffer.alloc(32, 2)]);
}

function webpBytes(): Buffer {
  const riff = Buffer.from("RIFF", "ascii");
  const size = Buffer.from([0x24, 0x00, 0x00, 0x00]);
  const webp = Buffer.from("WEBP", "ascii");
  return Buffer.concat([riff, size, webp, Buffer.alloc(32, 3)]);
}

function dataUrl(mime: string, buffer: Buffer): string {
  return `data:${mime};base64,${buffer.toString("base64")}`;
}

test("sniffImageMime 识别 PNG / JPEG / WebP 文件头", () => {
  assert.equal(sniffImageMime(pngBytes()), "image/png");
  assert.equal(sniffImageMime(jpegBytes()), "image/jpeg");
  assert.equal(sniffImageMime(webpBytes()), "image/webp");
  assert.equal(sniffImageMime(Buffer.from("hello world, not an image")), null);
  assert.equal(sniffImageMime(Buffer.alloc(0)), null);
});

test("parseProductImageDataUrl 接受合法图片并返回真实 MIME", () => {
  const png = parseProductImageDataUrl(dataUrl("image/png", pngBytes()));
  assert.equal(png.mime, "image/png");
  assert.equal(png.sizeBytes, png.buffer.length);

  const jpg = parseProductImageDataUrl(dataUrl("image/jpg", jpegBytes()));
  assert.equal(jpg.mime, "image/jpeg");

  const webp = parseProductImageDataUrl(dataUrl("image/webp", webpBytes()));
  assert.equal(webp.mime, "image/webp");
});

test("parseProductImageDataUrl 拒绝缺失、空值和非 data URL", () => {
  assert.throws(() => parseProductImageDataUrl(undefined), ProductImageError);
  assert.throws(() => parseProductImageDataUrl(""), ProductImageError);
  assert.throws(
    () => parseProductImageDataUrl("https://example.com/a.png"),
    ProductImageError,
  );
  assert.throws(
    () => parseProductImageDataUrl("data:image/gif;base64,R0lGODlhAQABAAAAACw="),
    ProductImageError,
  );
});

test("parseProductImageDataUrl 拒绝内容与声明格式不一致", () => {
  // 声明 PNG，实际是 JPEG
  assert.throws(
    () => parseProductImageDataUrl(dataUrl("image/png", jpegBytes())),
    ProductImageError,
  );
  // 声称是图片，实际是文本
  const fake = Buffer.from("definitely not an image").toString("base64");
  assert.throws(
    () => parseProductImageDataUrl(`data:image/png;base64,${fake}`),
    ProductImageError,
  );
});

test("parseProductImageDataUrl 拒绝超限图片", () => {
  const base64 = "A".repeat(Math.ceil(MAX_PRODUCT_IMAGE_BYTES / 3) * 4 + 4);
  assert.throws(
    () => parseProductImageDataUrl(`data:image/png;base64,${base64}`),
    /超大|过大/,
  );
});

test("parseProductImageDataUrl 只接受不超过 2MB 的图片", () => {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const exact = Buffer.alloc(MAX_PRODUCT_IMAGE_BYTES);
  header.copy(exact);
  const accepted = parseProductImageDataUrl(dataUrl("image/png", exact));
  assert.equal(accepted.sizeBytes, MAX_PRODUCT_IMAGE_BYTES);

  const over = Buffer.alloc(MAX_PRODUCT_IMAGE_BYTES + 1);
  header.copy(over);
  assert.throws(
    () => parseProductImageDataUrl(dataUrl("image/png", over)),
    /超大|过大/,
  );
});

test("parseProductImageDataUrl 拒绝损坏的 base64", () => {
  assert.throws(
    () => parseProductImageDataUrl("data:image/png;base64,abc"),
    ProductImageError,
  );
});

test("normalizeImageCaption 去空白、截断并归一空值", () => {
  assert.equal(normalizeImageCaption(null), null);
  assert.equal(normalizeImageCaption("   "), null);
  assert.equal(normalizeImageCaption("  正面   图  "), "正面 图");
  assert.equal(normalizeImageCaption("a".repeat(300))?.length, 200);
});

test("parseImageDataUrl 按传入上限校验（头像 512KB）", () => {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const exact = Buffer.alloc(MAX_AVATAR_BYTES);
  header.copy(exact);
  const accepted = parseImageDataUrl(dataUrl("image/png", exact), {
    maxBytes: MAX_AVATAR_BYTES,
  });
  assert.equal(accepted.sizeBytes, MAX_AVATAR_BYTES);

  // 头像上限内能过，超过 512KB 就该被拒（同样的图走产品上限 2MB 仍可接受）
  const over = Buffer.alloc(MAX_AVATAR_BYTES + 1024);
  header.copy(over);
  assert.throws(
    () => parseImageDataUrl(dataUrl("image/png", over), { maxBytes: MAX_AVATAR_BYTES }),
    /512KB/,
  );
  assert.equal(
    parseImageDataUrl(dataUrl("image/png", over), { maxBytes: MAX_PRODUCT_IMAGE_BYTES })
      .sizeBytes,
    over.length,
  );
});
