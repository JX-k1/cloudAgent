import assert from "node:assert/strict";
import { test } from "node:test";

import { sanitizeDesignYaml } from "../src/hardware/kicadSpec";

const GOOD = `name: demo
board:
  width: 80
  height: 60
power_nets: [+5V, GND]
parts:
  - ref: U1
    symbol: RF_Module:ESP32-S3-WROOM-1
    footprint: RF_Module:ESP32-S3-WROOM-1
    pins: {1: GND}
    nc: ["2"]
`;

test("只保留 6 个合法顶层键，删掉 firmware/enclosure/design_notes", () => {
  const dirty = `${GOOD}design_notes:
  display: 目录里没有 0.96 寸
firmware:
  source: |
    #include <Arduino.h>
    void setup() {}
`;
  const clean = sanitizeDesignYaml(dirty);
  assert.match(clean, /^name: demo$/m);
  assert.match(clean, /^parts:$/m);
  assert.doesNotMatch(clean, /design_notes/);
  assert.doesNotMatch(clean, /firmware/);
  assert.doesNotMatch(clean, /#include/);
  assert.equal(sanitizeDesignYaml(clean), clean.trim());
});

test("保留顶层键之间的嵌套块与列表项", () => {
  const clean = sanitizeDesignYaml(GOOD);
  assert.match(clean, /  width: 80/);
  assert.match(clean, /- ref: U1/);
  assert.match(clean, /nc: \["2"\]/);
});

test("项目名按 Traceforge 规则归一（中文/空格 -> 允许字符）", () => {
  const clean = sanitizeDesignYaml(`name: 桌宠狗 Desk Pup v1
board:
  width: 80
  height: 60
parts:
  - ref: U1
    symbol: RF_Module:ESP32-S3-WROOM-1
    footprint: RF_Module:ESP32-S3-WROOM-1
    pins: {1: GND}
`);
  assert.match(clean, /^name: Desk-Pup-v1$/m);
});

test("项目名为空时回退成 design", () => {
  const clean = sanitizeDesignYaml(`name: "  "
board: {width: 60, height: 40}
parts: []
`);
  assert.match(clean, /^name: design$/m);
});

test("parts 里的布局字段（position/reference_offset 等）会被丢掉", () => {
  const dirty = `name: demo
board:
  width: 80
  height: 60
parts:
  - ref: U1
    symbol: RF_Module:ESP32-S3-WROOM-1
    position: {x: 10, y: 20}
    reference_offset:
      x: 1
      y: 2
    pins: {1: GND}
    footprint: RF_Module:ESP32-S3-WROOM-1
`;
  const clean = sanitizeDesignYaml(dirty);
  assert.doesNotMatch(clean, /position|reference_offset/);
  assert.match(clean, /- ref: U1/);
  assert.match(clean, /pins: \{1: GND\}/);
  assert.match(clean, /footprint: RF_Module:ESP32-S3-WROOM-1/);
});

test("夹在中间的多余键不会带走后面的 parts", () => {
  const dirty = `name: demo
board:
  width: 80
  height: 60
enclosure:
  body: 上下壳
parts:
  - ref: U1
    symbol: RF_Module:ESP32-S3-WROOM-1
    footprint: RF_Module:ESP32-S3-WROOM-1
    pins: {1: GND}
`;
  const clean = sanitizeDesignYaml(dirty);
  assert.match(clean, /^parts:$/m);
  assert.match(clean, /- ref: U1/);
  assert.doesNotMatch(clean, /enclosure|上下壳/);
});
