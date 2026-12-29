import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KicadLibrary } from "../src/hardware/kicadLibrary";
import { matchesController } from "../src/hardware/interfaceRequirements";
import { augmentBlocks, planFunctionalBlocks } from "../src/hardware/kicadSpecPlan";
import { controllerOptions, groundedModel, resolveControllerReference } from "../src/hardware/requirement/controllerModel";
import { lookupControllers, controllerDiagnostic } from "../src/hardware/requirement/controllerLibrary";
import { parseInventory } from "../src/hardware/requirement/inventory";
import { resolveRequirement, reviewedRequirement } from "../src/hardware/requirement/ir";
import { modelCapability } from "../src/hardware/requirement/capabilities";

// Invented identifiers are intentionally absent from the capability database.
const source = "主控：QXZ-901（B2），外接编程器。引出一路 UART，TX/RX/GND。USB 5V 输入。";
const facts = {
  controller:"@1",board:{},microphone:null,button:"unspecified",controlOutput:null,
  display:null,programming:null,speaker2P:false,uart4P:false,conflicts:[],
  power:{inputs:[{source:"usb",voltage:5,evidence:"@3"}],mains:"none",switchesMains:false,evidence:["@3"]},
  portCounts:[{type:"UART",quantity:1}],
};
const review = {
  kind:"digital",input:"usb",onboardMains:false,switchesMains:false,evidence:"@3",
  controllers:[{model:"@1",match:"exact",quantity:1,evidence:"@1"}],
  interfaces:[{owner:"@1",type:"UART",quantity:1,independent:true,ground:true,evidence:"@2"}],
  powerDomains:[{role:"input",source:"usb",voltage:5,evidence:"@3"}],
  peripherals:{microphone:"none",speaker2P:false,programming:false,displayHeader:false,button:"unspecified"},
  board:{},unresolved:[],
};

test("新型号按原文编号在规划与盲审间独立解析，无需先登记器件能力",async()=>{
  for (const name of ["QXZ-901（B2）","QXZ 901.2-I/PT","QXZ‑901+","QXZ-901#TR","QXZ-901 (PRO)"]) {
    const text=source.replace("QXZ-901（B2）",name);
    const options=controllerOptions(text);
    assert.deepEqual(Object.keys(options),["@1"]);
    assert.equal(modelCapability(options["@1"]),undefined);
    let calls=0;
    const result=await planFunctionalBlocks({} as never,text,undefined,undefined,undefined,undefined,{
      resolveModel:()=>({modelName:"fixture"}),
      invoke:async(_,messages,args)=>{
        calls++;
        const label=args!.modelLabel!;
        const input=JSON.parse(String(messages[1].content));
        assert.deepEqual(input.controllerOptions,options);
        assert.equal(input.formatError,"");
        if (label!=="kicad_plan") assert.ok(!JSON.stringify(input).includes("PLANNER_PRIVATE"));
        return {model:"fixture",content:JSON.stringify(label==="kicad_plan" ?
          {facts,blocks:[{query:"PLANNER_PRIVATE"}]} : review),
          usage:{label,model:"fixture",inputTokens:1,outputTokens:1,totalTokens:2}};
      },
    });
    assert.equal(calls,2);
    assert.equal(result.ir.interfaces.controller,options["@1"]);
    assert.equal(result.ir.inventory?.interfaces[0].owner,options["@1"]);
    assert.equal(result.ir.inventory?.controllers[0].evidence,text.split("。")[0]+"。");
    assert.equal(augmentBlocks([],text,undefined,undefined,result.ir.interfaces,result.ir)[0].minPins,1);
  }
});

test("#98 标题后的主控声明可引用原文编号，保留完整型号并排除备选项",()=>{
  const text = "离线语音小夜灯载板（2 层板，板框 ≤100×100mm）：主控为 CI-03T 离线语音模组（22 脚半孔焊盘），脚 1 VCC 由 USB 5V 输入直接供电（限值 3.6–5.5V，供电能力 >550mA），不使用外部 3.3V LDO，也不使用 3.3V 给 VCC 供电；";
  assert.deepEqual(controllerOptions("主控不使用 CI-03T。"), {});
  assert.deepEqual(controllerOptions(text), {"@1":"CI-03T"});
  assert.deepEqual(controllerOptions("示例" + text), {});
  assert.throws(() => resolveRequirement({...facts, controller:{model:"@1"}}, text), /收到 object/);
  assert.deepEqual(controllerOptions(text.replace("CI-03T", "CI-03T 或 SU-03T")), {});
  assert.deepEqual(controllerOptions(text.replace("CI-03T", "QXZ-901（B2）")), {"@1":"QXZ-901(B2)"});
});

