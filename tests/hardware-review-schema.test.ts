import test from "node:test";
import assert from "node:assert/strict";
import { INVENTORY_PROMPT, parseInventory } from "../src/hardware/requirement/inventory";
import { FACTS_PROMPT, resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";

const model = "ESP32-S3-WROOM-1-N8R8";
const source = [
  "主控为 ESP32-S3-WROOM-1（N8R8）模组。",
  "板上设 4P 连接器（3.3V、GND、SDA、SCL）接 0.96 寸 I2C OLED，屏幕由 3.3V 供电。",
  "4P SWD 调试座接 SWDIO、SWCLK、3V3、GND。",
  "USB Type-C 输入 5V，经单节锂电充电管理给 3.7V 电池充电；电池正极直连模组 VCC。",
].join("");

const facts = {
  controller: model,
  board: {},
  microphone: null,
  button: "unspecified",
  programming: null,
  display: { headerPins: 4, spi: false, ports: {}, supply: "3V3", evidence: "@2" },
  portCounts: [],
  controlOutput: null,
  dedicated: { swd4P: true },
  power: {
    inputs: [{ source: "usb", voltage: 5, evidence: "@4" }, { source: "battery", voltage: 3.7, evidence: "@4" }],
    mains: "none",
    switchesMains: false,
    evidence: ["@4"],
  },
  powerPaths: [
    { source: "usb", to: "battery", evidence: "@4" },
    { source: "battery", to: "controller", evidence: "@4" },
  ],
  regulatedVoltages: [],
  speaker2P: false,
  uart4P: false,
  conflicts: [],
};

const inventory = {
  dedicated: { swd4P: true, i2cDisplay: true },
  kind: "battery",
  input: "usb",
  onboardMains: false,
  switchesMains: false,
  evidence: "@4",
  controllers: [{ model, quantity: 1, match: "exact", evidence: "@1" }],
  interfaces: [],
  powerDomains: [
    { role: "input", source: "usb", voltage: 5, evidence: "@4" },
    { role: "battery", source: "battery", voltage: 3.7, evidence: "@4" },
  ],
  powerPaths: facts.powerPaths,
  peripherals: {
    microphone: "none",
    speaker2P: false,
    programming: false,
    displayHeader: true,
    displayPins: 4,
    button: "unspecified",
  },
  board: {},
  unresolved: [],
};

test("#84 dedicated 只保留已定义的开关，未知键不再中断需求复核", () => {
  const parsed = parseInventory(JSON.stringify(inventory), source);
  assert.deepEqual(parsed.dedicated, { swd4P: true });
  assert.equal(parsed.peripherals.displayHeader, true);
  assert.equal(parsed.peripherals.displayPins, 4);
  // 已定义的专用接口仍按原文强制核对，不能被未知键掩盖。
  assert.throws(() => parseInventory(JSON.stringify({ ...inventory, dedicated: { i2cDisplay: true } }), source),
    /补齐专用接口 dedicated\.swd4P/);
});

test("#84 独立复核输出多余的 I2C 屏标记时不重试、不丢屏幕接线要求", async () => {
  let calls = 0;
  const result = await planFunctionalBlocks({} as never, source, undefined, undefined, undefined, undefined, {
    resolveModel: () => ({ modelName: "mock" }),
    invoke: async (_, messages, options) => {
      const data = JSON.parse(String(messages[1].content));
      const label = options!.modelLabel!;
      if (label === "kicad_requirement_review") {
        assert.equal(data.formatError, "");
        assert.match(String(messages[0].content), /dedicated 只允许 swd4P、relayComNo、spiDisplay/);
        assert.match(String(messages[0].content), /I2C 屏不得写 i2cDisplay/);
      }
      calls++;
      return {
        model: "mock",
        content: JSON.stringify(label === "kicad_plan"
          ? { facts, blocks: [{ query: "ESP32-S3-WROOM", block: "controller" }] }
          : inventory),
        usage: { label, model: "mock", inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      };
    },
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.ir.inventory?.dedicated, { swd4P: true });
  assert.equal(result.ir.inventory?.peripherals.displayHeader, true);
  assert.equal(result.ir.inventory?.peripherals.displayPins, 4);
  assert.equal(result.ir.interfaces.display?.size, 4);
});

test("#85 未指定的屏幕引脚与控制字段允许省略或 null，不因占位值中断规划", () => {
  for (const display of [
    { headerPins: 4, spi: false, ports: { SDA: null, SCL: null }, supply: "3V3", evidence: "@2" },
    { headerPins: 4, spi: false, supply: "3V3", evidence: "@2" },
  ]) {
    const ir = resolveRequirement({ ...facts, display }, source);
    assert.equal(ir.facts.display?.size, 4);
    assert.deepEqual(ir.facts.display?.ports, {});
  }
  const parsed = parseInventory(JSON.stringify({ ...inventory, powerPaths: null, ph2Ports: null }), source);
  assert.equal(parsed.powerPaths, undefined);
  assert.equal(parsed.ph2Ports, undefined);
});

test("#99 屏幕尺寸与多条原文依据不干扰 8P 排母规划，保留指定接线并通过独立复核", async () => {
  const text = source.replace(source.split("。")[1], "2.0 寸 ST7789 320×240 SPI 模块，板上放 8P 2.54 排母") +
    "接线 SDA PC10、SCL PC09、CS PH06、DC PB01。";
  const display = { headerPins: 8, size: "2.0 寸", pitch: 2.54, spi: true, supply: "module3V3",
    ports: { SDA: "PC10", SCL: "PC09", CS: "PH06", DC: "PB01" }, evidence: ["@2", "@6"] };
  const planned = { ...facts, display };
  const reviewed = { ...inventory, dedicated: { ...facts.dedicated, spiDisplay: true }, peripherals: { ...inventory.peripherals, displayPins: 8 } };
  const calls: string[] = [];
  const { ir } = await planFunctionalBlocks({} as never, text, undefined, undefined, undefined, undefined, {
    resolveModel: () => ({ modelName: "mock" }),
    invoke: async (_, messages, options) => {
      const label = options!.modelLabel!;
      calls.push(label);
      assert.equal(JSON.parse(String(messages[1].content)).formatError, "");
      return { model: "mock", content: JSON.stringify(label === "kicad_plan" ? { facts: planned, blocks: [] } : reviewed),
        usage: { label, model: "mock", inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  });
  assert.deepEqual(calls, ["kicad_plan", "kicad_requirement_review"]);
  assert.deepEqual(ir.interfaces.display, { size: 8, pitch: 2.54, spi: true, supply: "module3V3",
    ports: { SDA: "PC10", SCL: "PC9", CS: "PH6", DC: "PB1" } });
  assert.equal(ir.facts.display?.evidence, text.split("。")[1] + "。");
  assert.equal(ir.facts.dedicated?.spiDisplay, true);
  assert.equal(parseInventory(JSON.stringify({ ...reviewed, dedicated: facts.dedicated }), text).dedicated?.spiDisplay, true);
  assert.throws(() => resolveRequirement({ ...planned, display: { ...display, spi: false } }, text), /spiDisplay/);
  assert.throws(() => parseInventory(JSON.stringify({ ...reviewed, dedicated: { ...facts.dedicated, spiDisplay: false } }), text), /spiDisplay/);
  assert.throws(() => reviewedRequirement(ir, { ...ir.inventory!, peripherals: { ...ir.inventory!.peripherals, displayPins: 2 } }), /针数不一致/);
});

test("#99 兼容旧版针数字段，拒绝缺失、冲突的针数和无效的附加引用", () => {
  const parse = (fields: object) => resolveRequirement({ ...facts, display: { ...facts.display, ...fields } }, source);
  for (const size of [4, "4", "4P"]) {
    const ir = parse({ headerPins: undefined, size, evidence: ["@2"] });
    assert.equal(ir.interfaces.display?.size, 4);
    assert.equal(ir.facts.display?.evidence, source.split("。")[1] + "。");
  }
  for (const size of ["0.96", "0.96寸", '0.96"', "128×64"]) {
    assert.equal(parse({ size }).interfaces.display?.size, 4);
    assert.throws(() => parse({ headerPins: undefined, size }), /headerPins/);
  }
  for (const size of [2, "8P", "4P/8P", 0, 100, true]) assert.throws(() => parse({ size }), /针数|display/);
  for (const evidence of [[], ["@2", "@99"], ["@2", "捏造的依据"], ["@2", 3], [["@2"]]])
    assert.throws(() => parse({ evidence }), /依据|display.evidence/);
});

test("#100 独立复核保留低压输入、稳压电流和原文，拒绝凭空引入的电源", () => {
  const rail = { role: "regulated", source: "battery", voltage: 5, minCurrentMa: 2000, evidence: "@4" };
  const parse = (changes: object, inputs = inventory.powerDomains) => parseInventory(JSON.stringify({
    ...inventory, powerDomains: [{ ...rail, ...changes }, ...inputs],
  }), source);
  for (const role of ["regulated", "output"]) {
    const audit = parse({ role });
    assert.deepEqual(audit.powerDomains[0], { role, voltage: 5, minCurrentMa: 2000,
      evidence: "USB Type-C 输入 5V，经单节锂电充电管理给 3.7V 电池充电；" });
    assert.deepEqual(audit.powerDomains.slice(1).map(p => p.source), ["usb", "battery"]);
    const plan = resolveRequirement({ ...facts, regulatedVoltages: [5] }, source);
    assert.doesNotThrow(() => reviewedRequirement(plan, audit));
    assert.throws(() => reviewedRequirement(plan, parse({ role, voltage: 9 })), /内部稳压轨/);
  }
  for (const source of ["ac_mains", "dc"]) assert.throws(() => parse({ source }), /不能填输入来源/);
  assert.throws(() => parse({}, [inventory.powerDomains[0]]), /不能填输入来源/);
  assert.throws(() => parse({ evidence: "@99" }), /依据/);
});

test("#100 接口接地声明不可猜测，复核重试应能看到每一项缺失字段", async () => {
  const ports = ["PWM", "UART", "ADC"].map(type => ({ type, quantity: 1 }));
  const planned = { ...facts, portCounts: ports, controlOutput: { allowed: ["PWM"], ground: true, evidence: "@2" } };
  const missing = ports.map(p => ({ ...p, independent: true, evidence: "@2" }));
  assert.throws(() => parseInventory(JSON.stringify({ ...inventory, interfaces: missing }), source), /ground/);
  let reviews = 0;
  const { ir } = await planFunctionalBlocks({} as never, source, undefined, undefined, undefined, undefined, {
    resolveModel: () => ({ modelName: "mock" }),
    invoke: async (_, messages, options) => {
      const label = options!.modelLabel!;
      const review = label === "kicad_requirement_review";
      if (review && ++reviews === 2) {
        const { formatError } = JSON.parse(String(messages[1].content));
        for (const i of [0, 1, 2]) assert.ok(formatError.includes(`interfaces.${i}.ground 应为 boolean`));
      }
      const interfaces = reviews === 1 ? missing : missing.map(p => ({ ...p, ground: p.type === "PWM" }));
      return { model: "mock", content: JSON.stringify(review ? { ...inventory, interfaces } : { facts: planned, blocks: [] }),
        usage: { label, model: "mock", inputTokens: 1, outputTokens: 1, totalTokens: 2 } };
    },
  });
  assert.equal(reviews, 2);
  assert.deepEqual(ir.inventory?.interfaces.map(i => i.ground), [true, false, false]);
});

test("#102 升压轨连续输出和峰值预算分别保留，不能把输入或电芯容量当作输出指标", () => {
  const extra = "5V 升压轨连续 ≥2A，峰值按舵机 ≥3.5A 加灯带 ≤1A 叠加预留。";
  const rail = { role: "regulated", voltage: 5, minCurrentMa: 2000, peakCurrentMa: 4500, evidence: "@6" };
  const parse = (changes: object) => parseInventory(JSON.stringify({ ...inventory,
    powerDomains: [...inventory.powerDomains, { ...rail, ...changes }] }), source + extra);
  assert.deepEqual(parse({}).powerDomains.at(-1), { ...rail, evidence: extra });
  assert.throws(() => parse({ peakCurrentMa: 1500 }), /峰值电流小于连续/);
  assert.throws(() => parse({ role: "input", source: "dc" }), /仅用于稳压轨或输出/);
  assert.throws(() => parse({ role: "battery", source: "battery" }), /仅用于稳压轨或输出/);
});

test("#87 板载 5V 轨由复核标为对外输出时仍与规划的稳压轨对上，凭空新增仍拦截", () => {
  const railFacts = { ...facts, regulatedVoltages: [3.3, 5] };
  const railInventory = {
    ...inventory,
    powerDomains: [
      ...inventory.powerDomains,
      { role: "regulated", voltage: 3.3, evidence: "@4" },
      { role: "output", voltage: 5, evidence: "@4" },
    ],
  };
  const ir = reviewedRequirement(resolveRequirement(railFacts, source), parseInventory(JSON.stringify(railInventory), source));
  assert.deepEqual(ir.inventory?.powerDomains.map(p => [p.role, p.voltage]), [
    ["input", 5], ["battery", 3.7], ["regulated", 3.3], ["output", 5],
  ]);
  const invented = {
    ...railInventory,
    powerDomains: [...railInventory.powerDomains, { role: "regulated", voltage: 9, evidence: "@4" }],
  };
  assert.throws(() => reviewedRequirement(resolveRequirement(railFacts, source),
    parseInventory(JSON.stringify(invented), source)), /内部稳压轨/);
});

test("#88 供电路径的依据必须直接提到起点来源，不能凭其他电源句推断 USB 供电", () => {
  const bogus = { source: "usb", to: "controller", evidence: "@5" };
  assert.throws(() => resolveRequirement({ ...facts, powerPaths: [...facts.powerPaths, bogus] }, source),
    /供电或充电路径 usb→controller.*输入来源/);
  assert.throws(() => parseInventory(JSON.stringify({ ...inventory, powerPaths: [...inventory.powerPaths, bogus] }), source),
    /原文依据未直接提到该输入来源/);
});

test("提示词字段清单由 schema 字段生成，嵌套对象的多余键按格式瑕疵剥离", () => {
  assert.match(INVENTORY_PROMPT,
    /顶层只允许 dedicated、kind、input、onboardMains、switchesMains、evidence、controllers、interfaces、powerDomains、powerPaths、ph2Ports、peripherals、board、unresolved/);
  assert.match(INVENTORY_PROMPT,
    /interfaces 项只允许 type、quantity、independent、ground、owner、direction、voltage、evidence/);
  assert.match(FACTS_PROMPT,
    /display 只允许 headerPins、pitch、spi、evidence、ports、supply/);
  assert.match(FACTS_PROMPT, /display\.evidence.*单个.*字符串/);
  const withExtra = {
    ...inventory,
    interfaces: [{
      type: "PWM", quantity: 1, independent: true, ground: true, evidence: "@2",
      controlOutput: { allowed: ["PWM"] },
    }],
  };
  const parsed = parseInventory(JSON.stringify(withExtra), source);
  assert.deepEqual(parsed.interfaces[0], {
    type: "PWM", quantity: 1, independent: true, ground: true, evidence: source.split("。")[1] + "。",
  });
});
