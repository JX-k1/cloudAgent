import assert from "node:assert/strict";
import { test } from "node:test";

import {
  POWER_NET_NAMES,
  boardRulesLines,
  detectDesignDomain,
  genericPartLibIds,
} from "../src/hardware/designDomain";
import {
  augmentBlocks,
  buildAutonomousRepairPrompt,
  checkDesignCoverage,
  isEcmRequirement,
} from "../src/hardware/kicadSpecPlan";
import { buildAgentSystemPrompt } from "../src/hardware/kicadAgentSpec";
import { buildDesignYaml, salvageUnknownParts } from "../src/hardware/kicadDesignBuild";
import { fixPinNetMismatch, lintDesign } from "../src/hardware/kicadElecLint";
import type { PartCandidate } from "../src/hardware/kicadPartSearch";
const MAINS_REQUIREMENT = [
  "220VAC（176-264VAC/50-60Hz）输入，隔离反激拓扑降压，输出 24VDC/1.5A 恒压；",
  "包含输入保险丝、压敏电阻、X 电容、Y 电容、共模电感、整流滤波、隔离高频变压器、",
  "输出整流滤波、光耦+TL431 基准反馈；Class I 结构，输入带 PE 保护接地，",
  "输出与输入之间加强绝缘；输入 L/N/PE 3Pin 5.08mm 端子，输出 24V/GND。",
].join("\n");

function part(libId: string, pins: number): PartCandidate {
  return {
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount: pins,
    pins: Array.from({ length: pins }, (_, index) => ({
      number: String(index + 1),
      name: `P${index + 1}`,
    })),
    footprint: "Resistor_SMD:R_0805",
    footprintSource: "mapped",
  };
}

test("市电需求被识别为 mains，低压需求仍是 low-voltage", () => {
  assert.equal(detectDesignDomain(MAINS_REQUIREMENT), "mains");
  assert.equal(
    detectDesignDomain("ESP32-S3 + 0.96 寸 I2C OLED + 3.7V 锂电供电，USB-C 充电，舵机 3 线接口"),
    "low-voltage",
  );
  // 单个"变压器"字样不足以判成市电
  assert.equal(detectDesignDomain("3.3V 供电，音频用一个小变压器做阻抗匹配"), "low-voltage");
  assert.equal(detectDesignDomain(""), "low-voltage");
});

