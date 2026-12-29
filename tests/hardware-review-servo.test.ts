import test from "node:test";
import assert from "node:assert/strict";
import { applyReviewPolicy, batteryReviewPrompt, peripheralReviewPrompt } from "../src/hardware/requirement/reviewPolicy";
import { allowProduction } from "../src/hardware/kicadPreview";
import type { Inventory } from "../src/hardware/requirement/inventory";

const source = [
  "主控为 ESP32-S3-WROOM-1（N8R8）模组。",
  "1~2 路微型舵机接口，每路 3P 排针（PWM 信号、舵机电源、地），舵机电源取自 5V 升压轨。",
  "单节 3.7V 小型聚合物锂电池供电：USB Type-C 输入 + 单节锂电充电管理 IC + 电池保护电路；",
  "电池升压至 5V 供舵机，降压至 3.3V 供主控。",
].join("");

const unresolved = [
  "舵机数量允许1~2路，但未给出单路及同时动作时的电流或堵转电流，5V升压轨的输出能力无法确定。",
  "未给出单节锂电池容量及允许充电电流，充电管理电流设定需确认。",
];

const inventory = {
  kind: "digital",
  input: "battery",
  onboardMains: false,
  switchesMains: false,
  evidence: "电池升压至 5V 供舵机，降压至 3.3V 供主控。",
  controllers: [{ model: "ESP32-S3-WROOM-1-N8R8", quantity: 1, match: "exact", evidence: "主控为 ESP32-S3-WROOM-1（N8R8）模组。" }],
  interfaces: [{
    type: "PWM", quantity: 1, independent: true, ground: true,
    direction: "out", evidence: "1~2 路微型舵机接口，每路 3P 排针（PWM 信号、舵机电源、地），舵机电源取自 5V 升压轨。",
  }],
  powerDomains: [
    { role: "input", source: "usb", voltage: 5, evidence: "单节 3.7V 小型聚合物锂电池供电：USB Type-C 输入 + 单节锂电充电管理 IC + 电池保护电路；" },
    { role: "battery", source: "battery", voltage: 3.7, evidence: "单节 3.7V 小型聚合物锂电池供电：USB Type-C 输入 + 单节锂电充电管理 IC + 电池保护电路；" },
    { role: "regulated", voltage: 5, evidence: "电池升压至 5V 供舵机，降压至 3.3V 供主控。" },
    { role: "regulated", voltage: 3.3, evidence: "电池升压至 5V 供舵机，降压至 3.3V 供主控。" },
  ],
  powerPaths: [
    { source: "usb", to: "battery", evidence: "单节 3.7V 小型聚合物锂电池供电：USB Type-C 输入 + 单节锂电充电管理 IC + 电池保护电路；" },
    { source: "battery", to: "controller", evidence: "电池升压至 5V 供舵机，降压至 3.3V 供主控。" },
  ],
  peripherals: { microphone: "none", speaker2P: false, programming: false, displayHeader: false, button: "unspecified" },
  board: {},
  unresolved,
} as unknown as Inventory;

test("#97 低压普通器件缺参数可以出草稿，严格模式、拓扑问题及已知超限仍拦截", () => {
  const missing = ["白光 LED 的串并联数量、正向压降和额定电流未给出，无法确定限流电阻阻值、功率及 MOSFET 电流规格。",
    "未给出限流电阻阻值", "去耦电容容值待确认", "LED 正向压降未提供", "指示灯的正向压降及工作电流未知"];
  const usb = { ...inventory, powerDomains: inventory.powerDomains.slice(0, 1), unresolved: missing };
  for (const mode of ["standard", "relaxed"] as const) {
    const draft = applyReviewPolicy(usb, mode, [], "USB 5V 供电，白光 LED");
    assert.deepEqual(draft.inventory.unresolved, []);
    assert.equal(draft.notes.length, missing.length);
    assert.equal(allowProduction(true, { mode, ...draft }), false);
  }
  assert.deepEqual(applyReviewPolicy(usb, "strict", [], "").inventory.unresolved, missing);
  const blockers = ["LED 电流未知且缺少保护电路", "未给出电流，供电电压超过额定值", "LED 电流未知且缺少接口", "缺少指示灯，电流未知"];
  assert.deepEqual(applyReviewPolicy({ ...usb, unresolved: blockers }, "standard", [], "").inventory.unresolved, blockers);
});

test("#86 缺失舵机与单节锂电额定值在标准模式只降级为诊断预览", () => {
  const standard = applyReviewPolicy(inventory, "standard", [], source);
  assert.equal(standard.diagnosticOnly, true);
  assert.deepEqual(standard.inventory.unresolved, []);
  assert.match(standard.notes.join(""), /舵机.*电流.*升压/);
  assert.match(standard.notes.join(""), /电池规格/);
  assert.equal(allowProduction(true, { mode: "standard", ...standard }), false);

  const strict = applyReviewPolicy(inventory, "strict", [], source);
  assert.equal(strict.diagnosticOnly, false);
  assert.deepEqual(strict.inventory.unresolved, unresolved);

  const canonical = applyReviewPolicy({ ...inventory, unresolved: ["舵机与5V升压轨电流待核实", "充电参数待核实"] },
    "standard", [], source);
  assert.deepEqual(canonical.inventory.unresolved, []);

  const mixed = applyReviewPolicy({ ...inventory, unresolved: [...unresolved, "舵机电流超过升压器额定值", "缺少温度传感器接口"] },
    "standard", [], source);
  assert.deepEqual(mixed.inventory.unresolved, ["舵机电流超过升压器额定值", "缺少温度传感器接口"]);

  const rated = source.replace("1~2 路微型舵机接口", "1~2 路微型舵机接口（单路堵转电流 500mA）") + "锂电池充电电流 300mA。";
  const complete = applyReviewPolicy({ ...inventory, unresolved: [] }, "standard", [], rated);
  assert.equal(complete.diagnosticOnly, false);

  assert.match(peripheralReviewPrompt(source), /舵机与5V升压轨电流待核实/);
  assert.match(batteryReviewPrompt(source), /充电参数待核实/);
  assert.equal(peripheralReviewPrompt("主控为 ESP32-S3，USB 5V 供电。"), "");
  assert.equal(batteryReviewPrompt("主控为 ESP32-S3，USB 5V 供电。"), "");
});

test("标准模式把其他独立的电气额定值缺项降级为待核实，冲突与严格模式仍阻断", () => {
  const missing = "未给出蜂鸣器工作电流";
  const standard = applyReviewPolicy({ ...inventory, unresolved: [missing] }, "standard", [], source);
  assert.equal(standard.diagnosticOnly, true);
  assert.deepEqual(standard.inventory.unresolved, []);
  assert.match(standard.notes.join(""), /禁止投板.*蜂鸣器工作电流/);

  const mixed = "未给出蜂鸣器工作电流，已超过驱动上限";
  const blocked = applyReviewPolicy({ ...inventory, unresolved: [mixed] }, "standard", [], source);
  assert.deepEqual(blocked.inventory.unresolved, [mixed]);

  const strict = applyReviewPolicy({ ...inventory, unresolved: [missing] }, "strict", [], source);
  assert.deepEqual(strict.inventory.unresolved, [missing]);
  assert.equal(strict.diagnosticOnly, false);
});