test("保留唯一订货后缀，兼容旧模型返回的字面型号，禁止跨证据、前缀替换或任意编号",()=>{
  const plan=resolveRequirement({...facts,controller:"QXZ-901-B2"},source);
  const inv=parseInventory(JSON.stringify({...review,
    controllers:[{...review.controllers[0],model:"QXZ-901"}]}),source);
  const ir=reviewedRequirement(plan,inv);
  assert.equal(ir.interfaces.controller,"QXZ-901(B2)");
  assert.ok(matchesController({libId:"Test:QXZ-901-B2"},ir.interfaces.controller!));
  assert.ok(!matchesController({libId:"Test:QXZ-901",value:"QXZ-901(B2)"},ir.interfaces.controller!));
  assert.throws(()=>resolveRequirement({...facts,controller:"@3"},source),/编号/);
  assert.throws(()=>resolveRequirement({...facts,controller:null},source+"\n目标芯片/模组：QXZ-901（B2）"),/遗漏.*目标主控/);
  assert.throws(()=>parseInventory(JSON.stringify({...review,
    controllers:[{...review.controllers[0],evidence:"@2"}]}),source),/原文依据/);
  assert.throws(()=>resolveControllerReference("QXZ-901",controllerOptions(source+"主控：QXZ-901（B3）。")),/多个/);
  assert.deepEqual(controllerOptions("主控：QXZ-901 或 QXZ-902。不要使用 QXZ-900。"),{});
  for (const other of ["QXZ-9011","QXZ-901.2","QXZ-901+","QXZ-901-I/PT","ZZQXZ-901"])
    assert.throws(()=>groundedModel("QXZ-901","主控："+other+"。"),/原文依据/);
  assert.throws(()=>reviewedRequirement(plan,{...inv,unresolved:["负载额定电流未指定"]}),/负载额定电流/);
});

test("以本地库独立核对新型号，能分开报告符号、引脚表、封装缺失，禁止近似替代",t=>{
  const root=mkdtempSync(join(tmpdir(),"controller-lookup-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,"Demo.pretty"));
  writeFileSync(join(root,"Demo.pretty","QFN.kicad_mod"),'(footprint "QFN")');
  const part=(name:string,footprint:string,pins=true)=>
    '(symbol "'+name+'" (property "Footprint" "'+footprint+'") '+
    '(property "Description" "QXZ-999 pin compatible") '+
    (pins?'(pin power_in line (at 0 0 0) (length 2.54) (name "VDD") (number "1"))':'')+')';
  writeFileSync(join(root,"Demo.kicad_sym"),[
    "(kicad_symbol_lib (version 20251024)",part("QXZ-901-B2","Demo:QFN"),
    part("QXZ-902","Demo:Missing"),part("QXZ-903","Demo:QFN",false),part("QXZ-9999","Demo:QFN"),")",
  ].join("\n"));
  const library=new KicadLibrary({symbols:root,footprints:root});
  const requests=["QXZ-901(B2)","QXZ-902","QXZ-903","QXZ-999"].map(model=>({model,match:"exact" as const}));
  const rows=lookupControllers(requests,library);
  assert.deepEqual(rows.map(r=>r.status),["found","footprint_missing","pins_missing","symbol_missing"]);
  assert.equal(rows[0].symbol,"Demo:QXZ-901-B2");
  assert.match(controllerDiagnostic(rows[1]),/封装/);
  assert.match(controllerDiagnostic(rows[2]),/引脚/);
  assert.match(controllerDiagnostic(rows[3]),/符号/);
  assert.equal(lookupControllers(requests,null)[0].status,"library_unavailable");
});
