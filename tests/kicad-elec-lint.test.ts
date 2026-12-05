import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildDecouplingPart,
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

test("模组自带 3V3 输出（SU-03T 脚 3）时不再要求补 LDO", () => {
  const built = design([
    part("su03t:SU-03T", [
      { number: "1", name: "VCC", net: "VCC" },
      { number: "2", name: "DGND", net: "GND" },
      { number: "3", name: "3V3", net: "+3V3" },
      { number: "14", name: "B0", net: "UART_TXD" },
    ]),
    part("Transistor_FET:BSS138", [
      { number: "1", name: "G", net: "+3V3" },
      { number: "2", name: "S", net: "UART_TXD" },
      { number: "3", name: "D", net: "MCU_RX_5V" },
    ]),
    part("Device:C", [
      { number: "1", name: "~", net: "+3V3" },
      { number: "2", name: "~", net: "GND" },
    ]),
  ]);
  // 默认仍按「+3V3 必须有稳压器」处理，模组信息可知时才放行
  assert.ok(codes(lintDesign(built)).includes("REGULATOR_MISSING"));
  assert.ok(!codes(lintDesign(built, { module3V3: true })).includes("REGULATOR_MISSING"));
  assert.equal(needsRegulatorInjection(built), true);
  assert.equal(needsRegulatorInjection(built, { module3V3: true }), false);

  // 模组已供 3V3 又补一颗 LDO：两个电源输出并网 → error
  const withLdo = design([
    part("su03t:SU-03T", [{ number: "3", name: "3V3", net: "+3V3" }]),
    part("Regulator_Linear:AP2112K-3.3", [
      { number: "1", name: "VIN", net: "VCC" },
      { number: "5", name: "VOUT", net: "+3V3" },
    ]),
  ]);
  const conflict = lintDesign(withLdo, { module3V3: true });
  assert.ok(codes(conflict).includes("POWER_OUT_CONFLICT"));
  assert.match(
    conflict.find((issue) => issue.code === "POWER_OUT_CONFLICT")?.message ?? "",
    /不要再补 LDO/,
  );
});

test("用了 +3V3 却没有稳压器 → error（ESP32 的 3V3 是输入，不适用模组放行）", () => {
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

test("自动补的去耦电容接在缺去耦的电源网与 GND 之间", () => {
  const cap = buildDecouplingPart("+5V", "C9");
  assert.equal(cap.libId, "Device:C");
  assert.equal(cap.ref, "C9");
  assert.equal(cap.value, "10uF");
  assert.deepEqual(cap.pins, { "1": "+5V", "2": "GND" });
  assert.deepEqual(cap.nc, []);

  // 补上之后，lint 不再报该网的 NO_DECOUPLING
  const before = design([
    part("Connector:USB_C_Receptacle_USB2.0_16P", [
      { number: "A4", name: "VBUS", net: "+5V" },
      { number: "A1", name: "GND", net: "GND" },
    ]),
    part("Device:R", [
      { number: "1", name: "~", net: "+5V" },
      { number: "2", name: "~", net: "SENSE" },
    ]),
    part("Device:R", [
      { number: "1", name: "~", net: "SENSE" },
      { number: "2", name: "~", net: "GND" },
    ]),
  ]);
  const decouplingIssues = (built: ReturnType<typeof design>) =>
    lintDesign(built).filter((issue) => issue.code === "NO_DECOUPLING");
  assert.ok(decouplingIssues(before).some((issue) => /\+5V/.test(issue.message)));
  const after = design([
    ...before.parts,
    { ref: cap.ref, libId: cap.libId, value: cap.value, nc: cap.nc, pins: Object.entries(cap.pins).map(([number, net]) => ({ number, name: "~", net })) },
  ]);
  assert.ok(!decouplingIssues(after).some((issue) => /\+5V/.test(issue.message)));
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
test("保险丝被电感/磁珠并联旁路 → error（π 滤波必须串联）", () => {
  const parallel = design([
    part("Connector_Generic:Conn_01x02", [
      { number: "1", name: "Pin_1", net: "+5V" },
      { number: "2", name: "Pin_2", net: "GND" },
    ]),
    part("Device:Polyfuse", [
      { number: "1", name: "~", net: "+5V" },
      { number: "2", name: "~", net: "VCC" },
    ]),
    part("Device:L", [
      { number: "1", name: "~", net: "+5V" },
      { number: "2", name: "~", net: "VCC" },
    ]),
    part("Device:C", [
      { number: "1", name: "~", net: "VCC" },
      { number: "2", name: "~", net: "GND" },
    ]),
  ]);
  const issues = lintDesign(parallel);
  assert.ok(codes(issues).includes("FUSE_BYPASSED"));
  assert.match(
    issues.find((issue) => issue.code === "FUSE_BYPASSED")?.message ?? "",
    /输入保护被旁路/,
  );

  // 串联接法（+5V→F1→VCC_F→L1→VCC）不报
  const series = design([
    part("Device:Polyfuse", [
      { number: "1", name: "~", net: "+5V" },
      { number: "2", name: "~", net: "VCC_F" },
    ]),
    part("Device:L", [
      { number: "1", name: "~", net: "VCC_F" },
      { number: "2", name: "~", net: "VCC" },
    ]),
    part("Device:C", [
      { number: "1", name: "~", net: "VCC" },
      { number: "2", name: "~", net: "GND" },
    ]),
  ]);
  assert.ok(!codes(lintDesign(series)).includes("FUSE_BYPASSED"));
});

test("按键挂到串口数据线（直连或经限流电阻）→ error", () => {
  const direct = design([
    part("ci95c:CI-95C", [
      { number: "3", name: "TX0", net: "TX0" },
      { number: "4", name: "RX0", net: "KEY" },
    ]),
    part("Switch:SW_Push", [
      { number: "1", name: "1", net: "KEY" },
      { number: "2", name: "2", net: "GND" },
    ]),
  ]);
  assert.ok(codes(lintDesign(direct)).includes("KEY_ON_SERIAL"));

  // 经 1k 限流电阻接到 RX0 也算（真实生成里出现过的写法）
  const viaResistor = design([
    part("ci95c:CI-95C", [
      { number: "3", name: "TX0", net: "TX_EXT" },
      { number: "4", name: "RX0", net: "RX_EXT" },
    ]),
    part("Device:R", [
      { number: "1", name: "~", net: "RX_EXT" },
      { number: "2", name: "~", net: "KEY" },
    ]),
    part("Switch:SW_Push", [
      { number: "1", name: "1", net: "KEY" },
      { number: "2", name: "2", net: "GND" },
    ]),
  ]);
  const issues = lintDesign(viaResistor);
  assert.ok(codes(issues).includes("KEY_ON_SERIAL"));
  assert.match(
    issues.find((issue) => issue.code === "KEY_ON_SERIAL")?.message ?? "",
    /经 .*接到串口数据线 RX_EXT/,
  );

  // 按键接普通 GPIO 网络（与串口无关）不报
  const normal = design([
    part("ci03t:CI-03T", [
      { number: "6", name: "PA0", net: "KEY" },
      { number: "18", name: "PB5/TX", net: "UART_TX" },
    ]),
    part("Device:R", [
      { number: "1", name: "~", net: "+3V3" },
      { number: "2", name: "~", net: "KEY" },
    ]),
    part("Switch:SW_Push", [
      { number: "1", name: "1", net: "KEY" },
      { number: "2", name: "2", net: "GND" },
    ]),
  ]);
  assert.ok(!codes(lintDesign(normal)).includes("KEY_ON_SERIAL"));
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
