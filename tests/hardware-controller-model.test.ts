import test from "node:test";
import assert from "node:assert/strict";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { controllerModel, groundedModel } from "../src/hardware/requirement/controllerModel";
import { decisionPrompt, resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { matchesController } from "../src/hardware/interfaceRequirements";
import { modelCapability } from "../src/hardware/requirement/capabilities";
import { augmentBlocks, planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { buildDesignYaml } from "../src/hardware/kicadDesignBuild";
import { evaluateAcceptance } from "../src/hardware/requirement/acceptance";

const base = "ESP32-S3-WROOM-1";
const sku = base + "-N8R8";
const raw = base + "（N8R8）";
const symbol = "RF_Module:" + base;
const source = [
  "【主控】ESP32-S3-WROOM-1（N8R8）模组：Wi-Fi/BLE 与 PCB 天线已在模组内部集成，不另设射频外围电路；",
  "【执行】1~2 路微型舵机接口，每路 3P 排针（PWM 信号、舵机电源、地），舵机电源取自 5V 升压轨。",
  "【供电与电池】单节 3.7V 小型聚合物锂电池供电：USB Type-C 输入 + 单节锂电充电管理 IC + 电池保护电路；",
  "电池升压至 5V 供舵机，降压至 3.3V 供主控、OLED 与麦克风。",
  "目标芯片/模组：ESP32-S3-WROOM-1（N8R8，Wi-Fi/BLE + 内置天线）（模组）",
].join("");
const inputs = [{source:"usb",voltage:5,evidence:"@3"},{source:"battery",voltage:3.7,evidence:"@3"}];
const powerPaths = [{source:"usb",to:"battery",evidence:"@3"},{source:"battery",to:"controller",evidence:"@4"}];
const facts = {
  controller:raw, board:{}, microphone:null, button:"unspecified", programming:null, display:null,
  portCounts:[{type:"PWM",quantity:1}], controlOutput:{allowed:["PWM"],ground:true,evidence:"@2"},
  power:{inputs,mains:"none",switchesMains:false,evidence:["@3","@4"]},powerPaths,regulatedVoltages:[3.3,5],
  speaker2P:false,uart4P:false,conflicts:[],
};
const inventory = {
  kind:"battery",input:"usb",onboardMains:false,switchesMains:false,evidence:"@3",
  controllers:[{model:sku,quantity:1,match:"exact",evidence:"@1"}],
  interfaces:[{type:"PWM",quantity:1,independent:true,ground:true,owner:base,direction:"out",evidence:"@2"}],
  powerDomains:[{role:"input",...inputs[0]},{role:"battery",...inputs[1]},
    ...[3.3,5].map(voltage=>({role:"regulated",voltage,evidence:"@4"}))],powerPaths,
  peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
  board:{},unresolved:[],
};
const review = (model:string,owner:string,evidence="@1") => parseInventory(JSON.stringify({...inventory,
  controllers:[{...inventory.controllers[0],model,match:"family",evidence}],
  interfaces:[{...inventory.interfaces[0],owner}]}),source);

test("#82 规划、盲审、接口归属共用订货号，原始证据逐字保留",()=>{
  for (const spelling of [raw,sku,base+"(N8R8)",base+" N8R8","ESP32‑S3‑WROOM‑1（n8r8）",base,
    raw+"模组",base+"（N8R8，Wi-Fi/BLE + 内置天线）（模组）"]) {
    const plan=resolveRequirement({...facts,controller:spelling},source);
    const ir=reviewedRequirement(plan,review(spelling,raw));
    assert.equal(ir.facts.controller,sku);
    assert.equal(ir.interfaces.controller,sku);
    assert.equal(ir.interfaces.controllerMatch,"exact");
    assert.equal(ir.inventory?.interfaces[0].owner,sku);
    assert.ok(ir.inventory?.controllers[0].evidence.includes(raw));
    assert.ok(decisionPrompt(ir).includes(symbol));
    assert.ok(decisionPrompt(ir).includes(sku));
    assert.equal(augmentBlocks([],source,undefined,undefined,ir.interfaces,ir)[0].query,base);
  }
  assert.equal(review(sku,base,"@5").controllers[0].model,sku);
  assert.equal(groundedModel(base,"主控是 "+base+"，3.3V"),base);
  assert.equal(groundedModel("ESP32-S3-WROOM","ESP32-S3-WROOM 系列"),"ESP32-S3-WROOM");
  assert.equal(controllerModel.parse("MCU.2+"),"MCU.2+");
});

test("不补造主控后缀，不混用天线、存储变体或未声明的接口归属",()=>{
  const other=base+"-N16R8";
  assert.throws(()=>resolveRequirement({...facts,controller:other},source),/主控型号缺少原文依据/);
  assert.throws(()=>resolveRequirement({...facts,controller:raw+" / STM32"},source),/主控型号只填完整型号/);
  assert.throws(()=>resolveRequirement({...facts,controller:base+"（N8R8，N16R8）"},source),/主控型号只填完整型号/);
  assert.throws(()=>review(other,base),/原文依据/);
  assert.throws(()=>review(sku,other),/原文依据|接口归属/);
  assert.throws(()=>review(sku,base,"@2"),/原文依据/);
  assert.throws(()=>groundedModel(base,raw+" 或 "+other),/多个订货后缀/);
  assert.throws(()=>groundedModel(base,base+"U-N8R8"),/1U/);
  assert.throws(()=>groundedModel(sku,base+"-N8R8V"),/原文依据/);
  assert.equal(modelCapability(sku)?.symbol,symbol);
  assert.ok(matchesController({libId:symbol,value:sku},sku));
  for (const value of [base,other,base+"U-N8R8",undefined])
    assert.equal(matchesController({libId:symbol,value},sku),false);
  assert.equal(matchesController({libId:symbol,footprint:symbol+"U",value:sku},sku),false);
  assert.equal(matchesController({libId:"Other:"+sku,value:sku},sku),false);
});

test("#82 两轮使用不同型号写法无需重试，格式错误只重试一次并记录具体原因",async()=>{
  for (const malformed of [false,true]) {
    let calls=0;
    const logs:string[]=[];
    const r=await planFunctionalBlocks({} as never,source,undefined,undefined,undefined,undefined,{
      resolveModel:()=>({modelName:"mock"}),
      invoke:async(_,messages,options)=>{
        const label=options!.modelLabel!;
        const data=JSON.parse(String(messages[1].content));
        if (malformed && calls===1) assert.match(data.formatError,/主控型号只填完整型号/);
        const controller=(!calls++ && malformed) ? "ESP32-S3-WROOM-1（两个版本）" : raw;
        const result=label==="kicad_plan"?{facts:{...facts,controller},blocks:[]}:inventory;
        return {model:"mock",content:JSON.stringify(result),usage:{label,model:"mock",inputTokens:1,outputTokens:1,totalTokens:2}};
      },
    },message=>logs.push(message));
    assert.equal(calls,malformed?3:2);
    assert.equal(logs.length,malformed?2:0);
    if (malformed) assert.match(logs[1],/重新规划已通过格式校验.*ESP32/);
    assert.equal(r.ir.interfaces.controller,sku);
    if (malformed) assert.match(logs[0],/主控型号只填完整型号/);
  }
});

test("N8R8 验收按实际器件值匹配，允许可用 PWM，禁止接入 PSRAM 引脚",()=>{
  const ir=reviewedRequirement(resolveRequirement(facts,source),review(sku,base));
  const board=buildDesignYaml({name:"servo",board:{width:50,height:50,layers:2},power_nets:["GND","+5V","+3V3"],parts:[
    {ref:"U1",libId:symbol,value:sku,pins:{1:"GND",2:"+3V3",4:"PWM",40:"GND",41:"GND"}},
    {ref:"J1",libId:"Motor:Motor_Servo",value:"Servo",pins:{1:"PWM",2:"+5V",3:"GND"}},
    {ref:"J2",libId:"Connector_Generic:Conn_01x03",value:"PWR",pins:{1:"+5V",2:"+3V3",3:"GND"}},
  ]});
  assert.deepEqual(board.errors,[]);
  const checks=()=>evaluateAcceptance(ir,board).checks;
  assert.equal(checks().find(c=>c.id==="controller.0")?.status,"PASS");
  assert.equal(checks().find(c=>c.id==="interface.0")?.status,"PASS");
  const module=board.parts.find(p=>p.ref==="U1")!;
  const pwm=module.pins.find(p=>p.number==="4")!;
  for (const number of ["28","29","30"]) {
    pwm.number=number;
    assert.equal(checks().find(c=>c.id==="interface.0")?.status,"FAIL");
    assert.ok(checks().some(c=>c.status==="FAIL" && c.detail.includes("悬空") && c.detail.includes(number)));
  }
  pwm.number="4";
  module.value=base+"-N8R2";
  assert.equal(checks().find(c=>c.id==="controller.0")?.status,"FAIL");
});
