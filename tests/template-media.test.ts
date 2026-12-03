import assert from "node:assert/strict";
import { test } from "node:test";

import { extractTemplateMediaKeys } from "../src/db/productTemplateMedia";

const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

test("extractTemplateMediaKeys 从封面 URL 提取 media_key", () => {
  assert.deepEqual(
    extractTemplateMediaKeys(`/api/product-templates/media/${A}`),
    [A],
  );
});

test("extractTemplateMediaKeys 从图集 JSON 提取多个 key 并去重", () => {
  const gallery = [
    { url: `/api/product-templates/media/${A}`, caption: "正面" },
    { url: `/api/product-templates/media/${B}`, caption: "接口" },
    { url: `/api/product-templates/media/${A}`, caption: "重复" },
  ];
  assert.deepEqual(extractTemplateMediaKeys(gallery).sort(), [A, B].sort());
  assert.deepEqual(
    extractTemplateMediaKeys(JSON.stringify(gallery)).sort(),
    [A, B].sort(),
  );
});

test("extractTemplateMediaKeys 忽略外部 URL、非法 key 与空值", () => {
  assert.deepEqual(extractTemplateMediaKeys(null), []);
  assert.deepEqual(extractTemplateMediaKeys(undefined), []);
  assert.deepEqual(extractTemplateMediaKeys(""), []);
  assert.deepEqual(extractTemplateMediaKeys("https://example.com/a.png"), []);
  assert.deepEqual(
    extractTemplateMediaKeys("/api/product-templates/media/not-a-key"),
    [],
  );
  assert.deepEqual(
    extractTemplateMediaKeys([
      { url: "https://example.com/a.png" },
      { url: `/api/product-templates/media/${A}` },
      { url: "/api/kicad-preview/1/pcb.png" },
    ]),
    [A],
  );
});

test("extractTemplateMediaKeys 对不可序列化输入返回空数组", () => {
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.deepEqual(extractTemplateMediaKeys(circular), []);
});
