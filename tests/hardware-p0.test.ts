import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { parseInventory, type Inventory } from "../src/hardware/requirement/inventory";
import { accepted, blockers, evaluateAcceptance } from "../src/hardware/requirement/acceptance";
import { verifyPorts } from "../src/hardware/requirement/ports";
import type { BuiltDesign } from "../src/hardware/kicadDesignBuild";
import { validateElectrical } from "../src/hardware/designQuality";
import { buildAgentSystemPrompt } from "../src/hardware/kicadAgentSpec";
import { checkDesignCoverage } from "../src/hardware/kicadSpecPlan";

const text = "主控 STM32F103C8T6，本板 5V 直流供电。引出两路独立 PWM 控制端子，带参考地。";
const facts = {
  power:{input:"dc",voltage:5,mains:"none",switchesMains:false,evidence:["本板 5V 直流供电"]},
  board:{},controller:"STM32F103C8T6",microphone:null,button:"unspecified",
  controlOutput:{allowed:["PWM"],ground:true,evidence:"两路独立 PWM 控制端子"},
  portCounts:[{type:"PWM",quantity:2}],speaker2P:false,uart4P:false,programming:null,display:null,conflicts:[],
};
const inventory: Inventory = {
  kind:"digital",input:"dc",onboardMains:false,switchesMains:false,evidence:"本板 5V 直流供电",
  controllers:[{model:"STM32F103C8T6",quantity:1,match:"exact",evidence:"主控 STM32F103C8T6"}],
  interfaces:[{type:"PWM",quantity:2,independent:true,ground:true,direction:"out",evidence:"两路独立 PWM 控制端子"}],
  powerDomains:[{role:"input",voltage:5,evidence:"5V 直流供电"}],
  peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
  board:{},unresolved:[],
};
const planned = resolveRequirement(facts,text);
const ir = reviewedRequirement(planned,parseInventory(JSON.stringify(inventory),text));
function fixture(): BuiltDesign {
  const part = (ref:string,libId:string,pairs:string[][],value = "") => ({ref,libId,value,nc:[],
    pins:pairs.map(([name,net],i)=>({number:String(i+1),name,net}))});
  return {board:{layers:2,width:80,height:50},nets:{},errors:[],warnings:[],substitutions:[],yaml:"",powerNets:["GND","+5V"],parts:[
    part("U1","MCU_ST_STM32F1:STM32F103C8T6",[["VSS","GND"],["PA0/TIM2_CH1","A"],["PA1/TIM2_CH2","B"],["VIN","+5V"]]),
    part("J1","Connector_Generic:Conn_01x02",[["1","+5V"],["2","GND"]]),
    part("J2","Connector_Pluggable:Pluggable_Terminal_01x03",[["1","A"],["2","B"],["3","GND"]]),
    part("C1","Device:C",[["1","+5V"],["2","GND"]]),
    part("U2","Regulator_Linear:AP2112K-3.3",[["VIN","+5V"],["GND","GND"],["EN","+5V"],["NC","NC"],["VOUT","3V3"]]),
  ]};
}

test("独立提取不允许遗漏主控、少算接口、用不匹配的市电事实或伪造依据",()=>{
  assert.throws(()=>reviewedRequirement(resolveRequirement({...facts,controller:null},text),inventory), /主控/);
  assert.throws(()=>reviewedRequirement(planned,{...inventory,interfaces:[{...inventory.interfaces[0],quantity:1}]}), /数量/);
  assert.throws(()=>reviewedRequirement(planned,{...inventory,onboardMains:true,kind:"mains_switch",switchesMains:true}), /市电/);
  assert.throws(()=>parseInventory(JSON.stringify({...inventory,evidence:"凭空编造"}),text),/逐字/);
  assert.throws(()=>reviewedRequirement(planned,{...inventory,unresolved:["电源不明确"]}),/电源不明确/);
});

test("独立 PWM 按不同通道和网络验收，不能重复计数或借用其他主控",()=>{
  const b=fixture();
  assert.equal(accepted(evaluateAcceptance(ir,b)),true);
  b.parts[0].pins[2].name="PA1/TIM2_CH1";
  assert.equal(accepted(evaluateAcceptance(ir,b)),false);
  b.parts[0].pins[2].name="PA1/TIM2_CH2";
  b.parts[2].pins[1].net="A";
  assert.match(blockers(evaluateAcceptance(ir,b)).join(),/要求 2 路，核实 1 路/);
  b.parts[0].libId="ci03t:CI-03T";
  assert.match(blockers(evaluateAcceptance(ir,b)).join(),/STM32/);
  const yaml=readFileSync("tests/fixtures/ci03t-heater-pluggable.yaml","utf8");
  assert.throws(()=>validateElectrical(yaml,text,ir),/STM32/);
});