test("电源网认识 +24V/+12V/PE，且单脚电源网会被拦下", () => {
  for (const net of ["+24V", "+12V", "PE"]) {
    assert.ok((POWER_NET_NAMES as readonly string[]).includes(net));
  }
  const library: Record<string, PartCandidate> = {
    "Connector:Screw_Terminal_01x02": part("Connector:Screw_Terminal_01x02", 2),
    "Device:R": part("Device:R", 2),
  };
  const built = buildDesignYaml(
    {
      name: "mains-probe",
      board: { width: 50, height: 50 },
      power_nets: ["+24V", "PE", "GND"],
      parts: [
        // +24V 只有一个引脚：应该报错，而不是被悄悄改成 nc
        { ref: "J1", libId: "Connector:Screw_Terminal_01x02", pins: { "1": "+24V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", pins: { "1": "GND", "2": "GND" } },
      ],
    },
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  assert.match(built.errors.join("\n"), /电源网络 \+24V 只有 1 个引脚/);
});

test("市电域覆盖率：不要 USB-C，但要端子 + 保险丝 + 隔离器件", () => {
  const goodParts = [
    { ref: "J1", libId: "Connector:Screw_Terminal_01x03" },
    { ref: "F1", libId: "Device:Fuse" },
    { ref: "T1", libId: "Device:Transformer_1P_SS" },
  ];
  assert.deepEqual(checkDesignCoverage(goodParts, "name: x", [], "mains"), []);

  const noFuse = checkDesignCoverage(goodParts.filter((item) => item.ref !== "F1"), "name: x", [], "mains");
  assert.match(noFuse.join("\n"), /保险丝/);

  const noIsolation = checkDesignCoverage(
    goodParts.filter((item) => item.ref !== "T1"),
    "name: x",
    [],
    "mains",
  );
  assert.match(noIsolation.join("\n"), /隔离器件/);

  // 低压缩略：电源输入可以是端子/排针，不再强制 USB-C（需求写 2P 2.54 端子时必须放行）
  const lowVoltage = checkDesignCoverage(goodParts, "name: x", [], "low-voltage");
  assert.deepEqual(lowVoltage, []);

  const noPowerInput = checkDesignCoverage(
    [{ ref: "R1", libId: "Device:R" }],
    "name: x",
    [],
    "low-voltage",
  );
  assert.match(noPowerInput.join("\n"), /电源输入连接器/);
});

test("低压域：需求写 2P 端子时不再逼模型加 USB-C，ECM 麦不被当成 MEMS", () => {
  const parts = [
    { ref: "J1", libId: "Connector_Generic:Conn_01x02" },
    { ref: "MK1", libId: "huaqiu_GMI9767P-52DB:GMI9750UP-2C66DB" },
  ];
  const ecmBlocks = [
    { block: "microphone", need: "驻极体咪头（ECM）+偏置", query: "electret microphone", minPins: 2 },
  ];
  assert.deepEqual(checkDesignCoverage(parts, "name: x", ecmBlocks, "low-voltage"), []);

  const memsBlocks = [
    { block: "microphone", need: "I2S MEMS 麦克风", query: "MEMS microphone", minPins: 5 },
  ];
  const memsError = checkDesignCoverage(
    [{ ref: "J1", libId: "Connector_Generic:Conn_01x02" }],
    "name: x",
    memsBlocks,
    "low-voltage",
  );
  assert.match(memsError.join("\n"), /MEMS 麦克风/);

  // 通用件列表不再把 USB-C 当固定接口；提示词明确 2P 端子优先
  assert.ok(!genericPartLibIds("low-voltage").includes("Connector:USB_C_Receptacle_USB2.0_16P"));
  assert.ok(genericPartLibIds("low-voltage").includes("Connector_Generic:Conn_01x02"));
  const prompt = buildAgentSystemPrompt("low-voltage");
  assert.match(prompt, /Conn_01x02/);
  assert.match(prompt, /需求没提 USB 就不要加 USB-C/);

  // ECM 关键词识别 + 规划补齐的麦克风块跟着需求走
  assert.equal(isEcmRequirement("板载驻极体咪头，配偏置电阻"), true);
  assert.equal(isEcmRequirement("I2S MEMS 麦克风"), false);
  const augmented = augmentBlocks([], "驻极体咪头 ECM 拾音");
  const mic = augmented.find((block) => block.block === "microphone");
  assert.ok(mic);
  assert.equal(mic?.minPins, 2);
  assert.match(mic?.query ?? "", /electret/i);
});

test("市电域的板级规则/通用件/提示词不透出 ESP32 与 USB-C", () => {
  const rules = boardRulesLines("mains").join("\n");
  assert.match(rules, /市电\/安规电源板/);
  assert.match(rules, /保险丝/);
  assert.match(rules, /Y 电容/);
  assert.doesNotMatch(rules, /ESP32-S3-WROOM-1/);

  const generic = genericPartLibIds("mains");
  assert.ok(generic.includes("Device:Fuse"));
  assert.ok(generic.includes("Device:Varistor"));
  assert.ok(generic.includes("Isolator:PC817"));
  assert.ok(!generic.includes("Connector:USB_C_Receptacle_USB2.0_16P"));

  const prompt = buildAgentSystemPrompt("mains");
  assert.match(prompt, /市电\/安规电源板/);
  assert.match(prompt, /50x50/);
  assert.doesNotMatch(prompt, /主控固定用 ESP32-S3/);
  // 低压默认域保持原样（既有测试依赖 100x80 与 ESP32 规则）
  const lowVoltage = buildAgentSystemPrompt();
  assert.match(lowVoltage, /100x80/);
  assert.match(lowVoltage, /ESP32-S3-WROOM-1/);
});

test("DRC 修复提示词按域切换：市电域给市电规则，低压域给数字板规则", () => {
  const mains = buildAutonomousRepairPrompt("mains");
  assert.match(mains, /50x50/);
  assert.match(mains, /市电\/安规电源板/);
  assert.doesNotMatch(mains, /主控固定用 ESP32-S3/);

  const lowVoltage = buildAutonomousRepairPrompt();
  assert.match(lowVoltage, /100x80/);
  assert.match(lowVoltage, /ESP32-S3-WROOM-1/);
});

test("地类网络按电源网对待：单脚 PRI_GND 报错，而不是被悄悄改成 nc", () => {
  const library: Record<string, PartCandidate> = { "Isolator:PC817": part("Isolator:PC817", 4) };
  const built = buildDesignYaml(
    {
      name: "x",
      board: { width: 50, height: 50 },
      power_nets: ["PRI_GND", "SEC_GND"],
      parts: [
        {
          ref: "U2",
          libId: "Isolator:PC817",
          value: "PC817",
          pins: { "1": "SEC_GND", "2": "FB_A", "3": "SEC_GND", "4": "PRI_GND" },
        },
      ],
    },
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  assert.match(built.errors.join("\n"), /电源网络 PRI_GND 只有 1 个引脚/);
  // 初/次级地都是合法电源名，不该再报"非标准电源名"
  assert.doesNotMatch(built.warnings.join("\n"), /非标准电源名/);
});

test("局部降级：小器件按相近型号替换，大芯片不替换", () => {  const library: Record<string, PartCandidate> = {
    "Regulator_Linear:LM7812_TO220": part("Regulator_Linear:LM7812_TO220", 3),
    "RF_Module:ESP32-S3-WROOM-1": part("RF_Module:ESP32-S3-WROOM-1", 40),
  };
  const deps = {
    read: (libId: string) => library[libId] ?? null,
    suggest: (libId: string) =>
      libId.includes("7812") ? ["Regulator_Linear:LM7812_TO220"] : ["RF_Module:ESP32-S3-WROOM-1"],
  };

  const salvaged = salvageUnknownParts(
    {
      name: "x",
      parts: [
        {
          ref: "U4",
          libId: "Regulator_Linear:L7812CV",
          value: "L7812CV",
          pins: { "1": "+24V", "2": "GND", "3": "+12V" },
        },
      ],
    },
    deps,
  );
  assert.equal(salvaged.changes.length, 1);
  assert.match(salvaged.changes[0], /U4.*L7812CV.*LM7812_TO220.*请复核/);
  assert.equal(
    (salvaged.design.parts as Array<{ libId: string }>)[0].libId,
    "Regulator_Linear:LM7812_TO220",
  );

  // 40 脚的模块：引脚号可能"覆盖"，但换芯片风险太高，必须交给模型
  const big = salvageUnknownParts(
    {
      name: "x",
      parts: [
        {
          ref: "U1",
          libId: "RF_Module:ESP32-S3-WROOM-99",
          value: "ESP32-S3-WROOM-99",
          pins: Object.fromEntries(
            Array.from({ length: 40 }, (_, index) => [String(index + 1), "GND"]),
          ),
        },
      ],
    },
    deps,
  );
  assert.deepEqual(big.changes, []);
});

test("市电域：地脚接 PRI_GND 合法，也不会被强行并到 GND（低压域行为不变）", () => {
  const withPins = (
    libId: string,
    pins: Array<{ number: string; name: string }>,
  ): PartCandidate => ({
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount: pins.length,
    pins,
    footprint: "Resistor_SMD:R_0805",
    footprintSource: "mapped",
  });
  const library: Record<string, PartCandidate> = {
    // 反激控制器：pin6 是 GND（初级地）
    "Regulator_Controller:LM5023": withPins("Regulator_Controller:LM5023", [
      { number: "1", name: "VCC" },
      { number: "6", name: "GND" },
    ]),
    "Device:R": withPins("Device:R", [
      { number: "1", name: "~" },
      { number: "2", name: "~" },
    ]),
  };
  const design = {
    name: "mains-ground",
    board: { width: 50, height: 50 },
    power_nets: ["PRI_GND"],
    parts: [
      {
        ref: "U1",
        libId: "Regulator_Controller:LM5023",
        value: "LM5023",
        pins: { "6": "PRI_GND" },
        nc: ["1"],
      },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "PRI_GND", "2": "PRI_GND" } },
    ],
  };
  const built = buildDesignYaml(design as never, {
    read: (libId) => library[libId] ?? null,
    suggest: () => [],
  });
  assert.deepEqual(built.errors, []);

  // 市电域：接在自己的地网上就合法
  const mainsLint = lintDesign(built, { domain: "mains" });
  assert.deepEqual(mainsLint.filter((issue) => issue.code === "PIN_NET_MISMATCH"), []);
  // 低压域：仍要求地脚接 GND（原行为不变）
  const lowVoltageLint = lintDesign(built);
  assert.equal(lowVoltageLint.filter((issue) => issue.code === "PIN_NET_MISMATCH").length, 1);

  // 市电域不做"强制并地"，否则会短接初-次级、破坏加强绝缘
  const mainsFix = fixPinNetMismatch(design as never, built, { domain: "mains" });
  assert.deepEqual(mainsFix.changes, []);
  // 低压域照旧把地脚纠到 GND
  const lowVoltageFix = fixPinNetMismatch(design as never, built);
  assert.equal(lowVoltageFix.changes.length, 1);
  assert.equal(lowVoltageFix.changes[0].to, "GND");

  // 市电域也不是放任：地脚接到非地网（FB）仍然报错
  const badDesign = {
    ...design,
    parts: [
      {
        ref: "U1",
        libId: "Regulator_Controller:LM5023",
        value: "LM5023",
        pins: { "6": "FB" },
        nc: ["1"],
      },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "FB", "2": "FB" } },
    ],
  };
  const badBuilt = buildDesignYaml(badDesign as never, {
    read: (libId) => library[libId] ?? null,
    suggest: () => [],
  });
  assert.deepEqual(badBuilt.errors, []);
  assert.equal(
    lintDesign(badBuilt, { domain: "mains" }).filter((issue) => issue.code === "PIN_NET_MISMATCH")
      .length,
    1,
  );
});

