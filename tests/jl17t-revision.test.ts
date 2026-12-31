import { bindingGuide } from "../src/software/productjson/cloudAgentBinding";
import { buildProductManual } from "../src/software/docs/productManual";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pack } from "tar-stream";
import { gzipSync } from "node:zlib";
import { findFirmwareRow } from "../src/software/productjson/live";
import {
  openRevision,
  inheritSdk,
  tagRevision,
  locateRevision,
  type Revision,
} from "../src/software/productjson/revision";
import { getProductJsonSettings } from "../src/software/productjson/config";
import { compileProductJson, validateProductJsonDoc } from "../src/software/productjson/compile";
import { jlFeatures, patchJlSpec } from "../src/software/productjson/jlFeatures";
import { inspectFirmware } from "../src/software/productjson/verifyFirmware";

test("固件查询隔离产品、版本和同版重建", () => {
  const rows = [
    { id: 10, product_id: 2, sdk_id: 3 },
    { id: 11, product_id: 1, sdk_id: 2 },
    { id: 12, product_id: 1, sdk_id: 3 },
  ];
  assert.equal(findFirmwareRow({ data: rows }, "1", "3")?.id, 12);
  assert.equal(findFirmwareRow(rows, 1, 3, 11), null);
  assert.equal(findFirmwareRow(rows, 1, 4), null);
});

const spec = {
  product: { module: "JL-17T", name: "语音灯", language: "cn" },
  version: { date: "20261219", describe: "测试" },
  wakeup: { words: ["你好小美"], replies: ["我在"] },
  behaviors: ["打开台灯", "关闭台灯"].map((word, i) => ({
    action: i ? "TurnOff" : "TurnOn",
    trigger: ["cmd"],
    words: [word],
    reply: "好的",
    controls: [{ type: "gpio", function: "GPIO_PA09", op: "set", voltage: i ? "low" : "high" }],
  })),
};
test("联网动作映射到现有 GPIO 控制和小程序开关", async () => {
  const jl = jlFeatures("启用内置智能体，发布 MCP，16MB Flash，OTA");
  const result = await compileProductJson({ ...spec, jl });
  assert.ok(result.ok, result.errors.join());
  const cmd = JSON.parse(result.doc._ver_list[0].cmd);
  assert.equal(cmd.agent.agentserver, "enable");
  assert.deepEqual(
    cmd.agent.tools.map((a: any) => a.function.action),
    ["TurnOn", "TurnOff"],
  );
  assert.equal(cmd.mcp.is_publish, true);
  assert.equal(cmd.mcp.mcp_items[0].actions.length, 2);
  assert.equal(cmd.ota.enable, true);
  assert.throws(() => jlFeatures("开启OTA"), /16MB/);
  assert.throws(() => jlFeatures("需要屏幕表情"), /LVGL/);
  assert.throws(() => jlFeatures("纯离线，联网聊天"), /冲突/);
  assert.equal(jlFeatures("关闭智能体", jl).agent, false);
});
test("断开后按账号与会话恢复，成功版本保留为下一轮基础", async () => {
  const artifactDir = await mkdtemp(path.join(os.tmpdir(), "jlrev-"));
  const settings = { ...getProductJsonSettings(), artifactDir, user: "test" };
  const input = { settings, userId: 7, conversationId: 2, requirement: "灯" };
  try {
    const a = await openRevision(input);
    await assert.rejects(openRevision(input), /已有/);
    const rev: Revision = {
      key: a.key,
      taskId: "x",
      spec,
      doc: {},
      stage: "training",
      productId: 4,
      sdkId: 8,
    };
    await a.save(rev);
    await a.close();
    const b = await openRevision(input);
    assert.equal(b.state.pending?.sdkId, 8);
    await b.save({ ...rev, stage: "verified", firmwareId: 10 });
    await b.close();
    const c = await openRevision({ ...input, requirement: "换脚" });
    assert.equal(c.state.previous?.firmwareId, 10);
    await c.close();
    const d = await openRevision({ ...input, userId: 8 });
    assert.equal(d.state.previous, undefined);
    await d.close();
  } finally {
    await rm(artifactDir, { recursive: true, force: true });
  }
});
test("旧版 JL-17T 任务仅在音量与已编译配置一致时恢复", async () => {
  const artifactDir = await mkdtemp(path.join(os.tmpdir(), "jlrev-"));
  const settings = { ...getProductJsonSettings(), artifactDir, user: "test" };
  const voice = { language: "cn", wakeupWord: "你好小美", speaker: "lingling", welcome: "已开机" };
  const input = { settings, userId: 7, conversationId: 2, requirement: "灯", voice };
  try {
    const { doc } = await compileProductJson({ ...spec, voice: { volume: 0 } });
    const original = await openRevision(input);
    await original.save({ key: original.key, taskId: "old", spec, doc, stage: "training" });
    await original.close();
    await assert.rejects(openRevision({ ...input, voice: { ...voice, volume: 50 } }), /尚未结束/);
    await assert.rejects(openRevision({ ...input, requirement: "风扇", voice: { ...voice, volume: 0 } }), /尚未结束/);
    const resumed = await openRevision({ ...input, voice: { ...voice, volume: 0 } });
    assert.equal(resumed.key, original.key);
    await resumed.close();
  } finally {
    await rm(artifactDir, { recursive: true, force: true });
  }
});

