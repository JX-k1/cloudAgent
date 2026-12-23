import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isBoardConnector } from "../src/hardware/connectors";
import { resolveRequirement, decisionPrompt, type HardwareFacts } from "../src/hardware/requirement/ir";
import { inspectRequirement, restoreMicConnector } from "../src/hardware/requirement/verify";
import { augmentBlocks, checkDesignCoverage, parsePlan, planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { resolveModuleProfile } from "../src/hardware/moduleProfiles";
import { decodeDesign, validateElectrical } from "../src/hardware/designQuality";
import { checkInterfaceRequirements } from "../src/hardware/interfaceRequirements";
import { buildDesignYaml } from "../src/hardware/kicadDesignBuild";
import { assembleDesignContext } from "../src/hardware/designMemory";

const { task60and62, task63 } = JSON.parse(readFileSync("tests/fixtures/ci03t-heater-requirements.json", "utf8"));
const profile = resolveModuleProfile("CI-03T");
const facts: HardwareFacts = {
  power: { input: "dc", voltage: 5, mains: "external", switchesMains: false,
    evidence: ["载板 5V 输入端子", "载板本身不承载市电强电加热回路"] },
  portCounts: [{type:"PWM_OR_GPIO",quantity:1}],
  controller: "CI-03T", board: { maxWidthMm: 100, maxHeightMm: 100, layers: 2 },
  microphone: { allowed: ["onboardECM", "external2P"], channel: "M1", biasOhm: 2200,
    evidence: "麦克风用 2 脚驻极体 ECM 或 2P 咪头座" },
  programming: { tx: "18", rx: "19", evidence: "UART0（TX=脚 18、RX=脚 19）" },
  controlOutput: { allowed: ["PWM","GPIO"], ground: true, evidence: "由模组硬件 PWM/GPIO 引出" },
  button: "unspecified", speaker2P: true, uart4P: false, display: null, conflicts: [],
};
const earlier: HardwareFacts = { ...facts,
  power: { ...facts.power, evidence: ["5V 直流输入", "不设计市电高压回路", "安规在整机功率板侧处理"] },
  microphone: { ...facts.microphone!, allowed: ["external2P"], evidence: "预留 2P 咪头座接模组 M1±" },
  programming: { ...facts.programming!, evidence: "UART0（脚 18 TX、脚 19 RX）" },
  controlOutput: { allowed: ["PWM"], ground: false, evidence: "PWM 控制信号排针" },
};
const blocks = [{ block: "main", need: "模组", query: "CI-03T", minPins: 22 },
  { block: "microphone", need: "ECM", query: "electret microphone", minPins: 2 }];
const ir = resolveRequirement(facts, task63, profile);

test("真实需求 #60/#62 和 #63 配合模拟规划输出，得到相同板级决策和接口", () => {
  for (const [text, input] of [[task60and62, earlier], [task63, facts]]) {
    const plan = parsePlan(JSON.stringify({ facts: input, blocks }), text, profile);
    assert.equal(plan.ir.domain, "low-voltage");
    assert.deepEqual(plan.ir.interfaces, ir.interfaces);
    assert.equal(plan.ir.interfaces.microphone, "external2P");
    const result = augmentBlocks(plan.blocks, text, profile, undefined, plan.ir.interfaces, plan.ir);
    assert.deepEqual(result.map(b => b.query), ["CI-03T", "Conn_01x02"]);
    assert.ok(!decisionPrompt(plan.ir).includes(input.power.evidence[0]));
  }
  assert.ok(Object.isFrozen(ir.facts.microphone?.allowed));
  const recovered = augmentBlocks([], task63, profile, undefined, ir.interfaces, ir);
  assert.deepEqual(recovered.map(b => b.query), ["CI-03T", "Conn_01x02"]);
  assert.deepEqual(ir.facts.microphone?.allowed, ["onboardECM","external2P"]);
});

test("低压供电并开断市电、交流输入、归属冲突、信息不明", () => {
  const domain = (power: Partial<HardwareFacts["power"]>, source: string) =>
    resolveRequirement({ ...facts, power: { ...facts.power, evidence: [source], ...power } }, task63 + source).domain;
  assert.equal(domain({ mains:"on_board", switchesMains:true }, "板载触点开断 220V"), "mains");
  assert.equal(domain({ mains:"on_board", input:"ac_mains", voltage:220 }, "本板从交流电网取电"), "mains");
  assert.throws(() => domain({ switchesMains:true }, "控制板直接开断市电"), /冲突/);
  assert.throws(() => domain({ mains:"unknown" }, "控制市电加热器"), /请明确/);
  assert.throws(() => domain({ input:"unknown" }, "输入待定"), /请明确/);
  assert.throws(() => domain({ voltage:310 }, "直流310V"), /超出/);
  assert.ok(checkDesignCoverage([], "", [], "mains").some(e => e.includes("保险丝")));
});

test("缺字段、原文依据伪造、模组能力冲突不会回落为默认值", () => {
  assert.throws(() => parsePlan(JSON.stringify({ blocks }), task63), /字段无效/);
  assert.throws(() => resolveRequirement(facts, task60and62), /逐字/);
  assert.throws(() => resolveRequirement({ ...facts, domain:"low-voltage" }, task63), /字段无效/);
  assert.throws(() => resolveRequirement({ ...facts, conflicts:["电源要求不一致"] }, task63), /冲突/);
  assert.throws(() => resolveRequirement({ ...facts, microphone:{ ...facts.microphone, allowed:["digital"] } }, task63, profile), /冲突/);
  assert.equal(resolveRequirement({ ...facts, microphone:{ ...facts.microphone, allowed:["onboardECM"] } }, task63, profile)
    .interfaces.microphone, "onboardECM");
});

test("首次响应不完整只补试一次并合并用量，语义冲突不自动改写", async () => {
  let calls = 0;
  const audit = {
    kind:"digital", input:"dc", onboardMains:false, switchesMains:false, evidence:facts.power.evidence[0],
    controllers:[{model:"CI-03T",quantity:1,match:"exact",evidence:"CI-03T"}],
    interfaces:[{type:"PWM_OR_GPIO",quantity:1,independent:true,ground:true,evidence:facts.controlOutput!.evidence}],
    powerDomains:[{role:"input",voltage:5,evidence:"载板 5V 输入端子"}],
    peripherals:{microphone:"either",speaker2P:true,programming:true,displayHeader:false,button:"unspecified"},
    board:facts.board,unresolved:[],
  };
  const run = (first: string) => planFunctionalBlocks({} as never, task63, undefined, undefined, profile, undefined, {
    resolveModel: () => ({modelName:"mock"}),
    invoke: async (_, messages, options) => {
      const label = options!.modelLabel!;
      const review = label === "kicad_requirement_review";
      if (review) assert.doesNotMatch(JSON.stringify(messages), /DO_NOT_LEAK/);
      return {model:"mock", content: ++calls === 1 ? first : JSON.stringify(review ? audit :
        {blocks:[...blocks,{block:"DO_NOT_LEAK",query:"test"}],facts}),
        usage:{label,model:"mock",inputTokens:10,outputTokens:20,totalTokens:30}};
    },
  });
  const plan = await run("{}");
  assert.equal(plan.ir.version, 2);
  assert.equal(plan.usage.totalTokens, 90);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(run(JSON.stringify({blocks, facts:{...facts, conflicts:["不明确"]}})), /冲突/);
  assert.equal(calls, 1);
});

test("#63 实际草稿识别 UART 串联电阻，补齐咪头后拦截断线、偏置错误与市电端子", () => {
  const draft = decodeDesign(readFileSync("tests/fixtures/ci03t-heater-missing-mic.yaml", "utf8"));
  const before = buildDesignYaml(draft);
  assert.deepEqual(before.errors, []);
  assert.match(checkInterfaceRequirements(ir.interfaces, before.parts).join(), /咪头座/);
  const restored = restoreMicConnector(ir, before, draft);
  assert.notEqual(restored, draft);
  const after = buildDesignYaml(restored);
  assert.deepEqual(after.errors, []);
  assert.deepEqual(checkInterfaceRequirements(ir.interfaces, after.parts), []);
  assert.equal(restoreMicConnector(ir, after, restored), restored);
  assert.deepEqual(inspectRequirement(ir, after), []);
  assert.doesNotThrow(() => validateElectrical(after.yaml, task63, ir));
  const broken = { ...after, parts: after.parts.filter(p => p.ref !== "R4") };
  assert.match(inspectRequirement(ir, broken).join(), /烧录/);
  assert.throws(() => validateElectrical(after.yaml.replaceAll("U0_TX_MOD", "GND"), task63, ir), /烧录/);
  const header = after.parts.find(p => p.ref === "J4")!;
  after.parts.find(p => p.ref === "R1")!.value = "10k";
  assert.match(inspectRequirement(ir, after).join(), /偏置/);
  header.pins[1].net = "AC_L";
  assert.match(inspectRequirement(ir, after).join(), /市电/);
});

test("#64 可插拔控制端子与烧录测试点能同时通过，信号断开或参考地悬空仍必须失败", () => {
  const yaml = readFileSync("tests/fixtures/ci03t-heater-pluggable.yaml", "utf8");
  const built = buildDesignYaml(decodeDesign(yaml));
  assert.deepEqual(built.errors, []);
  assert.deepEqual(built.substitutions, []);
  assert.deepEqual(inspectRequirement(ir, built), []);
  assert.doesNotThrow(() => validateElectrical(yaml, task63, ir));
  const j4 = built.parts.find(p => p.ref === "J4")!;
  assert.equal(j4.libId, "Connector_Pluggable:Pluggable_Terminal_01x03");
  assert.deepEqual(j4.pins.map(p => p.net), ["CTRL_PWM", "CTRL_GPIO", "GND"]);
  j4.pins[2].net = "OTHER_GND";
  assert.match(inspectRequirement(ir, built).join(), /J4.*参考地/);
  j4.pins[2].net = "GND";
  j4.pins[0].net = "DISCONNECTED";
  assert.deepEqual(inspectRequirement(ir, built), []); // 仍有允许的 GPIO
  j4.pins[1].net = "DISCONNECTED_2";
  assert.match(inspectRequirement(ir, built).join(), /控制端子引出/);
});

test("连接器族统一用于音频和电源覆盖，不能用测试点冒充端子", () => {
  const plug = {ref:"J1", libId:"Connector_Pluggable:Pluggable_Terminal_01x02"};
  const tp = {ref:"TP1", libId:"Connector:TestPoint"};
  assert.equal(isBoardConnector(tp), false);
  assert.equal(isBoardConnector({libId:"custom:socket",footprint:"Connector_Phoenix_MC:MCV"}), true);
  assert.equal(isBoardConnector({libId:"Device:R",footprint:"Resistor_SMD:R_0402"}), false);
  assert.deepEqual(checkDesignCoverage([plug], "", []), []);
  assert.match(checkDesignCoverage([tp], "", []).join(), /电源输入/);
  const yaml = readFileSync("tests/fixtures/ci03t-heater-pluggable.yaml", "utf8");
  const built = buildDesignYaml(decodeDesign(yaml));
  for (const p of built.parts.filter(p => p.ref === "J1" || p.ref === "J2")) {
    p.libId = plug.libId;
    p.footprint = undefined;
  }
  assert.deepEqual(checkInterfaceRequirements(ir.interfaces, built.parts), []);
});

test("已保存版本的语义快照随修改上下文传递", () => {
  const ctx = assembleDesignContext({name:"test"} as never,
    {spec_json:JSON.stringify({requirementIR:ir,requirement:task63}),revision:1,kicad_yaml:"board"} as never, undefined, []);
  assert.equal(ctx.requirement, task63);
  assert.deepEqual(ctx.requirementIR, JSON.parse(JSON.stringify(ir)));
});
