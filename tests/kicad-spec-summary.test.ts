import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildKicadSpecSummary,
  describeHardwareDesignContext,
  parseKicadSpecSummary,
  readSpecSummary,
} from "../src/hardware/specSummary";

const BLOCK_YAML = `name: esp32s3_usbc_led_b1_v3
fab: jlcpcb
board:
  width: 80
  height: 60
  layers: 2
  thickness: 1.6
  ground_plane: GND
  margin: 4
power_nets:
- +5V
- GND
parts:
- ref: U1
  symbol: RF_Module:ESP32-S3-WROOM-1
  footprint: RF_Module:ESP32-S3-WROOM-1
  value: ESP32-S3-WROOM-1-N16R2
  pins:
    1: GND
    2: +3V3
- ref: J1
  symbol: Connector:USB_C_Receptacle_USB2.0_16P
  footprint: Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12
  value: USB-C-16P
net_classes:
  Power:
    nets: [+5V, GND]
`;

const FLOW_YAML = `name: demo
board: {width: 60, height: 40, layers: 2, ground_plane: GND, margin: 3}
power_nets: [+5V, GND]
parts:
  - ref: U1
    symbol: RF_Module:ESP32-S3-WROOM-1U
    footprint: RF_Module:ESP32-S3-WROOM-1U
    value: ESP32-S3-WROOM-1U-N16R2
  - ref: R1
    symbol: Device:R
    footprint: Resistor_SMD:R_0402_1005Metric
    value: 10k
`;

test("parseKicadSpecSummary reads block-style board and parts", () => {
  const summary = parseKicadSpecSummary(BLOCK_YAML);
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 80, heightMm: 60, layers: 2 });
  assert.equal(summary.parts.length, 2);
  assert.deepEqual(summary.parts[0], {
    ref: "U1",
    value: "ESP32-S3-WROOM-1-N16R2",
    symbol: "RF_Module:ESP32-S3-WROOM-1",
  });
  assert.equal(summary.parts[1].ref, "J1");
});

test("parseKicadSpecSummary reads flow-style board", () => {
  const summary = parseKicadSpecSummary(FLOW_YAML);
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 60, heightMm: 40, layers: 2 });
  assert.deepEqual(
    summary.parts.map((part) => part.ref),
    ["U1", "R1"],
  );
});

test("parseKicadSpecSummary returns null for YAML without board/parts", () => {
  assert.equal(parseKicadSpecSummary("name: x\nfab: jlcpcb\n"), null);
  assert.equal(parseKicadSpecSummary(""), null);
});

test("readSpecSummary prefers the stored summary", () => {
  const summary = readSpecSummary({
    summary: {
      board: { widthMm: 80, heightMm: 60, layers: 2 },
      parts: [{ ref: "U1", value: "ESP32", symbol: "RF_Module:ESP32-S3-WROOM-1" }],
    },
    metrics: { board: { width: 1, height: 1 } },
  });
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 80, heightMm: 60, layers: 2 });
  assert.equal(summary.parts[0].value, "ESP32");
});

test("readSpecSummary still understands the legacy tscircuit shape", () => {
  const summary = readSpecSummary({
    board: { widthMm: 50, heightMm: 30, layers: 4 },
    components: [
      { ref: "U1", part: "ESP32-S3" },
      { ref: "R1", role: "resistor" },
    ],
  });
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 50, heightMm: 30, layers: 4 });
  assert.deepEqual(summary.parts, [
    { ref: "U1", value: "ESP32-S3", symbol: "" },
    { ref: "R1", value: "resistor", symbol: "" },
  ]);
});

test("readSpecSummary falls back to compile metrics for KiCad versions", () => {
  const summary = readSpecSummary({
    kicadPreviewId: "abc",
    metrics: { parts: 3, board: { width: 80, height: 60 } },
    files: {},
  });
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 80, heightMm: 60, layers: null });
  assert.equal(summary.parts.length, 0);
});

test("readSpecSummary accepts a JSON string payload", () => {
  const summary = readSpecSummary(
    JSON.stringify({ board: { width: 40, height: 20 }, components: [] }),
  );
  assert.ok(summary);
  assert.equal(summary.board.widthMm, 40);
});

test("buildKicadSpecSummary fills missing board size from metrics", () => {
  const yaml = "name: x\nparts:\n- ref: U1\n  symbol: Device:R\n  value: 1k\n";
  const summary = buildKicadSpecSummary(yaml, { board: { width: 70, height: 50 } });
  assert.ok(summary);
  assert.deepEqual(summary.board, { widthMm: 70, heightMm: 50, layers: null });
  assert.equal(summary.parts.length, 1);
});

test("describeHardwareDesignContext reads board and parts from kicad_yaml", () => {
  const context = describeHardwareDesignContext({
    name: "esp32 灯带",
    design: {
      revision: 3,
      status: "checked",
      spec_json: { metrics: { parts: 2, board: { width: 80, height: 60 } }, files: {} },
      kicad_yaml: BLOCK_YAML,
    },
  });
  assert.match(context, /^名称：esp32 灯带$/m);
  assert.match(context, /板框：80x60mm，2 层/);
  assert.match(context, /主要器件：U1 ESP32-S3-WROOM-1-N16R2、J1 USB-C-16P/);
  assert.match(context, /当前版本：v3（checked）/);
});

test("describeHardwareDesignContext handles projects without a design", () => {
  assert.equal(
    describeHardwareDesignContext({ name: "空项目", design: null }),
    "名称：空项目\n当前还没有生成版本",
  );
});
