import assert from "node:assert/strict";
import { test } from "node:test";

import {
  COMPILE_TIMEOUT_MAX_MS,
  compileTimeoutMs,
  describeDesign,
  readDesignShape,
} from "../src/hardware/compileBudget";

const BIG_YAML = `name: "big"
board:
  width: 100
  height: 80
  layers: 2
parts:
${Array.from({ length: 41 }, (_, index) => `  - ref: "R${index + 1}"\n    symbol: "Device:R"`).join("\n")}
`;

test("readDesignShape：器件数与板框都从 yaml 里读出来", () => {
  assert.deepEqual(readDesignShape(BIG_YAML), { parts: 41, width: 100, height: 80 });
  assert.deepEqual(readDesignShape('name: "x"\nparts: []\n'), { parts: 0, width: 0, height: 0 });
});

test("编译预算随器件数增长，并有上下限", () => {
  assert.equal(compileTimeoutMs(0, {}), 120_000);
  assert.equal(compileTimeoutMs(20, {}), 120_000 + 20 * 4_000);
  // 41 器件 ≈ 284s：比原来写死的 180s 宽松，才不会把正常大板判成超时
  assert.equal(compileTimeoutMs(41, {}), 284_000);
  // 封顶 600s
  assert.equal(compileTimeoutMs(200, {}), COMPILE_TIMEOUT_MAX_MS);
  // 环境变量（秒）优先，且夹在 60–3600 之间
  assert.equal(compileTimeoutMs(41, { KICAD_COMPILE_TIMEOUT: "900" }), 900_000);
  assert.equal(compileTimeoutMs(41, { KICAD_COMPILE_TIMEOUT: "5" }), 60_000);
  assert.equal(compileTimeoutMs(41, { KICAD_COMPILE_TIMEOUT: "99999" }), 3_600_000);
  // 非法值退回按器件数计算
  assert.equal(compileTimeoutMs(41, { KICAD_COMPILE_TIMEOUT: "abc" }), 284_000);
  // 0/负数器件数也至少给基础预算
  assert.equal(compileTimeoutMs(-5, {}), 120_000);
});

test("自适应布局预留两次布线时间，重试及显式超时不加倍", () => {
  const adaptive = { KICAD_SPREAD_COST: "20" };
  assert.equal(compileTimeoutMs(35, adaptive), 520_000);
  assert.equal(compileTimeoutMs(100, adaptive), COMPILE_TIMEOUT_MAX_MS);
  assert.equal(compileTimeoutMs(35, { ...adaptive, KICAD_ROUTE_RETRY: "fine" }), 260_000);
  assert.equal(compileTimeoutMs(35, { ...adaptive, KICAD_COMPILE_TIMEOUT: "180" }), 180_000);
});

test("describeDesign 给日志/报错用", () => {
  assert.equal(describeDesign({ parts: 41, width: 110, height: 90 }), "41 器件 · 板框 110×90");
  assert.equal(describeDesign({ parts: 3, width: 0, height: 0 }), "3 器件 · 板框未知");
});
