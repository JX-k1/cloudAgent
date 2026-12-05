import assert from "node:assert/strict";
import { test } from "node:test";

import { KICAD_SPEC_SYSTEM_PROMPT } from "../src/hardware/kicadSpec";
import {
  buildSpecSystemPrompt,
  estimatePartChars,
  renderExtraCatalog,
  selectSpecParts,
  toSpecCatalogParts,
  type SpecCatalogPart,
} from "../src/hardware/specCatalog";

const PART: SpecCatalogPart = {
  name: "SHT30-DIS",
  libId: "Sensor_Humidity:SHT30-DIS",
  footprint: "Sensor_Humidity:SHT30-DIS_B",
  pins: [
    { number: "1", name: "SDA" },
    { number: "2", name: "ADDR" },
    { number: "3", name: "ALERT" },
    { number: "4", name: "SCL" },
    { number: "5", name: "VDD" },
    { number: "6", name: "VSS" },
  ],
};

test("没有启用器件时提示词逐字不变", () => {
  assert.equal(buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, []), KICAD_SPEC_SYSTEM_PROMPT);
  assert.equal(buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, []).length, KICAD_SPEC_SYSTEM_PROMPT.length);
});

test("启用器件后追加为第 9 组，位置在硬性规则之前", () => {
  const prompt = buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, [PART]);
  const extraAt = prompt.indexOf("9) 后台补充器件");
  const ruleAt = prompt.indexOf("硬性规则：");
  const builtinAt = prompt.indexOf("7) 按键与连接器");
  assert.ok(extraAt > 0, "应包含第 9 组");
  assert.ok(ruleAt > extraAt, "第 9 组应在硬性规则之前");
  assert.ok(extraAt > builtinAt, "第 9 组应在内置 8 组之后");
  assert.match(prompt, /symbol: Sensor_Humidity:SHT30-DIS/);
  assert.match(prompt, /footprint: Sensor_Humidity:SHT30-DIS_B/);
  assert.match(prompt, /pins: 1 SDA, 2 ADDR, 3 ALERT, 4 SCL, 5 VDD, 6 VSS/);
  // 基础的 YAML 结构与硬性规则仍在
  assert.match(prompt, /^name: 项目名$/m);
  assert.match(prompt, /最多 48 个器件/);
});

test("缺少 footprint 或引脚的器件不写进提示词", () => {
  const noFootprint: SpecCatalogPart = { ...PART, footprint: "" };
  const noPins: SpecCatalogPart = { ...PART, pins: [] };
  assert.equal(buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, [noFootprint]), KICAD_SPEC_SYSTEM_PROMPT);
  assert.equal(buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, [noPins]), KICAD_SPEC_SYSTEM_PROMPT);
});

test("引脚过多时只列前 60 个并提示其余放进 nc", () => {
  const many: SpecCatalogPart = {
    ...PART,
    pins: Array.from({ length: 65 }, (_, index) => ({
      number: String(index + 1),
      name: `P${index + 1}`,
    })),
  };
  const text = renderExtraCatalog([many]);
  assert.match(text, /pins: 1 P1/);
  assert.match(text, /其余 5 个引脚全部放进 nc。/);
  assert.equal(text.includes("61 P61"), false);
});

test("最多渲染 30 个器件，避免提示词被撑爆", () => {
  const parts: SpecCatalogPart[] = Array.from({ length: 35 }, (_, index) => ({
    ...PART,
    name: `P${index}`,
    libId: `Test:P${index}`,
  }));
  const text = renderExtraCatalog(parts);
  const count = (text.match(/\n {3}symbol: /g) ?? []).length;
  assert.equal(count, 30);
});

test("toSpecCatalogParts 解析 JSON 字符串引脚并跳过不完整行", () => {
  const parts = toSpecCatalogParts([
    {
      name: "HDC1080",
      lib_id: "Sensor_Humidity:HDC1080",
      footprint: "Package_SON:Texas_PWSON-N6",
      pins_json: JSON.stringify([
        { number: "1", name: "SDA" },
        { number: "", name: "坏数据" },
        { number: "2", name: "GND" },
      ]),
    },
    { name: "无封装", lib_id: "Test:NOFP", footprint: null, pins_json: [] },
    { name: "无引脚", lib_id: "Test:NOPIN", footprint: "Test:F", pins_json: "[]" },
  ]);
  assert.equal(parts.length, 1);
  assert.deepEqual(parts[0].pins, [
    { number: "1", name: "SDA" },
    { number: "2", name: "GND" },
  ]);
});