test("无主控证据和无额定电流证据为 UNKNOWN，不能按 PASS 保存",()=>{
  const b=fixture();
  const missing = reviewedRequirement(resolveRequirement({...facts,controller:null},text),{...inventory,controllers:[]});
  const result=evaluateAcceptance(missing,b);
  assert.ok(result.checks.some(c=>c.status==="UNKNOWN" && c.id==="interface.0"));
  assert.equal(accepted(result),false);
  const output = reviewedRequirement(planned,{...inventory,powerDomains:[...inventory.powerDomains,
    {role:"output",minCurrentMa:200,voltage:3.3,evidence:"3.3V"}]});
  b.parts.push({...b.parts[1],ref:"J3",pins:b.parts[1].pins.map(p=>({...p,net:p.net==="+5V"?"3V3":p.net}))});
  const report=evaluateAcceptance(output,b);
  assert.ok(report.checks.some(c=>c.status==="UNKNOWN" && c.id==="power.1"));
  assert.equal(accepted(report),false);
});

test("两个独立电源不能复用一个输入端子或同一电源网络",()=>{
  const supply = {source:"dc",voltage:5,evidence:"5V 直流供电"};
  const dual = resolveRequirement({...facts,power:{...facts.power,inputs:[supply,supply]}},text);
  const more=reviewedRequirement(dual,{...inventory,powerDomains:[...inventory.powerDomains,...inventory.powerDomains]});
  assert.match(blockers(evaluateAcceptance(more,fixture())).join(),/power.1/);
});

test("内部 3.3V 稳压必须接上负载电源引脚，不能靠同名网络或空载稳压器通过",()=>{
  const next={...inventory,powerDomains:[...inventory.powerDomains,
    {role:"regulated" as const,voltage:3.3,evidence:"稳压 3.3V 给主控"}]};
  assert.throws(()=>reviewedRequirement(planned,next),/内部稳压/);
  const reviewed=reviewedRequirement(resolveRequirement({...facts,regulatedVoltages:[3.3]},text),next);
  const b=fixture();
  assert.match(blockers(evaluateAcceptance(reviewed,b)).join(),/稳压输出/);
  b.parts[0].pins.push({number:"5",name:"VDD",net:"3V3",type:"power_in"});
  assert.equal(accepted(evaluateAcceptance(reviewed,b)),true);
  b.parts[4].pins[4].net="UNCONNECTED";
  assert.equal(accepted(evaluateAcceptance(reviewed,b)),false);
});

test("多级电阻可以连通，断开任一段都不能放行",()=>{
  const b=fixture();
  b.parts[2].pins[0].net="A2";
  const r=(ref:string,left:string,right:string)=>({ref,libId:"Device:R",value:"47",nc:[],pins:[
    {number:"1",name:"1",net:left},{number:"2",name:"2",net:right}]});
  b.parts.push(r("R1","A","A1"),r("R2","A1","A2"));
  assert.equal(accepted(evaluateAcceptance(ir,b)),true);
  b.parts.pop();
  assert.equal(accepted(evaluateAcceptance(ir,b)),false);
});

test("烧录口不能重复计为运行期 UART；两个串口的 TX 和 RX 不能拼成同一路",()=>{
  const b=fixture();
  const port={...inventory,interfaces:[{...inventory.interfaces[0],type:"UART" as const,quantity:1}]};
  const [,tx,rx]=b.parts[0].pins;
  tx.name="USART1_TX";rx.name="USART2_RX";
  assert.equal(verifyPorts(port,b).at(-1)?.status,"FAIL");
  rx.name="USART1_RX";
  assert.equal(verifyPorts(port,b).at(-1)?.status,"PASS");
  assert.equal(verifyPorts(port,b,{tx:"2",rx:"3",evidence:"UART"}).at(-1)?.status,"FAIL");
});

test("市电开断、调功和测量规划不带固定反激拓扑，保护件脱网不可放行",()=>{
  for(const kind of ["mains_switch","mains_control","mains_measurement","mains_conversion","mains_mixed"] as const){
    assert.doesNotMatch(buildAgentSystemPrompt("mains",{kind}),/反激|TOP258|24V\/1\.5A/);
  }
  const b=fixture();
  b.parts.push({...b.parts[3],ref:"F1",libId:"Device:Fuse",pins:[]},
    {...b.parts[3],ref:"K1",libId:"Relay:G5V",pins:[]});
  assert.deepEqual(checkDesignCoverage(b.parts,"",[],"mains",false,{kind:"mains_switch"}),[]);
  const mains = reviewedRequirement(resolveRequirement({...facts,power:{...facts.power,mains:"on_board",switchesMains:true}},text),
    {...inventory,kind:"mains_switch",onboardMains:true,switchesMains:true});
  assert.equal(accepted(evaluateAcceptance(mains,b)),false);
});
