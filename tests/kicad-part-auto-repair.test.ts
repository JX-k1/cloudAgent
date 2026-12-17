import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDesignYaml,
  resolveUnknownPart,
  type DesignBuildDeps,
  type DesignJson,
} from "../src/hardware/kicadDesignBuild";
import type { PartCandidate } from "../src/hardware/kicadPartSearch";

function part(libId: string, pinCount: number): PartCandidate {
  return {
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount,
    pins: Array.from({ length: pinCount }, (_, index) => ({
      number: String(index + 1),
      name: `P${index + 1}`,
    })),
    footprint: "Resistor_SMD:R_0805",
    footprintSource: "mapped",
  };
}

/** 引脚名有语义的器件（MEMS 麦按功能角色接线，靠 name 对角色） */
function namedPart(libId: string, pins: Array<[string, string]>): PartCandidate {
  return {
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount: pins.length,
    pins: pins.map(([number, name]) => ({ number, name })),
    footprint: "Sensor_Audio:Knowles_SPH0645LM4H-6_3.5x2.65mm",
    footprintSource: "symbol",
  };
}

const LIB: Record<string, PartCandidate> = {
  "Device:Varistor": part("Device:Varistor", 2),
  "Device:Fuse": part("Device:Fuse", 2),
  "Device:R": part("Device:R", 2),
  "Device:C": part("Device:C", 2),
  "Device:D": part("Device:D", 2),
  "Regulator_Linear:LM7805_TO220": part("Regulator_Linear:LM7805_TO220", 3),
  "Regulator_Linear:LM7812_TO220": part("Regulator_Linear:LM7812_TO220", 3),
  "Connector:Screw_Terminal_01x02": part("Connector:Screw_Terminal_01x02", 2),
  "Connector_Pluggable:Pluggable_Terminal_01x02": part("Connector_Pluggable:Pluggable_Terminal_01x02", 2),
  "Connector_Pluggable:Pluggable_Terminal_01x03": part("Connector_Pluggable:Pluggable_Terminal_01x03", 3),
  "Connector_Generic:Conn_01x02": part("Connector_Generic:Conn_01x02", 2),
  "Connector_Generic:Conn_01x06": part("Connector_Generic:Conn_01x06", 6),
  // 库里真实的 6 脚 I2S MEMS 麦（注意编号：1=WS / 4=SCK，和 INMP441 的数据手册不一致）
  "Sensor_Audio:ICS-43434": namedPart("Sensor_Audio:ICS-43434", [
    ["1", "WS"],
    ["2", "LR"],
    ["3", "GND"],
    ["4", "SCK"],
    ["5", "VDD"],
    ["6", "SD"],
  ]),
  "Sensor_Audio:SPH0645LM4H": namedPart("Sensor_Audio:SPH0645LM4H", [
    ["1", "WS"],
    ["2", "SEL"],
    ["3", "GND"],
    ["4", "BCLK"],
    ["5", "VDD"],
    ["6", "DATA"],
  ]),
};

function deps(suggestions: string[] = []): DesignBuildDeps {
  return {
    read: (libId) => LIB[libId] ?? null,
    suggest: () => suggestions,
  };
}

function design(parts: unknown[]): DesignJson {
  return { name: "auto-repair-test", board: { width: 40, height: 30 }, parts };
}

