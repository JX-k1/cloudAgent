import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { boardRulesLines } from "../src/hardware/designDomain";
import {
  normalizePowerNetsYaml,
  repairEndpoints,
  validateElectrical,
} from "../src/hardware/designQuality";
import { buildDesignYaml, normalizePowerNets, type DesignJson } from "../src/hardware/kicadDesignBuild";
import { readCandidate } from "../src/hardware/kicadPartSearch";
import {
  fixBatteryUsbBackfeed,
  fixI2sAmplifierInterface,
} from "../src/hardware/hardwareDesignRules";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const requirement = fixture("esp32s3-voice-requirement.txt");
const badYaml = fixture("esp32s3-voice-bad.yaml");
const repairedYaml = fixture("esp32s3-voice-repaired.yaml");

test("2026-12-15 语音板原样回归：补 PWR_FLAG 元数据只覆盖有供电路径的电池域网", () => {
  const design = parse(badYaml) as DesignJson;
  const normalized = normalizePowerNets(design, { read: readCandidate });
  assert.deepEqual(normalized.notes, [
    "power_nets 补上 PROT_SUP、BAT_NEG、VCC_F（已从声明电源、真实输出或外部连接器沿供电/无源路径核实）",
  ]);
  assert.deepEqual(normalized.design.power_nets, [
    "+5V", "VCC", "GND", "PROT_SUP", "BAT_NEG", "VCC_F",
  ]);
  // U3.5 经 R7 从 BAT+ 获得 100Ω 限流，BAT_NEG 是 J2 外部电芯回流，VCC_F 位于 F1 后。
  const fromYaml = normalizePowerNetsYaml(badYaml);
  assert.deepEqual(parse(fromYaml.yaml).power_nets, normalized.design.power_nets);
  assert.equal(normalizePowerNetsYaml(fromYaml.yaml).notes.length, 0, "归一化必须幂等");
  const built = buildDesignYaml(normalized.design);
  assert.deepEqual(built.errors, []);
});

test("命名像电源的电阻分压中点不会被当成功率输入或自动加 PWR_FLAG", () => {
  const read = (libId: string) => libId === "Device:R"
    ? { libId, footprint: "Test:0402", pins: ["1", "2"].map((number) => ({ number, name: "~", type: "passive" })) }
    : null;
  const result = normalizePowerNets({
    power_nets: ["VCC", "GND"],
    parts: [
      { ref: "R1", libId: "Device:R", value: "10k", pins: { 1: "VCC", 2: "VOUT_FB" } },
      { ref: "R2", libId: "Device:R", value: "10k", pins: { 1: "VOUT_FB", 2: "GND" } },
    ],
  }, { read: read as never });
  assert.deepEqual(result.design.power_nets, ["VCC", "GND"]);
});

test("原始坏版在布线前被确定性拦下：模拟功放冒充 I2S、电池沿被动供电路径倒灌 VBUS", () => {
  assert.throws(
    () => validateElectrical(badYaml, requirement),
    (error: Error) => {
      assert.match(error.message, /D2\.1 \[USB_BACKFEED\][^\n]*电池经 D2 到 J1 VBUS 存在直流通路/);
      assert.match(error.message, /AUDIO_AMP_INTERFACE_MISMATCH|I2S 数字功放/);
      assert.match(error.message, /PAM8301/);
      assert.match(error.message, /Audio:MAX98357A/);
      return true;
    },
  );
});

test("修正参考网表通过确定性电气校验；数据线独立、功放接口与 USB 阻断方向正确", () => {
  const issues = validateElectrical(repairedYaml, requirement);
  assert.deepEqual(issues.filter((issue) => issue.severity === "error"), []);
  // 单节锂电经二极管后的低压差只记录为需工程复核的警告，不伪装成已解决。
  assert.ok(issues.some((issue) => issue.code === "LDO_DROPOUT" && issue.severity === "warning"));
  const design = parse(repairedYaml) as { power_nets: string[]; parts: Array<Record<string, any>> };
  const byRef = new Map(design.parts.map((part) => [part.ref, part]));
  assert.ok(design.power_nets.includes("BAT_NEG"));
  assert.ok(design.power_nets.includes("VCC_USB"));
  assert.ok(design.power_nets.includes("PROT_SUP"));
  assert.equal(byRef.get("U6")?.symbol, "Audio:MAX98357A");
  assert.equal(byRef.get("U1")?.pins["6"], "I2S_MIC_SD");
  assert.equal(byRef.get("U1")?.pins["7"], "I2S_AMP_DIN");
  assert.equal(byRef.get("U6")?.pins["1"], "I2S_AMP_DIN");
  assert.equal(byRef.get("U6")?.pins["16"], "I2S_BCLK");
  assert.equal(byRef.get("U6")?.pins["14"], "I2S_LRCLK");
  assert.equal(byRef.get("D2")?.pins["1"], "VCC");
  assert.equal(byRef.get("D3")?.pins["1"], "VCC");
  assert.equal(byRef.get("D3")?.pins["2"], "VCC_USB");
});

