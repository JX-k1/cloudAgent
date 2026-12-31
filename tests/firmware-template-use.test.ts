import test from "node:test";
import assert from "node:assert/strict";
import { getProductJsonSettings } from "../src/software/productjson/config";
import { compileProductJson } from "../src/software/productjson/compile";
import { getModuleCapability, listProductJsonModules, loadProductJsonLib } from "../src/software/productjson/lib";
import { verifySelectedVoice } from "../src/software/productjson/platformVoice";
import { versionData, parseUpload } from "../src/software/firmwareTemplates/version";
import { compileVersion, firmwareVoiceOptions, materializeVersion } from "../src/software/firmwareTemplates/generate";
import { templatePinPlan } from "../src/software/firmwareTemplates/plan";
import { firmwareRef, linkedTemplateId } from "../src/software/firmwareTemplates/reference";
import { firmwareOption } from "../src/software/firmwareTemplates/registry";
import { applyBriefPinPlan, briefPinGuidance, snapshotFirmwareTemplate } from "../src/server/services/briefPins";
import { normalizeBrief } from "../src/server/services/requirementBrief";
import { resolveSoftwareBranch } from "../src/server/services/softwareBranch";
import { usesDogTemplate } from "../src/software/productjson/mechanicalDog";
import type { StoredFirmwareVersion } from "../src/software/firmwareTemplates/types";

const settings = { ...getProductJsonSettings(), live:"off" as const };
async function lamp(module = "JL-17T") {
  const lib = await loadProductJsonLib();
  const original = lib.build({product:{module,name:"语音灯"},wakeup:{words:["你好小美"],replies:["我在"]},
    voice:{volume:70,welcome:{enable:true,text:"你好主人"}},
    pins: module === "JL-17T" ? [{pin:"4",function:"PWM_1L",params:{frequency:2000}}] : [],
    behaviors:[{action:"Lamp",trigger:["cmd"],words:["打开台灯"],reply:"好的",controls:module === "JL-17T"
      ? [{type:"gpio",function:"PWM_1L",duty:60}] : [{type:"play",texts:["已开启"]}]}]});
  const data = await versionData({ name:"灯光样例",doc:original,editable:[] });
  assert.ok(data.valid,data.errors.join());
  const row: StoredFirmwareVersion = {...data,templateId:12,version:5,boundImages:[],buildStatus:"untested",
    buildMessage:"",hasPublished:true,createdAt:"2026-12-31"};
  const cap = await getModuleCapability(module);
  const target = (await listProductJsonModules()).find(m=>m.name===module)!;
  const {defaults} = firmwareVoiceOptions(row,templatePinPlan(row),target,cap);
  return {row,defaults};
}

test("关联指向发布版本，简报只引用冻结的标识和接线，不透露平台资源",async()=>{
  const {row} = await lamp();
  const option = firmwareOption(row);
  assert.equal(linkedTemplateId(option.id),12);
  assert.equal(linkedTemplateId("uploaded:12:8"),null);
  const ref = firmwareRef(row);
  const input = {input:"做一款语音灯",firmwareTemplate:ref,uploadedVersion:row};
  assert.equal(snapshotFirmwareTemplate({template_id:8,template_snapshot_json:JSON.stringify({id:8,firmwareTemplate:ref})}),ref);
  const guidance = briefPinGuidance(input);
  assert.match(guidance,/灯光样例 v5/);
  assert.doesNotMatch(guidance,/action_config|custom_voice|真机已验证/);
  const brief = normalizeBrief({id:"t1",summary:"AI 玩具桌宠狗",softwareRequirement:"用语音控制 PWM 开灯",status:"awaiting_confirmation"});
  applyBriefPinPlan(brief,input,[]);
  assert.equal(brief.pinPlan?.template,"uploaded:12:5");
  assert.equal(usesDogTemplate(brief),false);
  assert.equal((await resolveSoftwareBranch({brief})).module?.name,"JL-17T");
  assert.throws(()=>templatePinPlan(row,"PA08 改到 PC08"),/开放改线/);
  await assert.rejects(materializeVersion({...row,version:6},brief.pinPlan!),/不一致/);
});

