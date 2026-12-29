import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_HOME_STARTER_IDEAS,
  HOME_STARTER_IDEA_LIMITS,
  normalizeHomeStarterIdeas,
} from "../src/homeStarterIdeas";

test("首页「试试」默认保留现有三条快捷灵感", () => {
  assert.deepEqual(
    DEFAULT_HOME_STARTER_IDEAS.map((item) => item.label),
    ["桌面温湿度计", "智能植物浇水器", "AI 桌面宠物"],
  );
  assert.ok(DEFAULT_HOME_STARTER_IDEAS.every((item) => item.prompt.length > 0));
});

test("首页「试试」支持编辑、排序后的数据，并清理首尾空格", () => {
  assert.deepEqual(
    normalizeHomeStarterIdeas([
      { label: "  新按钮  ", prompt: "  新的需求内容  " },
      { label: "第二条", prompt: "第二段内容", extra: true },
    ]),
    [
      { label: "新按钮", prompt: "新的需求内容" },
      { label: "第二条", prompt: "第二段内容" },
    ],
  );
});

test("首页「试试」允许后台清空列表", () => {
  assert.deepEqual(normalizeHomeStarterIdeas([]), []);
});

test("首页「试试」校验结构、必填、数量与长度", () => {
  assert.throws(() => normalizeHomeStarterIdeas(null), /数据格式不正确/);
  assert.throws(
    () => normalizeHomeStarterIdeas([{ label: " ", prompt: "内容" }]),
    /缺少按钮文字/,
  );
  assert.throws(
    () => normalizeHomeStarterIdeas([{ label: "按钮", prompt: " " }]),
    /缺少点击后填入的内容/,
  );
  assert.throws(
    () =>
      normalizeHomeStarterIdeas(
        Array.from({ length: HOME_STARTER_IDEA_LIMITS.maxItems + 1 }, (_, index) => ({
          label: `按钮 ${index}`,
          prompt: "内容",
        })),
      ),
    /最多保留/,
  );
  assert.throws(
    () =>
      normalizeHomeStarterIdeas([
        {
          label: "标".repeat(HOME_STARTER_IDEA_LIMITS.labelLength + 1),
          prompt: "内容",
        },
      ]),
    /按钮文字不能超过/,
  );
  assert.throws(
    () =>
      normalizeHomeStarterIdeas([
        {
          label: "按钮",
          prompt: "需".repeat(HOME_STARTER_IDEA_LIMITS.promptLength + 1),
        },
      ]),
    /填入内容不能超过/,
  );
});