test("ERC 功率脚未驱动不是引脚错接，不授权模型改引脚；真实引脚错接仍授权", () => {
  const report = [
    "[power_pin_not_driven]: Input Power pin not driven by any Output Power pins",
    "    ; error",
    "    @(45.72 mm, 160.02 mm): Symbol U3 Pin 5 [VCC, Power input, Line]",
    "    @(45.72 mm, 165.10 mm): Symbol U3 Pin 6 [GND, Power input, Line]",
    "[pin_not_connected]: Pin not connected",
    "    ; error",
    "    @(12.00 mm, 20.00 mm): Symbol U4 Pin 2 [GND, Power input, Line]",
  ].join("\n");
  assert.deepEqual([...repairEndpoints([], report)], ["U4.2"]);
});

test("确定性参考修复：同一份坏 JSON 迁移到 MAX98357A，并把回归供电路径的 L 换为防倒灌肖特基", () => {
  const design = parse(badYaml) as DesignJson;
  let built = buildDesignYaml(design);
  const amp = fixI2sAmplifierInterface(design, built, requirement);
  assert.equal(amp.changes.length, 1);
  assert.match(amp.changes[0], /PAM8301 → I2S 数字功放 MAX98357A/);
  built = buildDesignYaml(amp.design);
  assert.deepEqual(built.errors, []);
  const changedAmp = built.parts.find((part) => part.ref === "U6");
  assert.equal(changedAmp?.libId, "Audio:MAX98357A");
  const pin = (ref: string, number: string) => built.parts.find((part) => part.ref === ref)?.pins.find((item) => item.number === number)?.net;
  assert.equal(pin("U6", "1"), pin("U1", "7"));
  assert.equal(pin("U6", "1"), "I2S_AMP_DIN");
  assert.equal(pin("U6", "16"), pin("U5", "4"));
  assert.equal(pin("U6", "14"), pin("U5", "1"));
  assert.notEqual(pin("U6", "1"), pin("U5", "6"), "播放数据与麦克风数据必须独立");
  assert.equal(pin("U6", "2"), "GND");
  assert.equal(pin("U6", "4"), "VCC");
  assert.equal(pin("U6", "9"), "SPK_P");

  const usb = fixBatteryUsbBackfeed(amp.design, built);
  assert.equal(usb.changes.length, 1);
  assert.match(usb.changes[0], /将 L1（Device:L，VCC↔VCC_F）替换为 D3/);
  built = buildDesignYaml(usb.design);
  assert.deepEqual(built.errors, []);
  assert.equal(built.parts.some((part) => part.ref === "L1"), false);
  const diode = built.parts.find((part) => part.ref === "D3");
  assert.equal(diode?.libId, "Device:D_Schottky");
  assert.equal(diode?.pins.find((item) => item.number === "1")?.net, "VCC");
  assert.equal(diode?.pins.find((item) => item.number === "2")?.net, "VCC_F");

  // 走正式序列化，只保留 design.yaml 的 symbol 字段（修复函数内部也可能带 libId，不能透传）。
  const cleanYaml = buildDesignYaml(usb.design).yaml;
  const flags = normalizePowerNetsYaml(cleanYaml);
  assert.deepEqual(parse(flags.yaml).power_nets, ["+5V", "VCC", "GND", "PROT_SUP", "BAT_NEG", "VCC_F"]);
  const remaining = validateElectrical(flags.yaml, requirement);
  assert.deepEqual(remaining.filter((issue) => issue.severity === "error"), []);
  assert.ok(remaining.some((issue) => issue.code === "LDO_DROPOUT"));
  // 迁移后的设计再走一次应无改动（幂等，避免修复环重复替换器件）。
  assert.deepEqual(fixI2sAmplifierInterface(usb.design, built, requirement).changes, []);
  assert.deepEqual(fixBatteryUsbBackfeed(usb.design, built).changes, []);
  // 没有 I2S 功放要求或模拟输入不是 ESP32 直驱时，不猜测性迁移。
  assert.deepEqual(fixI2sAmplifierInterface(design, buildDesignYaml(design), "ESP32-S3 语音板").changes, []);
});

test("提示词写清真实 I2S 功放型号/引脚和 USB 双向阻断，避免模型再选模拟输入功放", () => {
  const rules = boardRulesLines("low-voltage").join("\n");
  assert.match(rules, /Audio:MAX98357A/);
  assert.match(rules, /PAM8301/);
  assert.match(rules, /D3（SS14，2=A 接 USB 侧、1=K 接 VCC）/);
  assert.match(rules, /不能把 MIC_SD 接到 DIN 当播放数据/);
});
