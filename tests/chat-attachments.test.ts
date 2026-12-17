import assert from "node:assert/strict";
import test from "node:test";

import {
  attachmentKindForMime,
  formatBytes,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  sniffImageMime,
  validateChatAttachment,
} from "../src/db/chatAttachments";
import {
  isTextLikeFile,
  MAX_TEXT_FILE_CHARS,
  truncateFileText,
} from "../src/server/services/chatAttachments";
import { supportsVisionInput } from "../src/server/services/modelCapabilities";

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test("图片按 4MB、普通文件按 20MB 拦截", () => {
  assert.equal(MAX_IMAGE_BYTES, 4 * 1024 * 1024, "图片上限要求 4MB");
  assert.equal(
    validateChatAttachment({ mime: "image/png", size: MAX_IMAGE_BYTES, fileName: "a.png" }),
    null,
  );
  assert.match(
    String(validateChatAttachment({ mime: "image/png", size: MAX_IMAGE_BYTES + 1, fileName: "a.png" })),
    /图片不能超过/,
  );
  assert.equal(
    validateChatAttachment({ mime: "application/pdf", size: MAX_FILE_BYTES, fileName: "a.pdf" }),
    null,
  );
  assert.match(
    String(validateChatAttachment({ mime: "application/pdf", size: MAX_FILE_BYTES + 1, fileName: "a.pdf" })),
    /文件不能超过/,
  );
  assert.equal(
    validateChatAttachment({ mime: "image/png", size: 0, fileName: "a.png" }),
    "文件内容为空",
  );
  assert.equal(
    validateChatAttachment({ mime: "image/png", size: 10, fileName: "   " }),
    "缺少文件名",
  );
  assert.match(
    String(validateChatAttachment({ mime: "image/png", size: 10, fileName: "x".repeat(201) })),
    /文件名过长/,
  );
});

test("只有受支持的图片 MIME 才算 image，其余一律按文件下载", () => {
  assert.equal(attachmentKindForMime("image/png"), "image");
  assert.equal(attachmentKindForMime("image/jpeg; charset=binary"), "image");
  assert.equal(attachmentKindForMime("image/svg+xml"), "file");
  assert.equal(attachmentKindForMime("application/pdf"), "file");
  assert.equal(attachmentKindForMime(""), "file");
});

test("图片文件头与声明类型不一致时能识别出来", () => {
  assert.equal(sniffImageMime(Buffer.concat([PNG_HEADER, Buffer.alloc(4)])), "image/png");
  assert.equal(sniffImageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
  assert.equal(sniffImageMime(Buffer.from("GIF89a......")), "image/gif");
  const webp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("WEBP"),
    Buffer.from([0, 0, 0, 0]),
  ]);
  assert.equal(sniffImageMime(webp), "image/webp");
  assert.equal(sniffImageMime(Buffer.from("<html><body>hi</body></html>")), null);
});

test("文本类文件才抽取正文，二进制只给说明", () => {
  assert.equal(isTextLikeFile("需求.md", "text/markdown"), true);
  assert.equal(isTextLikeFile("board.kicad_sch", "application/octet-stream"), true);
  assert.equal(isTextLikeFile("data.json", "application/json"), true);
  assert.equal(isTextLikeFile("firmware.bin", "application/octet-stream"), false);
  assert.equal(isTextLikeFile("模型.zip", "application/zip"), false);
});

test("超长文件正文被截断并带标记", () => {
  const short = truncateFileText("hello", 10);
  assert.deepEqual(short, { text: "hello", truncated: false });

  const long = truncateFileText("a".repeat(MAX_TEXT_FILE_CHARS + 50));
  assert.equal(long.truncated, true);
  assert.ok(long.text.length < MAX_TEXT_FILE_CHARS + 200);
  assert.match(long.text, /内容已截断/);
});

test("视觉模型判定：纯文本模型不会被塞图片", () => {
  assert.equal(supportsVisionInput("gpt-4o"), true);
  assert.equal(supportsVisionInput("gpt-4o-mini"), true);
  assert.equal(supportsVisionInput("gpt-6.2-astra"), true);
  assert.equal(supportsVisionInput("claude-3-5-sonnet"), true);
  assert.equal(supportsVisionInput("gemini-2.0-flash"), true);
  assert.equal(supportsVisionInput("qwen-vl-max"), true);
  assert.equal(supportsVisionInput("glm-4v"), true);
  // DeepSeek 官方：deepseek-flash（V4.1-Flash）原生多模态
  assert.equal(supportsVisionInput("deepseek-flash"), true);
  assert.equal(supportsVisionInput("deepseek-v4.1-flash"), true);

  assert.equal(supportsVisionInput("deepseek-chat"), false);
  assert.equal(supportsVisionInput("deepseek-reasoner"), false);
  assert.equal(supportsVisionInput("deepseek-v4-pro"), false);
  assert.equal(supportsVisionInput(""), false);
  assert.equal(supportsVisionInput(null), false);
});

test("可用环境变量补充视觉模型名", () => {
  const previous = process.env.CHAT_VISION_MODEL_HINTS;
  process.env.CHAT_VISION_MODEL_HINTS = "my-vl,内部视觉";
  try {
    assert.equal(supportsVisionInput("my-vl-7b"), true);
    assert.equal(supportsVisionInput("deepseek-chat"), false);
  } finally {
    if (previous === undefined) delete process.env.CHAT_VISION_MODEL_HINTS;
    else process.env.CHAT_VISION_MODEL_HINTS = previous;
  }
});

test("文件体积展示", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MB");
});
