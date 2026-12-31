import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sourceExcerpts, resolveCitation } from "../src/hardware/requirement/evidence";
import { HARDWARE_SCOPE_NOTE } from "../src/hardware/requirementScope";
import { parsePlan, planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { applyReviewPolicy } from "../src/hardware/requirement/reviewPolicy";
import { decisionPrompt, reviewedRequirement } from "../src/hardware/requirement/ir";
import { allowProduction } from "../src/hardware/kicadPreview";
import { decodeDesign, validateElectrical } from "../src/hardware/designQuality";
import { stringify } from "yaml";

const model = "ESP32-S3-WROOM";
const power = "USB Type-C 插座接 5V 适配器输入，形成 5V 主电源轨，同时供 5V 微型水泵与 5V→3.3V 稳压电路";
const wrong = power.replace("微型水泵", "微型直流水泵");
const source = [
  "主控 ESP32-S3-WROOM 系列。", "UART0 经 3P/2.54 排针引出 TX/RX/GND。",
  "外接电容式土壤湿度探头（模拟电压输出），3.3V 供电，信号接 ESP32-S3 ADC 引脚；",
  "外接 5V 微型直流水泵，MOSFET 作低边开关，栅极由 GPIO 驱动并下拉，泵两端并联续流二极管，水泵接口用 2P/2.54 端子。",
  "4P OLED（VCC/GND/SCL/SDA）。", power + "；", "3.3V 轨输出能力 ≥500mA。",
].join("") + "\n\n" + HARDWARE_SCOPE_NOTE;
const facts = {
  controller:model, board:{}, microphone:null, button:"unspecified", controlOutput:null, programming:null,
  display:{headerPins:4,spi:false,ports:{},supply:"3V3",evidence:"@5"},
  portCounts:[{type:"UART",quantity:1},{type:"ADC",quantity:1}], regulatedVoltages:[3.3],
  power:{inputs:[{source:"usb",voltage:5,evidence:"@6"}], mains:"none",switchesMains:false,evidence:["@6","@7"]},
  speaker2P:false, uart4P:false, conflicts:[],
};
const inventory = {
  kind:"digital",input:"usb",onboardMains:false,switchesMains:false,evidence:"@6",
  controllers:[{model,quantity:1,match:"family",evidence:"@1"}],
  interfaces:facts.portCounts.map((p,i)=>({...p,owner:model,ground:true,independent:true,evidence:"@"+(i+2)})),
  powerDomains:[{role:"input",source:"usb",voltage:5,evidence:"@6"},
    {role:"regulated",voltage:3.3,minCurrentMa:500,evidence:"@7"}],
  peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:true,displayPins:4,button:"unspecified"},
  board:{},unresolved:["土壤湿度探头模拟输出电压范围待核实","水泵与适配器电流待核实"],
};
const draft = (data:unknown) => JSON.stringify({facts:data,blocks:[{query:"PRIVATE_PLAN"}]});
const audit = parseInventory(JSON.stringify(inventory),source);
const policy = applyReviewPolicy(audit,"standard",[],source);
const ir = reviewedRequirement(parsePlan(draft(facts),source).ir,policy.inventory);

test("#81 规划与独立复核仅共享编号原文，近似句不拼接，旧引用错误可按编号重试",async()=>{
  for (const retry of [false,true]) {
    let calls = 0;
    const result = await planFunctionalBlocks({} as never, source, undefined, undefined, undefined, undefined, {
      resolveModel:()=>({modelName:"mock"}),
      invoke:async (_,messages,options)=>{
        const label=options!.modelLabel!;
        const review=label==="kicad_requirement_review";
        const data=JSON.parse(String(messages[1].content));
        assert.deepEqual(data.requirement,sourceExcerpts(source));
        assert.equal(data.requirement["@6"],power+"；");
        assert.doesNotMatch(JSON.stringify(data.requirement),/范围说明/);
        if (review) assert.doesNotMatch(JSON.stringify(messages),/PRIVATE_PLAN/);
        calls++;
        if (retry && calls===2) assert.match(data.formatError,/原文编号/);
        const plan=retry && calls===1 ? {...facts,power:{...facts.power,evidence:[wrong]}} : facts;
        return {model:"mock",content:review?JSON.stringify(inventory):draft(plan),
          usage:{label,model:"mock",inputTokens:1,outputTokens:1,totalTokens:2}};
      },
    });
    assert.equal(calls,retry?3:2);
    assert.equal(result.usage.totalTokens,calls*2);
    assert.equal(result.ir.facts.power.inputs?.[0].evidence,power+"；");
    assert.equal(result.ir.inventory?.powerDomains[0].evidence,power+"；");
    assert.equal(result.ir.facts.display?.evidence,"4P OLED（VCC/GND/SCL/SDA）。");
    assert.equal(result.ir.reviewPolicy?.diagnosticOnly,true);
    assert.equal(allowProduction(true,result.ir.reviewPolicy),false);
    assert.match(decisionPrompt(result.ir),/ADC1_CH3/);
    assert.ok(!decisionPrompt(result.ir).includes(power));
  }
});

