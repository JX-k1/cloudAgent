import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { resolveRequirement, reviewedRequirement, decisionPrompt } from "../src/hardware/requirement/ir";
import { evaluateAcceptance, labelBatteryPort } from "../src/hardware/requirement/acceptance";
import { CHARGER } from "../src/hardware/electricalGraph";
import { applyConnectorFootprints, decodeDesign, validateElectrical } from "../src/hardware/designQuality";
import { buildDesignYaml, type BuiltDesign, type BuiltDesignPart } from "../src/hardware/kicadDesignBuild";
import { getPartLibrary } from "../src/hardware/kicadPartSearch";
import { repairGeneratedDesign } from "../src/hardware/requirement/repair";

const {requirement, facts, inventory} = JSON.parse(readFileSync("tests/fixtures/jl17t-dual-supply.json","utf8"));
const plan = resolveRequirement(facts,requirement);
const audit = parseInventory(JSON.stringify(inventory),requirement);
const ir = reviewedRequirement(plan,audit);
const [usb,cell] = audit.powerDomains;

test("#80 仅在原文允许替代且 SPK± 独占、极性正确时把未核实的导入喇叭换成 2P 座", t => {
  const library = getPartLibrary()!;
  const read = library.read.bind(library);
  const imported = "huaqiu_TEST:UNVERIFIED";
  const footprint = "huaqiu_TEST:UNVERIFIED_fp";
  const resolve = library.resolveFootprint.bind(library);
  const has = library.hasFootprint.bind(library);
  t.mock.method(library, "resolveFootprint", (id: string) => id === footprint ? id : resolve(id));
  t.mock.method(library, "hasFootprint", (id: string) => id === footprint || has(id));
  const template = read("Connector_Generic:Conn_01x02")!;
  t.mock.method(library, "read", (id: string) => id === imported ? {
    ...template, libId: imported, name: "UNVERIFIED",
    footprintHint: footprint,
    pins: [{number:"1", name:"+", type:"passive"}, {number:"2", name:"-", type:"passive"}],
  } : read(id));
  const draft = decodeDesign(readFileSync("tests/fixtures/jl17t-default-headers.yaml","utf8"));
  const speaker = draft.parts.find(p => p.ref === "J5")!;
  Object.assign(speaker, {ref:"LS1", symbol:imported, footprint, value:"UNVERIFIED"});
  const target = {...ir, interfaces:{...ir.interfaces, speakerOutput:true, speaker2P:false, ph2Ports:[]}};
  const fix = (design: typeof draft, allowed = true) => repairGeneratedDesign(
    {...target, interfaces:{...target.interfaces, speakerOutput:allowed}}, design, () => {});
  assert.match(decisionPrompt(target), /SPK\+、2 接 SPK-/);
  assert.equal(fix(draft, false), draft);
  const fixed = fix(draft);
  const built = buildDesignYaml(fixed);
  assert.deepEqual(built.errors, []);
  assert.equal(speaker.symbol, imported);
  const socket = built.parts.find(p => p.value === "SPK_2P")!;
  assert.equal(socket.libId, "Connector_Generic:Conn_01x02");
  assert.deepEqual(socket.pins.map(p => p.net), ["SPK_P","SPK_N"]);
  assert.equal(repairGeneratedDesign(target, fixed, () => {}), fixed);
  const shared = structuredClone(draft);
  shared.parts.push({...speaker, ref:"LS2"});
  assert.equal(fix(shared), shared);
  speaker.pins = {1:"SPK_N", 2:"SPK_P"};
  assert.equal(fix(draft), draft);
});

test("#66 连接器名称写 PH2.0 但实际为排针时拒绝，仅按音频接线匹配并更换封装",()=>{
  const yaml=readFileSync("tests/fixtures/jl17t-default-headers.yaml","utf8");
  assert.throws(()=>reviewedRequirement(plan,{...audit,ph2Ports:["speaker"]}),/PH2/);
  assert.throws(()=>validateElectrical(yaml,requirement,ir),/PH2.0/);
  const fixed=applyConnectorFootprints(yaml,ir.interfaces,()=>{});
  const parts=decodeDesign(fixed).parts;
  for (const ref of ["J4","J5"]) assert.match(parts.find(p=>p.ref===ref)!.footprint,/Connector_JST:JST_PH_/);
  assert.equal(parts.find(p=>p.ref==="J3")!.footprint,decodeDesign(yaml).parts.find(p=>p.ref==="J3")!.footprint);
  assert.equal(applyConnectorFootprints(fixed,ir.interfaces,()=>{}),fixed);
  validateElectrical(fixed,requirement,ir,report=>{
    assert.equal(report.checks.filter(c=>c.id.endsWith(".footprint")&&c.status==="PASS").length,2);
  });
});

