import assert from "node:assert/strict";
import { test } from "node:test";

import { designVersionDescription, normalizeDesignNote } from "../src/hardware/designNote";

test("normalizeDesignNote 去首尾空白、统一换行、空值返回 null", () => {
  assert.equal(normalizeDesignNote("  第二版换了 ECM  \n"), "第二版换了 ECM");
  assert.equal(normalizeDesignNote("第一行\r\n第二行"), "第一行\n第二行");
  assert.equal(normalizeDesignNote("   \n\t "), null);
  assert.equal(normalizeDesignNote(undefined), null);
  assert.equal(normalizeDesignNote(123 as unknown), null);
});

test("normalizeDesignNote 限长 500 字，覆盖数据库 VARCHAR(500)", () => {
  const note = normalizeDesignNote("备".repeat(800));
  assert.ok(note);
  assert.equal([...note].length, 500);
});

test("designVersionDescription：手写备注优先，留空回退自动摘要", () => {
  const auto = "KiCad AI · 5 器件 · 60×40";
  assert.equal(designVersionDescription("加了 5V 端子", auto), "加了 5V 端子");
  assert.equal(designVersionDescription("   ", auto), auto);
  assert.equal(designVersionDescription(null, auto), auto);
  assert.equal(designVersionDescription(undefined, auto), auto);
});