test("拒绝虚构编号、拼接句、引用范围说明或不含指定型号的证据，保留真实电气冲突",()=>{
  for (const evidence of ["@0","@99","@6 @7",wrong,"BOM 与制造文件"]) {
    assert.throws(()=>parsePlan(draft({...facts,power:{...facts.power,evidence:[evidence]}}),source),/依据/);
    assert.throws(()=>parseInventory(JSON.stringify({...inventory,evidence}),source),/依据/);
  }
  assert.throws(()=>parseInventory(JSON.stringify({...inventory,
    controllers:[{...inventory.controllers[0],evidence:"@6"}]}),source),/主控型号/);
  assert.throws(()=>parsePlan(draft({...facts,conflicts:["电压冲突"]}),source),/电压冲突/);
  assert.throws(()=>reviewedRequirement(parsePlan(draft(facts),source).ir,
    {...policy.inventory,powerDomains:policy.inventory.powerDomains.map(p=>({...p,voltage:9}))}),/供电输入/);
  const long="a".repeat(499)+"🌱"+" 3.3V "+"b".repeat(503);
  const excerpts=sourceExcerpts(long);
  for (const [key,text] of Object.entries(excerpts)) {
    assert.equal(resolveCitation(long)(key),text);
    assert.ok(text.length<=500 && long.includes(text) && text.isWellFormed());
  }
  assert.equal(Object.values(excerpts).join(""),long);
});

test("缺失外设额定值只能生成诊断预览，严格模式、混合问题和已知超限不能豁免",()=>{
  assert.equal(policy.diagnosticOnly,true);
  assert.equal(policy.notes.length,2);
  assert.deepEqual(policy.inventory.unresolved,[]);
  assert.deepEqual(applyReviewPolicy(audit,"strict",[],source).inventory.unresolved,inventory.unresolved);
  assert.deepEqual(applyReviewPolicy({...audit,onboardMains:true},"standard",[],source).inventory.unresolved,inventory.unresolved);
  const problems=["水泵与适配器电流待核实，额定值已超限","探头输出与 ADC 电压冲突"];
  assert.deepEqual(applyReviewPolicy({...audit,unresolved:[...audit.unresolved,...problems]},"standard",[],source)
    .inventory.unresolved,problems);
  assert.equal(applyReviewPolicy({...audit,unresolved:[]},"standard",[],source).diagnosticOnly,true);
  const partial = source.replace("探头（模拟电压输出）","探头（模拟输出 0~2V）") + "\n水泵额定 200mA。";
  assert.match(applyReviewPolicy({...audit,unresolved:[]},"standard",[],partial).notes.join(""),/堵转/);
});

test("#81 UART0、ADC1、稳压轨和水泵开关按实际封装与接线验收",()=>{
  const yaml=readFileSync("tests/fixtures/esp32s3-watering.yaml","utf8");
  assert.doesNotThrow(()=>validateElectrical(yaml,source,ir));
  type Part = ReturnType<typeof decodeDesign>["parts"][number];
  const edits: [(p:Record<string,Part>)=>void, RegExp][] = [
    [p=>{p.J2.pins[3]="+3V3";}, /UART0 RX/],
    [p=>{p.U1.pins[36]=p.U1.pins[37];}, /UART0 TX/],
    [p=>{p.U1.pins[15]=p.U1.pins[36];delete p.U1.pins[36];}, /IO3 strapping/],
    [p=>{p.U1.pins[31]=p.U1.pins[4];delete p.U1.pins[4];}, /ADC 要求 1 路，核实 0 路/],
    [p=>{p.U2.pins[1]="LOST";}, /TSR 1-2433/],
    [p=>{p.U2.value="TSR 1-2450";}, /TSR 1-2433/],
    [p=>{p.U2.footprint="Package_TO_SOT_SMD:SOT-23";}, /TSR 1-2433/],
    [p=>{p.D1.pins[1]="PUMP_SW";p.D1.pins[2]="+5V";}, /pump\.switch/],
    [p=>{p.R8.pins[2]="+5V";}, /pump\.switch/],
    [p=>{p.J4.pins[2]="GND";}, /pump\.switch/],
    [p=>{p.R7.pins[1]="+3V3";}, /pump\.switch/],
  ];
  for (const [change,expected] of edits) {
    const b=decodeDesign(yaml);
    change(Object.fromEntries(b.parts.map(p=>[p.ref,p])));
    assert.throws(()=>validateElectrical(stringify(b),source,ir),expected);
  }
  const excessive=structuredClone(ir);
  excessive.inventory!.powerDomains[1].minCurrentMa=1001;
  assert.throws(()=>validateElectrical(yaml,source,excessive),/1001mA/);
  const peak=structuredClone(ir);
  peak.inventory!.powerDomains[1].peakCurrentMa=1200;
  assert.throws(()=>validateElectrical(yaml,source,peak),/连续 500mA、峰值 1200mA/);
});