test("继承只新建版本，拒绝覆盖已变化的父版本", async () => {
  const { doc } = await compileProductJson(spec);
  const parent: Revision = { productId: 4, sdkId: 8, key: "k", stage: "verified", taskId: "x", doc, spec };
  const rows = [{ id: 8, status: 2 }];
  const client = {
    sdkVersions: async () => ({ data: rows }),
    request: async (url: string, body: any) => {
      assert.equal(url, "/sdk/upSdkConfig");
      assert.equal(body["product[id]"], 4);
      assert.equal(body.id, 8);
      assert.equal(body.type, "new");
      assert.equal(body.cmd, doc._ver_list[0].cmd);
      return { data: 9 };
    },
  };
  assert.equal((await inheritSdk(client, parent, doc)).sdkId, 9);
  rows.unshift({ id: 10, status: 2 });
  await assert.rejects(inheritSdk(client, parent, doc), /基础版本/);
});
test("包内多版本按 SDK 定位，校验 OTA 文件头与内容", async () => {
  const { doc } = await compileProductJson({ ...spec, jl: { ota: true, flash16: true } });
  async function archive(bad: boolean, changes: Record<string, string> = {}) {
    const p = pack(),
      data: Buffer[] = [];
    const read = (async () => {
      for await (const chunk of p) data.push(chunk as Buffer);
    })();
    const fw = Buffer.alloc(110000);
    const update = Buffer.alloc(109000, 1);
    const h = Buffer.alloc(64);
    [0x414f584a, 0x00400001, 0x9fe000, 0x180000, 0xb7e000, 0x280000, update.length].forEach((x, i) =>
      h.writeUInt32LE(x, i * 4),
    );
    if (bad) h[10] = 0;
    p.entry({ name: "./jx_firm/jx_jl_ac791n.fw" }, fw);
    p.entry({ name: "./jx_firm/jx_jl_ac791n.ufw" }, fw);
    p.entry({ name: "./jx_firm/jx_jl_ac791n.fw.ota" }, Buffer.concat([h, update]));
    p.entry(
      { name: "./jx_firm/test_345.json" },
      JSON.stringify({ ...doc, _ver_list: [{ id: 2 }, { ...doc._ver_list[0], ...changes, id: 3, version: "345" }] }),
    );
    p.finalize();
    await read;
    return gzipSync(Buffer.concat(data));
  }
  const bytes = await archive(false);
  assert.match(await inspectFirmware(bytes, 345, 3, doc), /^[a-f0-9]{64}$/);
  const voice = JSON.parse(doc._ver_list[0].custom_voice);
  const custom_voice = JSON.stringify({ ...voice, volume: voice.volume === 50 ? 80 : 50 });
  await assert.rejects(inspectFirmware(await archive(false, { custom_voice }), 345, 3, doc), /固件包的音量/);
  await assert.rejects(inspectFirmware(bytes, 345, 4, doc), /不匹配/);
  await assert.rejects(inspectFirmware(await archive(true), 345, 3, doc), /OTA/);
  const cmd = JSON.parse(doc._ver_list[0].cmd);
  cmd.lvgl.lvglData.voiceChat = { enabled: true };
  await assert.rejects(inspectFirmware(await archive(false, { cmd: JSON.stringify(cmd) }), 345, 3, doc), /不一致/);
  const pin_config = JSON.stringify([{ pin: "4", function: "PWM_1L", params: { frequency: 50 } }]);
  await assert.rejects(inspectFirmware(await archive(false, { pin_config }), 345, 3, doc), /PWM/);
  await assert.rejects(inspectFirmware(Buffer.from("<html>"), 345, 3, doc));
});

