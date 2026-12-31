import { strict as assert } from "node:assert";
import { test } from "node:test";
import { bindFirmwareImages, parseFirmwareTemplate } from "../src/software/firmwareTemplates/import";
import { listProductJsonModules, loadProductJsonLib } from "../src/software/productjson/lib";
import { AI_DESK_DOG_TEMPLATE } from "../src/db/productTemplates";
import { buildProductJsonSpec } from "../src/software/productjson/spec";

async function plain(module = "CI-03T") {
  const lib = await loadProductJsonLib();
  return lib.build({
    product: { name: "语音灯", module }, version: { date: "20261231" },
    wakeup: { words: ["你好小美"], replies: ["我在"] },
    behaviors: [{ action: "Light", trigger: ["cmd"], words: ["开灯"], reply: "灯已打开",
      controls: [{ type: "play", texts: ["好的"] }] }],
  });
}

function image(id: number) {
  return { id, title: `dog${id}.png`, type: "image/png", width: 320, height: 240, size: 3000,
    url: `https://smartpi-shop-123.cos.ap-beijing.myqcloud.com/zngy/sample/dog${id}.png` };
}

async function dog() {
  const requirement = AI_DESK_DOG_TEMPLATE.prompt + "，需要独立触摸键，发布 MCP";
  const { compiled } = await buildProductJsonSpec({
    brief: { taskName: "AI 玩具桌宠狗", softwareRequirement: requirement },
    requirement, module: { name: "JL-17T", pSystem: "jl_ac791n" },
    voice: { language: "cn", speaker: "lingling", wakeupWord: "小狗小狗", welcome: "你好主人", volume: 0,
      toyImages: [1, 2, 3].map(image) },
  } as any);
  return compiled.doc;
}

test("固件模板可解析所有已支持模组的标准产品 JSON，默认 GPIO 不列为已分配", async () => {
  for (const module of await listProductJsonModules()) {
    const original = await plain(module.name);
    const { doc, preview } = await parseFirmwareTemplate(original, 0);
    assert.ok(preview.valid, `${module.name} ${preview.errors.join()}`);
    assert.equal(preview.summary.module, module.name);
    assert.equal(preview.summary.productName, "语音灯");
    assert.deepEqual(preview.summary.wakeupWords, ["你好小美"]);
    assert.equal(preview.summary.wakeupSensitive, "middle");
    assert.deepEqual(preview.summary.wakeReplies, ["我在"]);
    assert.deepEqual(preview.summary.commands, [{action:"Light", words:"开灯", reply:"灯已打开"}]);
    assert.ok(!preview.summary.pins.some((p) => p.fn.startsWith("GPIO")));
    assert.equal(doc._ver_list[0].status, 1);
    const again = await parseFirmwareTemplate(doc, 0);
    assert.deepEqual(again.doc, doc);
    assert.deepEqual(again.preview.summary, preview.summary);
  }
});

test("模板支持关闭唤醒回复，拒绝未知灵敏度或过量回复", async () => {
  const original = await plain();
  const v = original._ver_list[0];
  const wake = JSON.parse(v.wakeup);
  v.wakeup = { ...wake, wakeupSensitive:"low", wakeReply:[] };
  const { preview } = await parseFirmwareTemplate(original, 0);
  assert.ok(preview.valid, preview.errors.join());
  assert.deepEqual(preview.summary.wakeReplies, []);
  assert.equal(preview.summary.wakeupSensitive, "low");
  v.wakeup = { ...wake, wakeupSensitive:"max", wakeReply:Array(6).fill("我在") };
  const bad = await parseFirmwareTemplate(original, 0);
  assert.equal(bad.preview.valid, false);
  assert.match(bad.preview.errors.join(), /唤醒灵敏度/);
  assert.match(bad.preview.errors.join(), /唤醒回复/);
});