test("#66 同一份原文，主输入摘要不同且顺序相反，保留两路供电和 8P 屏幕座",()=>{
  assert.equal(plan.facts.power.input,"usb");
  assert.equal(audit.input,"battery");
  assert.equal(reviewedRequirement(plan,{...audit,powerDomains:[cell,usb]}).domain,"low-voltage");
  assert.equal(ir.interfaces.display?.size,8);
  assert.equal(ir.interfaces.display?.pitch,2.54);
  assert.equal(ir.interfaces.display?.ports.SCL,"PC9");
  assert.match(decisionPrompt(ir),/"source":"usb"/);
  assert.match(decisionPrompt(ir),/"source":"battery"/);
  assert.throws(()=>resolveRequirement({...facts,display:{...facts.display,headerPins:2}},requirement),/针数/);
  assert.throws(()=>reviewedRequirement(plan,{...audit,peripherals:{...audit.peripherals,displayPins:2}}),/针数/);
  assert.throws(()=>parseInventory(JSON.stringify({...inventory,peripherals:{...inventory.peripherals,displayPins:undefined}}),requirement),/displayPins/);
});

test("#75/#78 摘要由同一路输入派生，兼容旧规划，不能改写逐路证据", () => {
  const { input, voltage, ...power } = facts.power;
  const parse = (summary: object) => resolveRequirement({ ...facts, power: { ...power, ...summary } }, requirement);
  for (const [summary, expected] of [
    [{}, [input, voltage]],
    [{ input: "battery", voltage: 5 }, ["battery", 3.7]],
    [{ input: "usb", voltage: 3.7 }, ["usb", 5]],
    [{ input: "battery", voltage: null }, ["battery", 3.7]],
    [{ inputs: [...power.inputs].reverse() }, ["battery", 3.7]],
  ] as const) {
    const checked = reviewedRequirement(parse(summary), audit);
    const p = checked.facts.power;
    assert.deepEqual([p.input, p.voltage], expected);
    assert.deepEqual(p.inputs, "inputs" in summary ? summary.inputs : power.inputs);
    assert.deepEqual(checked.facts.powerPaths, facts.powerPaths);
  }
  for (const bad of [{ input: "ac_mains", voltage: 220 }, { input, voltage: 9 }, { inputs: undefined }])
    assert.throws(() => parse(bad), /power.inputs/);
  const swapped = power.inputs.map((p: object, i: number) => ({ ...p, voltage: power.inputs[1-i].voltage }));
  assert.throws(() => reviewedRequirement(parse({ inputs: swapped }), audit), /供电输入类型、数量或电压不一致/);
  assert.throws(() => reviewedRequirement(parse({ inputs: [power.inputs[0]] }), audit), /供电输入/);
});

test("漏路、重复、对调电压、替换输入类型仍阻断，原因与市电冲突分开",()=>{
  for(const powerDomains of [[usb],[cell],[usb,usb,cell],[{...usb,voltage:3.7},{...cell,voltage:5}],
    [{...usb,source:"dc" as const},cell]]) {
    assert.throws(()=>reviewedRequirement(plan,{...audit,powerDomains}), (e:Error)=>
      e.message.includes("供电输入") && e.message.includes("usb 5V") && !e.message.includes("市电"));
  }
  assert.throws(()=>reviewedRequirement(plan,{...audit,onboardMains:true}),/市电/);
  const change = (source:string, voltage:number, evidence=cell.evidence) =>
    resolveRequirement({...facts,power:{...facts.power,inputs:[usbInput(),{source,voltage,evidence}]}},requirement);
  function usbInput(){return {source:usb.source,voltage:usb.voltage,evidence:usb.evidence};}
  assert.throws(()=>change("ac_mains",220),/市电/);
  assert.throws(()=>change("dc",100),/超出/);
  assert.throws(()=>change("battery",3.7,"虚构电池"),/逐字/);
});

