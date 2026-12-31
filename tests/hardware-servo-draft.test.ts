import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeDesign, passesChecks, validateElectrical, type Quality } from "../src/hardware/designQuality";
import { selectedParts } from "../src/hardware/designStages";
import { buildDesignYaml, type DesignPartJson } from "../src/hardware/kicadDesignBuild";
import { lintDesign } from "../src/hardware/kicadElecLint";
import { allowProduction } from "../src/hardware/kicadPreview";
import { accepted, blockers, evaluateAcceptance } from "../src/hardware/requirement/acceptance";
import { decisionPrompt, resolveRequirement, reviewedRequirement, type RequirementIR } from "../src/hardware/requirement/ir";
import { protectedCell } from "../src/hardware/requirement/protectedCell";
import { repairGeneratedDesign } from "../src/hardware/requirement/repair";

// Reproduce #105 with the repository's JL module and stock dual FET. The
// vendor-imported FS8205 is checked separately without a network dependency.
const {prompt,facts,inventory} = JSON.parse(readFileSync("tests/fixtures/jl17t-protected.json","utf8"));
facts.portCounts = [{type:"PWM",quantity:5}];
facts.controlOutput = {allowed:["PWM"],ground:true,evidence:"5 路舵机"};
facts.regulatedVoltages = [5];
inventory.interfaces = [{type:"PWM",quantity:5,ground:true,independent:true,direction:"out",evidence:"5 路舵机"}];
inventory.powerDomains.push({role:"regulated",voltage:5,minCurrentMa:2000,peakCurrentMa:4500,evidence:"5V 升压轨"});
const ir: RequirementIR = {
  ...reviewedRequirement(resolveRequirement(facts,prompt+"。5 路舵机由 5V 升压轨供电。"),inventory),
  reviewPolicy:{mode:"standard",diagnosticOnly:true,notes:["待确认电池规格"]},
};

function makeDesign() {
  const base = decodeDesign(readFileSync("tests/fixtures/jl17t-protected.yaml","utf8"));
  const parts: DesignPartJson[] = base.parts.filter(p=>!["D1","R4","R5","U2"].includes(p.ref));
  const setPins = (ref:string,pins:Record<string,string>) => {
    const part = parts.find(p=>p.ref===ref)!;
    part.pins = {...part.pins as Record<string,string>, ...pins};
    part.nc = [];
  };
  setPins("J5",{1:"BAT_NEG",2:"BAT+"});
  setPins("U3",{5:"BAT+"});
  setPins("C6",{1:"BAT+"});
  setPins("U1",{2:"+5V_SYS"});
  let n=0;
  const add = (ref:string,libId:string,value:string,pins:Record<string,string>) =>
    parts.push({ref,libId,value,pins});
  add("U2","Battery_Management:TP4056-42-ESOP8","TP4056-42-ESOP8",
    {1:"GND",2:"CHG_PROG",3:"GND",4:"+5V",5:"BAT+",8:"+5V",9:"GND"});
  add("U4","Converter_DCDC:TPS61022","TPS61022",
    {1:"GND",2:"BOOST_SW",3:"+5V_SYS",4:"BOOST_FB",5:"BAT+",6:"GND",7:"BAT+"});
  add("L1","Device:L","1uH",{1:"BAT+",2:"BOOST_SW"});
  add("R7","Device:R","732k",{1:"+5V_SYS",2:"BOOST_FB"});
  add("R8","Device:R","100k",{1:"BOOST_FB",2:"GND"});
  for (const pad of [6,7,8,9,10]) {
    setPins("U1",{[pad]:"PWM_"+pad});
    add("R"+(10+n),"Device:R","220R",{1:"PWM_"+pad,2:"OUT_"+pad});
    add("J"+(6+n++),"Motor:Motor_Servo","SG90",{1:"OUT_"+pad,2:"+5V_SYS",3:"GND"});
  }
  while (parts.length<48) add("C"+parts.length,"Device:C","100nF",{1:"+5V_SYS",2:"GND"});
  return {...base,net_classes:{},power_nets:["+5V","GND","BAT_NEG"],parts};
}

const original = makeDesign();
const fixed = repairGeneratedDesign(ir,original,()=>{});
const built = buildDesignYaml(fixed);
const report = evaluateAcceptance(ir,built);

