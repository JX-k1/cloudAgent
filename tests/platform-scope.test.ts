import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_PLATFORM_SCOPE,
  PLATFORM_SCOPE_LIMITS,
  normalizePlatformScope,
  parsePlatformScopeItems,
} from "../src/platformScope";

test("范围说明默认同时包含能力与边界", () => {
  assert.ok(DEFAULT_PLATFORM_SCOPE.title);
  assert.ok(DEFAULT_PLATFORM_SCOPE.intro);
  assert.ok(DEFAULT_PLATFORM_SCOPE.can.length > 0);
  assert.ok(DEFAULT_PLATFORM_SCOPE.cannot.length > 0);
  assert.match(DEFAULT_PLATFORM_SCOPE.can.join("\n"), /2 层板/);
  assert.match(DEFAULT_PLATFORM_SCOPE.cannot.join("\n"), /不是可直接烧录的固件/);
});

test("范围说明按行拆分并清理空行", () => {
  assert.deepEqual(parsePlatformScopeItems(" 第一条 \r\n\r\n 第二条\n"), [
    "第一条",
    "第二条",
  ]);
  assert.deepEqual(parsePlatformScopeItems([]), []);
});

test("后台保存时规范标题与两侧列表，导语允许留空", () => {
  const scope = normalizePlatformScope({
    title: "  当前范围  ",
    intro: "   ",
    can: ["  软件  ", ""],
    cannot: "不做制造\n\n 不做认证 ",
  });
  assert.deepEqual(scope, {
    title: "当前范围",
    intro: "",
    can: ["软件"],
    cannot: ["不做制造", "不做认证"],
  });
});

test("范围说明必须提供标题以及能做什么、不能做什么各至少一条", () => {
  assert.throws(
    () =>
      normalizePlatformScope({
        title: " ",
        intro: "",
        can: ["能力"],
        cannot: ["边界"],
      }),
    /范围标题不能为空/,
  );
  assert.throws(
    () =>
      normalizePlatformScope({
        title: "范围",
        intro: "",
        can: "",
        cannot: ["边界"],
      }),
    /至少填写一条「能做什么」/,
  );
  assert.throws(
    () =>
      normalizePlatformScope({
        title: "范围",
        intro: "",
        can: ["能力"],
        cannot: [" ", ""],
      }),
    /至少填写一条「不能做什么」/,
  );
});

test("范围说明限制标题、条数、单条长度与导语长度", () => {
  const base = {
    title: "范围",
    intro: "",
    can: ["能力"],
    cannot: ["边界"],
  };
  assert.throws(
    () =>
      normalizePlatformScope({
        ...base,
        title: "标".repeat(PLATFORM_SCOPE_LIMITS.title + 1),
      }),
    /范围标题不能超过/,
  );
  assert.throws(
    () =>
      normalizePlatformScope({
        ...base,
        intro: "导".repeat(PLATFORM_SCOPE_LIMITS.intro + 1),
      }),
    /范围导语不能超过/,
  );
  assert.throws(
    () =>
      normalizePlatformScope({
        ...base,
        can: Array.from(
          { length: PLATFORM_SCOPE_LIMITS.maxItems + 1 },
          (_, index) => `能力 ${index}`,
        ),
      }),
    /最多填写/,
  );
  assert.throws(
    () =>
      normalizePlatformScope({
        ...base,
        cannot: ["边".repeat(PLATFORM_SCOPE_LIMITS.itemLength + 1)],
      }),
    /每条不能超过/,
  );
});
