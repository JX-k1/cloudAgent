import assert from "node:assert/strict";
import test from "node:test";
import { resolveRequirement, reviewedRequirement, RequirementConflict } from "../src/hardware/requirement/ir";
import { parseInventory, type Inventory } from "../src/hardware/requirement/inventory";
import { inspectRequirement } from "../src/hardware/requirement/verify";
import { augmentBlocks, planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { parseInterfaceRequirements } from "../src/hardware/interfaceRequirements";
import type { BuiltDesign } from "../src/hardware/kicadDesignBuild";

const source = "STM32F103C8T6，USB 5V 供电，4P SWD，SPI 屏幕，继电器 COM/NO。";
const dedicated = { swd4P:true, spiDisplay:true, relayComNo:true };
const facts = {
  power:{input:"usb", voltage:5, mains:"none", switchesMains:false, evidence:["USB 5V"]},
  board:{}, controller:"STM32F103C8T6", microphone:null, button:"unspecified", dedicated,
  controlOutput:null, portCounts:[], speaker2P:false, uart4P:false, programming:null, display:null, conflicts:[],
};
const inventory: Inventory = {
  kind:"digital", input:"usb", onboardMains:false, switchesMains:false, evidence:"USB 5V",
  controllers:[{model:"STM32F103C8T6",quantity:1,match:"exact",evidence:"STM32F103C8T6"}],
  interfaces:[], dedicated, powerDomains:[{role:"input",source:"usb",voltage:5,evidence:"USB 5V"}],
  peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
  board:{}, unresolved:[],
};
const plan = resolveRequirement(facts,source);
const ir = reviewedRequirement(plan,inventory);

test("#75 专用接口逐项核对，不能以普通端子或不连通的信号替代", () => {
  const block = (ref:string,libId:string,pairs:string[][],value="") => ({ref,libId,value,nc:[],
    pins:pairs.map(([name,net],i)=>({name,net,number:String(i+1)}))});
  const header = (ref:string,...nets:string[]) => block(ref,"Connector_Generic:Conn_01x0"+nets.length,
    nets.map((net,i)=>[String(i+1),net]));
  const built = {board:{layers:2,width:80,height:50},powerNets:["GND","3V3"],parts:[
    block("U1","MCU_ST_STM32F1:STM32F103C8Tx",[["VSS","GND"],["VDD","3V3"],["PA13","D"],
      ["PA14","C"],["PA5","SPI_SCK"],["PA7","SPI_MOSI"]],"STM32F103C8T6"),
    block("K1","Relay:Relay_SPDT",[["COM","COM1"],["NO","NO1"],["NC","NC1"]]),
    header("J1","3V3","D","C","GND"), header("J2","COM1","NO1"),
    header("J3","GND","SPI_SCK","SPI_MOSI","3V3"),
  ]} as BuiltDesign;
  assert.deepEqual(inspectRequirement(ir,built),[]);
  built.parts[2].pins[1].net = "BROKEN";
  built.parts[3].pins[1].net = "NC1";
  built.parts[4].pins[2].net = "LCD_MOSI";
  assert.equal(inspectRequirement(ir,built).length,3);
  assert.throws(()=>reviewedRequirement(plan,{...inventory,dedicated:{}}),/专用接口/);
});

test("#76 仅允许等价的单路主控供电，错误来源和充电路径仍阻断", () => {
  const path = {source:"usb",to:"controller",evidence:"USB 5V"} as const;
  assert.doesNotThrow(()=>reviewedRequirement(resolveRequirement({...facts,powerPaths:[path]},source), inventory));
  assert.doesNotThrow(()=>reviewedRequirement(plan,{...inventory,powerPaths:[path]}));
  for (const bad of [{...path,source:"dc"},{...path,to:"battery"}])
    assert.throws(()=>reviewedRequirement(resolveRequirement({...facts,powerPaths:[bad]},source),inventory),/供电或充电/);
});

test("#77、#78 缺参保留问题与复核快照，不猜屏幕针序或开发板电源", () => {
  const unresolved = ["8P 屏幕针序待确认","开发板排针及取电轨未指定"];
  assert.throws(()=>reviewedRequirement(plan,{...inventory,unresolved}),e =>
    e instanceof RequirementConflict && e.review?.code === "MISSING_PARAMETER" &&
    e.review.inventory.unresolved.length === 2 && e.review.facts === plan.facts);
});

test("屏幕专用信号计数分歧只允许复核一次，不暴露候选方案", async () => {
  let calls = 0;
  const run = (correct:boolean, independent=false) => planFunctionalBlocks({} as never,source+(independent?"另行引出 SPI。":""),undefined,undefined,undefined,undefined,{
    resolveModel:()=>({modelName:"mock"}),
    invoke:async (_,messages,opts)=>{
      const label = opts!.modelLabel!;
      const review = label === "kicad_requirement_review";
      if (review) assert.doesNotMatch(JSON.stringify(messages),/PRIVATE_PLAN/);
      calls++;
      const wrong = {...inventory,interfaces:[{type:"SPI",quantity:1,ground:true,independent:true,evidence:independent?"另行引出 SPI":"SPI 屏幕"}]};
      const data = review ? (correct && calls===3 ? inventory : wrong) : {facts,blocks:[{query:"PRIVATE_PLAN"}]};
      return {model:"mock",content:JSON.stringify(data),usage:{label,model:"mock",inputTokens:2,outputTokens:2,totalTokens:4}};
    }
  });
  assert.equal((await run(true)).usage.totalTokens,12);
  calls = 0;
  await assert.rejects(run(false),/接口类型或数量/);
  assert.equal(calls,3);
  calls = 0;
  await assert.rejects(run(true,true),/接口类型或数量/);
  assert.equal(calls,3);
});

test("普通咪头拆为外接咪头和唯一 2P 座，保留明确指定或无需咪头的情况",()=>{
  const text = source+"需要咪头。";
  const parsed = resolveRequirement({...facts,microphone:{allowed:["onboardECM"],evidence:"需要咪头"}},text);
  const audit = parseInventory(JSON.stringify({...inventory,peripherals:{...inventory.peripherals,microphone:"onboardECM"}}),text);
  const reviewed = reviewedRequirement(parsed,audit);
  assert.equal(reviewed.interfaces.microphone,"external2P");
  const blocks = augmentBlocks([],text,null,undefined,reviewed.interfaces,reviewed);
  assert.equal(blocks.filter(b=>b.query==="Conn_01x02").length,1);
  assert.ok(!blocks.some(b=>/electret/i.test(b.query)));
  assert.equal(parseInterfaceRequirements("需要咪头").microphone,"external2P");
  assert.equal(parseInterfaceRequirements("板载驻极体咪头").microphone,"onboardECM");
  assert.equal(parseInterfaceRequirements("I2S 数字麦克风").microphone,"digital");
  for (const s of ["不要麦克风","模组已集成咪头","麦克风避让区","只接喇叭"])
    assert.equal(parseInterfaceRequirements(s).microphone,"unspecified");
});

test("#67 只补回原文明确的电池直供路径，保留充电要求与独立复核", async () => {
  const sentence = "电池正极直连模组 VCC";
  const text = source + "USB 5V 给 3.7V 电池充电，" + sentence + "，喇叭（或 2P 喇叭插座）。";
  const charge = {source:"usb",to:"battery",evidence:"USB 5V 给 3.7V 电池充电"};
  const battery = {source:"battery",voltage:3.7,evidence:"3.7V 电池"};
  const direct = {source:"battery",to:"controller",evidence:sentence};
  const draft = {...facts,powerPaths:[charge,direct],power:{...facts.power,inputs:[
    {source:"usb",voltage:5,evidence:"USB 5V"},battery]}};
  let calls = 0;
  const run = (correct:boolean,unresolved:string[]=[],wrong=false) => {
    calls = 0;
    return planFunctionalBlocks({} as never,text,undefined,undefined,undefined,undefined,{
      resolveModel:()=>({modelName:"mock"}),
      invoke:async (_,messages,opts)=>{
        const label = opts!.modelLabel!;
        const review = label === "kicad_requirement_review";
        if (review) assert.doesNotMatch(JSON.stringify(messages),/PRIVATE_PLAN/);
        calls++;
        const fixed = calls === 3 && correct;
        const data = review ? {...inventory,unresolved,
          powerDomains:[...inventory.powerDomains,{role:"battery",...battery}],
          powerPaths:wrong ? [charge,{source:"usb",to:"controller",evidence:"USB 5V"}] : fixed ? [charge,direct] : [charge],
          peripherals:{...inventory.peripherals,speaker2P:!fixed}}
          : {facts:draft,blocks:[{query:"PRIVATE_PLAN"}]};
        return {model:"mock",content:JSON.stringify(data),usage:{label,model:"mock",inputTokens:2,outputTokens:2,totalTokens:4}};
      }
    });
  };
  assert.deepEqual((await run(true)).ir.inventory?.powerPaths,[charge,direct]);
  assert.equal(calls,3);
  await assert.rejects(run(false),/喇叭座要求不一致/);
  assert.equal(calls,3);
  await assert.rejects(run(true,["板框缺失"]),/板框缺失/);
  assert.equal(calls,2);
  await assert.rejects(run(true,[],true),/供电或充电路径/);
  assert.equal(calls,2);
});