test("单项修改保留其余需求并拒绝目标脚冲突", async () => {
  const pins = [
    { pin: "2", default_function: "GPIO_PA10" },
    { pin: "3", default_function: "GPIO_PA09" },
  ];
  const changed = patchJlSpec(spec, "只把PA09改成PA10，其他不变", pins);
  assert.equal(changed.behaviors[0].controls[0].function, "GPIO_PA10");
  assert.equal(spec.behaviors[0].controls[0].function, "GPIO_PA09");
  assert.deepEqual(changed.wakeup, spec.wakeup);
  assert.deepEqual(patchJlSpec(changed, "唤醒词改为你好小智", pins).behaviors, changed.behaviors);
  assert.throws(() => patchJlSpec({ ...spec, pins: [{ pin: 2 }] }, "PA09改到PA10", pins), /占用/);
});
test("LVGL 只接受已确认的接线，屏幕与控制引脚互斥", async () => {
  const jl = jlFeatures("ST7789 320×240 字幕屏幕，SDA PC10，SCL PC09，CS PC08，DC PC07");
  const { doc, ok } = await compileProductJson({ ...spec, jl });
  assert.ok(ok);
  const v = doc._ver_list[0];
  assert.equal(JSON.parse(v.cmd).lvgl.lvglData.displayConfig.sequence.length, 22);
  assert.equal(JSON.parse(v.cmd).lvgl.lvglData.voiceChat.enabled, true);
  const plain = jlFeatures("ST7789 320×240 显示屏，SDA PC10，SCL PC09，CS PC08，DC PC07，云端语音对话");
  const plainDoc = (await compileProductJson({ ...spec, jl: plain })).doc;
  assert.equal(JSON.parse(plainDoc._ver_list[0].cmd).lvgl.lvglData.voiceChat.enabled, false);
  assert.equal(JSON.parse(v.pin_config).find((p: any) => p.pin === "31").function, "LCD_CS");
  await assert.rejects(
    compileProductJson({ ...spec, jl, pins: [{ pin: "31", function: "GPIO_PC08" }] }),
    /引脚冲突/,
  );
  assert.throws(() => jlFeatures("需要 MCP"), /发布/);
});
const roundSetup = "GC9D01 160×160，SDA PC10，SCL PC09，CS PC08，DC PC07";
test("JL-17T 通用版本页：圆屏初始化、触控、4G 和中英翻译", async () => {
  const jl = jlFeatures(roundSetup + "，GST820 屏幕触控，开启4G联网，开启中英翻译");
  const result = await compileProductJson({...spec, jl});
  assert.ok(result.ok, result.errors.join());
  const v = result.doc._ver_list[0];
  const cmd = JSON.parse(v.cmd);
  const d = cmd.lvgl.lvglData;
  assert.equal(d.displayConfig["display-screen"], "gc9d01_0_71_160x160");
  assert.equal(d.displayConfig.sequence.length, 52);
  assert.equal(d.voiceChat.enabled, false);
  assert.equal(d.touch.enabled, true);
  assert.ok(result.warnings.some(w => w.includes("尚未绑定触控动作")));
  const pins = Object.fromEntries(JSON.parse(v.pin_config).map((r: any) => [r.pin,r]));
  assert.deepEqual([4,5,34,6,7].map(i => pins[i].function), ["IIC_SDA","IIC_SCL","LCD_TOUCH_INT","UART0_RX","UART0_TX"]);
  assert.equal(pins[7].params.baud_rate, 921600);
  assert.equal(cmd.lte.enable, "enable");
  const actions = JSON.parse(v.action_config);
  const ops = actions.flatMap((a: any) => a.ctrl_items).filter((c: any) => c.params.sys_type === "agent");
  assert.deepEqual(ops.map((c: any) => c.params.sys_opr), ["user_agent_set_translate_mode","user_agent_set_chat_mode"]);
  assert.deepEqual(ops[0].params.sys_args,{arg1:"1",arg2:"2"});
  const manual = buildProductManual(result.doc, {}).markdown;
  for (const label of ["GST820", "GC9D01", "921600", "在线翻译"]) assert.ok(manual.includes(label));
  cmd.lte.cqi_bad_duration = 61;
  d.voiceChat.enabled = true;
  v.cmd = JSON.stringify(cmd);
  const checked = await validateProductJsonDoc(result.doc);
  assert.match(checked.errors.join(), /cqi_bad_duration/);
  assert.match(checked.errors.join(), /不支持实时字幕/);
});