function fixture(): BuiltDesign {
  const part = (ref:string,libId:string,value:string,pairs:string[][]):BuiltDesignPart =>
    ({ref,libId,value,nc:[],pins:pairs.map(([number,name,net])=>({number,name,net}))});
  return {board:{width:80,height:60,layers:2},powerNets:[],errors:[],warnings:[],substitutions:[],nets:{},yaml:"",parts:[
    part("J1","Connector:USB_C_Receptacle_USB2.0_16P","USB-C",[["A4","VBUS","+5V"],["A1","GND","GND"]]),
    part("J2","Connector_Generic:Conn_01x02","BAT 3.7V",[["1","1","BAT+"],["2","2","GND"]]),
    part("U2",CHARGER,"MCP73831",[["4","VDD","+5V"],["3","VBAT","BAT+"],["2","VSS","GND"]]),
  ]};
}
const statuses = (b:BuiltDesign) => evaluateAcceptance(ir,b).checks.filter(c=>c.id.startsWith("power.")).map(c=>c.status);

test("按真实 USB VBUS 和充电芯片电池脚验收，端子标注不能代替接线",()=>{
  const b = fixture();
  assert.deepEqual(statuses(b),["PASS","PASS"]);
  b.parts[0].pins[0]={number:"A5",name:"CC1",net:"+5V"};
  assert.equal(statuses(b)[0],"FAIL");
  const broken = fixture();
  broken.parts[2].pins[1].net="OTHER";
  assert.equal(statuses(broken)[1],"FAIL");
  const short = fixture();
  short.parts.push({...short.parts[1],ref:"R1",libId:"Device:R",value:"0R",pins:[
    {number:"1",name:"1",net:"+5V"},{number:"2",name:"2",net:"BAT+"}]});
  assert.notDeepEqual(statuses(short),["PASS","PASS"]);
});

test("只给唯一确定的自动生成电池座补标称值，冲突、断线、多候选均不补",()=>{
  const b = fixture();
  const design = {parts:b.parts};
  const port = b.parts[1];
  port.value="BAT";
  assert.equal(statuses(b)[1],"UNKNOWN");
  const updated=labelBatteryPort(ir,design,b);
  assert.equal(port.value,"BAT");
  assert.deepEqual(statuses({...b,parts:updated.parts as BuiltDesignPart[]}),["PASS","PASS"]);
  port.value="BAT 4.2V";
  assert.equal(statuses(b)[1],"FAIL");
  assert.equal(labelBatteryPort(ir,design,b),design);
  port.value="BAT";
  port.pins[0].net="FLOAT";
  assert.equal(labelBatteryPort(ir,design,b),design);
  port.pins[0].net="BAT+";
  b.parts.push({...port,ref:"J3"});
  assert.equal(labelBatteryPort(ir,design,b),design);
});

test("#70 电池容量不遮蔽标称电压，电池必须同网直连且喇叭不能漏接",()=>{
  const b=fixture();
  b.parts[1].value="Li-ion 3.7V 1000mAh";
  assert.deepEqual(statuses(b),["PASS","PASS"]);
  b.parts[1].value="Li-ion 4.2V 1000mAh";
  assert.equal(statuses(b)[1],"FAIL");
  b.parts[1].value="Li-ion 3.7V 1Ah";
  assert.deepEqual(statuses(b),["PASS","PASS"]);
  const text=requirement+"电池正极直连模组 VCC。8Ω 喇叭（或 2P 喇叭插座）直接接模组 SPK±。";
  const parsed=resolveRequirement({...facts,speaker2P:false,ph2Ports:[]},text);
  assert.equal(parsed.directBattery,true);
  assert.equal(parsed.interfaces.speakerOutput,true);
  const target={...ir,directBattery:parsed.directBattery,interfaces:parsed.interfaces};
  const owner={ref:"U1",libId:"jl17t:JL-17T1",value:"JL-17T1",nc:[],pins:[
    {number:"1",name:"GND",net:"GND"},{number:"36",name:"GND",net:"GND"},{number:"2",name:"VCC",net:"VCC"}]};
  b.parts.push(owner);
  const check=(id:string)=>evaluateAcceptance(target,b).checks.find(c=>c.id===id)?.status;
  assert.equal(check("topology.supply.U1.2.direct"),"FAIL");
  assert.equal(check("speaker"),"FAIL");
  owner.pins[2].net="BAT+";
  owner.pins.push({number:"23",name:"SPK-",net:"SN"},{number:"24",name:"SPK+",net:"SP"});
  b.parts.push({...b.parts[1],ref:"J4",value:"SPK",pins:[{number:"1",name:"1",net:"SP"},{number:"2",name:"2",net:"SN"}]});
  assert.equal(check("topology.supply.U1.2.direct"),"PASS");
  assert.equal(check("speaker"),"PASS");
});
