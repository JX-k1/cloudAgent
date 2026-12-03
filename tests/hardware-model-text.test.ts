import assert from "node:assert/strict";
import { test } from "node:test";

import { messageText } from "../src/hardware/model";

test("messageText 处理字符串内容", () => {
  assert.equal(messageText("name: demo"), "name: demo");
  assert.equal(messageText("   "), "   ");
});

test("messageText 拼接 content block 数组", () => {
  assert.equal(
    messageText([
      { type: "text", text: "name: demo\n" },
      { type: "text", text: "parts: []" },
    ]),
    "name: demo\nparts: []",
  );
  assert.equal(
    messageText(["第一段", { text: "第二段" }]),
    "第一段第二段",
  );
});

test("messageText 忽略非文本 block 与空值", () => {
  assert.equal(messageText(null), "");
  assert.equal(messageText(undefined), "");
  assert.equal(
    messageText([{ type: "image_url", image_url: { url: "x" } }, { text: "ok" }]),
    "ok",
  );
  assert.equal(messageText({ text: "not-array" }), "");
});