// ---------------------------------------------------------------- 按需预筛

function catalogPart(name: string, keywords: string, priority: number): SpecCatalogPart {
  return {
    name,
    libId: `Test:${name}`,
    footprint: `Test:${name}`,
    pins: [
      { number: "1", name: "A" },
      { number: "2", name: "B" },
    ],
    keywords,
    description: keywords,
    priority,
  };
}

const CATALOG = [
  catalogPart("ESP32-S3-WROOM-1", "wifi bluetooth mcu", 100),
  catalogPart("SHT30-DIS", "humidity temperature sensor i2c", 100),
  catalogPart("电阻", "resistor passive", 10),
  catalogPart("排针", "connector header", 20),
];

test("预筛：需求里出现型号时优先选中该器件", () => {
  const selected = selectSpecParts(CATALOG, "做一个 ESP32 温湿度采集板");
  assert.equal(selected[0].name, "ESP32-S3-WROOM-1");
});

test("预筛：能按关键词命中（英文/料号）", () => {
  const selected = selectSpecParts(CATALOG, "需要一颗 humidity sensor");
  assert.equal(selected[0].name, "SHT30-DIS");
});

test("预筛：一个都不命中时按 priority 兜底", () => {
  const selected = selectSpecParts(CATALOG, "帮我做个机械臂控制板", { fallbackParts: 2 });
  assert.deepEqual(
    selected.map((item) => item.name),
    ["电阻", "排针"],
  );
});

test("预筛：受条数与字符预算约束", () => {
  const many = Array.from({ length: 20 }, (_, index) =>
    catalogPart(`PART-${index}`, "generic part", 100 + index),
  );
  assert.equal(selectSpecParts(many, "随便做个板子").length, 4);
  assert.equal(selectSpecParts(many, "随便做个板子", { maxParts: 6, fallbackParts: 6 }).length, 6);

  const tiny = selectSpecParts(many, "随便做个板子", { maxChars: 60, fallbackParts: 1 });
  assert.equal(tiny.length, 1, "字符预算不够时至少保留兜底件");
  assert.ok(estimatePartChars(many[0]) > 60);
});

test("预筛结果进入提示词后体积可控", () => {
  const many = Array.from({ length: 20 }, (_, index) =>
    catalogPart(`PART-${index}`, "generic part", 100 + index),
  );
  const selected = selectSpecParts(many, "做个 SHT30 温湿度采集板", { maxParts: 8 });
  const extra = renderExtraCatalog(selected);
  assert.ok(extra.length < 2200, `预筛后第 9 组应小于 2200 字符，实际 ${extra.length}`);
});

test("自建器件的说明与「内部已集成」会写进提示词", () => {
  const part: SpecCatalogPart = {
    ...PART,
    description: "自建温湿度传感器，I2C 接口",
    integration: "内置上拉电阻与 LDO，不要外接上拉/稳压",
  };
  const text = renderExtraCatalog([part]);
  assert.match(text, /说明: 自建温湿度传感器，I2C 接口/);
  assert.match(text, /内部已集成: 内置上拉电阻与 LDO/);
  assert.match(text, /不要为这些功能重复设计外围电路/);

  // 没有说明/集成字段时保持原样（不额外占 token）
  assert.doesNotMatch(renderExtraCatalog([PART]), /内部已集成/);

  // 预筛字符预算把说明/集成也算进去，避免体积失控
  assert.ok(estimatePartChars(part) > estimatePartChars(PART));
});

test("toSpecCatalogParts 透传 integration 字段", () => {
  const [part] = toSpecCatalogParts([
    {
      name: "CI-03T 语音模组",
      lib_id: "ci03t:CI-03T",
      footprint: "ci03t:CI-03T",
      pins_json: [{ number: "1", name: "VCC" }],
      description: "离线语音模组",
      integration: "内置麦克风与功放",
    },
  ]);
  assert.equal(part.integration, "内置麦克风与功放");
  assert.equal(part.description, "离线语音模组");
});
