import assert from "node:assert/strict";
import test from "node:test";

import {
  findBuiltinModuleProfile,
  module3V3IsWired,
  wantsDigitalMic,
  dropRedundantAudioParts,
  renderModuleElectricalFacts,
  renderModuleGuidance,
} from "../src/hardware/moduleProfiles";
import { findRequirementConflicts } from "../src/hardware/requirementFeasibility";
import {
  analyzeDesignRequirementImplementation,
  fixModulePwmAssignments,
  inferVoltageFromNetName,
  wantsPrimaryEdgePlacement,
} from "../src/hardware/hardwareDesignRules";
import { hasRegulatorOnNet, lintDesign, needsRegulatorInjection } from "../src/hardware/kicadElecLint";
import type { BuiltDesign, BuiltDesignPart } from "../src/hardware/kicadDesignBuild";
import { buildBomCsv, validateManufacturingPackage } from "../src/hardware/manufacturingFiles";
import { resolveFootprint } from "../src/hardware/kicadPartSearch";
import type { KicadLibrary, KicadSymbolDetail } from "../src/hardware/kicadLibrary";
import {
  BRIEF_SYSTEM_PROMPT,
  guardHardwareRequirementFeasibility,
  normalizeBrief,
  type RequirementBrief,
} from "../src/server/services/requirementBrief";
import { composeHardwareRequirement } from "../src/hardware/kicadAuto";
import { augmentBlocks, checkRequirementCoverage } from "../src/hardware/kicadSpecPlan";

const CI = findBuiltinModuleProfile("CI-03T")!;
test("CI-03T 招财猫：保留主控和单个 ECM 输入，禁止项不触发 I2S 功放校验", () => {
  const requirement = "桌面式前台招财猫摆件的主控载板。主控采用 CI-03T 离线语音模组（22 脚半孔焊盘，VCC 输入 3.6–5.5V，典型 5V，输入电流 >550mA，模组内部已有 LDO，不再外加 3.3V 稳压给 VCC 供电；脚 3 的 3V3 是内部 LDO 输出，只能带 <20mA 小负载，不作输入，也不回灌）。供电：单路 5V 直流输入（2P DC 插座或接线端子，额定输出 ≥2A），同时为 CI-03T 和舵机供电。舵机接口：载板放置 3P 排针或端子（5V、GND、PWM 信号）外接 5V 微型舵机；舵机 PWM 信号走 CI-03T 的硬件 PWM 引脚，优先 GPIO16，并避开脚 17（PG_EN，上电为高电平会进入烧录模式）。语音输入：2 脚驻极体 ECM 咪头（或 2P 咪头座），信号端接模组 MIC±/M1±，偏置端经 2.2kΩ 电阻接模组 B1；模组内部已有 Codec 和音频放大，不再设计 MEMS/I2S 麦克风、麦克风放大或独立功放。如需语音回应，喇叭直接接模组 SPK±（或 2P 喇叭插座），不再增加功放器件。预留 UART0 烧录口（PB5/TX、PB6/RX）测试点或排针。2 层 PCB，板框不超过 100×100mm；外壳与结构仅提供设计建议，不承诺量产。";
  const controller = { block: "主控模组", need: "内置功放，直推喇叭", query: "CI-03T", minPins: 22 };
  const blocks = augmentBlocks([controller,
    { block: "语音输入", need: "咪头", query: "microphone", minPins: 2 },
  ], requirement, CI);
  assert.deepEqual(blocks[0], controller);
  assert.deepEqual(blocks.filter(b => b.query === "electret microphone").map(b => b.block), ["语音输入"]);
  assert.equal(wantsDigitalMic(requirement), false);
  assert.deepEqual(analyzeDesignRequirementImplementation(built([]), requirement, CI)
    .filter(issue => issue.code.startsWith("AUDIO_AMP")), []);
  const parts = [{ libId: "Sensor_Audio:ICS-43434" }, { libId: "Audio:MAX98357A" }];
  assert.deepEqual(dropRedundantAudioParts({ parts }, CI, requirement).design.parts, []);
});

