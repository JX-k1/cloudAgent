import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { nextRouteStrategy } from "../src/hardware/routeRepair";
import { decodeDesign } from "../src/hardware/designQuality";
import { buildDesignYaml } from "../src/hardware/kicadDesignBuild";
import { inferVoltageFromNetName } from "../src/hardware/hardwareDesignRules";
import { resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { evaluateAcceptance, blockers } from "../src/hardware/requirement/acceptance";
import { protectedCell } from "../src/hardware/requirement/protectedCell";
import { repairGeneratedDesign } from "../src/hardware/requirement/repair";
import { powerDevice } from "../src/hardware/requirement/capabilities";

const {prompt,facts,inventory}=JSON.parse(readFileSync("tests/fixtures/jl17t-protected.json","utf8"));
const ir=reviewedRequirement(resolveRequirement(facts,prompt),inventory);
const draft=decodeDesign(readFileSync("tests/fixtures/jl17t-protected.yaml","utf8"));
const built=buildDesignYaml(draft);

test("#73 电池端子标称电压与文字边界",()=>{
  for(const value of ["3.7V Li-ion Battery","Li-ion 3.7V 1000mAh","电池 3.7 V 锂电"]) assert.equal(inferVoltageFromNetName(value),3.7);
  assert.equal(inferVoltageFromNetName("3.7V5"),null);
  assert.equal(inferVoltageFromNetName("1000mAh"),null);
});

test("#73 验证低侧保护和充电，禁止指示灯时只去掉独占支路",()=>{
  assert.ok(ir.batteryProtection && ir.noIndicators);
  assert.deepEqual(built.parts.find(p=>p.ref==="Q1")?.pins.map(p=>p.name),["S1","D1/D2","S2","G2","D1/D2","G1"]);
  const problems=blockers(evaluateAcceptance(ir,built));
  assert.equal(problems.length,1);
  assert.match(problems[0],/indicators/);
  const fixed=repairGeneratedDesign(ir,draft,()=>{});
  assert.doesNotMatch(JSON.stringify(fixed),/CHG_STAT|LED_Charge|CHG_LED_A/);
  const after=buildDesignYaml(fixed);
  assert.deepEqual(blockers(evaluateAcceptance(ir,after)),[]);
  assert.deepEqual(after.parts.find(p=>p.ref==="U2")?.nc,["1"]);
  assert.match(JSON.stringify(repairGeneratedDesign({...ir,noIndicators:false},draft,()=>{})),/LED_Charge/);
  assert.doesNotMatch(JSON.stringify(fixed),/PH2\.0-2P_/);
  const shared=structuredClone(draft);
  shared.parts.push({...shared.parts.find(p=>p.ref==="R4")!,ref:"R20"});
  assert.match(JSON.stringify(repairGeneratedDesign(ir,shared,()=>{})),/LED_Charge/);
});

test("#73 错接、绕过保护、假地和缺失器件均不放行",()=>{
  for(const [ref,num,net] of [["U3","6","GND"],["Q1","4","DW_OC"],["Q1","2","BAT_NEG"],["Q1","3","GND"],
      ["J5","2","GND"],["R6","2","BAT_NEG"],["J5","1","VBAT"],["U2","2","BAT_NEG"]]){
    const b=structuredClone(built);
    b.parts.find(p=>p.ref===ref)!.pins.find(x=>x.number===num)!.net=net;
    assert.equal(protectedCell(b),undefined,ref);
    assert.ok(blockers(evaluateAcceptance(ir,b)).some(s=>s.includes("battery.protection")));
  }
  for(const ref of ["Q1","U3","R5","C6"]){
    const b={...built,parts:built.parts.filter(p=>p.ref!==ref)};
    assert.equal(protectedCell(b),undefined);
  }
  const wrong=structuredClone(built);
  wrong.parts.find(p=>p.ref==="J5")!.value="4.2V Li-ion Battery";
  assert.ok(blockers(evaluateAcceptance(ir,wrong)).some(s=>s.includes("power.1")));
});

test("#73 同一 USB 电源网多处断开时先拉开布局，单点仍走局部补线",()=>{
  assert.equal(nextRouteStrategy(Array(4).fill("unconnected_items"),new Set(),["+5V"]),"space");
  assert.equal(nextRouteStrategy(["unconnected_items"],new Set(),["+5V"]),"patch");
  assert.equal(nextRouteStrategy(Array(4).fill("unconnected_items"),new Set(["space"]),["+5V"]),"patch");
});

test("#89 保护脚直连且缺采样电阻时按标准低侧拓扑自动修复",()=>{
  const broken=structuredClone(draft);
  broken.parts=broken.parts.filter(p=>p.ref!=="R5"&&p.ref!=="R6");
  const dw=broken.parts.find(p=>p.ref==="U3")!;
  dw.pins={...dw.pins!,"2":"GND","5":"BAT+"};
  const cap=broken.parts.find(p=>p.ref==="C6")!;
  cap.pins={"1":"BAT+","2":"BAT_NEG"};
  const fixed=repairGeneratedDesign(ir,broken,()=>{});
  const rebuilt=buildDesignYaml(fixed);
  assert.ok(protectedCell(rebuilt));
  assert.deepEqual(blockers(evaluateAcceptance(ir,rebuilt)),[]);
  assert.match(JSON.stringify(fixed),/100R/);
  assert.match(JSON.stringify(fixed),/"1k"/);
});

test("#90 保护电路选用非标双 MOSFET 时统一为 DMG9926UDM 并重接",()=>{
  const alt=structuredClone(draft);
  const fet=alt.parts.find(p=>p.ref==="Q1")!;
  delete fet.symbol;
  fet.libId="Transistor_FET:FDG1024NZ";
  fet.value="FDG1024NZ";
  fet.footprint="Package_TO_SOT_SMD:SOT-363_SC-70-6";
  fet.pins={"1":"BAT_NEG","2":"DW_OD","6":"FET_COM","3":"FET_COM","4":"GND","5":"DW_OC"};
  const fixed=repairGeneratedDesign(ir,alt,()=>{});
  const rebuilt=buildDesignYaml(fixed);
  assert.ok(protectedCell(rebuilt));
  const q1=rebuilt.parts.find(p=>p.ref==="Q1")!;
  assert.equal(q1.libId,"Transistor_FET:DMG9926UDM");
  assert.equal(q1.value,"DMG9926UDM");
  assert.deepEqual(blockers(evaluateAcceptance(ir,rebuilt)),[]);
});

test("#89 稳压器下标写法 V_{IN}/V_{OUT} 也能进入功率图",()=>{
  const device=powerDevice({ref:"U5",libId:"Regulator_Switching:MCP1640Bx-xCHY",value:"MCP1640B",nc:[],pins:[
    {number:"1",name:"SW",net:"SW",type:"input"},{number:"2",name:"GND",net:"GND",type:"power_in"},
    {number:"3",name:"EN",net:"BAT",type:"input"},{number:"4",name:"V_{FB}",net:"FB",type:"input"},
    {number:"5",name:"V_{OUT}",net:"SERVO_5V",type:"power_out"},{number:"6",name:"V_{IN}",net:"BAT",type:"power_in"},
  ]});
  assert.deepEqual(device&&{input:device.input,output:device.output,ground:device.ground,kind:device.kind},
    {input:"6",output:"5",ground:"2",kind:"regulator"});
});
