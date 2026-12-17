import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ecmPartCandidates,
  setPartLibrary,
  suggestParts,
  suggestPartsByCategory,
  suggestQueries,
  renderUnknownPartCandidates,
} from "../src/hardware/kicadPartSearch";
import { resolveFootprint } from "../src/hardware/kicadPartSearch";

interface FakeSymbol {
  libId: string;
  name: string;
  description: string;
  keywords: string;
  footprintHint: string;
  pins: Array<{ number: string; name: string }>;
}

// 假索引：故意混入「名字对、没有封装」的符号，验证建议会优先给能落封装的
const SYMBOLS: Record<string, FakeSymbol> = {
  "Regulator_Linear:L7812": {
    libId: "Regulator_Linear:L7812",
    name: "L7812",
    description: "Positive 1.5A 35V Linear Regulator, Fixed Output 12V",
    keywords: "linear regulator 78xx",
    footprintHint: "",
    pins: [
      { number: "1", name: "IN" },
      { number: "2", name: "GND" },
      { number: "3", name: "OUT" },
    ],
  },
  "Regulator_Linear:LM7812_TO220": {
    libId: "Regulator_Linear:LM7812_TO220",
    name: "LM7812_TO220",
    description: "Positive 1.5A 35V Linear Regulator, Fixed Output 12V, TO-220",
    keywords: "linear regulator 78xx",
    footprintHint: "Package_TO_SOT_THT:TO-220-3_Vertical",
    pins: [
      { number: "1", name: "VI" },
      { number: "2", name: "GND" },
      { number: "3", name: "VO" },
    ],
  },
  "Regulator_Linear:L78L12_TO92": {
    libId: "Regulator_Linear:L78L12_TO92",
    name: "L78L12_TO92",
    description: "Positive 0.1A 35V Linear Regulator, Fixed Output 12V",
    keywords: "linear regulator 78xx",
    footprintHint: "Package_TO_SOT_THT:TO-92_Inline",
    pins: [
      { number: "1", name: "VO" },
      { number: "2", name: "GND" },
      { number: "3", name: "VI" },
    ],
  },
  "Acme:Thing_A": {
    libId: "Acme:Thing_A",
    name: "Thing_A",
    description: "generic thing without footprint",
    keywords: "",
    footprintHint: "",
    pins: [{ number: "1", name: "A" }],
  },
  "Acme:Thing_A_TO220": {
    libId: "Acme:Thing_A_TO220",
    name: "Thing_A_TO220",
    description: "generic thing with footprint",
    keywords: "",
    footprintHint: "Package_TO_SOT_THT:TO-220-3_Vertical",
    pins: [{ number: "1", name: "A" }],
  },
  // 真实库里的 6 脚 I2S MEMS 麦：INMP441 这种凭记忆写出的料号在库中谁都不像，
  // 修复轮只能按「类别」给候选
  "Sensor_Audio:ICS-43434": {
    libId: "Sensor_Audio:ICS-43434",
    name: "ICS-43434",
    description: "TDK InvenSense MEMS Microphone, 24-bit I2S, 65 dBA SNR, LGA-6",
    keywords: "microphone MEMS 24bit I2S ICS-43434 TDK InvenSense",
    footprintHint: "Sensor_Audio:InvenSense_ICS-43434_6_3.5x2.65mm",
    pins: [
      { number: "1", name: "WS" },
      { number: "2", name: "LR" },
      { number: "3", name: "GND" },
      { number: "4", name: "SCK" },
      { number: "5", name: "VDD" },
      { number: "6", name: "SD" },
    ],
  },
  "Sensor_Audio:SPH0645LM4H": {
    libId: "Sensor_Audio:SPH0645LM4H",
    name: "SPH0645LM4H",
    description: "Knowles MEMS Microphone, 24-bit I2S, 65 dBA SNR, LGA-6",
    keywords: "microphone MEMS I2S 24bit Knowles SPH0645LM4H",
    footprintHint: "Sensor_Audio:Knowles_SPH0645LM4H-6_3.5x2.65mm",
    pins: [
      { number: "1", name: "WS" },
      { number: "2", name: "SEL" },
      { number: "3", name: "GND" },
      { number: "4", name: "BCLK" },
      { number: "5", name: "VDD" },
      { number: "6", name: "DATA" },
    ],
  },
  // 自建/导入的 2 脚驻极体 ECM：语音模组（CI-03T/SU-03T）外围唯一允许的模拟麦
  "huaqiu_TEST-GMI9767P:GMI9750UP": {
    libId: "huaqiu_TEST-GMI9767P:GMI9750UP",
    name: "GMI9750UP",
    description: "2-pin electret condenser microphone (ECM), analog output, 驻极体 咪头",
    keywords: "microphone electret ECM condenser capsule mic 驻极体 咪头 麦克风",
    footprintHint: "huaqiu_TEST-GMI9767P:GMI9767P_fp",
    pins: [
      { number: "1", name: "1" },
      { number: "2", name: "2" },
    ],
  },
};