test("数字接口按输入输出和否定范围分别判断", () => {
  const missing = (text: string) => analyzeDesignRequirementImplementation(built([]), text)
    .some(issue => issue.code === "AUDIO_AMP_MISSING");
  assert.equal(missing("I2S MEMS 麦克风与模拟功放"), false);
  assert.equal(missing("不再增加 I2S 数字功放"), false);
  assert.equal(missing("不使用 MEMS 麦克风，必须使用 I²S 数字功放"), true);
  assert.equal(missing("功放采用 I2S 输入"), true);
  assert.equal(wantsDigitalMic("ECM 咪头，I2S 数字功放"), false);
  assert.equal(wantsDigitalMic("板载 I2S MEMS 麦克风，不用功放"), true);
  assert.deepEqual(augmentBlocks([], "不再设计 MEMS/I2S 麦克风"), []);
});
const SU23 = findBuiltinModuleProfile("SU-23T")!;
const BROKEN_CI_REQUIREMENT =
  "供电分两路：一路 5V 舵机独立电源输入；另一路经板载 5V→3.3V LDO 单独给 CI-03T，两路不互相取电，全板单点共地。";

function part(
  ref: string,
  libId: string,
  pins: Record<string, [net: string, type?: string, name?: string]>,
  value = "",
  footprint = "",
): BuiltDesignPart {
  return {
    ref,
    libId,
    value,
    footprint,
    nc: [],
    pins: Object.entries(pins).map(([number, [net, type, name]]) => ({
      number,
      net,
      type,
      name: name ?? number,
    })),
  };
}

function built(parts: BuiltDesignPart[], yaml = "ground_plane: GND\n"): BuiltDesign {
  const nets: BuiltDesign["nets"] = {};
  for (const item of parts) {
    for (const pin of item.pins) {
      (nets[pin.net] ??= []).push({ ref: item.ref, libId: item.libId, pin: pin.number, pinName: pin.name });
    }
  }
  return { yaml, errors: [], warnings: [], substitutions: [], parts, nets, powerNets: ["+5V", "VCC", "+3V3", "GND"], board: { width: 80, height: 60, layers: 2 } };
}

test("模组输入端穿过保险丝、磁珠和零欧跳线检查电压，不能穿过稳压器或二极管", () => {
  const wiring = [
    part("U1","su23t:SU-23T", {1:["VCC","power_in","3V3"]}),
    part("F1","Device:Fuse", {1:["+5V"],2:["PROTECTED"]}),
    part("FB1","Device:FerriteBead", {1:["PROTECTED"],2:["FILTERED"]}),
  ];
  const check = (id:string, value:string) => analyzeDesignRequirementImplementation(built([
    ...wiring, part("X1",id,{1:["FILTERED"],2:["VCC"]},value),
  ]),"",SU23).find(i => i.code === "MODULE_SUPPLY_VOLTAGE");
  assert.match(check("Device:R","0R0")!.message,/\+5V/);
  assert.equal(check("Device:R","10k"),undefined);
  assert.equal(check("Device:D_Schottky",""),undefined);
  assert.equal(check("Regulator_Linear:AP2112K-3.3",""),undefined);
});

test("VCC 网名不应掩盖 CI-03T 接到了固定 3.3V 稳压器", () => {
  const issues = analyzeDesignRequirementImplementation(built([
    part("U1","ci03t:CI-03T",{1:["VCC","power_in","VCC"]}),
    part("U2","Regulator_Linear:AP2112K-3.3",{1:["+5V"],5:["OUT","power_out","VOUT"]}),
    part("R1","Device:R",{1:["OUT"],2:["VCC"]},"0Ω"),
  ]),"",CI);
  assert.match(issues.find(i=>i.code==="MODULE_SUPPLY_VOLTAGE")!.message,/U2\.5/);
});

test("JL-17T1 电源输入不能缺失，3V3 输出不能与输入或另一路主动输出短接", () => {
  const jl = findBuiltinModuleProfile("JL-17T1");
  const controller = part("U1","jl17t:JL-17T1",{2:["BAT"],35:["AUX","power_out","3V3"]});
  const codes = (...parts:BuiltDesignPart[]) =>
    analyzeDesignRequirementImplementation(built(parts),"",jl).map(i=>i.code);
  assert.ok(codes(part("U1","jl17t:JL-17T1",{35:["AUX"]})).includes("MODULE_SUPPLY_MISSING"));
  assert.ok(codes(controller,part("FB1","Device:FerriteBead",{1:["BAT"],2:["AUX"]})).includes("MODULE_OUTPUT_CONFLICT"));
  const driver = part("U2","Test:Source",{1:["LOGIC","power_out","VOUT"]});
  const link = part("R1","Device:R",{1:["AUX"],2:["LOGIC"]},"0");
  assert.ok(codes(controller,driver,link).includes("MODULE_OUTPUT_CONFLICT"));
  assert.ok(lintDesign(built([controller,driver,link])).some(i=>i.code==="DRIVER_CONFLICT"));
  assert.ok(!codes(controller,driver,{...link,value:"1k"}).includes("MODULE_OUTPUT_CONFLICT"));
});