test("多版本导出只导入选中版本并清理标识、未知字段、内嵌账号数据及下载地址", async () => {
  const input = await plain("JL-17T");
  const v = input._ver_list[0];
  const secret = "must_not_be_saved";
  Object.assign(input, { id: 77, u_id: 78, from_tag: secret, customData: secret });
  Object.assign(v, { id: 44, u_id: 45, p_id: 46, status: 2, appkey: secret, sign: secret, secret,
    fail_reason: secret, download_url: "https://example.org/" + secret });
  v.comm_config = JSON.parse(v.comm_config);
  v.comm_config.wifi.ap_passwd = secret;
  v.comm_config.ble.adv_data = secret;
  v.cmd = JSON.parse(v.cmd);
  Object.assign(v.cmd.iot.iot_profile, { id: secret, access: [{id: secret}], authorization: secret, email: secret });
  v.cmd.agent.secret = secret;
  v.cmd.agent.remark = "https://example.org/" + secret;
  v.cmd.cmdWord[0].internalNote = secret;
  v.cmd.lvgl.lvglData.settings.output.path = secret;
  v.cmd.lvgl.lvglData.author = secret;
  input._ver_list.unshift({version:"20261230001", cmd: "bad block " + secret});
  const original = structuredClone(input);
  const result = await parseFirmwareTemplate(input, 1);
  assert.deepEqual(input, original);
  assert.equal(result.doc._ver_list.length, 1);
  assert.equal(result.preview.valid, true);
  assert.deepEqual(result.preview.versions, ["20261230001", "20261231001"]);
  assert.equal(result.preview.summary.sourceVersion, "20261231001");
  assert.doesNotMatch(JSON.stringify(result), /must_not_be_saved|https?:\/\//);
  assert.ok(!("id" in result.doc));
  assert.ok(!("id" in result.doc._ver_list[0]));
  assert.equal(JSON.parse(result.doc._ver_list[0].comm_config).wifi.ap_passwd, "");
  await assert.rejects(parseFirmwareTemplate(input, 0), (e: Error) => !e.message.includes(secret));
  await assert.rejects(parseFirmwareTemplate(input, -1), /选择.*版本/);
  await assert.rejects(parseFirmwareTemplate(input, 2), /选择.*版本/);
  await assert.rejects(parseFirmwareTemplate({name:"普通模板"}, 0), /智能公元/);
  await assert.rejects(parseFirmwareTemplate({...input, _p_system_: "yzs1"}, 1), /模组/);
});

test("桌宠保留动作、变量、计时、控件和工具，图片按名称重绑且不重复替换", async () => {
  const source = await dog();
  const v = source._ver_list[0];
  const original = JSON.parse(v.action_config);
  const legacy = structuredClone(original);
  const caller = legacy.find((a: any) => a.action === "All_Forward");
  delete caller.ctrl_items[0].params.goto_args;
  v.action_config = JSON.stringify(legacy);
  const {doc, preview} = await parseFirmwareTemplate(source,0);
  assert.ok(preview.valid, preview.errors.join());
  assert.match(preview.warnings.join(), /goto_args/);
  const {summary} = preview;
  assert.equal(summary.module, "JL-17T");
  assert.equal(summary.pins.length, 15);
  assert.deepEqual(summary.pins.find((p) => p.port === "PC08"), {
    id: "pin31", label: "左后腿", pin: "31", port: "PC08", pad: 6, fn: "PWM_2L", frequency: 50,
  });
  assert.equal(summary.pins.find((p) => p.port === "PA08")?.frequency, 2000);
  assert.equal(summary.voiceChat, false);
  assert.equal(summary.volume, 0);
  assert.equal(summary.welcome, "你好主人");
  assert.ok(summary.variables.includes("PressState"));
  assert.ok(summary.timers.includes("Hold"));
  assert.ok(summary.tools.includes("Stand") && summary.mcp && summary.iot);
  assert.ok(summary.properties.includes("站立"));
  assert.equal(summary.actions.find((x) => x.action === "BrightnessUp")?.conditions, 2);
  assert.deepEqual(JSON.parse(doc._ver_list[0].action_config), original);
  const cmd = JSON.parse(doc._ver_list[0].cmd);
  assert.deepEqual(cmd.lvgl.lvglData.assets.images[0], {title: "dog1.png", type: "image/png", width: 320, height: 240});
  assert.equal(cmd.lvgl.lvglData.components.img_1.id, "img_1");
  assert.equal(cmd.lvgl.lvglData.displayConfig.sequence[0].id, "node_1");
  assert.doesNotMatch(JSON.stringify(doc), /https?:\/\//);
  const second = await parseFirmwareTemplate(doc, 0);
  assert.deepEqual(second.doc, doc);
  assert.equal(second.preview.valid, true);
  assert.throws(() => bindFirmwareImages(doc, {}), /绑定/);
  const bound = bindFirmwareImages(doc, {"dog1.png":image(2), "dog2.png":image(1), "dog3.png":image(9)});
  assert.equal(JSON.parse(bound._ver_list[0].cmd).lvgl.lvglData.components.img_1.data.set_src,"dog1.png");
  const acts = JSON.parse(bound._ver_list[0].action_config);
  assert.equal(acts.find((a:any)=>a.action==="Blink").ctrl_items[0].params.sys_args.arg2,"dog2.png");
  assert.equal(acts.find((a:any)=>a.action==="Sleep").ctrl_items[1].params.sys_args.arg2,"dog9.png");
  assert.deepEqual(second.doc, doc);
});

test("无效图片、非 JL 图片源和 PWM 时钟冲突阻止发布，重复解析仍被阻止", async () => {
  const input = await dog(), v = input._ver_list[0];
  const cmd = JSON.parse(v.cmd);
  const images = cmd.lvgl.lvglData.assets.images;
  images[0].width = 64;
  images[1].type = "image/jpeg";
  images[2].title = images[1].title;
  v.cmd = JSON.stringify(cmd);
  const pins = JSON.parse(v.pin_config);
  pins.find((p:any) => p.pin === "4").params.frequency = 50;
  v.pin_config = JSON.stringify(pins);
  const result = await parseFirmwareTemplate(input, 0);
  for (const {preview} of [result, await parseFirmwareTemplate(result.doc,0)]) {
    assert.equal(preview.valid,false);
    const issues = preview.errors.join();
    for (const pattern of [/320×240/, /PNG/, /重复/, /频率冲突/, /未声明/]) assert.match(issues,pattern);
  }
  const ci = await plain();
  const ciCmd = JSON.parse(ci._ver_list[0].cmd);
  ciCmd.lvgl = {lvglData: {assets:{images:[image(1)]}}};
  ci._ver_list[0].cmd = JSON.stringify(ciCmd);
  assert.match((await parseFirmwareTemplate(ci,0)).preview.errors.join(), /仅 JL-17T/);
});

test("不允许因脱敏丢失账号专有功能后继续发布", async () => {
  const input = await plain("JL-17T");
  await assert.rejects(parseFirmwareTemplate({...input, _protocol_ids:[33]},0),/协议/);
  for (const key of ["protocol_ids", "links", "trans_rules"]) {
    const bad = structuredClone(input);
    bad._ver_list[0].comm_config = JSON.stringify({[key]: ["external"]});
    await assert.rejects(parseFirmwareTemplate(bad,0),/通信链接/);
  }
  input._ver_list[0].audio_config = '[{"file_id":77}]';
  await assert.rejects(parseFirmwareTemplate(input,0),/音频/);
});
