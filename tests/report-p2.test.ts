import assert from "node:assert/strict";
import test from "node:test";
import { deriveProductName } from "../src/db/products";
import { fetchPlatformFirmware } from "../src/software/productjson/verifyFirmware";

test("P2-8 自动标题完整保留型号与英文单词", () => {
  const title = "SU-03T offline voice fan controller with UART";
  assert.equal(deriveProductName(title), title);
  assert.match(deriveProductName("controller ".repeat(30)), /controller…$/);
});

test("P2-12 平台固件按实际字节计算长度，区分压缩包与错误页", async t => {
  const base = "https://platform.example/home";
  const url = base + "/download/getFirmware?id=1";
  const bytes = Buffer.from([31, 139, 8, 0]);
  const fetcher = t.mock.method(globalThis, "fetch", async () => new Response(bytes));
  const file = await fetchPlatformFirmware(url, base);
  assert.equal(file.extension, "tar.gz");
  assert.deepEqual(file.bytes, bytes);
  assert.equal(fetcher.mock.calls[0].arguments[1]?.redirect, "error");
  await assert.rejects(fetchPlatformFirmware("https://other.example/home/download/getFirmware", base));
  await assert.rejects(fetchPlatformFirmware(base + "/other", base));
  assert.equal(fetcher.mock.callCount(), 1);
  fetcher.mock.mockImplementation(async () => new Response("未登录", { headers: { "Content-Type": "text/html" } }));
  await assert.rejects(fetchPlatformFirmware(url, base), /未返回固件包/);
});
