import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildVerifyDesignYaml,
  evaluateVerifyGate,
  parseDrcViolationTypes,
} from "../src/hardware/specPartVerify";
import type { KicadPreviewMetrics } from "../src/hardware/kicadPreview";

const METRICS: KicadPreviewMetrics = {
  parts: 1,
  board: { width: 120, height: 100 },
  ercErrors: 0,
  ercWarnings: 4,
  drcErrors: 0,
  drcWarnings: 0,
  unconnected: 0,
  gerberFiles: 5,
};

test("试跑 YAML 用固定板框并把所有引脚接 GND", () => {
  const yaml = buildVerifyDesignYaml({
    name: "SHT30-DIS",
    libId: "Sensor_Humidity:SHT30-DIS",
    footprint: "Sensor_Humidity:SHT30_DIS",
    pins: ["1", "2", "3", "4"],
  });
  assert.match(yaml, /^name: verify_Sensor_Humidity_SHT30_DIS$/m);
  assert.match(yaml, /board: \{width: 120, height: 100, layers: 2/);
  assert.match(yaml, /symbol: Sensor_Humidity:SHT30-DIS/);
  assert.match(yaml, /footprint: Sensor_Humidity:SHT30_DIS/);
  assert.match(yaml, /pins: \{1: GND, 2: GND, 3: GND, 4: GND\}/);
  assert.match(yaml, /power_nets: \[GND\]/);
});

test("名字里的特殊字符不会破坏 YAML", () => {
  const yaml = buildVerifyDesignYaml({
    name: "带有中文与空格的器件",
    libId: "Lib:Part(1)",
    footprint: "Lib:FP",
    pins: ["A1"],
  });
  assert.match(yaml, /^name: verify_Lib_Part_1_$/m);
  assert.match(yaml, /pins: \{A1: GND\}/);
});

test("门禁：干净结果通过，DRC/未连接/无器件都拒绝", () => {
  assert.equal(evaluateVerifyGate(METRICS).ok, true);
  assert.equal(evaluateVerifyGate({ ...METRICS, ercErrors: 3 }).ok, true, "ERC 错误是接线假阳性，不拦");

  const noPart = evaluateVerifyGate({ ...METRICS, parts: 0 });
  assert.equal(noPart.ok, false);
  assert.match(noPart.reason ?? "", /没有器件/);

  const drc = evaluateVerifyGate({ ...METRICS, drcErrors: 2 });
  assert.equal(drc.ok, false);
  assert.match(drc.reason ?? "", /DRC 有 2 个错误/);

  const unconnected = evaluateVerifyGate({ ...METRICS, unconnected: 5 });
  assert.equal(unconnected.ok, false);
  assert.match(unconnected.reason ?? "", /5 个未连接焊盘/);
});

test("门禁：容忍 malformed_courtyard 这类转换库常见错误", () => {
  const metrics = { ...METRICS, drcErrors: 4 };
  assert.equal(evaluateVerifyGate(metrics, 4).ok, true);
  // 只容忍一部分时，剩余错误仍然拦截
  const partial = evaluateVerifyGate(metrics, 2);
  assert.equal(partial.ok, false);
  assert.match(partial.reason ?? "", /DRC 有 2 个错误/);
});

test("parseDrcViolationTypes 按 [type] 统计违规", () => {
  const report = [
    "** Found 3 DRC violations **",
    "[malformed_courtyard]: 封装的外框有错误 (自相交)",
    "[malformed_courtyard]: 封装的外框有错误 (自相交)",
    "[clearance]: 间距不足",
    "",
  ].join("\n");
  assert.deepEqual(parseDrcViolationTypes(report), {
    malformed_courtyard: 2,
    clearance: 1,
  });
  assert.deepEqual(parseDrcViolationTypes(""), {});
});