test("#105 充电与保护的组合表达进入板级约束，保留实选充电芯片和锁定的舵机脚",()=>{
  const inputs=structuredClone(facts);
  inputs.power.inputs[1].evidence=inputs.powerPaths[1].evidence="电池给模组供电";
  inputs.power.evidence=inputs.power.inputs.map((p:{evidence:string})=>p.evidence);
  const base=["JL-17T1",...inputs.power.evidence,inputs.microphone.evidence,"5 路舵机",""].join("。");
  for (const phrase of ["经充电管理电路（TP4056 类）与电池保护电路（DW01 类）充电","配充电管理与电池保护电路"]) {
    assert.equal(resolveRequirement(inputs,base+phrase).batteryProtection,true);
  }
  for (const phrase of ["不配充电管理与电池保护电路","电池自带保护板，无需板载电池保护电路"]) {
    assert.ok(!resolveRequirement(inputs,base+phrase).batteryProtection);
  }
  assert.match(decisionPrompt(ir),/TP4056-42-ESOP8 脚5/);
  assert.match(decisionPrompt(ir),/PWM2L、PWM2H/);
});

test("#105 选型上限内的电池板可补保护阻容并保留电池座极性",()=>{
  assert.equal(selectedParts(original).length,48);
  assert.equal(built.parts.length,49);
  assert.throws(()=>selectedParts(fixed),/48/);
  assert.ok(protectedCell(built));
  assert.equal(protectedCell(built)?.port.pins.find(p=>p.number==="1")?.net,"BAT_NEG");
  assert.deepEqual(blockers(report,ir),[]);
  assert.deepEqual(report.checks.filter(c=>c.status==="UNKNOWN").map(c=>c.id),
    ["interface.0","power.2","topology.charge.0"]);
  assert.equal(accepted(report),false);
  assert.equal(blockers(report).length,3);
  assert.ok(!validateElectrical(built.yaml,"",ir).some(i=>i.code==="SERVO_POWER_NET"));
});

test("#105 仅匹配原需求且工程检查通过的草稿可待复核，不能制造",()=>{
  const q = {acceptance:report,status:"review",issues:[],conflictPads:[],drcTypes:[],
    checks:{erc_errors:0,drc_errors:0,unconnected_pads:0}} as unknown as Quality;
  assert.equal(passesChecks(q,ir),true);
  assert.equal(passesChecks(q),false);
  assert.equal(allowProduction(passesChecks(q,ir),ir.reviewPolicy),false);
  assert.equal(passesChecks({...q,acceptance:undefined},ir),false);
  assert.equal(passesChecks({...q,checks:{...q.checks,unconnected_pads:1}},ir),false);
  assert.equal(passesChecks({...q,acceptance:{...report,snapshot:"old"}},ir),false);
  const strict: RequirementIR = {...ir,reviewPolicy:{mode:"strict",diagnosticOnly:true,notes:[]}};
  assert.equal(blockers(evaluateAcceptance(strict,built),strict).length,3);
});

test("#105 缺少真实信号、升压反馈、电感、充电设定或保护回路仍阻断",()=>{
  for (const [ref,id] of [["R11","interface.0"],["R7","topology.rail"],["L1","topology.rail"],
    ["R3","topology.charge"],["Q1","battery.protection"]]) {
    const bad = {...built,parts:built.parts.filter(p=>p.ref!==ref)};
    assert.ok(blockers(evaluateAcceptance(ir,bad),ir).some(m=>m.includes(id)),ref);
  }
  const disconnected = {...built,parts:built.parts.filter(p=>p.ref!=="U4")};
  assert.ok(lintDesign(disconnected).some(i=>i.code==="SERVO_POWER_NET"));
});

test("#105 FS8205 需要正确的共漏极引脚表和封装证据",()=>{
  const board=structuredClone(built);
  const fet=board.parts.find(p=>p.ref==="Q1")!;
  Object.assign(fet,{libId:"huaqiu_FS8205:FS8205",value:"FS8205",footprint:"huaqiu_FS8205:fixture"});
  for (const p of fet.pins) p.name=["S1","D12","S2","G2","D12","G1"][Number(p.number)-1];
  assert.ok(protectedCell(board));
  fet.footprint=undefined;
  assert.equal(protectedCell(board),undefined);
  fet.footprint="huaqiu_FS8205:fixture";
  fet.pins[1].name="G2";
  assert.equal(protectedCell(board),undefined);
});
