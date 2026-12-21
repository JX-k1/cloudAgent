import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  checkRequirementCoverage,
  isEcmRequirement,
} from "../src/hardware/kicadSpecPlan";
import { buildAgentSystemPrompt } from "../src/hardware/kicadAgentSpec";
import {
  adaptBlocksForModule,
  checkModulePeripheralConflicts,
  dropRedundantAudioParts,
  findBuiltinModuleProfile,
  micInterfaceFromText,
  micModeFromText,
  module3V3IsWired,
  moduleProvides3V3,
  profileFromSpecPart,
  renderModuleGuidance,
  resolveModuleProfile,
  speakerInterfaceFromText,
} from "../src/hardware/moduleProfiles";
import {
  buildDesignYaml,
  extractMountingHoles,
  isMountingHolePart,
  normalizeMountingDrill,
  normalizePowerNets,
  salvageUnknownParts,
} from "../src/hardware/kicadDesignBuild";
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

test("CI-03T 语音板：2P 咪头座接 MIC±/GND 也算驻极体麦落地", () => {
  // 真实翻车（job 43）：选型/修复轮最后补了 J7（Conn_01x02：MIC_P + GND）当 2P 咪头座，
  // 旧覆盖率只认 huaqiu_* ECM 器件，把这颗合法落地点判成「缺少驻极体咪头」，整轮失败。
  const ecmBlocks = [
    {
      block: "microphone",
      need: "驻极体咪头（ECM）直连模组 MIC±（偏置/放大在模组内部）",
      query: "electret microphone",
      minPins: 2,
    },
  ];
  const base = [
    {
      ref: "J1",
      libId: "Connector_Generic:Conn_01x02",
      pins: [{ net: "+5V" }, { net: "GND" }],
    },
    { ref: "U1", libId: "ci03t:CI-03T", pins: [{ net: "MIC_P" }] },
  ];
  const micHeader = [
    ...base,
    {
      ref: "J7",
      libId: "Connector_Generic:Conn_01x02",
      pins: [{ net: "MIC_P" }, { net: "GND" }],
    },
  ];
  // 「ECM 咪头（或 2P 咪头座）」两种落地都合法，需求没点名板载咪头时连接器可以直接用
  assert.deepEqual(checkDesignCoverage(micHeader, '"+5V"', ecmBlocks, "low-voltage"), []);

  // 没接在麦网络上的 2P 排针不算（不能拿喇叭/串口排针冒充咪头座）
  const unrelated = [
    ...base,
    {
      ref: "J7",
      libId: "Connector_Generic:Conn_01x02",
      pins: [{ net: "SPK_P" }, { net: "GND" }],
    },
  ];
  assert.match(
    checkDesignCoverage(unrelated, '"+5V"', ecmBlocks, "low-voltage").join("\n"),
    /驻极体咪头/,
  );

  // 需求点名「板载驻极体咪头」时，连接器不能顶替 ECM 器件
  const boardMic = checkDesignCoverage(micHeader, '"+5V"', ecmBlocks, "low-voltage", false, {
    allowMicConnector: false,
  });
  assert.match(boardMic.join("\n"), /板载驻极体咪头/);

  // 带封装的 2 脚 ECM 仍然是最直接的落地点
  const withEcm = [
    ...base,
    { ref: "MK1", libId: "huaqiu_GMI9767P-52DB:GMI9750UP-2C66DB", pins: [{ net: "MIC_P" }, { net: "GND" }] },
  ];
  assert.deepEqual(checkDesignCoverage(withEcm, '"+5V"', ecmBlocks, "low-voltage"), []);
});