test("3V3 负载预算区分严格上限、可取等号和缺少外设电流资料", () => {
  const ci = part("U1","ci03t:CI-03T",{1:["+5V"],3:["AUX","power_out","3V3"]});
  const jl = part("U2","jl17t:JL-17T1",{2:["BAT"],35:["AUX","power_out","3V3"]});
  const check = (chip:BuiltDesignPart,...loads:BuiltDesignPart[]) =>
    analyzeDesignRequirementImplementation(built([chip,...loads]),"",findBuiltinModuleProfile(chip.libId))
      .filter(i=>i.code.startsWith("MODULE_OUTPUT"));
  const r = part("R1","Device:R",{1:["AUX"],2:["GND"]},"330");
  assert.deepEqual(check(ci,r),[]);
  assert.equal(check(ci,r,{...r,ref:"R2"})[0].code,"MODULE_OUTPUT_OVERLOAD");
  assert.deepEqual(check(jl,{...r,value:"16.5"}),[]);
  assert.equal(check(jl,{...r,value:"16"})[0].severity,"error");
  const unknown = check(jl,part("J2","Connector_Generic:Conn_01x08",{1:["AUX"],2:["GND"]}));
  assert.equal(unknown[0].severity,"warning");
  assert.match(unknown[0].message,/200mA.*J2/);
});

test("校验与自动补 LDO 共用实际输出路径，不把 VIN 或 EN 当作稳压器输出", () => {
  const filter = part("FB1","Device:FerriteBead",{1:["AUX"],2:["+3V3"]});
  const ci = part("U1","ci03t:CI-03T",{1:["+5V"],3:["AUX","power_out","3V3"]});
  const board = built([ci,filter]);
  const module3V3 = module3V3IsWired(board,CI);
  assert.equal(module3V3,true);
  assert.equal(needsRegulatorInjection(board,{module3V3}),false);
  assert.equal(module3V3IsWired(built([{...ci, libId:"ci03t:CI-03T2"},filter]),CI),false);
  const ldo = part("U2","Regulator_Linear:AP2112K-3.3",{
    1:["+5V","power_in","VIN"],3:["+5V","input","EN"],5:["AUX","power_out","VOUT"],
  });
  const regulated = built([ldo,filter]);
  assert.equal(hasRegulatorOnNet(regulated,"+5V"),false);
  assert.equal(hasRegulatorOnNet(regulated,"+3V3"),true);
  assert.equal(needsRegulatorInjection(regulated),false);
});

test("需求简报系统提示词要求先核对硬件可行性并以选择题澄清冲突", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /硬件可行性复核/);
  assert.match(BRIEF_SYSTEM_PROMPT, /发现冲突时，不要沉默改写/);
  assert.match(BRIEF_SYSTEM_PROMPT, /两路独立供电/);
  assert.match(BRIEF_SYSTEM_PROMPT, /单点共地/);
  assert.match(renderModuleGuidance(CI).join("\n"), /只允许 3\.6～5\.5 V/);
  assert.match(renderModuleElectricalFacts(CI).join("\n"), /硬件 PWM 可用引脚/);
});

test("从模组结构化供电范围识别通用电压冲突，同时不误伤合规方案", () => {
  const conflicts = findRequirementConflicts(BROKEN_CI_REQUIREMENT, CI);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].code, "SUPPLY_VOLTAGE_CONFLICT");
  assert.match(conflicts[0].message, /3\.3 V.*最低工作电压 3\.6 V/);
  assert.match(conflicts[0].recommendation, /取消用 3\.3 V/);

  assert.deepEqual(findRequirementConflicts("5V 电源直接给 CI-03T 的 VCC 供电，3.3V 只给外设", CI), []);
  assert.deepEqual(findRequirementConflicts("不要用 3.3V LDO 给 CI-03T 的 VCC 供电，按规格用 5V", CI), []);
  assert.deepEqual(findRequirementConflicts("3.3V LDO 给传感器模块供电，5V 直接给 CI-03T 的 VCC", CI), []);
  assert.equal(findRequirementConflicts("5V 直接给 SU-23T 供电", SU23).length, 1);
  assert.deepEqual(findRequirementConflicts("5V 经 3.3V LDO 给 SU-23T 供电", SU23), []);
  assert.deepEqual(findRequirementConflicts("2 层板，5V 舵机独立供电", CI), []);
});