test("语音、命令、引脚按权限修改，生成文档同步引用，原版本不变",async()=>{
  const {row,defaults} = await lamp();
  const plan = templatePinPlan(row);
  const voice = {...defaults,volume:0,wakeupWord:"你好旺仔",wakeupWords:["你好旺仔"],templateCommands:[{action:"Lamp",words:"打开灯光",reply:"开好啦"}]};
  await assert.rejects(materializeVersion(row,plan,voice),/未开放/);
  row.editable = ["volume","wakeupWord","commands","pins"];
  const plan2 = templatePinPlan(row,"PA08 改到 PC08",plan);
  const {compiled} = await compileVersion(row,plan2,{settings,userId:1,briefId:"case",voice});
  assert.ok(compiled.ok);
  verifySelectedVoice(compiled.doc,voice);
  const v = compiled.doc._ver_list[0];
  const commands = JSON.parse(v.cmd).cmdWord, actions = JSON.parse(v.action_config), pins = JSON.parse(v.pin_config);
  assert.equal(commands.find((c:any)=>c.action==="Lamp").reply,"开好啦");
  assert.equal(actions.find((a:any)=>a.action==="Lamp").word,"打开灯光");
  assert.equal(actions.find((a:any)=>a.action==="Lamp").ctrl_items[0].function,"PWM_2L");
  assert.equal(pins.find((p:any)=>p.function==="PWM_2L").params.frequency,2000);
  assert.equal(pins.find((p:any)=>p.pin==="4").function,"GPIO_PA08");
  assert.equal(JSON.parse(v.optimize_config).find((x:any)=>x[1]==="USER_AUDIO_VOL_DEF")[2],"0");
  assert.equal(JSON.parse(row.doc._ver_list[0].custom_voice).volume,70);
  assert.throws(()=>templatePinPlan(row,"",plan,[{action:"other",words:"打开灯光",reply:"好的"}]),/已有/);
  await assert.rejects(materializeVersion(row,plan,{...defaults,templateImages:{"unknown.png":"data:"}}),/锁定/);
});

test("完整保留各模组锁定字段和固件配置，不依赖在线账号",async()=>{
  for (const module of await listProductJsonModules()) {
    const {row,defaults} = await lamp(module.name);
    const {compiled} = await compileVersion(row,templatePinPlan(row),{settings,userId:1,briefId:"sample",voice:defaults});
    assert.ok(compiled.ok,module.name);
    verifySelectedVoice(compiled.doc,defaults);
    const v = compiled.doc._ver_list[0];
    for (const field of ["wakeup","action_config","cmd","var_config","ext_config","pin_config","optimize_config"])
      assert.deepEqual(JSON.parse(v[field]),JSON.parse(row.doc._ver_list[0][field]),module.name+" "+field);
  }
});

