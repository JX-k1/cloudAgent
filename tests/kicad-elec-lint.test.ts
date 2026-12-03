import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildRegulatorPart,
  fixPinNetMismatch,
  pinNetMatches,
  hasRegulatorOnNet,
  pickRegulatorInputNet,
  nextPartRef,
  lintDesign,
  needsRegulatorInjection,
  parseCapacitance,
  parseResistance,
} from "../src/hardware/kicadElecLint";
import type { BuiltDesign, BuiltDesignPart } from "../src/hardware/kicadDesignBuild";

let refCounter = 0;

function part(
  libId: string,
  pins: Array<{ number: string; name: string; net: string }>,
  value = "",
): BuiltDesignPart {
  refCounter += 1;
  return { ref: `${libId.split(":")[1]}${refCounter}`, libId, value, pins, nc: [] };
}

function design(parts: BuiltDesignPart[]): BuiltDesign {
  const nets: BuiltDesign["nets"] = {};
  for (const item of parts) {
    for (const pin of item.pins) {
      (nets[pin.net] ??= []).push({
        ref: item.ref,
        libId: item.libId,
        pin: pin.number,
        pinName: pin.name,
      });
    }
  }
  return {
    yaml: "",
    errors: [],
    warnings: [],
    parts,
    nets,
    powerNets: ["+5V", "VCC", "GND"],
    board: { width: 80, height: 60, layers: 2 },
  };
}

const codes = (issues: ReturnType<typeof lintDesign>) => issues.map((issue) => issue.code);

test("用了 +3V3 却没有稳压器 → error", () => {
  const issues = lintDesign(
    design([
      part("RF_Module:ESP32-S3-WROOM-1", [
        { number: "2", name: "3V3", net: "+3V3" },
        { number: "1", name: "GND", net: "GND" },
      ]),
      part("Connector:USB_C_Receptacle_USB2.0_16P", [
        { number: "A4", name: "VBUS", net: "+5V" },
        { number: "A1", name: "GND", net: "GND" },
      ]),
    ]),
  );
  assert.ok(codes(issues).includes("REGULATOR_MISSING"));
  assert.equal(issues.find((issue) => issue.code === "REGULATOR_MISSING")?.severity, "error");
});

test("ESP32 的 UART0/strapping 引脚被占用 → error", () => {
  const issues = lintDesign(
    design([
      part("RF_Module:ESP32-S3-WROOM-1", [
        { number: "36", name: "RXD0", net: "DEBUG_RX" },
        { number: "1", name: "GND", net: "GND" },
      ]),
    ]),
  );
  const issue = issues.find((item) => item.code === "STRAPPING_PIN");
  assert.ok(issue);
  assert.match(issue!.message, /UART0/);
});

test("I2C 没有上拉 → warning", () => {
  const issues = lintDesign(
    design([
      part("Display_Graphic:ER_OLEDM0.91_1x-I2C", [
        { number: "3", name: "SCL", net: "I2C_SCL" },
        { number: "4", name: "SDA", net: "I2C_SDA" },
      ]),
    ]),
  );
  assert.ok(codes(issues).includes("I2C_NO_PULLUP"));
});

test("I2C 有 4.7k 上拉 → 不告警", () => {
  const issues = lintDesign(
    design([
      part("Display_Graphic:ER_OLEDM0.91_1x-I2C", [
        { number: "3", name: "SCL", net: "I2C_SCL" },
        { number: "4", name: "SDA", net: "I2C_SDA" },
      ]),
      part("Device:R", [
        { number: "1", name: "~", net: "+3V3" },
        { number: "2", name: "~", net: "I2C_SCL" },
      ], "4.7k"),
      part("Device:R", [
        { number: "1", name: "~", net: "+3V3" },
        { number: "2", name: "~", net: "I2C_SDA" },
      ], "4.7k"),
    ]),
  );
  assert.equal(codes(issues).includes("I2C_NO_PULLUP"), false);
});

test("MCP73831 PROG 电阻过小 → error（充电电流超 1A）", () => {
  const issues = lintDesign(
    design([
      part("Battery_Management:MCP73831-2-OT", [
        { number: "5", name: "PROG", net: "CHG_PROG" },
        { number: "4", name: "V_{DD}", net: "+5V" },
      ]),
      part("Device:R", [
        { number: "1", name: "~", net: "CHG_PROG" },
        { number: "2", name: "~", net: "GND" },
      ], "0.5k"),
    ]),
  );
  const issue = issues.find((item) => item.code === "CHARGE_CURRENT_TOO_HIGH");
  assert.ok(issue);
  assert.equal(issue!.severity, "error");
});

test("电源网络没有去耦 → warning；舵机没有 100uF → warning", () => {
  const issues = lintDesign(
    design([
      part("Regulator_Linear:AP2112K-3.3", [
        { number: "5", name: "VOUT", net: "+3V3" },
        { number: "1", name: "VIN", net: "+5V" },
      ]),
      part("Motor:Motor_Servo", [
        { number: "1", name: "PWM", net: "SERVO_PWM" },
        { number: "2", name: "+", net: "+5V" },
        { number: "3", name: "-", net: "GND" },
      ]),
      part("RF_Module:ESP32-S3-WROOM-1", [
        { number: "2", name: "3V3", net: "+3V3" },
        { number: "1", name: "GND", net: "GND" },
      ]),
    ]),
  );
  assert.ok(codes(issues).includes("NO_DECOUPLING"));
  assert.ok(codes(issues).includes("SERVO_NO_BULK_CAP"));
});