/** 带指定引脚名/编号的候选件 */
function withPins(
  libId: string,
  pins: Array<{ number: string; name: string }>,
): PartCandidate {
  return {
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount: pins.length,
    pins,
    footprint: "Resistor_SMD:R_0805",
    footprintSource: "mapped",
  };
}

test("市电域：任何非隔离器件跨接初/次级都会被判为破坏加强绝缘", () => {
  const library: Record<string, PartCandidate> = {
    // 变压器：AA/AB 初级，SA/SB 次级
    "Device:Transformer_1P_SS": withPins("Device:Transformer_1P_SS", [
      { number: "1", name: "AA" },
      { number: "2", name: "AB" },
      { number: "3", name: "SA" },
      { number: "5", name: "SB" },
    ]),
    "Isolator:PC817": withPins("Isolator:PC817", [
      { number: "1", name: "" },
      { number: "2", name: "" },
      { number: "3", name: "" },
      { number: "4", name: "" },
    ]),
    "Device:R": withPins("Device:R", [
      { number: "1", name: "~" },
      { number: "2", name: "~" },
    ]),
    "Device:C": withPins("Device:C", [
      { number: "1", name: "~" },
      { number: "2", name: "~" },
    ]),
  };
  const design = {
    name: "mains-isolation",
    board: { width: 50, height: 50 },
    power_nets: ["PRI_GND", "SEC_GND", "PE"],
    parts: [
      {
        ref: "T1",
        libId: "Device:Transformer_1P_SS",
        value: "EI25",
        pins: { "1": "HV+", "2": "PRI_GND", "3": "SEC_A", "5": "SEC_GND" },
      },
      // 光耦按设计跨越隔离边界：允许
      {
        ref: "U2",
        libId: "Isolator:PC817",
        value: "PC817",
        pins: { "1": "SEC_A", "2": "SEC_GND", "3": "PRI_FB", "4": "PRI_GND" },
      },
      // 电阻把初级和次级直接连起来：必须报错
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "HV+", "2": "SEC_A" } },
      // Y 电容接 PE 是正常的，不能误报
      { ref: "C3", libId: "Device:C", value: "Y1", pins: { "1": "HV+", "2": "PE" } },
      { ref: "C4", libId: "Device:C", value: "Y2", pins: { "1": "PRI_GND", "2": "PE" } },
    ],
  };
  const built = buildDesignYaml(design as never, {
    read: (libId) => library[libId] ?? null,
    suggest: () => [],
  });
  assert.deepEqual(built.errors, []);

  const bridged = lintDesign(built, { domain: "mains" }).filter(
    (issue) => issue.code === "ISOLATION_BRIDGED",
  );
  assert.equal(bridged.length, 1);
  assert.match(bridged[0].message, /R1/);
  // 光耦、变压器、Y 电容都不该被误报
  for (const ref of ["T1", "U2", "C3", "C4"]) {
    assert.ok(!bridged.some((issue) => issue.message.includes(`${ref}（`)), `${ref} 被误报`);
  }
});