test("导入的多唤醒词模板完整回填，追加、删除和重排时复用原词信息及同步唤醒动作", async () => {
  const { row } = await lamp();
  const doc = structuredClone(row.doc), v = doc._ver_list[0];
  const wake = JSON.parse(v.wakeup);
  const second = {word:"你好小智",tips:"",piny:"ni3 hao3 xiao3 zhi4",score:"95",evaluate:"好"};
  wake.wakeupWord.push(second);
  wake.wakeupSensitive = "high";
  wake.wakeReply = ["我在", "你说"];
  v.wakeup = JSON.stringify(wake);
  const actions = JSON.parse(v.action_config);
  actions.find((a:any) => a.action === "wakeup_uni").word = "你好小美|你好小智";
  v.action_config = JSON.stringify(actions);
  const imported = await versionData({ name: row.name, doc, editable: ["wakeupWord", "wakeupSensitive", "wakeReplies"] });
  assert.ok(imported.valid, imported.errors.join());
  const saved = {...row, ...imported};
  const plan = templatePinPlan(saved);
  const module = (await listProductJsonModules()).find(m => m.name === plan.module)!;
  const { defaults } = firmwareVoiceOptions(saved, plan, module, await getModuleCapability(plan.module));
  assert.deepEqual(defaults.wakeupWords, ["你好小美", "你好小智"]);
  assert.equal(defaults.wakeupSensitive, "high");
  assert.deepEqual(defaults.wakeReplies, ["我在", "你说"]);
  const voice = {...defaults, wakeupWord:"你好小智", wakeupWords:["你好小智", "你好旺仔", "你好小狗"],
    wakeupSensitive:"low" as const, wakeReplies:["在呢", "有什么事"]};
  const { compiled } = await compileVersion(saved, plan, {settings, userId:1, briefId:"voice", voice});
  verifySelectedVoice(compiled.doc, voice);
  const updated = compiled.doc._ver_list[0], result = JSON.parse(updated.wakeup);
  assert.deepEqual(result.wakeupWord[0], second);
  assert.deepEqual(result.wakeupWord.map((w:any) => w.word), voice.wakeupWords);
  assert.equal(result.wakeupWord[1].piny, "");
  assert.equal(result.wakeupSensitive, "low");
  assert.deepEqual(result.wakeReply, voice.wakeReplies);
  assert.equal(JSON.parse(updated.action_config).find((a:any) => a.action === "wakeup_uni").word, voice.wakeupWords.join("|"));
  assert.deepEqual(JSON.parse(saved.doc._ver_list[0].wakeup), wake);

  const legacy = { language:defaults.language, speaker:defaults.speaker, volume:defaults.volume,
    welcome:defaults.welcome, wakeupWord:"你好旺仔" };
  const old = await materializeVersion({...saved,editable:["wakeupWord"]}, plan, legacy);
  const retained = JSON.parse(old._ver_list[0].wakeup);
  assert.equal(retained.wakeupWord[0].word, "你好旺仔");
  assert.deepEqual(retained.wakeupWord[1], second);
  assert.deepEqual(retained.wakeReply, wake.wakeReply);
  assert.equal(retained.wakeupSensitive, "high");
  verifySelectedVoice(old,legacy);
  await assert.rejects(materializeVersion(saved, plan, {...legacy,wakeupWord:"你好小智"}), /重复/);
});

test("唤醒词、灵敏度和回复分别受权限控制，未开放时不能通过修改第二条绕过", async () => {
  const { row, defaults } = await lamp();
  const plan = templatePinPlan(row);
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeupWords:[defaults.wakeupWord,"你好小智"]}), /未开放唤醒词/);
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeupSensitive:"high"}), /未开放唤醒灵敏度/);
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeReplies:[]}), /未开放唤醒回复/);
  const doc = await materializeVersion({...row,editable:["wakeReplies"]},plan,{...defaults,wakeReplies:[]});
  assert.deepEqual(JSON.parse(doc._ver_list[0].wakeup).wakeReply, []);
  assert.equal(doc._ver_list[0].action_config, row.doc._ver_list[0].action_config);
  row.editable = ["wakeupWord","wakeupSensitive","wakeReplies"];
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeupWords:[]}), /唤醒词/);
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeReplies:["我在", ""]}), /唤醒回复/);
  await assert.rejects(materializeVersion(row,plan,{...defaults,wakeupSensitive:"other" as any}), /唤醒灵敏度/);
});

test("模板唤醒词上限扣除免唤醒命令，生成时也按模组总数校验", async () => {
  for (const [name, limit] of [["JL-17T",10],["SU-03T",10],["CI-03T",20]] as const) {
    const { row } = await lamp(name);
    const module = (await listProductJsonModules()).find(m => m.name === name)!;
    const v = row.doc._ver_list[0];
    v.cmd = JSON.stringify({ ...JSON.parse(v.cmd), cmdReply:["打开台灯"] });
    row.editable = ["wakeupWord"];
    const plan = templatePinPlan(row);
    const { defaults, maxWakeupWords } = firmwareVoiceOptions(row, plan, module, await getModuleCapability(name));
    assert.equal(maxWakeupWords, limit - 1);
    const words = Array.from("一二三四五六七八九十甲乙丙丁戊己庚辛壬癸").slice(0,limit).map(s => "你好小" + s);
    await assert.rejects(materializeVersion(row, plan, {...defaults,wakeupWords:words,wakeupWord:words[0]}), /唤醒词/);
  }
});