const fakeLibrary = {
  search(query: string, limit = 20) {
    const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return Object.values(SYMBOLS)
      .filter((symbol) =>
        terms.every((term) =>
          `${symbol.libId} ${symbol.description} ${symbol.keywords}`.toLowerCase().includes(term),
        ),
      )
      .slice(0, limit);
  },
  read(libId: string) {
    const symbol = SYMBOLS[libId];
    if (!symbol) return null;
    return {
      libId: symbol.libId,
      lib: symbol.libId.split(":")[0],
      name: symbol.name,
      description: symbol.description,
      keywords: symbol.keywords,
      lcsc: "",
      pins: symbol.pins.map((pin) => ({ ...pin, type: "power_in" })),
      pinCount: symbol.pins.length,
      footprintHint: symbol.footprintHint,
      extendsChain: [],
    };
  },
  resolveFootprint(hint: string) {
    return hint;
  },
  hasFootprint() {
    return true;
  },
};

setPartLibrary(fakeLibrary as never);

test("suggestQueries 脱掉封装后缀、补出 78xx 系列检索词", () => {
  // ST 料号 → 系列名：L7812CV 在库里谁都查不到，7812 / LM7812 才行
  assert.deepEqual(suggestQueries("Regulator_Linear:L7812CV"), [
    "L7812CV",
    "L7812",
    "7812",
    "LM7812",
  ]);
  assert.ok(suggestQueries("L7812CV").includes("7812"));
  assert.ok(suggestQueries("MC7812").includes("7812"));
  assert.ok(suggestQueries("MC7812").includes("LM7812"));
});

test("suggestQueries 不会给普通型号乱造检索词", () => {
  assert.deepEqual(suggestQueries("RF_Module:ESP32-S3-WROOM-99"), ["ESP32-S3-WROOM-99"]);
  // 名字太短（1 个字符）时不给建议，避免搜出一堆无关器件
  assert.deepEqual(suggestQueries("Device:R"), []);
  assert.deepEqual(suggestQueries(""), []);
});

test("suggestParts 能用料号找到库里的真实符号，且不推荐 TO-92", () => {
  const hits = suggestParts("Regulator_Linear:L7812CV", 4);
  assert.ok(hits.includes("Regulator_Linear:LM7812_TO220"));
  // TO-92 的 L78L12_TO92 是 1=VO/3=VI，与 TO-220 反序，不能作为替代建议
  assert.ok(hits.every((libId) => !/TO-?92/i.test(libId)));
});

test("suggestParts 优先给能落封装的符号", () => {
  const hits = suggestParts("Acme:Thing_A", 4);
  assert.equal(hits[0], "Acme:Thing_A_TO220");
  assert.ok(hits.includes("Acme:Thing_A"));
});

test("修复轮提示词直接给出真实候选（不用盲改）", () => {
  const block = renderUnknownPartCandidates([
    "U4: KiCad 库里没有 Regulator_Linear:L7812CV",
    "电源网络 GND 只有 1 个引脚，必须至少 2 个",
  ]);
  // 报错里的假 libId 被展开成真实候选，并带引脚号/引脚名，模型可以原样照抄
  assert.match(block, /Regulator_Linear:L7812CV/);
  assert.match(block, /Regulator_Linear:LM7812_TO220（引脚 1=VI\/2=GND\/3=VO）/);
  // 与器件库无关的报错不该触发候选块
  assert.equal(renderUnknownPartCandidates(["电源网络 GND 只有 1 个引脚，必须至少 2 个"]), "");
  // 库里确实没有相近器件时，明确告诉模型删掉/换通用件
  assert.match(
    renderUnknownPartCandidates(["U9: KiCad 库里没有 Acme:NoSuchPart"]),
    /库里没有相近器件：删掉该器件，或换成通用件/,
  );
});