test("排除的电源不算供电要求，排除稳压器仍要检查实际接入的电压", () => {
  for (const text of [
    "不使用外部 3.3V LDO 给模组 VCC 供电",
    "明确不使用外部 3.3V LDO 或 3.3V 电源给模组 VCC 供电",
    "不用 3V3 给 CI-03T 的 VCC 供电",
    "不采用外接 3.3 V 电源给主控供电",
  ]) assert.deepEqual(findRequirementConflicts(text, CI), [], text);

  for (const text of [
    "使用外部 3.3V LDO 或 3.3V 电源给模组 VCC 供电",
    "不用 LDO 直接接 3.3V 给 CI-03T 供电",
    "不使用 5V 而使用 3.3V 给模组 VCC 供电",
    "不使用外部 3.3V LDO，另用 3.3V 电源给模组 VCC 供电",
  ]) assert.equal(findRequirementConflicts(text, CI).length, 1, text);
});

test("CI-03T 风扇修改唤醒词：按规格修正后生成计划，重新读取也不再追加供电问题", () => {
  const initial = normalizeBrief({
    id: "fan-wake-word", status: "awaiting_confirmation", summary: "CI-03T 离线语音风扇",
    hardwareRequirement: "使用外部 3.3V LDO 给模组 VCC 供电。",
    softwareRequirement: "唤醒词替换为「小说小说」，保留风扇开关与三档调速。",
    userMessage: "修改唤醒词为小说小说", plan: ["更新唤醒词", "校验并构建固件"],
  });
  const question = initial.questions[0];
  assert.equal(question.id, "hardware-supply-feasibility");
  const answer = `请根据下面的选择更新需求简报：\n1. ${question.question}\n   我的选择：${question.options[0].label}\n请据此更新计划。`;
  const updated = guardHardwareRequirementFeasibility({
    ...initial, status: "awaiting_confirmation", questions: [], userMessage: answer,
    hardwareRequirement: "模组 VCC（脚 1）与风扇共用这路 5V 并共地，不使用外部 3.3V LDO 或 3.3V 电源给模组 VCC 供电。模组 3V3 输出（脚 3）可悬空。",
  }, CI, { sourceText: answer });
  for (const brief of [updated, normalizeBrief(updated)]) {
    assert.equal(brief.status, "awaiting_confirmation");
    assert.deepEqual(brief.questions, []);
    assert.match(brief.softwareRequirement!, /小说小说/);
    assert.deepEqual(brief.plan, initial.plan);
  }
});

test("可行性门禁把冲突简报改为 clarifying 并给出推荐修正项", () => {
  const brief: RequirementBrief = {
    id: "ci-bad-supply",
    status: "awaiting_confirmation",
    summary: "CI-03T 舵机语音板",
    hardwareRequirement: BROKEN_CI_REQUIREMENT,
    goals: [],
    constraints: [],
    assumptions: [],
    questions: [],
    plan: [],
    deliverables: [],
    acceptance: [],
    taskName: "CI-03T 舵机语音板",
    taskDescription: "",
    userMessage: BROKEN_CI_REQUIREMENT,
    updatedAt: new Date().toISOString(),
    recommendations: [{ kind: "chip", catalogId: null, name: "CI-03T", source: "ai", required: true }],
    gaps: [],
  };
  const checked = guardHardwareRequirementFeasibility(brief, CI, { hardwareEnabled: true });
  assert.equal(checked.status, "clarifying");
  assert.equal(checked.questions.length, 1);
  assert.equal(checked.questions[0].id, "hardware-supply-feasibility");
  assert.match(checked.questions[0].question, /器件规格冲突/);
  assert.equal(checked.questions[0].options[0].recommended, true);
  assert.match(checked.questions[0].recommended || "", /按 CI-03T.*规格修正/);

  // 模型已经提出同类澄清问题时不重复追加，但仍保持未确认状态。
  const already = guardHardwareRequirementFeasibility({
    ...brief,
    status: "clarifying",
    questions: [{
      id: "supply",
      question: "CI-03T 的供电与规格冲突，是否按 5V 规格修正？",
      options: [{ label: "按规格", value: "按规格", recommended: true }],
      recommended: "按规格",
    }],
  }, CI);
  assert.equal(already.questions.length, 1);
  assert.equal(already.status, "clarifying");
  // 已确认的历史简报不被追溯篡改，显示层不应把旧确认记录改成澄清中。
  assert.equal(guardHardwareRequirementFeasibility({ ...brief, status: "confirmed" }, CI).status, "confirmed");
});