test("市电域：地脚直连 PE 只给警告（隔离件只能经 Y 电容接 PE）", () => {
  const library: Record<string, PartCandidate> = {
    "Device:Transformer_1P_SS": withPins("Device:Transformer_1P_SS", [
      { number: "1", name: "AA" },
      { number: "2", name: "AB" },
      { number: "3", name: "SA" },
      { number: "5", name: "SB" },
    ]),
    "Regulator_Controller:LM5023": withPins("Regulator_Controller:LM5023", [
      { number: "1", name: "VCC" },
      { number: "6", name: "GND" },
    ]),
  };
  const built = buildDesignYaml(
    {
      name: "pe-ground",
      board: { width: 50, height: 50 },
      power_nets: ["PE"],
      parts: [
        {
          ref: "T1",
          libId: "Device:Transformer_1P_SS",
          value: "EI25",
          pins: { "1": "HV+", "2": "PE", "3": "SEC_A", "5": "SEC_A" },
        },
        { ref: "U1", libId: "Regulator_Controller:LM5023", value: "LM5023", pins: { "6": "PE" }, nc: ["1"] },
      ],
    } as never,
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  const lint = lintDesign(built, { domain: "mains" });
  const onPe = lint.filter((issue) => issue.code === "GROUND_ON_PE");
  assert.ok(onPe.length >= 1);
  assert.equal(onPe[0].severity, "warning");
});

test("域识别：强特征一个就够，弱特征仍需两个", () => {
  // 强特征：只写"220VAC 输入"也必须是市电域
  assert.equal(detectDesignDomain("220VAC 输入，输出 24V 1.5A"), "mains");
  assert.equal(detectDesignDomain("反激拓扑，输出 12V"), "mains");
  // 弱特征单个不够（可能只是 AC-DC 模块的二次侧）
  assert.equal(detectDesignDomain("AC-DC 24V 36W 模块供电"), "low-voltage");
  assert.equal(detectDesignDomain("用一个小变压器做音频隔离"), "low-voltage");
  // 弱特征两个才算
  assert.equal(detectDesignDomain("AC-DC 模块 + 共模电感 的电源板"), "mains");
});
