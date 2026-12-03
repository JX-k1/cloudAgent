import assert from "node:assert/strict";
import { test } from "node:test";

import {
  builtinCoverFileNames,
  coverMimeFromFileName,
  coverPresetKeyFromFileName,
  coverPresetLabelFromKey,
} from "../src/db/productCoverPresets";

test("内置封面只认 png / jpg / jpeg / webp（大小写不敏感）", () => {
  assert.equal(coverMimeFromFileName("cover-01.jpg"), "image/jpeg");
  assert.equal(coverMimeFromFileName("cover-02.JPEG"), "image/jpeg");
  assert.equal(coverMimeFromFileName("cover-03.png"), "image/png");
  assert.equal(coverMimeFromFileName("cover-04.webp"), "image/webp");
  // 不支持 / 不是图片的扩展名直接跳过，不要把 gif、svg、说明文件播种进库
  assert.equal(coverMimeFromFileName("cover.svg"), null);
  assert.equal(coverMimeFromFileName("cover.gif"), null);
  assert.equal(coverMimeFromFileName("README"), null);
  assert.equal(coverMimeFromFileName(""), null);
});

test("封面标识取文件名（不含扩展名，最长 64 字符）", () => {
  assert.equal(coverPresetKeyFromFileName("cover-01.jpg"), "cover-01");
  assert.equal(coverPresetKeyFromFileName("neon-02.PNG"), "neon-02");
  assert.equal(coverPresetKeyFromFileName("a".repeat(80) + ".png").length, 64);
});

test("后台展示名：cover-01 → 预设封面 01，其它文件名原样", () => {
  assert.equal(coverPresetLabelFromKey("cover-01"), "预设封面 01");
  assert.equal(coverPresetLabelFromKey("cover-7"), "预设封面 07");
  assert.equal(coverPresetLabelFromKey("cover_12"), "预设封面 12");
  assert.equal(coverPresetLabelFromKey("neon-grid"), "neon-grid");
  assert.equal(coverPresetLabelFromKey(""), "");
});

test("内置封面文件按数字自然排序，且过滤不支持的文件", () => {
  const names = [
    "cover-10.jpg",
    "cover-2.png",
    ".DS_Store",
    "cover-1.webp",
    "notes.txt",
    "cover-03.gif",
  ];
  assert.deepEqual(builtinCoverFileNames(names), ["cover-1.webp", "cover-2.png", "cover-10.jpg"]);
  assert.deepEqual(builtinCoverFileNames([]), []);
});