test("库里没有的 MOV 自动替换成 Device:Varistor，并记录替换日志", () => {
  const built = buildDesignYaml(
    design([
      { ref: "RV1", libId: "Littelfuse:MOV10D471K", value: "MOV10D471K", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(built.parts.find((item) => item.ref === "RV1")?.libId, "Device:Varistor");
  assert.equal(built.substitutions.length, 1);
  assert.match(built.substitutions[0], /RV1.*MOV10D471K.*Device:Varistor/);
  assert.match(built.yaml, /symbol: "Device:Varistor"/);
});

test("非通用件类型不按名字乱替换，交给模型修复", () => {
  const built = buildDesignYaml(
    design([
      { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-99", value: "ESP32-S3-WROOM-99", pins: { "1": "GND" } },
      { ref: "R2", libId: "Device:R", value: "1k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(["RF_Module:ESP32-S3-WROOM-1"]),
  );
  // 名字相近的芯片引脚定义可能完全不同，这类必须报错让模型改，不能自动换
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 RF_Module:ESP32-S3-WROOM-99/);
  assert.match(built.errors.join("\n"), /可能是：RF_Module:ESP32-S3-WROOM-1/);
  assert.equal(built.substitutions.length, 0);
});

test("引脚号对不上时不硬替换，保留校验错误", () => {
  const data = design([
    {
      ref: "RV1",
      libId: "Littelfuse:MOV10D471K",
      value: "MOV10D471K",
      pins: { "1": "+5V", "2": "GND", "3": "AUX" },
    },
    { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
  ]);
  const built = buildDesignYaml(data, deps(["Device:Varistor"]));
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 Littelfuse:MOV10D471K/);
  assert.equal(built.substitutions.length, 0);
});

test("完全无法识别的器件仍然报错（交给模型修复）", () => {
  const built = buildDesignYaml(
    design([
      { ref: "U1", libId: "Acme:SuperMCU999", value: "SuperMCU999", pins: { "1": "GND" } },
    ]),
    deps(),
  );
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 Acme:SuperMCU999/);
  assert.equal(built.substitutions.length, 0);
});

test("resolveUnknownPart 只对已知通用件类型做替换", () => {
  const fuse = resolveUnknownPart(
    "Unknown:Fuse_5A",
    { value: "Fuse 5A", pins: { "1": "+5V", "2": "GND" } },
    deps(["Device:R"]),
  );
  assert.equal(fuse?.libId, "Device:Fuse");

  // 无类型线索的未知器件：不替换，交给模型
  const mystery = resolveUnknownPart(
    "Unknown:MysteryPart",
    { value: "MysteryPart", pins: { "1": "+5V", "2": "GND" } },
    deps(["Device:R"]),
  );
  assert.equal(mystery, null);
});
test("编造 7805 料号自动换成 Regulator_Linear:LM7805_TO220", () => {
  const built = buildDesignYaml(
    design([
      {
        ref: "U4",
        libId: "Regulator_Linear:L7805CV",
        value: "L7805CV",
        pins: { "1": "+5V", "2": "GND", "3": "+5V" },
      },
      { ref: "R1", libId: "Device:R", value: "1k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(
    built.parts.find((item) => item.ref === "U4")?.libId,
    "Regulator_Linear:LM7805_TO220",
  );
  assert.match(built.substitutions.join("\n"), /U4.*L7805CV.*LM7805_TO220/);
});

test("编造 7812 料号自动换成 Regulator_Linear:LM7812_TO220", () => {
  const built = buildDesignYaml(
    design([
      {
        ref: "U4",
        libId: "Regulator_Linear:L7812CV",
        value: "L7812CV",
        pins: { "1": "+24V", "2": "GND", "3": "+12V" },
      },
      { ref: "C1", libId: "Device:C", value: "10uF", pins: { "1": "+24V", "2": "GND" } },
      { ref: "C2", libId: "Device:C", value: "100nF", pins: { "1": "+12V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(
    built.parts.find((item) => item.ref === "U4")?.libId,
    "Regulator_Linear:LM7812_TO220",
  );
  assert.match(built.substitutions.join("\n"), /U4.*L7812CV.*LM7812_TO220/);
  assert.match(built.yaml, /symbol: "Regulator_Linear:LM7812_TO220"/);
});

test("7812 家族只用 TO-220 替换，绝不换成引脚反序的 TO-92", () => {
  const asked: string[] = [];
  // 库里只有 TO-92 版本（1=VO / 2=GND / 3=VI）：宁可报错让模型改，也不能按引脚号硬换
  const onlyTo92: DesignBuildDeps = {
    read: (libId) => {
      asked.push(libId);
      return libId === "Regulator_Linear:L78L12_TO92"
        ? part("Regulator_Linear:L78L12_TO92", 3)
        : null;
    },
    suggest: () => [],
  };
  const replacement = resolveUnknownPart(
    "Regulator_Linear:L7812CV",
    { value: "L7812CV", pins: { "1": "VIN", "2": "GND", "3": "VOUT" } },
    onlyTo92,
  );
  assert.equal(replacement, null);
  assert.ok(asked.length > 0);
  assert.ok(asked.every((libId) => !/TO-?92/i.test(libId)));
});

// ── 端子/连接器：模型把网络料号当 libId 写时的兜底 ─────────────────────────
//
// 真实翻车：模型把 search_parts 的网络候选编号 `huaqiu:C2337`（2P 螺钉端子）
// 直接写进 parts.libId，构建阶段没有端子类兜底 → 整轮 10 分钟选型白跑。

test("网络候选编号当 libId：2P 螺钉端子兜底为 Connector:Screw_Terminal_01x02", () => {
  const built = buildDesignYaml(
    design([
      { ref: "J2", libId: "huaqiu:C2337", value: "KF301-5.0-2P", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(built.parts.find((item) => item.ref === "J2")?.libId, "Connector:Screw_Terminal_01x02");
  assert.match(built.substitutions.join("\n"), /J2.*huaqiu:C2337.*Screw_Terminal_01x02/);
});

test("J* 连接器即使文案只有料号，也按引脚数兜底为 Conn_01x0N", () => {
  const built = buildDesignYaml(
    design([
      { ref: "J1", libId: "huaqiu:C9999", value: "C9999", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(built.parts.find((item) => item.ref === "J1")?.libId, "Connector_Generic:Conn_01x02");
});

test("要求可插拔端子时，未知的 KF2EDGV 料号兜底成可插拔板端针座，绝不降级成螺钉端子", () => {
  const built = buildDesignYaml(
    design([
      { ref: "J2", libId: "huaqiu:9272:KF2EDGV-5.0-2P", value: "KF2EDGV-5.0-2P", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(
    built.parts.find((item) => item.ref === "J2")?.libId,
    "Connector_Pluggable:Pluggable_Terminal_01x02",
  );
  assert.match(built.substitutions.join("\n"), /J2.*Pluggable_Terminal_01x02/);
  // 中文文案也能识别为可插拔，而不是被 "端子" 二字误送去螺钉端子
  const builtCn = buildDesignYaml(
    design([
      { ref: "J3", libId: "huaqiu:C1234", value: "2P 可插拔接线端子", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(builtCn.errors, []);
  assert.equal(builtCn.parts.find((item) => item.ref === "J3")?.libId, "Connector_Pluggable:Pluggable_Terminal_01x02");
});

test("huaqiu: 网络编号兜不住时，错误信息提示先 import_part", () => {
  const built = buildDesignYaml(
    design([
      { ref: "U9", libId: "huaqiu:C123456", value: "C123456", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 huaqiu:C123456/);
  assert.match(built.errors.join("\n"), /import_part/);
});

// ── 知名 I2S MEMS 料号（INMP441）：真实翻车 ─────────────────────────────────
//
// 模型把凭记忆的 `Sensor_Audio:INMP441` 写进 parts，本机库里没有这颗符号，
// 而它和库里任何符号都不相似（suggestParts 返回空）→ 修复轮没有候选可用 → 整轮失败。
// INMP441 的引脚号来自数据手册（1=SCK 2=WS 3=SD 4=VDD 5=GND 6=L/R），
// 和库里 ICS-43434 的编号（1=WS 2=LR 3=GND 4=SCK 5=VDD 6=SD）并不一致，
// 所以只能按「功能角色」重映射，不能按引脚号硬换。

test("编造 INMP441 时换成库里的真实 MEMS 麦，并按功能角色重映射引脚号", () => {
  const built = buildDesignYaml(
    design([
      {
        ref: "U4",
        libId: "Sensor_Audio:INMP441",
        value: "INMP441",
        pins: { "1": "MIC_SCK", "2": "MIC_WS", "3": "MIC_SD", "4": "+3V3", "5": "GND", "6": "MIC_LR" },
      },
      {
        ref: "J1",
        libId: "Connector_Generic:Conn_01x06",
        value: "MIC",
        pins: { "1": "MIC_SCK", "2": "MIC_WS", "3": "MIC_SD", "4": "MIC_LR", "5": "+3V3", "6": "GND" },
      },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  const u4 = built.parts.find((item) => item.ref === "U4");
  assert.equal(u4?.libId, "Sensor_Audio:ICS-43434");
  const netOf = (number: string) => u4?.pins.find((item) => item.number === number)?.net;
  // SCK→4、WS→1、SD→6、VDD→5、GND→3、L/R→2
  assert.equal(netOf("4"), "MIC_SCK");
  assert.equal(netOf("1"), "MIC_WS");
  assert.equal(netOf("6"), "MIC_SD");
  assert.equal(netOf("5"), "+3V3");
  assert.equal(netOf("3"), "GND");
  assert.equal(netOf("2"), "MIC_LR");
  assert.match(built.substitutions.join("\n"), /U4.*INMP441.*ICS-43434.*重映射/);
  assert.match(built.yaml, /symbol: "Sensor_Audio:ICS-43434"/);
});

test("INMP441 的引脚号不是数据手册那套时不猜（交给修复轮按候选改）", () => {
  const replacement = resolveUnknownPart(
    "Sensor_Audio:INMP441",
    { value: "INMP441", pins: { A1: "MIC_SCK", A2: "MIC_WS", A3: "MIC_SD" } },
    deps(),
  );
  assert.equal(replacement, null);

  // 引脚数超出该料号的 6 脚：同样不猜
  const tooMany = resolveUnknownPart(
    "Sensor_Audio:INMP441",
    { value: "INMP441", pins: { "1": "MIC_SCK", "2": "MIC_WS", "7": "MIC_SD" } },
    deps(),
  );
  assert.equal(tooMany, null);
});
