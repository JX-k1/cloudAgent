import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildDesignYaml, type DesignJson } from "../src/hardware/kicadDesignBuild";
import { applyConnectorFootprints, canArchivePreview, decodeDesign } from "../src/hardware/designQuality";
import { matchesController } from "../src/hardware/interfaceRequirements";
import { accepted, blockers, evaluateAcceptance } from "../src/hardware/requirement/acceptance";
import { parseInventory, type Inventory } from "../src/hardware/requirement/inventory";
import { decisionPrompt, resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { verifyPorts } from "../src/hardware/requirement/ports";
import { repairGeneratedDesign } from "../src/hardware/requirement/repair";
import { powerGraph } from "../src/hardware/requirement/topology";
import { augmentBlocks } from "../src/hardware/kicadSpecPlan";

const fixture=(name:string)=>readFileSync("tests/fixtures/"+name,"utf8");
const robot=JSON.parse(fixture("jl17t-dual-supply.json"));
const jl=reviewedRequirement(resolveRequirement(robot.facts,robot.requirement),
  parseInventory(JSON.stringify(robot.inventory),robot.requirement));
const loadBoard=()=>decodeDesign(fixture("jl17t-default-headers.yaml"));
const stm="STM32F103C8T6";
const symbol="MCU_ST_STM32F1:STM32F103C8Tx";
type Port=Inventory["interfaces"][number];
const port=(type:Port["type"],quantity=1):Port=>({type,quantity,ground:true,independent:true,evidence:type});
function requirement(model:string,interfaces:Port[],regulated=false,input:"dc"|"usb"="dc"){
  const evidence="5V";
  const text=[model,evidence,...interfaces.map(p=>p.type)].join(" ");
  const ctrl=interfaces.find(p=>p.type==="PWM");
  const plan=resolveRequirement({
    power:{input,voltage:5,mains:"none",switchesMains:false,evidence:[evidence]},
    board:{},controller:model,microphone:null,button:"unspecified",speaker2P:false,
    programming:null,display:null,conflicts:[],uart4P:false,
    controlOutput:ctrl?{allowed:["PWM"],ground:true,evidence:"PWM"}:null,
    regulatedVoltages:regulated?[3.3]:[],portCounts:interfaces.map(({type,quantity})=>({type,quantity})),
  },text);
  const inv:Inventory={
    kind:"digital",input,onboardMains:false,switchesMains:false,evidence,
    controllers:[{model,quantity:1,match:"exact",evidence:model}],interfaces,
    powerDomains:[{role:"input",source:input,voltage:5,evidence}],
    peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
    board:{},unresolved:[],
  };
  if(regulated) inv.powerDomains.push({role:"regulated",voltage:3.3,evidence:"3.3V"});
  return reviewedRequirement(plan,inv);
}
const stmIR=requirement(stm,[port("PWM",4),port("UART",2)],true);
const component=(ref:string,libId:string,pins:Record<string,string>,value=libId.split(":")[1])=>({ref,libId,pins,value});
function board(){
  return {board:{width:80,height:60,layers:2},power_nets:["+5V","GND"],parts:[
    component("U1",symbol,{1:"+3V3",8:"GND",9:"+3V3",23:"GND",24:"+3V3",35:"GND",36:"+3V3",47:"GND",48:"+3V3",
      10:"OUT1",11:"OUT2",12:"TX2",13:"RX2",16:"OUT3",17:"OUT4",30:"TX1",31:"RX1"},stm),
    component("U2","Regulator_Linear:AP2112K-3.3",{1:"FUSED",2:"GND",3:"FUSED",5:"+3V3"}),
    component("F1","Device:Fuse",{1:"+5V",2:"FUSED"},"1A"),
    component("J1","Connector_Generic:Conn_01x02",{1:"+5V",2:"GND"}),
    component("J2","Connector_Generic:Conn_01x05",{1:"OUT1",2:"OUT2",3:"OUT3",4:"OUT4",5:"GND"}),
    component("J3","Connector_Generic:Conn_01x03",{1:"TX1",2:"RX1",3:"GND"}),
    component("J4","Connector_Generic:Conn_01x03",{1:"TX2",2:"RX2",3:"GND"}),
    component("C1","Device:C",{1:"+3V3",2:"GND"},"100nF"),
    component("C2","Device:C",{1:"FUSED",2:"GND"},"1uF"),
    component("C3","Device:C",{1:"+5V",2:"GND"},"1uF"),
  ]};
}

test("STM32 精确订货号必须和共享符号共同匹配，4 PWM 与 2 UART 不能复用焊盘",()=>{
  const b=board();
  assert.equal(matchesController(b.parts[0],stm),true);
  assert.equal(matchesController({...b.parts[0],value:"STM32F103CBT6"},stm),false);
  assert.equal(matchesController({...b.parts[0],libId:"Fake:STM32F103C8Tx"},stm),false);
  assert.match(decisionPrompt(stmIR),/TIM2_CH1/);
  assert.equal(augmentBlocks([],"",null,undefined,stmIR.interfaces,stmIR)[0].query,"STM32F103C8Tx");
  const ok=evaluateAcceptance(stmIR,buildDesignYaml(b));
  assert.deepEqual(blockers(ok),[]);
  assert.ok(accepted(ok));
  const tooMany=requirement(stm,[port("PWM",5),port("UART",2)],true);
  assert.equal(accepted(evaluateAcceptance(tooMany,buildDesignYaml(b))),false);
  b.parts[6].pins[2]="RX1";
  assert.equal(accepted(evaluateAcceptance(stmIR,buildDesignYaml(b))),false);
});

test("稳压器输出有标称网名仍需可达输入，检查使能、参考地和固定电压",()=>{
  for(const [pin,net] of [["1","FLOAT"],["2","FLOAT"],["3","GND"]]){
    const b=board();
    b.parts[1].pins[pin]=net;
    b.parts.push(component("C4","Device:C",{1:"FLOAT",2:"GND"},"1uF"));
    const results=blockers(evaluateAcceptance(stmIR,buildDesignYaml(b)));
    assert.match(results.join(),/topology/);
  }
  const b=board();
  b.parts[0].pins[48]="GND";
  assert.match(blockers(evaluateAcceptance(stmIR,buildDesignYaml(b))).join(),/topology.supply/);
});

test("JL-17T 双输入、充电管理和防反灌分别验收，断开及多级倒灌均拦截",()=>{
  const check=(b=loadBoard())=>blockers(evaluateAcceptance(jl,buildDesignYaml(b)));
  assert.deepEqual(check(),[]);
  const b=loadBoard();
  const part=(ref:string)=>b.parts.find(p=>p.ref===ref)!;
  part("R1").value="4k";
  assert.match(check(b).join(),/250mA/);
  part("R1").value="2k";
  part("D1").pins={"1":"VCC_F","2":"VCC"};
  assert.match(check(b).join(),/backfeed/);
  assert.match(check(b).join(),/supply.*usb/);
  const graph=powerGraph(buildDesignYaml(b));
  assert.deepEqual(graph.trace("BAT+","+5V")?.map(e=>e.ref),["D2","D1"]);
  assert.equal(graph.trace("+5V","BAT+"),undefined);
  const dead=loadBoard();
  dead.parts=dead.parts.filter(p=>p.ref!=="D2");
  assert.match(check(dead).join(),/supply.*battery/);
  const uncharged=loadBoard();
  uncharged.parts.find(p=>p.ref==="U2")!.pins[4]="BAT+";
  assert.match(check(uncharged).join(),/topology.charge/);
  const inv=jl.inventory!;
  assert.throws(()=>reviewedRequirement(jl,{...inv,powerPaths:inv.powerPaths!.slice(1)}),/供电或充电路径/);
});

test("真实 CI-03T 四舵机载板，PWM0 的两个引脚不能算两路",()=>{
  const b=buildDesignYaml(decodeDesign(fixture("ci03t-four-servo-layout.yaml")));
  const ir=requirement("CI-03T",[port("PWM",4)]);
  assert.deepEqual(blockers(evaluateAcceptance(ir,b)),[]);
  const p=b.parts[0].pins.find(p=>p.number==="6")!;
  p.number="7";p.name="PC4";
  assert.match(blockers(evaluateAcceptance(ir,b)).join(),/要求 4 路，核实 3 路/);
});

test("SU-03T 复用串口、I²C、PWM，SPI 信号顺序和同座参考地",()=>{
  const request=requirement("SU-03T",[port("UART"),port("I2C"),port("SPI")]);
  const b=buildDesignYaml({parts:[
    component("U1","su03t:SU-03T",{1:"+5V",2:"GND",16:"GND",5:"T",6:"R",7:"SCL",10:"SDA",11:"DO",12:"CLK",13:"DI"}),
    component("J1","Connector_Generic:Conn_01x02",{1:"+5V",2:"GND"}),
    component("J2","Connector_Generic:Conn_01x03",{1:"T",2:"R",3:"GND"}),
    component("J3","Connector_Generic:Conn_01x03",{1:"SDA",2:"SCL",3:"GND"}),
    component("J4","Connector_Generic:Conn_01x04",{1:"CLK",2:"DO",3:"DI",4:"GND"}),
  ]});
  assert.deepEqual(blockers(evaluateAcceptance(request,b)),[]);
  const inv=request.inventory!;
  assert.equal(verifyPorts({...inv,interfaces:[port("UART",2)]},b).at(-1)?.status,"FAIL");
  assert.equal(verifyPorts({...inv,interfaces:[{...port("UART"),voltage:5}]},b).at(-1)?.status,"FAIL");
  assert.equal(verifyPorts({...inv,interfaces:[{...port("UART"),voltage:3.3}]},b).at(-1)?.status,"PASS");
  b.parts[4].pins[3].net="OTHER_GND";
  assert.match(blockers(evaluateAcceptance(request,b)).join(),/SPI/);
});

test("ESP32-S3 语音板经 USB、保险丝、二极管及稳压器到主控",()=>{
  const b=buildDesignYaml(decodeDesign(fixture("esp32s3-voice-repaired.yaml")));
  const ir=requirement("ESP32-S3-WROOM-1",[],true,"usb");
  assert.deepEqual(blockers(evaluateAcceptance(ir,b)),[]);
  const ldo=b.parts.find(p=>p.libId==="Regulator_Linear:AP2112K-3.3")!;
  ldo.pins.find(p=>p.number==="1")!.net="LOST";
  assert.match(blockers(evaluateAcceptance(ir,b)).join(),/topology/);
});

test("仅补接已确定信号，补丁可重复执行，不更改输入，多个候选不猜测",()=>{
  const b=board();
  b.parts.splice(5,1);
  const original=JSON.stringify(b);
  const repair=(d:DesignJson)=>repairGeneratedDesign(stmIR,d,()=>{});
  const fixed=repair(b);
  assert.notEqual(fixed,b);
  assert.deepEqual(blockers(evaluateAcceptance(stmIR,buildDesignYaml(fixed))),[]);
  assert.equal(JSON.stringify(b),original);
  assert.equal(repair(fixed),fixed);
  b.parts.splice(5,1);
  assert.equal(repair(b),b);
  const noSpeaker=loadBoard();
  noSpeaker.parts=noSpeaker.parts.filter(p=>p.ref!=="J5");
  const restored=repairGeneratedDesign(jl,noSpeaker,()=>{});
  assert.notEqual(restored,noSpeaker);
  assert.deepEqual(blockers(evaluateAcceptance(jl,buildDesignYaml(restored))),[]);
  const wrong=loadBoard();
  wrong.parts.find(p=>p.ref==="J5")!.pins[2]="GND";
  assert.equal(repairGeneratedDesign(jl,wrong,()=>{}),wrong);
});

if (process.env.HW_TEST_PCB==="1") {
  for (const sample of ["jl17t","servo","stm32"]) {
    test("独立编译、重开与归档门禁 "+sample,{timeout:660000},async()=>{
      const {generateKicadPreview,getKicadPreview,readKicadPreviewYaml}=await import("../src/hardware/kicadPreview");
      const ir=sample==="jl17t"?jl:sample==="servo"?requirement("CI-03T",[port("PWM",4)]):stmIR;
      const yaml=sample==="jl17t"?applyConnectorFootprints(fixture("jl17t-default-headers.yaml"),ir.interfaces,()=>{}):
        sample==="servo"?fixture("ci03t-four-servo-layout.yaml"):buildDesignYaml({...board(),name:"stm32-io"}).yaml;
      const result=await generateKicadPreview(yaml,{requirementIR:ir,
        requirement:sample==="jl17t"?robot.requirement:ir.interfaces.controller});
      console.log(sample,result.id,result.metrics,result.quality?.issues);
      assert.ok(result.ok,result.warnings.join("；"));
      const saved=await readKicadPreviewYaml(result.id);
      assert.ok((await getKicadPreview(result.id)).ok);
      assert.ok(canArchivePreview(result,saved));
      if (sample==="jl17t") {
        assert.deepEqual(result.quality?.antennaZones,["JL17T_ANT_U1"]);
        assert.equal(canArchivePreview({...result,quality:{...result.quality!,antennaZones:[]}},saved),false);
      }
    });
  }
}
