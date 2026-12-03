import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildDesignYaml,
  normalizeDesignName,
  parseDesignJson,
  type DesignBuildDeps,
} from "../src/hardware/kicadDesignBuild";

// 假的「KiCad 库」：只认识两个器件，用来锁定回填/校验逻辑
const CANDIDATES = new Map([
  [
    "RF_Module:ESP32-S3-WROOM-1",
    {
      libId: "RF_Module:ESP32-S3-WROOM-1",
      name: "ESP32-S3-WROOM-1",
      description: "",
      keywords: "",
      lcsc: "",
      pinCount: 41,
      pins: [
        { number: "1", name: "GND" },
        { number: "2", name: "3V3" },
        { number: "4", name: "IO4" },
        { number: "5", name: "IO5" },
      ],
      footprint: "RF_Module:ESP32-S3-WROOM-1",
      footprintSource: "symbol" as const,
    },
  ],
  [
    "Device:R",
    {
      libId: "Device:R",
      name: "R",
      description: "",
      keywords: "",
      lcsc: "",
      pinCount: 2,
      pins: [
        { number: "1", name: "~" },
        { number: "2", name: "~" },
      ],
      footprint: "Resistor_SMD:R_0402_1005Metric",
      footprintSource: "mapped" as const,
    },
  ],
]);

const deps: DesignBuildDeps = {
  read: (libId) => CANDIDATES.get(libId) ?? null,
  suggest: (libId) => (libId.includes("ESP32") ? ["RF_Module:ESP32-S3-WROOM-1"] : []),
};

function designWith(parts: unknown[], extra: Record<string, unknown> = {}) {
  return {
    name: "desk-pet",
    board: { width: 80, height: 60, layers: 2 },
    power_nets: ["+5V", "GND"],
    parts,
    ...extra,
  };
}

test("合法设计：symbol/footprint 由服务端回填，未用引脚自动进 nc", () => {
  const built = buildDesignYaml(
    designWith([
      {
        ref: "U1",
        libId: "RF_Module:ESP32-S3-WROOM-1",
        value: "ESP32-S3-WROOM-1",
        pins: { 1: "GND", 2: "+3V3" },
      },
      { ref: "R1", libId: "Device:R", pins: { 1: "+3V3", 2: "GND" } },
    ]),
    deps,
  );
  assert.deepEqual(built.errors, []);
  assert.match(built.yaml, /symbol: "RF_Module:ESP32-S3-WROOM-1"/);
  assert.match(built.yaml, /footprint: "Resistor_SMD:R_0402_1005Metric"/);
  assert.match(built.yaml, /pins: \{1: "GND", 2: "\+3V3"\}/);
  assert.match(built.yaml, /nc: \["4", "5"\]/);
  assert.equal(built.parts.length, 2);
});

test("模型编造器件：报错并给出相近的真实器件", () => {
  const built = buildDesignYaml(
    designWith([{ ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-99", pins: { 1: "GND" } }]),
    deps,
  );
  assert.equal(built.yaml, "");
  assert.match(built.errors.join("\n"), /KiCad 库里没有 RF_Module:ESP32-S3-WROOM-99/);
  assert.match(built.errors.join("\n"), /RF_Module:ESP32-S3-WROOM-1/);
});

test("引脚号不存在：报错并列出可用引脚", () => {
  const built = buildDesignYaml(
    designWith([
      { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { 99: "GND" } },
      { ref: "R1", libId: "Device:R", pins: { 1: "GND", 2: "GND" } },
    ]),
    deps,
  );
  assert.match(built.errors.join("\n"), /没有引脚 99/);
  assert.match(built.errors.join("\n"), /可用引脚：1,2,4,5/);
});

test("单端普通网络自动改 nc；电源网单端仍报错；非标准电源名告警", () => {
  const built = buildDesignYaml(
    designWith(
      [
        { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { 1: "GND", 2: "+3V3", 4: "ONLY_ONE" } },
        { ref: "R1", libId: "Device:R", pins: { 1: "+3V3", 2: "GND" } },
      ],
      { power_nets: ["+5V", "GND", "VUSB"] },
    ),
    deps,
  );
  assert.deepEqual(built.errors, []);
  assert.match(built.warnings.join("\n"), /网络 ONLY_ONE 只有 1 个引脚，已改为 nc/);
  assert.match(built.warnings.join("\n"), /非标准电源名：VUSB/);
  assert.match(built.yaml, /nc: \["5", "4"\]/, "U1 的 only_one 引脚应进 nc");

  const powerBroken = buildDesignYaml(
    designWith([{ ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { 1: "+5V" } }]),
    deps,
  );
  assert.match(powerBroken.errors.join("\n"), /电源网络 \+5V 只有 1 个引脚/);
});

test("设计 JSON 解析：容忍 Markdown 代码块与前后解释", () => {
  const parsed = parseDesignJson('这是结果：\n```json\n{"name":"x","parts":[]}\n```\n完');
  assert.equal(parsed.design?.name, "x");
  assert.equal(parseDesignJson("抱歉，无法完成").design, null);
});

test("工程名归一化", () => {
  assert.equal(normalizeDesignName("桌宠狗 Desk Pup v1"), "Desk-Pup-v1");
  assert.equal(normalizeDesignName(""), "design");
});
