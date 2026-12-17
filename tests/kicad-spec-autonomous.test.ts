import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyDesignPatch,
  buildDesignYaml,
  normalizeDesignName,
  parseDesignJson,
  parseRepairResponse,
  repairPromptDesignJson,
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

test("修复轮拿到完整设计 JSON（40 个器件也不会被截成半截）", () => {
  // 真实翻车：修复轮按 16k 字符硬截断，设计稍大就是半截 JSON，
  // 模型没法照着改只能整份重写，顺手删掉了没被点名的按键。
  const parts = Array.from({ length: 40 }, (_, index) => ({
    ref: `R${index + 1}`,
    libId: "Device:R",
    value: `10k-${"x".repeat(400)}`,
    pins: { "1": "+5V", "2": "GND" },
  }));
  const text = repairPromptDesignJson(designWith(parts));
  assert.ok(text.length > 16_000, `设计 JSON 应该超过旧上限，实际 ${text.length} 字符`);
  assert.doesNotThrow(() => JSON.parse(text));
  assert.ok(text.endsWith("}"));
});

test("修复轮补丁：只改被点名的器件，没点名的按键不会丢", () => {
  const design = designWith([
    { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { 1: "GND", 2: "+3V3" } },
    { ref: "SW1", libId: "Switch:SW_Push", pins: { 1: "KEY", 2: "GND" } },
  ]);
  const parsed = parseRepairResponse(
    JSON.stringify({
      parts: { U1: { libId: "Device:R", value: "10k", pins: { 1: "GND", 2: "+3V3" } } },
    }),
  );
  assert.ok(parsed?.patch);
  const applied = applyDesignPatch(design, parsed.patch);
  assert.deepEqual(applied.changes, ["修复：更新 U1"]);
  const parts = applied.design.parts as Array<{ ref: string; libId: string }>;
  // 整块板还是两个器件：补丁只动了 U1
  assert.deepEqual(parts.map((part) => part.ref), ["U1", "SW1"]);
  assert.equal(parts[0]?.libId, "Device:R");
  // 补丁里没写的字段按原值保留（ref 由键补齐）
  assert.equal(parts[1]?.libId, "Switch:SW_Push");
});

test("修复轮输出兼容：整份设计照收，器件数组（无 name/board）按补丁处理", () => {
  const full = parseRepairResponse(
    JSON.stringify({ name: "x", board: { width: 60, height: 40 }, parts: [] }),
  );
  assert.ok(full?.design);
  assert.equal(full?.patch, undefined);

  // 只回了一个器件数组、没有 name/board：当补丁，绝不会把整块板覆盖成这一个器件
  const arrayPatch = parseRepairResponse(
    JSON.stringify({ parts: [{ ref: "U1", libId: "Device:R", pins: { 1: "GND" } }] }),
  );
  assert.ok(arrayPatch?.patch);
  assert.equal(arrayPatch?.patch?.parts.length, 1);

  assert.equal(parseRepairResponse("抱歉我无法修复"), null);
});

test("补丁可以新增与删除器件（多余的外围件走 remove）", () => {
  const design = designWith([
    { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { 1: "GND" } },
    { ref: "MK1", libId: "Sensor_Audio:INMP441", pins: { 1: "GND" } },
  ]);
  const applied = applyDesignPatch(design, {
    parts: [{ ref: "U2", libId: "Device:R", pins: { 1: "+5V", 2: "GND" } }],
    remove: ["MK1"],
  });
  assert.deepEqual(
    (applied.design.parts as Array<{ ref: string }>).map((part) => part.ref),
    ["U1", "U2"],
  );
  assert.match(applied.changes.join("\n"), /删除 MK1/);
  assert.match(applied.changes.join("\n"), /新增 U2/);
});