test("模型擅自删掉冲突措辞时，用户原话仍触发澄清；按推荐方案回答后不再重复拦截", () => {
  const brief: RequirementBrief = {
    id: "silent-rewrite",
    status: "awaiting_confirmation",
    summary: "CI-03T 语音板",
    hardwareRequirement: "CI-03T 的 VCC 由 5V 直接供电，舵机使用独立 5V 输入，2 层板。",
    goals: [], constraints: [], assumptions: [], questions: [], plan: [], deliverables: [], acceptance: [],
    taskName: "CI-03T 语音板", taskDescription: "", userMessage: BROKEN_CI_REQUIREMENT,
    updatedAt: new Date().toISOString(), recommendations: [], gaps: [],
  };
  const guarded = guardHardwareRequirementFeasibility(brief, CI, { hardwareEnabled: true, sourceText: BROKEN_CI_REQUIREMENT });
  assert.equal(guarded.status, "clarifying");
  assert.equal(guarded.questions.length, 1);
  const recommended = guarded.questions[0].recommended || "";
  const next = guardHardwareRequirementFeasibility(
    { ...brief, hardwareRequirement: "CI-03T 的 VCC 由 5V 直接供电，3.3V LDO 只给外设；舵机单独 5V 输入。" },
    CI,
    { hardwareEnabled: true, sourceText: recommended },
  );
  assert.equal(next.status, "awaiting_confirmation");
  assert.equal(next.questions.length, 0);
});

test("硬件范围说明不再把“按键”等示例词注入需求覆盖检查，避免幻觉提示", () => {
  const requirement = composeHardwareRequirement("CI-03T 语音板，供电分两路、舵机接口和麦克风端子。");
  const coverage = checkRequirementCoverage([{ ref: "U1", libId: "ci03t:CI-03T" }], requirement, { keyOnExternalMcu: true });
  assert.deepEqual(coverage.notes, []);
  assert.deepEqual(coverage.errors, []);
});

test("只有需求明确要求主控/模组尽量靠板边时才启用主模块边沿锚定", () => {
  assert.equal(wantsPrimaryEdgePlacement("模组与舵机接口尽量靠板边，便于插线与散热"), true);
  assert.equal(wantsPrimaryEdgePlacement("主控芯片优先靠近板边布置"), true);
  assert.equal(wantsPrimaryEdgePlacement("2 层板，CI-03T 语音模组，USB-C 供电"), false);
  assert.equal(wantsPrimaryEdgePlacement("舵机接口靠板边"), false);
});

test("电源域检查：单一 VCC 分支不能伪装成两路独立输入", () => {
  const common = built([
    part("J1", "huaqiu_DC-062A-4A-2.0:DC-062A-4A-2.0", { "1": ["+5V"], "2": ["GND"] }),
    part("F1", "Device:Polyfuse", { "1": ["+5V"], "2": ["VCC"] }, "3A"),
    part("J2", "Motor:Motor_Servo", { "1": ["SERVO_PWM"], "2": ["VCC"], "3": ["GND"] }),
    part("U1", "ci03t:CI-03T", { "1": ["VCC", "power_in", "VCC"], "2": ["GND"] }),
  ]);
  const errors = analyzeDesignRequirementImplementation(common, "两路独立电源输入，两路不互相取电", null)
    .filter((issue) => issue.severity === "error");
  assert.ok(errors.some((issue) => issue.code === "INDEPENDENT_POWER_INPUTS_MISSING"));

  const separate = built([
    part("J1", "huaqiu_DC-A:DC-A", { "1": ["+5V"], "2": ["GND"] }),
    part("F1", "Device:Polyfuse", { "1": ["+5V"], "2": ["VCC"] }, "3A"),
    part("J2", "Motor:Motor_Servo", { "1": ["SERVO_PWM"], "2": ["VCC"], "3": ["GND"] }),
    part("J3", "huaqiu_DC-B:DC-B", { "1": ["+5V_DIG"], "2": ["GND"] }),
    part("U1", "ci03t:CI-03T", { "1": ["+5V_DIG", "power_in", "VCC"], "2": ["GND"] }),
  ]);
  assert.ok(!analyzeDesignRequirementImplementation(separate, "两路独立电源输入，两路不互相取电", null)
    .filter((issue) => issue.severity === "error")
    .some((issue) => issue.code === "INDEPENDENT_POWER_INPUTS_MISSING"));
});