test("选型提示词带上「必须覆盖的功能块」检查表（规划出的块不会被模型忽略）", () => {
  // 真实翻车（job 43）：规划出 microphone 块，但块清单没进选型提示词，
  // 模型 7 次工具调用一次都没搜麦克风，直到覆盖率校验才暴露。
  const blocks = [
    { block: "microphone", need: "驻极体咪头（ECM）", query: "electret microphone", minPins: 2 },
    { block: "servo", need: "舵机 3 线接口", query: "servo", minPins: 3 },
  ];
  const prompt = buildAgentSystemPrompt("low-voltage", { blocks });
  assert.match(prompt, /本次需求必须覆盖的功能块/);
  assert.match(prompt, /microphone —— 驻极体咪头（ECM）（建议检索词：electret microphone，至少 2 脚）/);
  assert.match(prompt, /servo —— 舵机 3 线接口/);
  // 没有块清单时提示词保持原样，不塞空检查表（正文里引用清单名字的那句不算）
  assert.doesNotMatch(buildAgentSystemPrompt("low-voltage"), /建议检索词/);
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

test("通用画板规则：IPC/安规间距、电源驱动、极性与引用真实网络进提示词", () => {
  const low = boardRulesLines("low-voltage").join("\n");
  const mains = boardRulesLines("mains").join("\n");

  // 两类板共用：ERC 的电源驱动/单一驱动源、引用的网络必须真实存在、无源件极性、去耦
  for (const rules of [low, mains]) {
    assert.match(rules, /通用画板规则/);
    assert.match(rules, /电源必须被驱动/);
    assert.match(rules, /board\.ground_plane/);
    assert.match(rules, /1=K（阴极）/);
    assert.match(rules, /100nF/);
  }

  // 低压域：板框阶梯（36 个器件起 130x110）、USB-C 的 5.1k Rd、LDO 外围、舵机储能
  assert.match(low, /130x110/);
  assert.match(low, /5\.1k/);
  assert.match(low, /1uF/);
  assert.match(low, /100uF/);

  // 市电域：保险丝串在 L 线最前、安规爬电/间隙、X 电容泄放电阻、反激开关选型
  assert.match(mains, /L 线最前端/);
  assert.match(mains, /爬电 ≥5mm/);
  assert.match(mains, /电气间隙 ≥3mm/);
  assert.match(mains, /泄放电阻/);
  assert.match(mains, /TOP258YN/);
  assert.match(mains, /get_part 返回的引脚表/);

  // 分压/反馈节点不要用 VREF/VDD 这类电源名（Traceforge 会生成电源符号，ERC 报 power_pin_not_driven）
  assert.match(low, /power_pin_not_driven/);
  assert.match(low, /VREF/);

  // 通用件引脚约定随提示词一起下发：模型不用凭记忆写极性/引脚号
  const prompt = buildAgentSystemPrompt("low-voltage");
  assert.match(prompt, /通用件引脚约定/);
  assert.match(prompt, /1=VIN、2=GND、3=EN、4=NC、5=VOUT/);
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

// ---------------------------------------------------------------- 模组内部已集成

const VOICE_REQUIREMENT = [
  "基于 CI-03T 离线语音模组做一块 2 层语音控制板：5V 输入，板载咪头，喇叭外接。",
  "目标芯片/模组：CI-03T（模组）",
].join("\n");

test("已知语音模组识别出内部已集成的音频链路", () => {
  const ci03t = findBuiltinModuleProfile(VOICE_REQUIREMENT);
  assert.equal(ci03t?.name, "CI-03T 离线语音模组");
  assert.equal(ci03t?.mic, "external-element");
  assert.ok(ci03t?.integrated.some((item) => /Codec|功放/.test(item)));

  // 显式目标行优先于正文里顺带提到的其他型号
  const mixed = "正文提到 ESP32-S3 仅作对比。\n目标芯片/模组：CI-95C（模组）";
  assert.equal(findBuiltinModuleProfile(mixed)?.name, "CI-95C 离线语音模组");
  assert.equal(findBuiltinModuleProfile(mixed)?.mic, "socket");

  // ESP32-S3 没有音频 Codec，需要麦克风时仍用 I2S MEMS
  assert.equal(findBuiltinModuleProfile("用 ESP32-S3 做桌宠")?.mic, "none");
  assert.equal(findBuiltinModuleProfile("一个普通的温湿度板"), null);
});

test("自建器件：从「内部已集成」说明生成画像并参与匹配", () => {
  assert.equal(micModeFromText("内置麦克风与功放，咪头直接接模组"), "integrated");
  assert.equal(micModeFromText("咪头插在模组 2P 母座上"), "socket");
  assert.equal(micModeFromText("模拟 MIC 输入，外部接 ECM 驻极体"), "external-element");
  assert.equal(micModeFromText("普通温湿度传感器"), "unknown");

  const custom = {
    name: "XYZ-100 语音模组",
    lib_id: "xyz:XYZ-100",
    description: "自建语音模组：内部集成麦克风、音频 Codec 与 1W 功放",
    integration: "内置麦克风与功放，不要设计外围咪头/功放电路；咪头喇叭直接接模组",
    enabled: 1,
  };
  const profile = profileFromSpecPart(custom);
  assert.equal(profile?.mic, "integrated");
  assert.ok(profile?.rules.some((rule) => /不要添加任何麦克风/.test(rule)));

  const resolved = resolveModuleProfile("用 XYZ-100 模组做语音灯控", [custom]);
  assert.equal(resolved?.source, "catalog");
  assert.equal(resolved?.mic, "integrated");

  // 未点名该器件时不套用它的约束
  assert.equal(resolveModuleProfile("用 ESP32-S3 做灯带", [custom])?.name, "ESP32-S3 模组");
});

test("已知模组命中器件目录说明时合并成更完整的约束", () => {
  const row = {
    name: "CI-03T 语音模组",
    lib_id: "ci03t:CI-03T",
    description: "内置音频 Codec 与功放",
    integration: "模组已有 MIC 偏置与放大，咪头用 ECM 直连 MIC±",
    enabled: 1,
  };
  const resolved = resolveModuleProfile(VOICE_REQUIREMENT, [row]);
  assert.equal(resolved?.source, "builtin+catalog");
  assert.equal(resolved?.mic, "external-element");
  assert.ok(resolved?.rules.some((rule) => /器件说明/.test(rule)));
});

test("功能块收敛：集成的麦克风/功放不再检索，外接 ECM 改写检索词", () => {
  const micBlock = {
    block: "microphone",
    need: "I2S MEMS 麦克风",
    query: "MEMS microphone",
    minPins: 5,
  };
  const ampBlock = {
    block: "speaker amplifier",
    need: "音频功放",
    query: "amplifier audio",
    minPins: 5,
  };
  const ci03t = findBuiltinModuleProfile(VOICE_REQUIREMENT);

  const ecm = adaptBlocksForModule([micBlock, ampBlock], ci03t);
  assert.equal(ecm.blocks.length, 1);
  assert.equal(ecm.blocks[0].query, "electret microphone");
  assert.equal(ecm.blocks[0].minPins, 2);
  assert.match(ecm.blocks[0].need, /ECM/);

  const ci95c = findBuiltinModuleProfile("用 CI-95C 模组做语音板，板载咪头");
  const socket = adaptBlocksForModule([micBlock], ci95c);
  assert.deepEqual(socket.blocks, []);
  assert.match(socket.changes.join("\n"), /内部已集成麦克风/);

  // 需求关键词补齐的麦克风块也会被收敛（CI-95C 的咪头插在模组母座上）
  assert.equal(
    augmentBlocks([], "CI-95C 语音模组，板载驻极体咪头 ECM", ci95c).some(
      (block) => block.block === "microphone",
    ),
    false,
  );
});

test("确定性冲突检查：模组已集成音频时不允许再放 MEMS/功放", () => {
  const ci03t = findBuiltinModuleProfile(VOICE_REQUIREMENT);
  const mems = checkModulePeripheralConflicts(
    [
      { ref: "U1", libId: "ci03t:CI-03T" },
      { ref: "MK1", libId: "Sensor_Audio:SPH0645LM4H" },
    ],
    ci03t,
  );
  assert.match(mems.join("\n"), /I2S MEMS/);
  assert.match(mems.join("\n"), /MK1/);

  // ECM 直连接法是允许的
  assert.deepEqual(
    checkModulePeripheralConflicts(
      [
        { ref: "U1", libId: "ci03t:CI-03T" },
        { ref: "MK1", libId: "huaqiu_GMI9767P-52DB:GMI9750UP-2C66DB" },
      ],
      ci03t,
    ),
    [],
  );

  const amp = checkModulePeripheralConflicts(
    [{ ref: "U2", libId: "Amplifier_Audio:PAM8302A" }],
    ci03t,
  );
  assert.match(amp.join("\n"), /已内置功放/);

  // ESP32-S3 没有音频链路：需要麦克风时放 MEMS 是对的
  assert.deepEqual(
    checkModulePeripheralConflicts(
      [{ ref: "MK1", libId: "Sensor_Audio:SPH0645LM4H" }],
      findBuiltinModuleProfile("用 ESP32-S3 做桌宠"),
    ),
    [],
  );
});

// ------------------------------------------------- 咪头走端子外接（SU-03T 语音板）

const SU03T_TERMINAL_REQUIREMENT = [
  "主控模组：SU-03T 离线语音模组（SMD18 半孔焊盘），5V 直流输入，四角 M2 安装孔；",
  "音频输入：咪头接口使用 PH2.0/2P 端子；音频输出：喇叭接口使用 PH2.54/2P 端子，由模组内置功放直连。",
].join("\n");

test("需求写「咪头接口用端子」时识别为外接，麦克风功能块改成 2P 端子", () => {
  assert.equal(micInterfaceFromText("音频输入：咪头接口使用 PH2.0/2P 端子"), "connector");
  assert.equal(micInterfaceFromText("板载驻极体咪头 ECM"), "component");
  assert.equal(micInterfaceFromText("5V 直流输入，使用 PH2.54/2P 端子"), "unknown");

  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  assert.equal(su03t?.mic, "external-element");
  const micBlock = { block: "microphone input", need: "咪头接口", query: "microphone", minPins: 2 };
  const speakerBlock = { block: "speaker output", need: "喇叭接口", query: "speaker", minPins: 2 };

  const main = { block: "main_mcu", need: "集成音频功放，连接咪头和喇叭", query: "SU-03T", minPins: 18 };
  const plan = adaptBlocksForModule([main, micBlock], su03t, SU03T_TERMINAL_REQUIREMENT);
  assert.deepEqual(plan.blocks[0], main);
  assert.deepEqual(plan.blocks.map(b => b.query), ["SU-03T", "Conn_01x02"]);

  const adapted = adaptBlocksForModule([micBlock], su03t, SU03T_TERMINAL_REQUIREMENT);
  assert.equal(adapted.blocks.length, 1);
  assert.equal(adapted.blocks[0]?.query, "Conn_01x02");
  assert.equal(adapted.blocks[0]?.minPins, 2);
  assert.match(adapted.blocks[0]?.need ?? "", /端子/);
  assert.match(adapted.changes.join("\n"), /2P 端子/);

  // 喇叭走端子不应该连带把咪头也改成端子（咪头需求没提端子 → 仍走 ECM 直连）
  const onlySpeakerTerminal = "SU-03T 语音板，喇叭接口使用 PH2.54/2P 端子，功放必须用 8002A";
  const mixed = adaptBlocksForModule([micBlock, speakerBlock], su03t, onlySpeakerTerminal);
  assert.equal(mixed.blocks[0]?.query, "electret microphone");
  assert.equal(mixed.blocks[1]?.query, "Conn_01x02");

  // CI-95C 咪头/喇叭都插模组母座：两个块都删掉
  const ci95c = findBuiltinModuleProfile("CI-95C 语音模组");
  const socket = adaptBlocksForModule([micBlock, speakerBlock], ci95c, "CI-95C 语音模组");
  assert.deepEqual(socket.blocks, []);
  assert.match(socket.changes.join("\n"), /内部已集成麦克风\/咪头与喇叭/);

  // 喇叭走端子时，板上若出现喇叭器件也会被收尾兜底删掉
  const speakerDropped = dropRedundantAudioParts(
    {
      name: "spk",
      parts: [
        { ref: "U1", libId: "su03t:SU-03T" },
        { ref: "LS1", libId: "Device:Speaker" },
      ],
    },
    su03t,
    SU03T_TERMINAL_REQUIREMENT,
  );
  assert.deepEqual(
    (speakerDropped.design.parts as Array<{ ref: string }>).map((item) => item.ref),
    ["U1"],
  );
  assert.match(speakerDropped.notes.join("\n"), /喇叭/);

  // 需求没写端子（板载咪头）时仍按 ECM 直连，不会被改成连接器
  const onboard = adaptBlocksForModule([micBlock], su03t, "SU-03T 语音模组，板载驻极体咪头");
  assert.equal(onboard.blocks[0]?.query, "electret microphone");

  // 喇叭走 PH2.54/2P 端子时同样改成端子，不再要求喇叭器件
  const speaker = adaptBlocksForModule([speakerBlock], su03t, SU03T_TERMINAL_REQUIREMENT);
  assert.equal(speaker.blocks[0]?.query, "Conn_01x02");
  assert.match(speaker.blocks[0]?.need ?? "", /喇叭外接端子/);

  // 没有模组资料也能按需求收敛：ESP32 板写「咪头走端子」同样只留端子
  const esp32 = adaptBlocksForModule(
    [micBlock],
    null,
    "ESP32-S3 桌宠，咪头接口使用 PH2.0/2P 端子",
  );
  assert.equal(esp32.blocks[0]?.query, "Conn_01x02");
});

test("咪头走端子时 2P 端子就满足覆盖检查，不会再逼模型找麦克风器件", () => {
  const blocks = [
    { block: "microphone input", need: "咪头外接端子（PH2.0/2P）", query: "Conn_01x02", minPins: 2 },
  ];
  const withTerminal = checkDesignCoverage(
    [
      { ref: "J2", libId: "Connector_Generic:Conn_01x02", pins: [{ net: "MIC_IN" }, { net: "GND" }] },
    ],
    "",
    blocks,
  );
  assert.deepEqual(withTerminal, []);

  const missing = checkDesignCoverage(
    [{ ref: "R1", libId: "Device:R", pins: [{ net: "A" }, { net: "B" }] }],
    "",
    blocks,
  );
  assert.match(missing.join("\n"), /咪头接口/);

  // 模组自带 3V3 输出（SU-03T 脚 3）：+3V3 由模组驱动，不再要求 LDO
  const module3v3Parts = [
    { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: [{ net: "+5V" }, { net: "GND" }] },
    { ref: "U1", libId: "su03t:SU-03T", pins: [{ net: "VCC" }, { name: "3V3", net: "+3V3" }] },
  ];
  const threeV3Yaml = 'power_nets: ["+5V", "GND"]\nparts:\n  - ref: U1\n    pins: {3: "+3V3"}';
  assert.match(
    checkDesignCoverage(module3v3Parts, threeV3Yaml, [], "low-voltage").join("\n"),
    /稳压器/,
  );
  assert.deepEqual(
    checkDesignCoverage(module3v3Parts, threeV3Yaml, [], "low-voltage", true),
    [],
  );

  // 需求没写端子时，麦克风块仍然要求真实麦克风器件（不会用普通端子蒙混）
  const mems = checkDesignCoverage(
    [
      { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: [{ net: "+5V" }, { net: "GND" }] },
    ],
    "",
    [{ block: "microphone", need: "数字 MEMS 麦克风", query: "MEMS microphone", minPins: 4 }],
  );
  assert.match(mems.join("\n"), /MEMS 麦克风/);
});

test("SU-03T 模组 + 凭记忆写的 MEMS 麦克风（ICS-40618）会被确定性拦下并给出删除指引", () => {
  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  const errors = checkModulePeripheralConflicts(
    [
      { ref: "U1", libId: "su03t:SU-03T" },
      { ref: "MK1", libId: "Sensor_Audio:ICS-40618" },
    ],
    su03t,
  );
  assert.match(errors.join("\n"), /MK1/);
  assert.match(errors.join("\n"), /MEMS/);
  assert.match(errors.join("\n"), /不要用 I2S MEMS/);
});

test("选型提示词要求咪头走端子外接，且只给库里真实存在的 MEMS 候选", () => {
  const prompt = buildAgentSystemPrompt("low-voltage");
  assert.match(prompt, /咪头接口使用 PH2\.0\/2P 端子/);
  assert.match(prompt, /不要为它们再放麦克风/);
  // 只列库里真实存在的符号：不要再把「凭记忆的料号」当示例写进提示词
  // （真实翻车：模型照着示例编出 Sensor_Audio:INMP441，整轮选型失败）
  assert.match(prompt, /Sensor_Audio:ICS-43434/);
  assert.match(prompt, /SPH0645LM4H/);
  assert.doesNotMatch(prompt, /INMP441/);
});

test("ESP32-S3 模组画像：明确要 MEMS 才用 Sensor_Audio，连接通路走 2P 端子", () => {
  const guidance = renderModuleGuidance(findBuiltinModuleProfile("ESP32-S3 模组")).join("\n");
  assert.match(guidance, /明确要数字\/I2S MEMS/);
  assert.match(guidance, /预留麦克风连接通路/);
  assert.match(guidance, /Conn_01x02/);
  // 不再无条件写「需求要麦克风时用 I2S MEMS」
  assert.doesNotMatch(guidance, /需求要麦克风时用 I2S MEMS/);
});

test("SU-03T 模组资料给出 UART 引脚（B0=TXD / B1=RXD）与 3V3 是输出的约束", () => {
  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  const guidance = renderModuleGuidance(su03t).join("\n");
  assert.match(guidance, /B0（脚 14）=TXD/);
  assert.match(guidance, /B1（脚 15）=RXD/);
  assert.match(guidance, /BSS138/);
  assert.match(guidance, /不要用它给整板供电/);

  // get_part 看到的符号描述里也要有 UART 映射（工具循环靠它认引脚）
  const symbol = readFileSync(
    join(process.cwd(), "data", "kicad-curated", "su03t.kicad_sym"),
    "utf8",
  );
  assert.match(symbol, /B0=pin14=TXD/);
  assert.match(symbol, /B1=pin15=RXD/);
  assert.match(symbol, /3V3=pin3 is a 3\.3V OUTPUT/);
});

test("收尾兜底：咪头走端子/模组自带音频时，多余的 MEMS 麦克风与功放会被直接删掉", () => {
  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  const design = {
    name: "x",
    parts: [
      { ref: "U1", libId: "su03t:SU-03T" },
      { ref: "MK1", libId: "Sensor_Audio:ICS-40618" },
      { ref: "U2", libId: "Amplifier_Audio:PAM8302A" },
      { ref: "J2", libId: "Connector_Generic:Conn_01x02" },
    ],
  };
  const dropped = dropRedundantAudioParts(design, su03t, SU03T_TERMINAL_REQUIREMENT);
  assert.deepEqual(
    (dropped.design.parts as Array<{ ref: string }>).map((item) => item.ref),
    ["U1", "J2"],
  );
  assert.match(dropped.notes.join("\n"), /MK1/);
  assert.match(dropped.notes.join("\n"), /2P 端子/);
  assert.match(dropped.notes.join("\n"), /U2.*内置功放/);

  // 需求明确要数字 MEMS 麦克风 → 保留麦克风器件
  const keep = dropRedundantAudioParts(
    design,
    findBuiltinModuleProfile("用 ESP32-S3 做桌宠"),
    "ESP32-S3 + I2S MEMS 麦克风",
  );
  assert.ok((keep.design.parts as Array<{ ref: string }>).some((item) => item.ref === "MK1"));

  // 板载驻极体 ECM：只删 MEMS，ECM（huaqiu_*）保留
  const ecm = dropRedundantAudioParts(
    {
      name: "y",
      parts: [
        { ref: "U1", libId: "su03t:SU-03T" },
        { ref: "MK1", libId: "Sensor_Audio:SPH0645LM4H" },
        { ref: "MK2", libId: "huaqiu_GMI9767P-52DB:GMI9750UP-2C66DB" },
      ],
    },
    su03t,
    "SU-03T 语音模组，板载驻极体咪头 ECM",
  );
  assert.deepEqual(
    (ecm.design.parts as Array<{ ref: string }>).map((item) => item.ref),
    ["U1", "MK2"],
  );
});

test("新规则不误伤：列表句里的端子、明确的 I2S MEMS 需求都不会被改成端子", () => {
  // 「麦克风，串口用 4P 端子」是并列列举，不是咪头走端子
  assert.equal(micInterfaceFromText("ESP32-S3 + I2S MEMS 麦克风，串口用 4P 端子引出"), "unknown");
  assert.equal(micInterfaceFromText("麦克风（I2S），电源用 2P 端子"), "unknown");
  // 真正的端子写法照样识别
  assert.equal(micInterfaceFromText("咪头接口使用 PH2.0/2P 端子"), "connector");

  const esp32 = findBuiltinModuleProfile("用 ESP32-S3 做桌宠");
  const memsBlock = { block: "microphone", need: "I2S MEMS 麦克风", query: "MEMS microphone", minPins: 5 };
  const esp32Requirement = "ESP32-S3 桌宠，板载 I2S MEMS 麦克风，串口用 4P 端子，电源 2P 端子";
  // 需求要数字麦克风：块保持 MEMS，不会被 2P 端子顶掉
  const blocks = adaptBlocksForModule([memsBlock], esp32, esp32Requirement);
  assert.equal(blocks.blocks[0]?.query, "MEMS microphone");
  // 收尾兜底也不能删这颗麦克风
  const kept = dropRedundantAudioParts(
    { name: "esp32", parts: [{ ref: "MK1", libId: "Sensor_Audio:SPH0645LM4H" }] },
    esp32,
    esp32Requirement,
  );
  assert.equal((kept.design.parts as unknown[]).length, 1);
  assert.deepEqual(kept.notes, []);

  // 没有模组资料时同样不会误改（ESP32 板 + I2S MEMS + 端子句）
  const noProfile = adaptBlocksForModule([memsBlock], null, esp32Requirement);
  assert.equal(noProfile.blocks[0]?.query, "MEMS microphone");
});

test("需求写「预留…连接通路」时按端子外接落地（ESP32-S3 AI 玩具板）", () => {
  // 真实需求：板上预留语音交互所需的麦克风与扬声器（含功放）连接通路。
  // 这不是「板上放一颗 MEMS 麦」，而是留 2P 端子，否则会逼着模型编 Sensor_Audio:INMP441。
  const requirement = [
    "AI 玩具主控板：主控采用 ESP32-S3 模组（需支持 Wi-Fi 2.4G 与 BLE）；2 层 PCB，板框不超过 80×60mm；",
    "供电为 3.7V 锂电池，板上包含 Type-C 充电接口与锂电池充放电管理、3.3V 稳压；",
    "对外接口为 Type-C（充电）与串口调试/烧录接口、电池连接端子；",
    "板上预留语音交互所需的麦克风与扬声器（含功放）连接通路。",
  ].join("\n");
  assert.equal(micInterfaceFromText(requirement), "connector");
  assert.equal(speakerInterfaceFromText(requirement), "connector");

  const esp32 = findBuiltinModuleProfile("ESP32-S3 模组");
  assert.equal(esp32?.mic, "none");
  const memsBlock = { block: "MEMS microphone", need: "麦克风", query: "microphone", minPins: 2 };
  const speakerBlock = {
    block: "speaker",
    need: "扬声器（含功放）",
    query: "audio amplifier class D",
    minPins: 2,
  };
  const adapted = adaptBlocksForModule([memsBlock, speakerBlock], esp32, requirement);
  // 咪头/喇叭都改成 2P 端子，不再检索麦克风/喇叭器件本体（功放块另算）
  assert.equal(adapted.blocks[0]?.query, "Conn_01x02");
  assert.equal(adapted.blocks[1]?.query, "Conn_01x02");
  // 块名也要跟着改，否则检查表里还写着「MEMS microphone」
  assert.equal(adapted.blocks[0]?.block, "microphone connector");
  assert.match(adapted.blocks[1]?.need ?? "", /功放单独设计/);

  // 收敛结果要打到任务日志里，用户能看到「为什么没放麦克风器件」
  const notes: string[] = [];
  const augmented = augmentBlocks([memsBlock], requirement, esp32, (line) => notes.push(line));
  assert.equal(augmented[0]?.query, "Conn_01x02");
  assert.match(notes.join("\n"), /2P 端子/);

  // 凭记忆写进来的 MEMS 麦会被收尾兜底直接删掉，而不是让整轮校验失败
  const dropped = dropRedundantAudioParts(
    {
      name: "toy",
      parts: [
        { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1" },
        { ref: "U4", libId: "Sensor_Audio:INMP441" },
      ],
    },
    esp32,
    requirement,
  );
  assert.deepEqual(
    (dropped.design.parts as Array<{ ref: string }>).map((item) => item.ref),
    ["U1"],
  );
  assert.match(dropped.notes.join("\n"), /U4/);
  assert.match(dropped.notes.join("\n"), /2P 端子/);
});

test("需求点名必须用独立功放时，收尾兜底不删功放芯片", () => {
  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  const design = {
    name: "amp-board",
    parts: [
      { ref: "U1", libId: "su03t:SU-03T" },
      { ref: "U2", libId: "Amplifier_Audio:PAM8302A" },
    ],
  };
  // 默认（模组自带功放）删掉
  assert.equal(
    (dropRedundantAudioParts(design, su03t, "SU-03T 语音板，喇叭接模组").design.parts as unknown[])
      .length,
    1,
  );
  // 需求明确「必须用 8002A 功放」时保留
  const mandatory = dropRedundantAudioParts(
    design,
    su03t,
    "SU-03T 语音板，喇叭必须用 8002A 独立功放驱动",
  );
  assert.equal((mandatory.design.parts as unknown[]).length, 2);
  assert.deepEqual(mandatory.notes, []);
});

test("模组 3V3 脚没接到 +3V3 时，仍然要求稳压器（不会因为资料里有 3V3 输出就放行）", () => {
  const su03t = findBuiltinModuleProfile(SU03T_TERMINAL_REQUIREMENT);
  assert.ok(su03t);
  // 脚 3 悬空：+3V3 上没有模组的 3V3 脚
  const unwired = {
    nets: {
      "+3V3": [{ libId: "Device:R", pinName: "~" }],
      VCC: [{ libId: "su03t:SU-03T", pinName: "VCC" }],
    },
  };
  assert.equal(module3V3IsWired(unwired, su03t), false);
  // 脚 3 接到 +3V3：才算模组在驱动 3.3V
  const wired = {
    nets: {
      "+3V3": [{ libId: "su03t:SU-03T", pinName: "3V3" }],
      VCC: [{ libId: "su03t:SU-03T", pinName: "VCC" }],
    },
  };
  assert.equal(module3V3IsWired(wired, su03t), true);
  // ESP32 的 3V3 是输入脚，不会因为别名匹配被当成驱动源
  const esp32Wired = {
    nets: { "+3V3": [{ libId: "RF_Module:ESP32-S3-WROOM-1", pinName: "3V3" }] },
  };
  assert.equal(module3V3IsWired(esp32Wired, findBuiltinModuleProfile("用 ESP32-S3 做桌宠")), false);
});

test("各模组的 3V3 语义与 UART 引脚都进了提示词（自建器件逐个检查）", () => {
  const cases: Array<{
    requirement: string;
    name: string;
    threeV3: boolean;
    uart: RegExp;
    symbol: string;
    desc: RegExp;
  }> = [
    {
      requirement: "用 CI-03T 做语音板",
      name: "CI-03T",
      threeV3: true,
      uart: /UART1（PA2=脚 14 TX、PA3=脚 15 RX/,
      symbol: "ci03t",
      desc: /3V3=pin3 is a 3\.3V OUTPUT/,
    },
    {
      requirement: "用 CI-73T 做语音板",
      name: "CI-73T",
      threeV3: false,
      uart: /UART0（PB5\/TX=脚 18、PB6\/RX=脚 19）/,
      symbol: "ci73t",
      desc: /NO 3V3 output pin \(pin3 is PB7\)/,
    },
    {
      requirement: "用 CI-95C 做语音板",
      name: "CI-95C",
      threeV3: false,
      uart: /UART0（TX0=脚 3、RX0=脚 4）/,
      symbol: "ci95c",
      desc: /TX0=pin3 \/ RX0=pin4 are 5V level/,
    },
    {
      requirement: "用 JL-17T1 做语音板",
      name: "JL-17T1",
      threeV3: true,
      uart: /UART0 的 PA5=脚 30（TX）、PA6=脚 29（RX）/,
      symbol: "jl17t",
      desc: /3V3=pin35 is a 3\.3V OUTPUT/,
    },
    {
      requirement: "用 SU-23T 做语音板",
      name: "SU-23T",
      threeV3: false,
      uart: /UART0（IO5=脚 10 TX、IO6=脚 11 RX）/,
      symbol: "su23t",
      desc: /3V3=pin1 is the 3\.3V power INPUT/,
    },
    {
      requirement: "用 SU-63T 做语音板",
      name: "SU-63T",
      threeV3: true,
      uart: /UART1_TX=脚 14、UART1_RX=脚 15/,
      symbol: "su63t",
      desc: /3V3=pin3 is a 3\.3V OUTPUT/,
    },
  ];
  for (const item of cases) {
    const profile = findBuiltinModuleProfile(item.requirement);
    assert.ok(profile, `${item.name} 应能命中内置画像`);
    assert.equal(moduleProvides3V3(profile), item.threeV3, `${item.name} 的 3V3 语义`);
    assert.match(renderModuleGuidance(profile).join("\n"), item.uart, `${item.name} 的 UART 引脚`);
    const symbol = readFileSync(
      join(process.cwd(), "data", "kicad-curated", `${item.symbol}.kicad_sym`),
      "utf8",
    );
    assert.match(symbol, item.desc, `${item.name} 符号描述`);
  }
});

test("no_connect（NC/预留）脚接网络会被拦下，放 nc 才通过", () => {
  const library: Record<string, PartCandidate> = {
    "jl17t:JL-17T1": {
      ...part("jl17t:JL-17T1", 3),
      pins: [
        { number: "1", name: "GND", type: "power_in" },
        { number: "31", name: "NC", type: "no_connect" },
        { number: "35", name: "3V3", type: "power_out" },
      ],
    },
    "Connector_Generic:Conn_01x02": part("Connector_Generic:Conn_01x02", 2),
    "Device:C": part("Device:C", 2),
  };
  const deps = { read: (libId: string) => library[libId] ?? null, suggest: () => [] };
  const bad = buildDesignYaml(
    {
      name: "nc-bad",
      board: { width: 40, height: 30 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { 1: "+5V", 2: "GND" } },
        { ref: "U1", libId: "jl17t:JL-17T1", pins: { 1: "GND", 31: "GND", 35: "+3V3" } },
      ],
    },
    deps,
  );
  assert.match(bad.errors.join("\n"), /引脚 31.*no_connect/);

  const good = buildDesignYaml(
    {
      name: "nc-good",
      board: { width: 40, height: 30 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { 1: "+5V", 2: "GND" } },
        { ref: "C1", libId: "Device:C", value: "10uF", pins: { 1: "+5V", 2: "GND" } },
        { ref: "C2", libId: "Device:C", value: "1uF", pins: { 1: "+3V3", 2: "GND" } },
        { ref: "U1", libId: "jl17t:JL-17T1", pins: { 1: "GND", 35: "+3V3" }, nc: ["31"] },
      ],
    },
    deps,
  );
  assert.deepEqual(good.errors, []);
});

test("CI-03T/CI-73T 资料提示 PA4 是 PG_EN，不能做按键上拉", () => {
  for (const requirement of ["用 CI-03T 做语音板", "用 CI-73T 做语音板"]) {
    const guidance = renderModuleGuidance(findBuiltinModuleProfile(requirement)).join("\n");
    assert.match(guidance, /PG_EN（脚 17，PA4）/);
    assert.match(guidance, /编程\/烧录模式/);
  }
});

test("板级规则要求输入保护串联、禁止磁珠与保险丝并联", () => {
  assert.match(
    boardRulesLines("low-voltage").join("\n"),
    /不要把电感\/磁珠与保险丝并联/,
  );
});

test("power_nets 归一化：补上 VCC_F 这类无驱动源的中间电源网，去掉已有 power_out 的 +3V3", () => {
  const library: Record<string, PartCandidate> = {
    "Device:Polyfuse": {
      ...part("Device:Polyfuse", 2),
      pins: [
        { number: "1", name: "~", type: "passive" },
        { number: "2", name: "~", type: "passive" },
      ],
    },
    "Device:L": {
      ...part("Device:L", 2),
      pins: [
        { number: "1", name: "~", type: "passive" },
        { number: "2", name: "~", type: "passive" },
      ],
    },
    "su03t:SU-03T": {
      ...part("su03t:SU-03T", 3),
      pins: [
        { number: "1", name: "VCC", type: "power_in" },
        { number: "3", name: "3V3", type: "power_out" },
        { number: "2", name: "GND", type: "power_in" },
      ],
    },
  };
  const normalized = normalizePowerNets(
    {
      name: "voice",
      power_nets: ["+5V", "VCC", "+3V3", "GND"],
      parts: [
        { ref: "F1", libId: "Device:Polyfuse", pins: { 1: "+5V", 2: "VCC_F" } },
        { ref: "L1", libId: "Device:L", pins: { 1: "VCC_F", 2: "VCC" } },
        { ref: "U1", libId: "su03t:SU-03T", pins: { 1: "VCC", 2: "GND", 3: "+3V3" } },
      ],
    },
    { read: (libId) => library[libId] ?? null },
  );
  const nets = normalized.design.power_nets as string[];
  assert.ok(nets.includes("VCC_F"), "VCC_F 应补进 power_nets（否则 ERC 报 power_pin_not_driven）");
  assert.ok(!nets.includes("+3V3"), "+3V3 已有模组 power_out，应去掉（否则 PWR_FLAG 报 pin_to_pin）");
  assert.match(normalized.notes.join("\n"), /VCC_F/);
  assert.match(normalized.notes.join("\n"), /\+3V3/);
});

test("需求里有按键但 parts 没有 Switch 器件时，覆盖率检查报错", () => {
  const withKey = [
    { ref: "U1", libId: "su03t:SU-03T" },
    { ref: "SW1", libId: "Switch:SW_Push" },
  ];
  const withoutKey = [{ ref: "U1", libId: "su03t:SU-03T" }];
  const requirement = "7) 按键：1 个复位/配网功能按键，带上拉电阻与消抖电容。";
  assert.match(checkRequirementCoverage(withoutKey, requirement).errors.join("\n"), /Switch:SW_Push/);
  assert.equal(checkRequirementCoverage(withKey, requirement).errors.length, 0);
  // 明确说「不放按键」时不报错
  assert.equal(checkRequirementCoverage(withoutKey, "本板不放按键，交互全在外部 MCU。").errors.length, 0);
  // 「不设 / 无按键 / 不含按键」等否定写法同样是明确不要按键，不能触发外部按键提示
  for (const requirement of [
    "板上不设按键、指示灯、传感器、麦克风或蜂鸣器等任何交互/外设器件。",
    "本板无按键。",
    "板上不含按键和指示灯。",
    "本板不设计按键。",
  ]) {
    const result = checkRequirementCoverage(withoutKey, requirement, { keyOnExternalMcu: true });
    assert.equal(result.notes.length, 0, requirement);
  }
  // 肯定句里的「无线按键」不能被当成否定句
  const wireless = checkRequirementCoverage(withoutKey, "需要无线按键。", { keyOnExternalMcu: true });
  assert.match(wireless.notes.join("\n"), /外部 MCU/);
  // 模组没有可用 GPIO 时，按键放外部 MCU：降级成提示而不是硬错误
  const external = checkRequirementCoverage(withoutKey, requirement, { keyOnExternalMcu: true });
  assert.equal(external.errors.length, 0);
  assert.match(external.notes.join("\n"), /外部 MCU/);
});

test("位号 MK 的咪头不会被误当成安装孔折叠掉", () => {
  assert.equal(
    isMountingHolePart({ ref: "MK1", libId: "Sensor_Audio:ICS-40618", pins: {} }),
    false,
  );
  const folded = extractMountingHoles({
    name: "x",
    board: { width: 50, height: 40 },
    parts: [
      { ref: "MK1", libId: "Sensor_Audio:ICS-40618", pins: {} },
      { ref: "MK2", libId: "MountingHole:MountingHole_2.2mm_M2", pins: {} },
    ],
  });
  assert.deepEqual(
    (folded.design.parts ?? []).map((item) => item.ref),
    ["MK1"],
  );
  assert.equal((folded.design.board as { mounting_holes?: number }).mounting_holes, 2.2);
});

test("模组集成约束进入选型提示词，并明确覆盖默认麦克风规则", () => {
  const profile = findBuiltinModuleProfile(VOICE_REQUIREMENT);
  const lines = renderModuleGuidance(profile).join("\n");
  assert.match(lines, /优先于上面的板级规则/);
  assert.match(lines, /CI-03T/);
  assert.match(lines, /内部已集成/);
  assert.match(lines, /不要设计 MEMS\/I2S 麦克风/);

  const prompt = buildAgentSystemPrompt("low-voltage", { moduleProfile: profile });
  assert.match(prompt, /避免重复设计/);
  // 约束放在提示词末尾，保证覆盖前面「麦克风→I2S MEMS」的板级规则
  assert.ok(prompt.lastIndexOf("避免重复设计") > prompt.lastIndexOf("通用画板规则"));
});

// ---------------------------------------------------------------- 安装孔

test("安装孔用 board.mounting_holes 表示，孔径换算正确", () => {
  assert.equal(normalizeMountingDrill(2.2), 2.2);
  assert.equal(normalizeMountingDrill("M2"), 2.2);
  assert.equal(normalizeMountingDrill("M3"), 3.2);
  assert.equal(normalizeMountingDrill("2.7mm"), 2.7);
  // 整数 4 更像「4 个孔」而不是 4mm 孔径，不能当成 M4
  assert.equal(normalizeMountingDrill(4), null);
  assert.equal(normalizeMountingDrill("4 个"), null);
  assert.equal(normalizeMountingDrill(""), null);

  const folded = extractMountingHoles({
    name: "x",
    board: { width: 50, height: 40 },
    parts: [
      { ref: "MH1", libId: "MountingHole:MountingHole_2.2mm_M2", pins: {} },
      { ref: "MH2", libId: "Mechanical:MountingHole", value: "M2", pins: {} },
      { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
    ],
  });
  assert.equal(folded.design.parts?.length, 1);
  assert.equal((folded.design.board as { mounting_holes?: number }).mounting_holes, 2.2);
  assert.match(folded.notes.join("\n"), /安装孔 2 个/);
});

test("误写进 parts 的安装孔不会让整轮生成失败，而是合并成四角孔", () => {
  const library: Record<string, PartCandidate> = {
    "Connector_Generic:Conn_01x02": part("Connector_Generic:Conn_01x02", 2),
    "Device:R": part("Device:R", 2),
  };
  const built = buildDesignYaml(
    {
      name: "voice-board",
      board: { width: 50, height: 40 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
        // 模型编造的安装孔 libId：不该参与器件校验
        { ref: "MH1", libId: "MountingHole:MountingHole_2.2mm_M2", value: "M2", pins: {} },
        { ref: "MH2", libId: "MountingHole:MountingHole_2.2mm_M2", value: "M2", pins: {} },
        { ref: "MH3", libId: "MountingHole:MountingHole_2.2mm_M2", value: "M2", pins: {} },
        { ref: "MH4", libId: "MountingHole:MountingHole_2.2mm_M2", value: "M2", pins: {} },
      ],
    },
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  assert.deepEqual(built.errors, []);
  assert.match(built.yaml, /mounting_holes: 2\.2/);
  assert.doesNotMatch(built.yaml, /MountingHole:/);
  assert.match(built.warnings.join("\n"), /安装孔 4 个已合并/);

  // 板级显式写 M3 时按 3.2mm 输出
  const withM3 = buildDesignYaml(
    {
      name: "m3-board",
      board: { width: 50, height: 40, mounting_holes: "M3" },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
      ],
    },
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  assert.deepEqual(withM3.errors, []);
  assert.match(withM3.yaml, /mounting_holes: 3\.2/);

  // 把孔数量写成 4 时给出提示并忽略，而不是当成 M4
  const bad = buildDesignYaml(
    {
      name: "bad-holes",
      board: { width: 50, height: 40, mounting_holes: 4 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
      ],
    },
    { read: (libId) => library[libId] ?? null, suggest: () => [] },
  );
  assert.deepEqual(bad.errors, []);
  assert.doesNotMatch(bad.yaml, /mounting_holes/);
  assert.match(bad.warnings.join("\n"), /不要写孔的数量/);
});

test("选型提示词明确安装孔不是器件", () => {
  const prompt = buildAgentSystemPrompt("low-voltage");
  assert.match(prompt, /board\.mounting_holes/);
  assert.match(prompt, /0 脚符号/);
  assert.match(prompt, /安装孔不要放进 parts/);
  assert.match(prompt, /Conn_01x01/);
});

test("用 1 脚连接器冒充的定位孔（MK1..4）也会被合并，不会让整轮失败", () => {
  const library: Record<string, PartCandidate> = {
    "Connector_Generic:Conn_01x02": part("Connector_Generic:Conn_01x02", 2),
    "Connector_Generic:Conn_01x01": part("Connector_Generic:Conn_01x01", 1),
    "Device:R": part("Device:R", 2),
  };
  const deps = { read: (libId: string) => library[libId] ?? null, suggest: () => [] };
  const built = buildDesignYaml(
    {
      name: "voice-board",
      board: { width: 40, height: 30 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
        // 日志里的写法：1 脚连接器当定位孔，pins 为空 / 全 nc
        { ref: "MK1", libId: "Connector_Generic:Conn_01x01", value: "M2", pins: {} },
        { ref: "MK2", libId: "Connector_Generic:Conn_01x01", value: "M2", pins: {} },
        { ref: "MK3", libId: "Connector_Generic:Conn_01x01", value: "M2", nc: ["1"] },
        { ref: "MK4", libId: "Connector_Generic:Conn_01x01", value: "M2", nc: ["1"] },
      ],
    },
    deps,
  );
  assert.deepEqual(built.errors, []);
  assert.match(built.yaml, /mounting_holes: 2\.2/);
  assert.doesNotMatch(built.yaml, /MK1|MK2|MK3|MK4/);
  assert.match(built.warnings.join("\n"), /安装孔 4 个已合并/);

  // 真正接地的 1 脚测试点不能被当成安装孔删掉
  const withTestPoint = buildDesignYaml(
    {
      name: "tp-board",
      board: { width: 40, height: 30, mounting_holes: 2.2 },
      power_nets: ["+5V", "GND"],
      parts: [
        { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: { "1": "+5V", "2": "GND" } },
        { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
        { ref: "TP1", libId: "Connector_Generic:Conn_01x01", value: "TestPoint", pins: { "1": "GND" } },
      ],
    },
    deps,
  );
  assert.deepEqual(withTestPoint.errors, []);
  assert.match(withTestPoint.yaml, /TP1/);
});