test("CI 与 SU 的英文模板对每条唤醒词归一格式并去重，唤醒回复保留英文标点", async () => {
  for (const name of ["CI-03T", "SU-03T"]) {
    const target = (await listProductJsonModules()).find(m => m.name === name)!;
    const cap = await getModuleCapability(name);
    const ci = target.family === "qytl";
    const original = await compileProductJson({
      product:{ name:"Lamp", module:name, language:"en" },
      signal:ci ? { ACmodel:"V01111", dnn_level:2 } : {},
      voice:{ speaker:cap.speakers.en[0].name_pinyin },
      wakeup:{ words:["smart assistant"], replies:["Yes?"] },
      behaviors:[{ action:"Lamp", trigger:["cmd"], words:["switch on"], reply:"OK", controls:[{type:"play",texts:["Ready."]}] }],
    });
    const data = await versionData({ name:"Lamp", doc:original.doc, editable:["wakeupWord", "wakeReplies"] });
    assert.ok(data.valid,data.errors.join());
    const { row } = await lamp(name);
    const saved = {...row, ...data};
    const plan = templatePinPlan(saved);
    const { defaults } = firmwareVoiceOptions(saved, plan, target, cap);
    const voice = { ...defaults, wakeupWord:"magic speaker", wakeupWords:["magic speaker", "silver-planet"], wakeReplies:["Yes?", "Hello, I am ready."] };
    const { compiled } = await compileVersion(saved, plan, {settings,userId:1,briefId:"voice",voice});
    verifySelectedVoice(compiled.doc, voice);
    const v = compiled.doc._ver_list[0];
    const expected = ci ? ["MAGIC-SPEAKER", "SILVER-PLANET"] : ["magic speaker", "silver planet"];
    assert.deepEqual(JSON.parse(v.wakeup).wakeupWord.map((w:any) => w.word), expected);
    assert.equal(JSON.parse(v.action_config)[0].word,expected.join("|"));
    assert.deepEqual(JSON.parse(v.wakeup).wakeReply, voice.wakeReplies);
    await assert.rejects(materializeVersion(saved,plan,{...voice,wakeupWords:["magic speaker", "MAGIC-SPEAKER"]}),/重复/);
  }
});

test("真实平台空字段、未使用协议、内置字体可迁移，仍拒绝协议绑定和私有素材",async()=>{
  const {row} = await lamp();
  const doc = structuredClone(row.doc), v = doc._ver_list[0];
  v.help_config = v.study_config = '""';
  doc._protocol_ids = [42]; doc._protocol_ = [{id:42,name:"临时协议"}];
  v.comm_config=JSON.stringify({...JSON.parse(v.comm_config),protocol_ids:[42]});
  const cmd=JSON.parse(v.cmd);
  cmd.lvgl.lvglData.assets.fonts=[{id:"123",name:"16",path:"lv.font_chinese_16",value:""}];
  v.cmd=JSON.stringify(cmd);
  v.audio_config=JSON.stringify([{text:"好的",audio:"sound.mp3",size:345}]);
  const migrated=await parseUpload(doc,0);
  assert.ok(migrated.preview.valid,migrated.preview.errors.join());
  assert.doesNotMatch(JSON.stringify(migrated.doc),/临时协议|sound\.mp3/);
  assert.deepEqual((await parseUpload(migrated.doc,0)).doc,migrated.doc);
  const actions=JSON.parse(v.action_config);
  actions[1].ctrl_items[0].params.protocol={id:42};
  v.action_config=JSON.stringify(actions);
  await assert.rejects(parseUpload(doc),/私有协议/);
  await assert.rejects(parseUpload({padding:"X".repeat(4*1024*1024)}),/4 MiB/);
});