test("修复轮对库里谁都不像的料号（INMP441）按类别给出真实 MEMS 麦候选", () => {
  const block = renderUnknownPartCandidates(["U4: KiCad 库里没有 Sensor_Audio:INMP441"]);
  // suggestParts 找不到相似型号 → 按类别检索，给出可直接抄的 libId + 引脚表
  assert.match(block, /Sensor_Audio:ICS-43434（引脚 1=WS\/2=LR\/3=GND\/4=SCK\/5=VDD\/6=SD）/);
  assert.doesNotMatch(block, /库里没有相近器件/);
});

test("ECM 候选只给 2 脚驻极体麦，不会拿 I2S MEMS 顶替", () => {
  // 语音模组内部只有 Codec/偏置，外围麦固定是 2 脚 ECM；Sensor_Audio:* 全是 I2S MEMS，
  // 拿它顶替会被 checkModulePeripheralConflicts 判成重复设计。
  const hits = ecmPartCandidates(3);
  assert.deepEqual(
    hits.map((candidate) => candidate.libId),
    ["huaqiu_TEST-GMI9767P:GMI9750UP"],
  );
  assert.ok(hits.every((candidate) => candidate.pinCount === 2));
  assert.ok(hits.every((candidate) => !/^Sensor_Audio:/.test(candidate.libId)));

  // 按类别检索 ECM 时，2 脚驻极体排在 I2S MEMS 前面（提示词/修复轮直接照抄）
  assert.equal(
    suggestPartsByCategory("驻极体 ECM 咪头", 3)[0],
    "huaqiu_TEST-GMI9767P:GMI9750UP",
  );
});

test("磁珠使用经过本地库确认的 0603 封装", () => {
  const footprint = "Inductor_SMD:L_0603_1608Metric";
  const lib = {
    resolveFootprint: (id: string) => id,
    hasFootprint: (id: string) => id === footprint,
  };
  const bead = { libId: "Device:FerriteBead", footprintHint: "" } as never;
  assert.equal(resolveFootprint(lib as never, bead).footprint, footprint);
  assert.equal(resolveFootprint({ ...lib, hasFootprint: () => false } as never, bead).footprint, null);
});

test("螺钉端子按引脚数回填 5.08mm 封装（3Pin 不会套 2Pin）", () => {
  const footprints = new Set([
    "TerminalBlock_CUI:TerminalBlock_CUI_TB007-508-03_1x03_P5.08mm_Horizontal",
    "TerminalBlock_CUI:TerminalBlock_CUI_TB007-508-02_1x02_P5.08mm_Horizontal",
  ]);
  const lib = {
    resolveFootprint: (id: string) => (footprints.has(id) ? id : null),
    hasFootprint: (id: string) => footprints.has(id),
  };
  const three = resolveFootprint(lib as never, {
    libId: "Connector:Screw_Terminal_01x03",
    footprintHint: "",
  } as never);
  assert.equal(
    three.footprint,
    "TerminalBlock_CUI:TerminalBlock_CUI_TB007-508-03_1x03_P5.08mm_Horizontal",
  );

  // 该版本没有 CUI 时，退到同引脚数的 5.00mm 端子（而不是 2Pin 的旧名字）
  const older = new Set(["TerminalBlock:TerminalBlock_MaiXu_MX126-5.0-03P_1x03_P5.00mm"]);
  const fallback = resolveFootprint(
    {
      resolveFootprint: (id: string) => (older.has(id) ? id : null),
      hasFootprint: (id: string) => older.has(id),
    } as never,
    { libId: "Connector:Screw_Terminal_01x03", footprintHint: "" } as never,
  );
  assert.equal(fallback.footprint, "TerminalBlock:TerminalBlock_MaiXu_MX126-5.0-03P_1x03_P5.00mm");
  assert.equal(fallback.source, "mapped");
});
