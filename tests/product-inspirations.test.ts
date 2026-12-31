import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PRODUCT_INSPIRATIONS,
  INSPIRATION_LIMITS,
  normalizeProductInspirations,
  readProductInspirations,
} from "../src/productInspirations";

const [robot, env] = DEFAULT_PRODUCT_INSPIRATIONS;

test("语音小夜灯可以直接选择内置插画，无需填写封面地址", () => {
  const lamp = { ...env, title: "语音小夜灯", art: "nightlight", cover: "" };
  assert.deepEqual(normalizeProductInspirations([lamp]), [lamp]);
  assert.deepEqual(readProductInspirations(JSON.stringify([lamp])), [lamp]);
});

test("产品灵感保留原有五张卡片，未配置或读取失败时回退，清空后保持为空", () => {
  for (const value of [undefined, null, "invalid", [{ title: "不完整" }]]) {
    const cards = readProductInspirations(value);
    assert.deepEqual(cards.map((item) => item.title), [
      "AI 桌面伙伴", "桌面环境站", "自动养护盆栽", "智能健康提醒盒", "全屋中控屏",
    ]);
    assert.ok(cards.every((item) => item.enabled && item.prompt));
    assert.notEqual(cards[0], robot);
  }
  assert.deepEqual(readProductInspirations("[]"), []);
  assert.deepEqual(normalizeProductInspirations([]), []);
});

test("产品灵感按提交顺序保存，保留停用状态、插画和多行需求，移除无关字段", () => {
  const cards = normalizeProductInspirations([
    { ...env, enabled: false, cover: "/station.png", extra: "忽略" },
    { ...robot, title: " 新标题 ", prompt: " 第一行\n第二行 ", cover: "https://example.com/a.png" },
  ]);
  assert.deepEqual(cards, [
    { ...env, enabled: false, cover: "/station.png" },
    { ...robot, title: "新标题", prompt: "第一行\n第二行", cover: "https://example.com/a.png" },
  ]);
  assert.deepEqual(readProductInspirations(JSON.stringify(cards)), cards);
  assert.deepEqual(readProductInspirations(cards), cards);
});

test("产品灵感拒绝无效配置，错误标出出错的卡片", () => {
  assert.throws(() => normalizeProductInspirations(null), /格式/);
  assert.throws(
    () => normalizeProductInspirations(Array(INSPIRATION_LIMITS.maxItems + 1).fill(robot)),
    /最多/,
  );
  for (const key of ["title", "tag", "description", "prompt"] as const) {
    for (const value of [" ", 123, "字".repeat(INSPIRATION_LIMITS[key] + 1)]) {
      assert.throws(() => normalizeProductInspirations([robot, { ...env, [key]: value }]), /第 2 条/);
    }
  }
  for (const art of ["unknown", "constructor", "__proto__"]) {
    assert.throws(() => normalizeProductInspirations([{ ...robot, art }]), /插画/);
  }
  assert.throws(() => normalizeProductInspirations([{ ...env, enabled: "false" }]), /启用状态/);
  for (const cover of ["//example.com", "https://", "/\\example.com", "data:text/html,a", "javascript:alert(1)"]) {
    assert.throws(() => normalizeProductInspirations([{ ...env, cover }]), /封面地址/);
  }
});