test("LDO 输出只接指示灯/阻容时在需求点名稳压时升级为阻断项", () => {
  const parts = built([
    part("J1", "huaqiu_DC-A:DC-A", { "1": ["+5V"], "2": ["GND"] }),
    part("U2", "Regulator_Linear:AP2112K-3.3", {
      "1": ["VCC", "power_in", "VIN"], "2": ["GND", "power_in", "GND"], "5": ["+3V3", "power_out", "VOUT"],
    }, "AP2112K-3.3"),
    part("R3", "Device:R", { "1": ["+3V3"], "2": ["LED_A"] }, "1k"),
    part("D1", "Device:LED", { "1": ["GND"], "2": ["LED_A"] }, "GREEN"),
    part("C5", "Device:C", { "1": ["+3V3"], "2": ["GND"] }, "1uF"),
  ]);
  const issue = analyzeDesignRequirementImplementation(parts, "需要板载 LDO 给逻辑电路供电", null)
    .find((item) => item.code === "REGULATOR_OUTPUT_UNUSED");
  assert.equal(issue?.severity, "error");
  assert.match(issue?.message ?? "", /只接阻容\/指示灯/);
});

test("需求要单点共地但网表只有整片 GND 铺地时给出阻断项", () => {
  const parts = built([
    part("J1", "Connector_Generic:Conn_01x02", { "1": ["VCC"], "2": ["GND"] }),
    part("U1", "ci03t:CI-03T", { "1": ["VCC"], "2": ["GND"], "20": ["GND"] }),
  ]);
  const issue = analyzeDesignRequirementImplementation(parts, "舵机电源与逻辑电源分开，全板单点共地", null)
    .find((item) => item.code === "GROUND_TOPOLOGY_NOT_SINGLE_POINT");
  assert.equal(issue?.severity, "error");
  assert.equal(analyzeDesignRequirementImplementation({ ...parts, yaml: "" }, "全板单点共地", null)
    .some((item) => item.code === "GROUND_TOPOLOGY_NOT_SINGLE_POINT"), false);
});

test("单点共地已拆成 GND 与后缀命名的功率地并经 0Ω 汇接时不再误报", () => {
  const parts = built([
    part("J1", "Connector_Generic:Conn_01x02", { "1": ["LED_5V"], "2": ["LED_GND"] }),
    part("J2", "Connector_Generic:Conn_01x03", { "1": ["LED_DATA"], "2": ["LED_5V"], "3": ["LED_GND"] }),
    part("U1", "RF_Module:ESP32-S3-WROOM-1", { "1": ["GND"], "2": ["+3V3"], "41": ["GND"] }),
    part("R6", "Device:R", { "1": ["GND"], "2": ["LED_GND"] }, "0R"),
  ]);
  const issues = analyzeDesignRequirementImplementation(
    parts,
    "灯带由外部 5V 电源供电，主控板与该 5V 灯带电源单点共地，灯带电源不得由板载 USB 取电。",
    null,
  );
  assert.equal(
    issues.some((item) => item.code === "GROUND_TOPOLOGY_NOT_SINGLE_POINT"),
    false,
  );
});

test("3.3V→5V 点名 AHCT 时只认实际 AHCT 符号，VHC 错件被拦截", () => {
  const requirement =
    "灯带数据为 3.3V→5V 单线数据，电平转换采用 74AHCT1G125 或 74AHCT125 类，串联 330Ω。";
  const good = built([
    part("U3", "74xGxx:74AHCT1G125", {
      "1": ["LED_GND"], "2": ["LED_DATA_3V3"], "3": ["GND"], "4": ["U3_OUT"], "5": ["LED_5V"],
    }, "74AHCT1G125", "Package_TO_SOT_SMD:SOT-23-5"),
  ]);
  assert.equal(
    analyzeDesignRequirementImplementation(good, requirement, null)
      .some((issue) => issue.code.startsWith("LEVEL_SHIFTER_")),
    false,
  );
  const bad = built([
    part("U3", "huaqiu_74AHCT1G125DBVTG4:NLVVHC1G125DFT2G", {
      "1": ["LED_GND"], "2": ["LED_DATA_3V3"], "3": ["GND"], "4": ["U3_OUT"], "5": ["LED_5V"],
    }, "74AHCT1G125"),
  ]);
  const issue = analyzeDesignRequirementImplementation(bad, requirement, null)
    .find((item) => item.code === "LEVEL_SHIFTER_FAMILY_MISMATCH");
  assert.equal(issue?.target, "U3");
  assert.match(issue?.message ?? "", /NLVVHC1G125DFT2G/);
  assert.match(issue?.message ?? "", /74xGxx:74AHCT1G125/);
  // 没有写 AHCT 字样、但实际用了 VHC 冒充 AHCT 也必须被缺件检查拦下
  const disguised = built([
    part("U3", "huaqiu:SN74LVC1G125", {}, "74LVC1G125"),
  ]);
  assert.ok(analyzeDesignRequirementImplementation(disguised, requirement, null)
    .some((item) => item.code === "LEVEL_SHIFTER_AHCT_MISSING"));
});

