import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getHardwareSettingsSync, isReviewMode, REVIEW_MODES } from "../src/db/hardwareSettings";
import { applyReviewPolicy, catalogEvidence } from "../src/hardware/requirement/reviewPolicy";
import { reviewedRequirement, resolveRequirement } from "../src/hardware/requirement/ir";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { allowProduction } from "../src/hardware/kicadPreview";
import { planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";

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