test("JL-17T 关闭选项、冲突和不支持的外设组合", async () => {
  assert.throws(() => jlFeatures(roundSetup + "，实时字幕"), /不支持平台实时字幕/);
  assert.throws(() => jlFeatures("双屏独立片选，" + roundSetup), /通用 LVGL/);
  assert.throws(() => jlFeatures("中日翻译"), /普通话/);
  assert.equal(jlFeatures("预留4G模块，三路机身触摸贴片").lte, undefined);
  assert.equal(jlFeatures("三路电容触摸贴片").touch, undefined);
  const jl = jlFeatures(roundSetup + "，GST820，4G联网，中英翻译");
  const off = jlFeatures("关闭屏幕触控，关闭4G，取消翻译", jl);
  assert.deepEqual([off.touch,off.lte,off.translate,off.display],[false,false,false,"gc9d01"]);
  await assert.rejects(compileProductJson({...spec,jl,pins:[{pin:"4",function:"PWM_1L"}]}), /引脚冲突/);
  await assert.rejects(compileProductJson({...spec,jl,behaviors:[{trigger:["uart_in"]}]}), /UART0/);
});

test("导入响应丢失时仅按唯一标记恢复", async () => {
  const { doc } = await compileProductJson(spec);
  tagRevision(doc, "task1");
  const rev: Revision = { key: "k", doc, spec, taskId: "task1", stage: "creating" };
  const rows = [{ id: 2, status: 1, version_describe: doc._ver_list[0].version_describe }];
  const client = {
    products: async () => ({ data: [{ id: 1, p_name: doc.p_name }] }),
    sdkVersions: async () => ({ data: rows }),
  };
  assert.equal((await locateRevision(client, rev)).sdkId, 2);
  rows.push({ ...rows[0], id: 3 });
  await assert.rejects(locateRevision(client, rev), /未唯一/);
});

test("内置智能体默认关闭，联网、小程序、历史开启和能力介绍都不能自动开启", async () => {
  for (const text of [
    "语音灯",
    "WiFi 联网和小程序控制",
    "模组支持哪些大模型？",
    "模组支持大模型",
    "不打开内置智能体",
    "预留智能体接口",
    "关闭智能体",
    "不需要联网聊天",
    "内置智能体默认关闭",
    "JL-17T 离线语音 + 大模型模组",
  ]) {
    const jl = jlFeatures(text, { agent: true });
    assert.equal(jl.agent, false, text);
    const { doc } = await compileProductJson({ ...spec, jl });
    const cmd = JSON.parse(doc._ver_list[0].cmd);
    assert.deepEqual(cmd.agent, { agentserver: "disable", tools: [] });
    assert.equal(cmd.iot.iotserver, "enable");
  }
  for (const text of ["开启内置智能体", "内置智能体开启"]) {
    assert.equal(jlFeatures(text).agent, true, text);
  }
});

test("云端对话走扫码绑定，平台偏好只影响交付说明", async () => {
  for (const [text, kind, label] of [
    ["接入大模型", "choose", "扫码"],
    ["需要联网聊天", "choose", "扫码"],
    ["配置百度智能体", "baidu", "百度"],
    ["使用京东智能体", "jd", "JoyInside"],
    ["关闭内置智能体，使用体验版智能体", "trial", "体验版"],
    ["开启智能体", "choose", "扫码"],
  ] as const) {
    const jl = jlFeatures(text, { agent: true });
    assert.equal(jl.agent, false);
    assert.equal(jl.binding, kind);
    const { doc, ok } = await compileProductJson({ ...spec, jl });
    assert.ok(ok);
    const cmd = JSON.parse(doc._ver_list[0].cmd);
    assert.deepEqual(cmd.agent, { agentserver: "disable", tools: [] });
    assert.equal(cmd.iot.iot_profile.ai, "enable");
    assert.equal(cmd.iot.iot_profile.wifi, "enable");
    assert.ok(!("binding" in cmd));
    const manual = buildProductManual(doc, { bindingGuide: bindingGuide(kind) });
    assert.match(manual.markdown, /智能体与龙虾/);
    assert.ok(manual.markdown.includes(label));
  }
  assert.equal(jlFeatures("修改灯的引脚", { binding: "jd" }).binding, "jd");
  assert.equal(jlFeatures("开启内置智能体").binding, undefined);
  assert.equal(jlFeatures("不用大模型").binding, undefined);
  assert.throws(() => jlFeatures("关闭小程序，使用京东智能体"), /冲突/);
  await assert.rejects(
    compileProductJson({ ...spec, jl: { binding: "baidu" }, iot: { enable: false } }),
    /扫码绑定/,
  );
});