test("要求可插拔端子时，螺钉端子/排针被拦截，Phoenix MCV 板端针座放行（USB-C 不误伤）", () => {
  const requirement = "板上提供 2P 可插拔接线端子，全部对外连接采用可插拔端子；USB Type-C 用于烧录。";
  const usb = part("J1", "Connector:USB_C_Receptacle_USB2.0_16P", {
    "A1": ["GND"], "A4": ["+5V"], "A6": ["USB_DP"],
  }, "USB_C_16P", "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12");
  const bad = built([
    usb,
    part("J2", "Connector:Screw_Terminal_01x02", { "1": ["LED_5V"], "2": ["LED_GND"] }, "LED_5V_IN_2P",
      "TerminalBlock_CUI:TerminalBlock_CUI_TB007-508-02_1x02_P5.08mm_Horizontal"),
    part("J3", "Connector_Generic:Conn_01x03", { "1": ["LED_DATA"], "2": ["LED_5V"], "3": ["LED_GND"] }),
  ]);
  const issues = analyzeDesignRequirementImplementation(bad, requirement, null)
    .filter((item) => item.code === "PLUGGABLE_TERMINAL_REQUIRED");
  assert.deepEqual(issues.map((item) => item.target).sort(), ["J2", "J3"]);
  assert.match(issues.find((item) => item.target === "J2")?.message ?? "", /Pluggable_Terminal_01x02/);
  const good = built([
    usb,
    part("J2", "Connector_Pluggable:Pluggable_Terminal_01x02", { "1": ["LED_5V"], "2": ["LED_GND"] }, "MCV 1,5/2-G-3.5",
      "Connector_Phoenix_MC:PhoenixContact_MCV_1,5_2-G-3.5_1x02_P3.50mm_Vertical"),
    part("J3", "Connector_Pluggable:Pluggable_Terminal_01x03", { "1": ["LED_DATA"], "2": ["LED_5V"], "3": ["LED_GND"] }, "MCV 1,5/3-G-3.5",
      "Connector_Phoenix_MC:PhoenixContact_MCV_1,5_3-G-3.5_1x03_P3.50mm_Vertical"),
  ]);
  assert.equal(analyzeDesignRequirementImplementation(good, requirement, null)
    .some((item) => item.code === "PLUGGABLE_TERMINAL_REQUIRED"), false);
});

test("模组供电电压可由明确网名反查，PWM 必须落在已核实引脚上并可确定性迁移", () => {
  assert.equal(inferVoltageFromNetName("+3V3"), 3.3);
  assert.equal(inferVoltageFromNetName("+5V"), 5);
  assert.equal(inferVoltageFromNetName("VCC"), null);
  const module = part("U1", "ci03t:CI-03T", {
    "1": ["+3V3"], "2": ["GND"], "5": ["SERVO_PWM_OUT", "bidirectional", "PA1"],
  });
  module.nc = ["16"];
  const b = built([module]);
  const codes = analyzeDesignRequirementImplementation(b, "", CI).map((issue) => issue.code);
  assert.ok(codes.includes("MODULE_SUPPLY_VOLTAGE"));
  assert.ok(codes.includes("MODULE_PWM_PIN_UNSUPPORTED"));

  const design = { parts: [{ ref: "U1", libId: "ci03t:CI-03T", pins: { "1": "+3V3", "2": "GND", "5": "SERVO_PWM_OUT" }, nc: ["16"] }] };
  const fixed = fixModulePwmAssignments(design, b, CI);
  assert.equal(fixed.changes.length, 1);
  const raw = (fixed.design.parts as Array<{ pins: Record<string, string>; nc: string[] }>)[0];
  assert.equal(raw.pins["16"], "SERVO_PWM_OUT");
  assert.equal(raw.pins["5"], undefined);
  assert.deepEqual(new Set(raw.nc), new Set(["5"]));
});

