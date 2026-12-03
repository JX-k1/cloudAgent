import assert from "node:assert/strict";
import { test } from "node:test";

import { autoRoundLimit, buildDegradedResult, DEFAULT_AUTO_ROUNDS, enlargeBoard } from "../src/hardware/kicadAuto";

const YAML = `name: "demo"
board:
  width: 60
  height: 40
  layers: 2
  margin: 3
parts:
  - ref: "U1"
    symbol: "Device:R"
`;

const BIG_YAML = `name: "big"
board:
  width: 100
  height: 80
  layers: 2
parts:
${Array.from({ length: 41 }, (_, index) => `  - ref: "R${index + 1}"\n    symbol: "Device:R"`).join("\n")}
`;

test("板框阶梯：60×40 → 80×60 → 100×80 → 110×90 → 130×110 → 150×120，到顶后不再变", () => {
  const step1 = enlargeBoard(YAML);
  assert.match(step1, /width: 80/);
  assert.match(step1, /height: 60/);
  assert.match(step1, /margin: 4/);

  const step2 = enlargeBoard(step1);
  assert.match(step2, /width: 100/);
  assert.match(step2, /height: 80/);

  const step3 = enlargeBoard(step2);
  assert.match(step3, /width: 110/);
  assert.match(step3, /height: 90/);

  // 41 器件都塞不进 100×80，阶梯必须继续往上，否则只能白烧一轮编译
  const step4 = enlargeBoard(step3);
  assert.match(step4, /width: 130/);
  assert.match(step4, /height: 110/);

  const step5 = enlargeBoard(step4);
  assert.match(step5, /width: 150/);
  assert.match(step5, /height: 120/);

  // 到顶后原样返回，调用方据此判断「不能再放大，交给 AI 修复」
  assert.equal(enlargeBoard(step5), step5);
});

test("器件 ≥36 的板子直接从 100×80 跳到 130×110，不再浪费一轮编译", () => {
  const next = enlargeBoard(BIG_YAML);
  assert.match(next, /width: 130/);
  assert.match(next, /height: 110/);

  // 小器件板子仍按阶梯一格一格走
  assert.match(enlargeBoard(YAML), /width: 80/);
  // 已到 130×110 的拥挤板子，下一步到 150×120
  assert.match(enlargeBoard(next), /width: 150/);
});

test("没有 board 段时原样返回", () => {
  assert.equal(enlargeBoard('name: "x"\nparts: []\n'), 'name: "x"\nparts: []\n');
});

test("最后一轮编译失败时返回最佳一版（degraded），不再丢空结果", () => {
  const preview = {
    id: "p1",
    title: "t",
    createdAt: "",
    ok: false,
    metrics: {
      parts: 41,
      board: { width: 110, height: 90 },
      ercErrors: 1,
      ercWarnings: 9,
      drcErrors: 24,
      drcWarnings: 21,
      unconnected: 6,
      gerberFiles: 21,
    },
    files: { schematic: "", pcb: "", project: "", gerber: "", netlist: "", erc: "", drc: "" },
    warnings: [],
  };
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const result = buildDegradedResult(
    preview as never,
    "yaml",
    "model",
    usage,
    [],
    "编译超时（>180s）",
  );
  assert.equal(result.ok, false);
  assert.equal(result.preview, preview);
  assert.equal(result.degraded, true);
  assert.match(result.warning || "", /DRC 24/);
  assert.match(result.warning || "", /110×90/);
  assert.equal(result.error, "编译超时（>180s）");
});

test("一次都没编译成功时不伪造预览", () => {
  const result = buildDegradedResult(
    null,
    "yaml",
    "model",
    { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    [],
    "编译失败",
  );
  assert.equal(result.preview, null);
  assert.ok(!result.degraded);
  assert.equal(result.error, "编译失败");
});

test("重试轮次默认 5 轮，可被环境变量覆盖并夹在 2–8", () => {
  assert.equal(DEFAULT_AUTO_ROUNDS, 5);
  assert.equal(autoRoundLimit({}), 5);
  assert.equal(autoRoundLimit({ KICAD_AUTO_ROUNDS: "7" }), 7);
  assert.equal(autoRoundLimit({ KICAD_AUTO_ROUNDS: "2" }), 2);
  // 低于下限或非法值退回默认 5 轮
  assert.equal(autoRoundLimit({ KICAD_AUTO_ROUNDS: "1" }), 5);
  assert.equal(autoRoundLimit({ KICAD_AUTO_ROUNDS: "abc" }), 5);
  // 高于上限按 8 轮封顶
  assert.equal(autoRoundLimit({ KICAD_AUTO_ROUNDS: "99" }), 8);
});
