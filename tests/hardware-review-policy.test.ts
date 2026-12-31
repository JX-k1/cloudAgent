import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getHardwareSettingsSync, isReviewMode, REVIEW_MODES } from "../src/db/hardwareSettings";
import { applyReviewPolicy, batteryReviewPrompt, catalogEvidence } from "../src/hardware/requirement/reviewPolicy";
import { reviewedRequirement, resolveRequirement } from "../src/hardware/requirement/ir";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { allowProduction } from "../src/hardware/kicadPreview";
import { planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { KicadLibrary } from "../src/hardware/kicadLibrary";

const {requirement, facts, inventory} = JSON.parse(readFileSync("tests/fixtures/jl17t-dual-supply.json","utf8"));
const inv = parseInventory(JSON.stringify(inventory), requirement);
const missing = "需补充 JL-17T1 模组完整 36 脚引脚图、脚位编号、半孔焊盘封装尺寸及天线区相对焊盘位置；原文未给出 M1±、M2±、SPK±、VCC 等对应的具体脚位，无法确认载板封装与连线。";
const pins = Array.from({length:36}, (_,i)=>({number:String(i+1),name:"P"+(i+1)}));
for (const [n,name] of Object.entries({1:"GND",2:"VCC",13:"M2+",14:"M2-",15:"M1-",16:"M1+",23:"SPK-",24:"SPK+"})) pins[Number(n)-1].name=name;
const part = {lib_id:"jl17t:JL-17T1",footprint:"jl17t:JL-17T1",verify_status:"ok",enabled:1,pins_json:pins};

test("#68 仅接受已验证、同型号、焊盘齐全且标注天线的器件", t=>{
  const dir = mkdtempSync(join(tmpdir(),"review-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  mkdirSync(join(dir,"jl17t.pretty"));
  const file = join(dir,"jl17t.pretty","JL-17T1.kicad_mod");
  const pads = pins.map(p=>'(pad "'+p.number+'" smd rect (at 0 1) (size 2.4 1.2))');
  const antenna = '(fp_rect (start -9 -18) (end 8 -11) (stroke (type dash))) (fp_text user "ANT keepout")';
  const read = (row=part)=>catalogEvidence(requirement,[row],[dir]);
  assert.deepEqual(read(),[]);
  writeFileSync(file,pads.join("\n"));
  const audit = {...inv,unresolved:[missing]};
  assert.deepEqual(applyReviewPolicy(audit,"standard",read(),requirement).inventory.unresolved,[missing]);
  writeFileSync(file,pads.join("\n")+antenna);
  const evidence = read();
  assert.equal(evidence.length,1);
  assert.deepEqual(read({...part,enabled:0}),[]);
  assert.deepEqual(read({...part,verify_status:"failed"}),[]);
  assert.deepEqual(read({...part,pins_json:pins.slice(1)}),[]);
  assert.deepEqual(catalogEvidence("JL-17T1X",[part],[dir]),[]);
  assert.deepEqual(applyReviewPolicy(audit,"strict",evidence,requirement).inventory.unresolved,[missing]);
  const second = "需补充 JL-17T1 模组的完整 36 脚引脚定义及半孔贴装封装尺寸，明确 VCC、GND、SPK±、M1±/M2± 等信号与脚号的对应关系。";
  for (const mode of ["standard","relaxed"] as const) {
    const result = applyReviewPolicy(audit,mode,evidence,requirement);
    assert.deepEqual(applyReviewPolicy({...inv,unresolved:[second]},mode,evidence,requirement).inventory.unresolved,[]);
    assert.equal(result.diagnosticOnly,false);
    assert.equal(reviewedRequirement(resolveRequirement(facts,requirement),result.inventory).version,2);
    for (const problem of [missing+"电池电压冲突",missing.replace("M1","M3"),missing.replace("36","136"),"市电归属不明","8P 屏幕针序待确认"]) {
      const mixed = applyReviewPolicy({...inv,unresolved:[missing,problem]},mode,evidence,requirement);
      assert.deepEqual(mixed.inventory.unresolved,[problem]);
    }
  }
});

test("#71/#76 目录仅有 PA0 名称时用同一 KiCad 符号核实 33 脚的 no_connect 类型", t => {
  const dir = mkdtempSync(join(tmpdir(), "review-nc-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "jl17t.pretty"));
  const rows = pins.map(p => ({ ...p, type: "" }));
  rows[32].name = "PA0";
  const pads = rows.map(p => '(pad "' + p.number + '" smd rect (at 0 1) (size 2.4 1.2))');
  writeFileSync(join(dir, "jl17t.pretty", "JL-17T1.kicad_mod"), pads.join("\n"));
  const symbol = rows.map(p => "(pin " + (p.number === "33" ? "no_connect" : "passive") +
    ' line (name "' + p.name + '") (number "' + p.number + '"))');
  writeFileSync(join(dir, "jl17t.kicad_sym"), '(kicad_symbol_lib (symbol "JL-17T1" ' + symbol.join("\n") + '))');
  const library = new KicadLibrary({ symbols: dir, footprints: dir });
  const source = "主控：JL-17T1；IO_VDD（脚 3）及 17/18/19/31/32/33 等 no_connect 引脚悬空。";
  const read = (pins_json = rows, lib: KicadLibrary | null = library) =>
    catalogEvidence(source, [{ ...part, pins_json }], [dir], lib);
  const evidence = read();
  assert.equal(evidence[0].pins["33"], "PA0");
  assert.deepEqual(evidence[0].no_connect, ["33"]);
  const issue = "原文要求脚 33 悬空且列为 no_connect，而已验证器件数据将脚 33 标为 PA0；引脚定义存在冲突，需确认脚 33 是否必须悬空或允许作为 PA0 使用。";
  const earlier = "原文要求模组脚 33 属于 no_connect 引脚并悬空，但已核实 catalog 引脚表标注脚 33 为 PA0，存在冲突，需确认。";
  const audit = { ...inv, unresolved: [issue] };
  for (const mode of ["standard", "relaxed"] as const) {
    const remaining = [issue + "电池容量待确认。", issue.replaceAll("33", "32"), issue.replaceAll("PA0", "PA1")];
    const result = applyReviewPolicy({ ...inv, unresolved: [earlier, issue, ...remaining] }, mode, evidence, source);
    assert.deepEqual(result.inventory.unresolved, remaining);
    assert.match(result.notes[0], /33.*PA0.*no_connect/);
    assert.equal(result.diagnosticOnly, false);
  }
  const blocked = (data: typeof evidence, text = source) =>
    assert.deepEqual(applyReviewPolicy(audit, "standard", data, text).inventory.unresolved, [issue]);
  blocked(read(rows, null));
  blocked(read(rows.map(p => p.number === "33" ? { ...p, type: "bidirectional" } : p)));
  blocked(read(rows.map(p => p.number === "33" ? { ...p, name: "PA1" } : p)));
  blocked([...evidence, ...evidence]);
  blocked(evidence, source + "PA0 接按键。");
  blocked(evidence, source + "脚 33 接 GND。");
  blocked(evidence, source.replace("/33", "/133"));
  assert.deepEqual(applyReviewPolicy(audit, "strict", evidence, source).inventory.unresolved, [issue]);
});

test("#102 端口 PC05 与 PC5 对应时仅消除命名疑问，保留实际引脚与电源问题", () => {
  const source = ["【固件锁定引脚 example】JL-17T1，必须按下表接线。", "右前腿 PC05 / 焊盘 9 / PWM_4L / 50 Hz",
    "端口编号忽略前导零：PC05=PC5。焊盘 9 已锁定 PC05（PC5），器件库 PC5/PC2 取 PC5，禁止换成 PC2。", "【引脚表结束】"].join("\n");
  const item = { model:"JL-17T1", pins:{"9":"PC5/PC2"}, footprint:part.footprint, no_connect:[] as string[], antenna:true };
  const issue = "需核对 JL-17T1 焊盘 9 确为 PC5 版本（器件引脚标注为 PC5/PC2），以匹配右前腿 PC05。";
  const mixed = [issue + "电源超限。", issue.replace("右前腿", "左前腿"), issue.replace("PC05", "PC02"), "峰值电流未核实"];
  const audit = {...inv, unresolved:[issue, ...mixed]};
  const checked = applyReviewPolicy(audit, "standard", [item], source);
  assert.deepEqual(checked.inventory.unresolved, mixed);
  assert.match(checked.notes.join(""), /PC05（PC5）/);
  for (const text of ["", source.replace("焊盘 9 /", "焊盘 8 /"), source.replace("右前腿 PC05", "右前腿 PC02")])
    assert.deepEqual(applyReviewPolicy(audit, "standard", [item], text).inventory.unresolved, audit.unresolved);
  for (const data of [[{ ...item, no_connect:["9"] }], [{ ...item, pins:{"9":"PC2"} }], [], [item, item]])
    assert.deepEqual(applyReviewPolicy(audit, "standard", data, source).inventory.unresolved, audit.unresolved);
  assert.deepEqual(applyReviewPolicy(audit, "strict", [item], source).inventory.unresolved, audit.unresolved);
});

test("#79 单节电池额定参数未核实只出诊断预览，复核漏报也不开放制造", async () => {
  const battery = "单节 3.7V 1000mAh 锂电池";
  const charge = "USB-C 接口输入 5V，经通用 5V 线性充电管理电路给单节锂电充电";
  const feed = "电池正极直连模组 VCC（峰值约 800mA）";
  const text = ["JL-17T1", battery, charge, feed].join("；");
  const inputs = [{source:"usb", voltage:5, evidence:charge}, {source:"battery", voltage:3.7, evidence:battery}];
  const powerPaths = [{source:"usb", to:"battery", evidence:charge}, {source:"battery", to:"controller", evidence:feed}];
  const draft = { ...facts, power:{inputs, mains:"none", switchesMains:false, evidence:[charge, battery]},
    powerPaths, display:null, microphone:null, speaker2P:false, ph2Ports:[], button:"unspecified", board:{} };
  const problems = [
    "未指定5V线性充电管理电路的具体器件、充电电流及充电截止与保护参数，无法据此完成充电和热设计验收。",
    "未说明单节1000mAh锂电池的持续及峰值放电能力、是否自带保护板；系统按约800mA峰值取电，存在过放或放电能力不匹配风险。",
  ];
  const review = parseInventory(JSON.stringify({
    kind:"digital", input:"battery", onboardMains:false, switchesMains:false, evidence:charge,
    powerDomains:inputs.map(p=>({...p,role:p.source==="usb"?"input":"battery"})), powerPaths,
    controllers:[{model:"JL-17T1",quantity:1,match:"exact",evidence:"JL-17T1"}], interfaces:[],
    peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
    board:{}, unresolved:problems,
  }),text);
  for (const unresolved of [problems, ["充电参数待核实","电池放电与保护参数待核实"], []]) {
    const result = await planFunctionalBlocks({} as never,text,undefined,undefined,undefined,undefined,{
      resolveModel:()=>({modelName:"mock"}),
      invoke:async (_,messages,opts)=>{
        const label=opts!.modelLabel!;
        const audit=label==="kicad_requirement_review";
        if (audit) assert.match(String(messages[0].content), /电池放电与保护参数待核实/);
        return {model:"mock",content:JSON.stringify(audit ? {...review,unresolved} : {facts:draft,blocks:[{query:"JL-17T1"}]}),
          usage:{label,model:"mock",inputTokens:1,outputTokens:1,totalTokens:2}};
      },
    });
    assert.equal(result.ir.directBattery,true);
    assert.equal(result.ir.reviewPolicy?.diagnosticOnly,true);
    assert.equal(allowProduction(true,result.ir.reviewPolicy),false);
    assert.deepEqual(result.ir.inventory?.powerPaths,powerPaths);
    assert.match(result.ir.reviewPolicy!.notes.join(), /充电截止电压.*放电能力.*保护板/);
  }
  assert.deepEqual(applyReviewPolicy(review,"strict",[],text).inventory.unresolved,problems);
  assert.equal(batteryReviewPrompt(requirement),"");
  const typeC = [battery, "Type-C 5V 输入经充电管理电路与电池保护电路充电", "电池升压 5V 给模组 VCC"].join("；");
  assert.match(batteryReviewPrompt(typeC), /充电参数待核实/);
  assert.equal(applyReviewPolicy({ ...review, unresolved: [] }, "standard", [], typeC).diagnosticOnly, true);
  assert.equal(batteryReviewPrompt(typeC + "；充电电流 500mA"), "");
  for (const other of [{...review,onboardMains:true},{...review,powerPaths:[]},
    {...review,powerDomains:review.powerDomains.slice(1)}])
    assert.deepEqual(applyReviewPolicy(other,"standard",[],text).inventory.unresolved,problems);
  const mixed = [problems[0]+"充电电压冲突","负载电流超过电芯额定值","缺少温度传感器接口"];
  const policy=applyReviewPolicy({...review,unresolved:[...problems,...mixed]},"standard",[],text);
  assert.deepEqual(policy.inventory.unresolved,mixed);
  assert.throws(()=>reviewedRequirement(resolveRequirement(draft,text),policy.inventory),/充电电压冲突/);
});

test("#103 锂电容量与充电管理同句不算充电电流，缺失升压来源仍阻断", () => {
  const charge = "Type-C 5V 输入经充电管理电路与电池保护电路充电";
  const feed = "由单节 3.7V 2000mAh 锂电池供电，配充电管理与电池保护，并用 5V 升压为舵机供电";
  const rail = "5V 轨连续 ≥2A，峰值按舵机 ≥3.5A 加灯带 ≤1A 叠加预留";
  const text = ["JL-17T1", charge, feed, rail, "模组 VCC 由 5V 轨经滤波供给，瞬时 800mA"].join("；");
  for (const capacity of ["2000mAh", "2000 mA h", "2Ah", "2 A·h"])
    assert.match(batteryReviewPrompt(text.replace("2000mAh", capacity)), /充电参数待核实/);
  for (const current of ["500mA", "0.5 A"]) assert.equal(batteryReviewPrompt(text + "；充电电流 " + current), "");
  const unresolved = ["充电参数待核实", "电池放电与保护参数待核实"];
  const review = parseInventory(JSON.stringify({kind:"digital",input:"battery",onboardMains:false,switchesMains:false,
    evidence:feed, controllers:[{model:"JL-17T1",quantity:1,match:"exact",evidence:"JL-17T1"}], interfaces:[],
    powerDomains:[{role:"input",source:"usb",voltage:5,evidence:charge}, {role:"battery",source:"battery",voltage:3.7,evidence:feed},
      {role:"regulated",voltage:5,minCurrentMa:2000,peakCurrentMa:4500,evidence:rail}],
    powerPaths:[{source:"usb",to:"battery",evidence:charge},{source:"battery",to:"controller",evidence:feed}],
    peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
    board:{},unresolved}),text);
  const checked = applyReviewPolicy(review,"standard",[],text);
  assert.deepEqual(checked.inventory.unresolved,[]);
  assert.equal(checked.diagnosticOnly,true);
  assert.equal(checked.inventory.powerDomains[2].peakCurrentMa,4500);
  assert.deepEqual(applyReviewPolicy(review,"strict",[],text).inventory.unresolved,unresolved);
  const missing = "5V 升压 DC-DC 的输入电源未明确，电池至模组的供电路径待确认";
  const incomplete = {...review,powerPaths:review.powerPaths!.slice(0,1),unresolved:[...unresolved,missing]};
  assert.deepEqual(applyReviewPolicy(incomplete,"standard",[],text).inventory.unresolved,incomplete.unresolved);
  assert.deepEqual(applyReviewPolicy({...review,unresolved:incomplete.unresolved},"standard",[],text).inventory.unresolved,[missing]);

  const peak = "5V轨峰值是否需在舵机≥3.5A与灯带≤1A之外叠加模组瞬时800mA，以及各峰值同时性待确认";
  for (const issue of [peak, "同轨负载峰值同时性待确认"]) {
    const audit = {...review, unresolved:[issue]};
    const policy = applyReviewPolicy(audit,"standard",[],text);
    assert.deepEqual(policy.inventory.unresolved,[]);
    assert.ok(policy.notes.some(note => note.includes(issue)));
    assert.equal(allowProduction(true,{mode:"standard",...policy}),false);
    assert.deepEqual(policy.inventory.powerDomains,review.powerDomains);
    assert.deepEqual(applyReviewPolicy(audit,"strict",[],text).inventory.unresolved,[issue]);
    const noPeak = {...audit, powerDomains:audit.powerDomains.map(p => ({...p,peakCurrentMa:undefined}))};
    assert.deepEqual(applyReviewPolicy(noPeak,"standard",[],text).inventory.unresolved,[issue]);
  }
  const conflicts = [peak + "，升压器已超限",peak.replace("5V", "12V"),"同轨负载峰值同时性待确认，存在短路"];
  assert.deepEqual(applyReviewPolicy({...review,unresolved:conflicts},"standard",[],text).inventory.unresolved,conflicts);
});

test("默认标准，宽松待确认只能预览，电气与主控冲突始终阻断",()=>{
  assert.equal(getHardwareSettingsSync().reviewMode,"standard");
  assert.equal(isReviewMode("off"),false);
  const plan = resolveRequirement(facts,requirement);
  for (const mode of REVIEW_MODES) {
    const result = applyReviewPolicy({...inv,unresolved:["布局偏好待确认"]},mode,[],requirement);
    assert.equal(result.diagnosticOnly,mode==="relaxed");
    assert.equal(result.inventory.unresolved.length,mode==="relaxed"?0:1);
    assert.equal(allowProduction(false,{mode,...result}),false);
    if(mode==="relaxed") assert.equal(allowProduction(true,{mode,...result}),false);
    const defaults = applyReviewPolicy({...inv,unresolved:["丝印颜色未指定","板框尺寸未指定"]},mode,[],requirement);
    assert.equal(defaults.inventory.unresolved.length, mode==="strict"?2:1);
    assert.throws(()=>reviewedRequirement(plan,{...result.inventory,controllers:[]}),/主控型号/);
    assert.throws(()=>reviewedRequirement(plan,{...result.inventory,powerPaths:[]}),/供电或充电路径/);
  }
});

test("规划漏掉必需实体按键时只补一次，拒绝同时更改供电",async()=>{
  const run = (change:boolean) => {
    let calls = 0;
    return planFunctionalBlocks({} as never,requirement+"要求实体按键。",undefined,undefined,undefined,undefined,{
      resolveModel:()=>({modelName:"mock"}),
      invoke:async (_,messages,opts)=>{
        const label=opts!.modelLabel!;
        calls++;
        const corrected = {...facts,button:"required",power:change?{...facts.power,voltage:9}:facts.power};
        const value = calls===2 ? {...inventory,peripherals:{...inventory.peripherals,button:"required"}} :
          {facts:calls===1?facts:corrected,blocks:[{query:"JL-17T1"}]};
        return {model:"mock",content:JSON.stringify(value),usage:{label,model:"mock",inputTokens:1,outputTokens:1,totalTokens:2}};
      }
    });
  };
  const result = await run(false);
  assert.equal(result.ir.facts.button,"required");
  assert.equal(result.usage.totalTokens,6);
  await assert.rejects(run(true),/按键要求不一致/);
});