test("极性电容封装映射和大容量/小封装违例由确定性规则拦下", () => {
  const fakeLibrary = {
    resolveFootprint: (id: string) => id,
    hasFootprint: (id: string) => id === "Capacitor_SMD:CP_Elec_6.3x5.8" || id === "Capacitor_SMD:C_0402_1005Metric",
  } as unknown as KicadLibrary;
  const detail = { libId: "Device:C_Polarized", footprintHint: "", pins: [] } as unknown as KicadSymbolDetail;
  const resolved = resolveFootprint(fakeLibrary, detail);
  assert.equal(resolved.footprint, "Capacitor_SMD:CP_Elec_6.3x5.8");
  assert.equal(resolved.source, "mapped");

  const polar = built([part("C1", "Device:C_Polarized", { "1": ["VCC"], "2": ["GND"] }, "470uF", "Capacitor_SMD:CP_Elec_6.3x5.8")]);
  assert.ok(!lintDesign(polar).some((issue) => issue.code.startsWith("CAP_")));
  polar.parts[0].footprint = "Capacitor_SMD:C_0402_1005Metric";
  assert.ok(lintDesign(polar).some((issue) => issue.code === "CAP_POLARITY_FOOTPRINT"));
  const unpolar = built([part("C1", "Device:C", { "1": ["VCC"], "2": ["GND"] }, "470uF", "Capacitor_SMD:C_0402_1005Metric")]);
  assert.ok(lintDesign(unpolar).some((issue) => issue.code === "CAP_VALUE_FOOTPRINT"));
});

test("官方 74AHCT1G125 / 74AHCT125 符号能解析出可落板的官方封装", () => {
  const fakeLibrary = {
    resolveFootprint: (id: string) => id,
    hasFootprint: (id: string) =>
      id === "Package_TO_SOT_SMD:SOT-23-5" || id === "Package_SO:SOIC-14_3.9x8.7mm_P1.27mm",
  } as unknown as KicadLibrary;
  for (const [libId, expected] of [
    ["74xGxx:74AHCT1G125", "Package_TO_SOT_SMD:SOT-23-5"],
    ["74xx:74AHCT125", "Package_SO:SOIC-14_3.9x8.7mm_P1.27mm"],
  ]) {
    const detail = { libId, footprintHint: "", pins: [] } as unknown as KicadSymbolDetail;
    assert.equal(resolveFootprint(fakeLibrary, detail).footprint, expected);
  }
});

test("BOM 合并同类器件并自然排序，制造包缺少钻孔/坐标即报错", () => {
  const csv = buildBomCsv([
    { ref: "R10", value: "10k", footprint: "R_0402", symbol: "Device:R" },
    { ref: "R2", value: "10k", footprint: "R_0402", symbol: "Device:R" },
    { ref: "C1", value: "470uF", footprint: "CP_Elec_6.3x5.8", symbol: "Device:C_Polarized" },
  ]);
  assert.match(csv, /Designator,Quantity,Value,Footprint,Symbol/);
  assert.match(csv, /R2 R10,2,10k,R_0402,Device:R/);
  assert.match(csv, /C1,1,470uF,CP_Elec_6\.3x5\.8,Device:C_Polarized/);

  const completeLayers = ["board-F_Cu.gtl", "board-B_Cu.gbl", "board-F_Mask.gts", "board-B_Mask.gbs", "board-F_Silkscreen.gto", "board-Edge_Cuts.gm1", "board-PTH.drl"];
  const missing = validateManufacturingPackage({ gerberFiles: completeLayers.filter((name) => !name.endsWith(".drl")), bomCsv: csv, positionsCsv: "Ref,X\nR1,1\n" });
  assert.ok(missing.some((line) => line.includes("钻孔")));
  const emptyPos = validateManufacturingPackage({ gerberFiles: completeLayers, bomCsv: csv, positionsCsv: "Ref,X\n" });
  assert.ok(emptyPos.some((line) => line.includes("贴片坐标")));
  assert.deepEqual(validateManufacturingPackage({ gerberFiles: completeLayers, bomCsv: csv, positionsCsv: "Ref,X\nR1,1\n" }), []);
});