test("漏稳压器时可确定性补一颗 AP2112K", () => {
  const missing = design([
    part("RF_Module:ESP32-S3-WROOM-1", [
      { number: "2", name: "3V3", net: "+3V3" },
      { number: "1", name: "GND", net: "GND" },
    ]),
    part("Connector:USB_C_Receptacle_USB2.0_16P", [
      { number: "A4", name: "VBUS", net: "+5V" },
      { number: "A1", name: "GND", net: "GND" },
    ]),
  ]);
  assert.equal(needsRegulatorInjection(missing), true);

  const ldo = buildRegulatorPart("+5V", "U9");
  assert.equal(ldo.libId, "Regulator_Linear:AP2112K-3.3");
  assert.equal(ldo.ref, "U9");
  assert.deepEqual(ldo.pins, { "1": "+5V", "2": "GND", "3": "+5V", "5": "+3V3" });

  const fixed = design([
    ...missing.parts,
    { ref: ldo.ref, libId: ldo.libId, value: ldo.value, nc: ldo.nc, pins: Object.entries(ldo.pins).map(([number, net]) => ({ number, name: "~", net })) },
  ]);
  assert.equal(needsRegulatorInjection(fixed), false);
  assert.ok(!codes(lintDesign(fixed)).includes("REGULATOR_MISSING"));
});
test("位号按前缀递增，避免 U_LDO 这种非法名", () => {
  assert.equal(nextPartRef([{ ref: "U1" }, { ref: "U7" }, { ref: "R3" }], "U"), "U8");
  assert.equal(nextPartRef([], "U"), "U1");
});

test("自动补 LDO 能识别自定义 5V 网名（USB_5V）", () => {
  const custom = design([
    part("Connector:USB_C_Receptacle_USB2.0_16P", [
      { number: "A4", name: "VBUS", net: "USB_5V" },
      { number: "A1", name: "GND", net: "GND" },
    ]),
    part("RF_Module:ESP32-S3-WROOM-1", [{ number: "2", name: "3V3", net: "+3V3" }]),
  ]);
  assert.equal(pickRegulatorInputNet(custom), "USB_5V");
});

test("没有 5V 类网络时回退到充电 IC 的 VDD 脚", () => {
  const viaCharger = design([
    part("Battery_Management:MCP73831-2-OT", [
      { number: "4", name: "V_{DD}", net: "CHG_IN" },
      { number: "3", name: "V_{BAT}", net: "CELL_P" },
    ]),
    part("RF_Module:ESP32-S3-WROOM-1", [{ number: "2", name: "3V3", net: "+3V3" }]),
  ]);
  assert.equal(pickRegulatorInputNet(viaCharger), "CHG_IN");
});

test("舵机接专用升压轨但该轨有稳压器来源 → 不告警", () => {
  const issues = lintDesign(
    design([
      part("Regulator_Switching:MT3608", [
        { number: "1", name: "SW", net: "SW_NODE" },
        { number: "2", name: "GND", net: "GND" },
        { number: "5", name: "VOUT", net: "SERVO_5V" },
      ]),
      part("Motor:Motor_Servo", [
        { number: "1", name: "PWM", net: "SERVO1_PWM" },
        { number: "2", name: "+", net: "SERVO_5V" },
        { number: "3", name: "-", net: "GND" },
      ]),
      part("Device:C", [
        { number: "1", name: "~", net: "SERVO_5V" },
        { number: "2", name: "~", net: "GND" },
      ], "100uF"),
    ]),
  );
  assert.equal(codes(issues).includes("SERVO_POWER_NET"), false);
  assert.equal(codes(issues).includes("SERVO_NO_BULK_CAP"), false);
});
test("升压器只供舵机时，不能算 +3V3 的稳压器", () => {
  const d = design([
    part("Regulator_Switching:MT3608", [
      { number: "5", name: "VOUT", net: "SERVO_5V" },
      { number: "2", name: "GND", net: "GND" },
    ]),
    part("RF_Module:ESP32-S3-WROOM-1", [
      { number: "2", name: "3V3", net: "+3V3" },
      { number: "1", name: "GND", net: "GND" },
    ]),
  ]);
  assert.equal(hasRegulatorOnNet(d, "+3V3"), false);
  assert.equal(hasRegulatorOnNet(d, "SERVO_5V"), true);
  assert.ok(codes(lintDesign(d)).includes("REGULATOR_MISSING"));
});

test("补 LDO 的输入优先取 USB 类网络，而不是舵机 5V 轨", () => {
  const d = design([
    part("Connector:USB_C_Receptacle_USB2.0_16P", [{ number: "A4", name: "VBUS", net: "USB_5V" }]),
    part("Regulator_Switching:MT3608", [
      { number: "5", name: "VOUT", net: "SERVO_5V" },
      { number: "1", name: "VIN", net: "USB_5V" },
    ]),
    part("Motor:Motor_Servo", [{ number: "2", name: "+", net: "SERVO_5V" }]),
  ]);
  assert.equal(pickRegulatorInputNet(d), "USB_5V");
});
test("GND 脚接错网络：lint 报错，确定性纠正回 GND", () => {
  const raw = design([
    part("Battery_Management:MCP73831-2-OT", [
      { number: "2", name: "V_{SS}", net: "BAT_NEG" },
      { number: "3", name: "V_{BAT}", net: "BAT_POS" },
      { number: "4", name: "V_{DD}", net: "+5V" },
    ]),
    part("Connector_Generic:Conn_01x02", [
      { number: "1", name: "Pin_1", net: "BAT_POS" },
      { number: "2", name: "Pin_2", net: "BAT_NEG" },
    ]),
    part("Device:C", [
      { number: "1", name: "~", net: "BAT_POS" },
      { number: "2", name: "~", net: "BAT_NEG" },
    ]),
  ]);
  assert.ok(codes(lintDesign(raw)).includes("PIN_NET_MISMATCH"));

  const json = {
    board: { width: 80, height: 60 },
    power_nets: ["+5V", "GND"],
    parts: raw.parts.map((item) => ({
      ref: item.ref,
      libId: item.libId,
      pins: Object.fromEntries(item.pins.map((pin) => [pin.number, pin.net])),
      nc: item.nc,
    })),
  };
  const { design: fixed, changes } = fixPinNetMismatch(json, raw);
  assert.ok(changes.some((change) => change.to === "GND"));
  const fixedPins = (fixed.parts as Array<{ pins: Record<string, string> }>).find((item) =>
    item.pins["2"] === "GND" || Object.values(item.pins).includes("GND"),
  );
  assert.ok(fixedPins);
  assert.equal(codes(lintDesign(raw)).includes("PIN_NET_MISMATCH"), true);
});

test("I2S 引脚名与网络名匹配（BCLK/SCK、WS/LRCLK、SD/DATA）", () => {
  assert.equal(pinNetMatches("BCLK", "MIC_BCLK"), true);
  assert.equal(pinNetMatches("SCK", "MIC_BCLK"), true);
  assert.equal(pinNetMatches("WS", "MIC_WS"), true);
  assert.equal(pinNetMatches("SD", "MIC_SD"), true);
  assert.equal(pinNetMatches("SD", "MIC_WS"), false);
});
test("麦克风引脚错位：GND 回 GND、BCLK/WS 回到对应脚", () => {
  const esp = part("RF_Module:ESP32-S3-WROOM-1", [
      { number: "1", name: "GND", net: "GND" },
      { number: "6", name: "IO6", net: "MIC_BCLK" },
      { number: "7", name: "IO7", net: "MIC_WS" },
      { number: "40", name: "GND", net: "GND" },
    ]);
  esp.ref = "U1";
  const mic = part("Sensor_Audio:ICS-43434", [
      { number: "1", name: "WS", net: "(nc)" },
      { number: "2", name: "LR", net: "(nc)" },
      { number: "3", name: "GND", net: "MIC_BCLK" },
      { number: "4", name: "SCK", net: "(nc)" },
      { number: "5", name: "VDD", net: "+3V3" },
      { number: "6", name: "SD", net: "MIC_SD" },
    ]);
  mic.ref = "MK1";
  const raw = design([esp, mic]);
  // build 时 (nc) 会被当成网络，这里只关心 fixer 的判断：用真实 nc 列表重建
  const json = {
    board: { width: 80, height: 60 },
    power_nets: ["GND", "+3V3"],
    parts: [
      { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1", pins: { "1": "GND", "6": "MIC_BCLK", "7": "MIC_WS", "40": "GND" }, nc: [] },
      { ref: "MK1", libId: "Sensor_Audio:ICS-43434", pins: { "3": "MIC_BCLK", "5": "+3V3" }, nc: ["1", "2", "4", "6"] },
    ],
  };
  const { design: fixed, changes } = fixPinNetMismatch(json, raw);
  const mk1 = (fixed.parts as Array<{ ref: string; pins: Record<string, string>; nc: string[] }>).find(
    (item) => item.ref === "MK1",
  )!;
  assert.equal(mk1.pins["3"], "GND");
  assert.equal(mk1.pins["4"], "MIC_BCLK");
  assert.ok(["MIC_WS", "MIC_SD"].includes(mk1.pins["1"] ?? "") || mk1.nc.includes("1"));
  assert.ok(changes.length >= 2);
});
test("阻容值解析", () => {
  assert.equal(parseResistance("2k"), 2000);
  assert.equal(parseResistance("2.2kΩ"), 2200);
  assert.equal(parseResistance("10000"), 10000);
  assert.equal(parseResistance("10R"), 10);
  assert.equal(parseCapacitance("100uF"), 100);
  assert.equal(parseCapacitance("100nF"), 0.1);
  assert.equal(parseCapacitance("4.7u"), 4.7);
});
