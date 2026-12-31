import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildProductJsonSpec } from "../src/software/productjson/spec";
import { compileProductJson, saveProductJsonArtifacts, validateProductJsonDoc } from "../src/software/productjson/compile";
import { AI_DESK_DOG_TEMPLATE } from "../src/db/productTemplates";
import { buildProductManual } from "../src/software/docs/productManual";
import { planDog, toyImages, toyText } from "../src/software/productjson/mechanicalDog";
import { hardwarePromptFromBrief } from "../src/hardware/chatFlow";
import { checkJlProduct } from "../src/software/productjson/live";
import { firmwarePins } from "../src/hardware/firmwarePins";

const text =
  "JL-17T AI桌宠狗，本地唤醒，离线命令和云端大模型对话，5 路舵机四脚一尾，触摸短按和长按，ST7789 320×240，SDA PC10、SCL PC09、CS PH06、DC PB01，8MB Flash，暂不启用 OTA";
const brief = {
  softwareRequirement: text,
  taskName: "桌宠狗",
  hardwareRequirement: "JL-17T1",
  recommendations: [],
};
const images = [1, 2, 3].map((id) => ({
  id,
  title: id + ".png",
  url: "https://smartpi-shop-123.cos.ap-beijing.myqcloud.com/zngy/" + id + ".png",
  size: 3000,
  type: "image/png",
  width: 320,
  height: 240,
}));
const build = (requirement = text) =>
  buildProductJsonSpec({
    brief: { ...brief, softwareRequirement: requirement },
    requirement,
    module: { name: "JL-17T", pSystem: "jl_ac791n" },
    voice: {
      toyImages: images,
      speaker: "lingling",
      language: "cn",
      wakeupWord: "小狗小狗",
      welcome: "主人你好",
    },
  } as any);

test("机械小狗模板保留用户语音、五路错峰 PWM、动作、图片和独立触摸", async () => {
  const {
    compiled: { doc, ok, summary },
    spec,
  } = await build();
  assert.equal(ok, true);
  assert.equal(doc.scene_id, 2);
  assert.equal(summary.commands, 9);
  const v = doc._ver_list[0],
    cmd = JSON.parse(v.cmd),
    acts = JSON.parse(v.action_config);
  assert.deepEqual(summary.wakeupWords, ["小狗小狗"]);
  assert.equal(JSON.parse(v.pin_config).filter((x: any) => x.params.frequency === 50).length, 5);
  assert.equal(acts.find((x: any) => x.action === "tail_S").ctrl_items[0].params.duty, 7.5);
  assert.deepEqual(
    acts
      .find((x: any) => x.action === "Stand")
      .ctrl_items.slice(0, 5)
      .map((x: any) => x.delayed_time),
    [0, 40, 80, 120, 160],
  );
  assert.equal(cmd.lvgl.lvglData.assets.images.length, 3);
  assert.equal(cmd.lvgl.lvglData.voiceChat.enabled, false);
  assert.equal(cmd.iot.iot_profile.ai, "enable");
  assert.equal(JSON.parse(v.pin_config).filter((x: any) => /^PWM/.test(x.function)).length, 5);
  assert.equal(cmd.lvgl.lvglData.components.img_1.data.set_src, images[1].title);
  const frames = (action: string) =>
    acts
      .find((a: any) => a.action === action)
      .ctrl_items.filter((c: any) => c.params.sys_opr === "user_lv_img_change")
      .map((c: any) => c.params.sys_args.arg2);
  assert.deepEqual(frames("Blink"), [images[0].title, images[1].title]);
  assert.deepEqual(frames("Sleep"), [images[2].title]);
  assert.equal(cmd.agent.tools.length, 6);
  assert.equal(cmd.mcp.is_publish, false);
  assert.equal(cmd.ota.enable, false);
  assert.equal(
    (await compileProductJson({ ...spec, dog: undefined, offline: true, jl: {}, iot: { enable: false } })).doc
      .scene_id,
    1,
  );
  const mcp = await build(text + "，发布MCP");
  assert.equal(JSON.parse(mcp.compiled.doc._ver_list[0].cmd).mcp.mcp_items.length, 6);
});

test("精选桌宠狗沿用机械小狗案例的七路 PWM、屏幕、调光及无参跳转格式", async () => {
  assert.match(AI_DESK_DOG_TEMPLATE.description, /PA08、PA07.*PWM.*亮度/);
  const { compiled, spec } = await build(AI_DESK_DOG_TEMPLATE.prompt + "只做语音，不做触摸。");
  assert.equal(compiled.ok, true);
  const v = compiled.doc._ver_list[0], cmd = JSON.parse(v.cmd), actions = JSON.parse(v.action_config);
  const pins = JSON.parse(v.pin_config).filter((p: any) => /^PWM/.test(p.function));
  assert.deepEqual(pins.map((p: any) => [p.pin, p.function, p.params.frequency]), [
    ["4", "PWM_1L", 2000], ["5", "PWM_1H", 2000], ["31", "PWM_2L", 50], ["32", "PWM_2H", 50],
    ["33", "PWM_T2", 50], ["34", "PWM_4L", 50], ["35", "PWM_T3", 50],
  ]);
  assert.deepEqual(JSON.parse(v.pin_config).filter((p: any) => /^LCD|^SPI/.test(p.function))
    .map((p: any) => [p.pin, p.function]), [
      ["2", "LCD_RES"], ["20", "LCD_CS"], ["29", "SPI_SDA"], ["30", "SPI_SCL"], ["42", "LCD_DC"],
    ]);
  const controls = (name: string) => actions.find((a: any) => a.action === name).ctrl_items;
  for (const [action, fn] of Object.entries({ LF: "PWM_T3", RF: "PWM_4L", LB: "PWM_2L", RB: "PWM_2H", tail: "PWM_T2" })) {
    assert.equal(controls(action + "_S")[0].function, fn);
    assert.equal(controls(action + "_S")[0].params.duty, 7.5);
  }
  assert.deepEqual(cmd.lvgl.lvglData.voiceChat, { enabled: false, scheme: "bubble" });
  assert.equal(spec.dog.touchKey, false);
  assert.equal(cmd.iot.iot_profile.ai, "enable");
  for (const [word, op, duty, limit] of [
    ["开灯", "set", 60], ["关灯", "set", 0], ["调亮一点", "increase", 20, 100], ["调暗一点", "decrease", 20, 0],
  ] as const) {
    const { action } = cmd.cmdWord.find((c: any) => c.word === word);
    assert.ok(cmd.agent.tools.some((t: any) => t.function.action === action));
    assert.ok(cmd.iot.ui_data[0].items.some((w: any) => w.params.do_items[0].doAction === action));
    assert.deepEqual(controls(action).map((c: any) => [c.function, c.command, c.params.duty]),
      [["PWM_1L", op, duty], ["PWM_1H", op, duty]]);
    if (limit != null) for (const c of controls(action)) {
      assert.equal(c.is_condition, "1");
      assert.deepEqual(c.condition, [[c.function, "duty", limit === 100 ? "<" : ">", "val"]]);
      assert.deepEqual(c.cond_right, [{ [c.function]: limit }]);
    }
  }
  assert.deepEqual(controls("BootDog").filter((c: any) => c.actionType === "pin_out").map((c: any) => [c.function, c.params.duty]),
    [["PWM_1L", 0], ["PWM_1H", 0]]);
  for (const a of actions) {
    for (const t of a.trigger_items) assert.deepEqual(t.params.uart_in.param, []);
    for (const c of a.ctrl_items) if (c.params.sys_opr === "goto_action") assert.deepEqual(c.params.goto_args, []);
  }
  const manual = buildProductManual(compiled.doc, { toy: spec.dog }).markdown;
  assert.match(manual, /PA08、PA07 两路 2000 Hz PWM/);
  assert.match(manual, /流式语音对话界面已关闭/);
  delete controls("All_Forward")[0].params.goto_args;
  v.action_config = JSON.stringify(actions);
  assert.match((await validateProductJsonDoc(compiled.doc)).errors.join(), /goto_args/);
  assert.throws(() => checkJlProduct(compiled.doc, 2, spec.dog), /All_Forward/);
});

test("玩具只有明确要求才启用对话界面，关闭界面保留表情和云端语音", async () => {
  for (const [suffix, enabled] of [
    ["，显示开心、睡觉、眨眼等表情动画和对话字幕", false],
    ["，需求没有说要开启流式语音对话界面", false],
    ["，开启流式语音对话界面", true],
    ["，开启流式语音对话界面，关闭流式语音对话界面", false],
    ["，是否需要开启流式语音对话界面", false],
  ] as const) {
    const { compiled } = await build(text + suffix);
    const cmd = JSON.parse(compiled.doc._ver_list[0].cmd);
    assert.equal(cmd.lvgl.lvglData.voiceChat.enabled, enabled);
    assert.equal(cmd.lvgl.lvglData.assets.images.length, 3);
    assert.equal(cmd.iot.iot_profile.ai, "enable");
  }
});

test("图片不合规、重复、引脚冲突或不支持的玩具必须中止", async () => {
  assert.throws(() => planDog(text, undefined), /默认图片/);
  assert.throws(() => toyImages([images[0], images[0], images[2]]), /不同/);
  assert.throws(
    () => toyImages([...images.slice(0, 2), { ...images[2], url: "http://localhost/a.png" }]),
    /来源/,
  );
  assert.throws(() => planDog(text + "，左后腿 PA08", images), /冲突/);
  assert.throws(() => planDog(text + "，右后腿 PA07", images), /冲突/);
  assert.throws(() => planDog(text + "，后腿 PA08/PA07", images), /后腿.*冲突/);
  assert.doesNotThrow(() => planDog(text + "，后腿 PC8/PC7", images));
  assert.equal(planDog(AI_DESK_DOG_TEMPLATE.prompt + "，不要调光", images).lighting, false);
  await assert.rejects(build(text.replace("CS PH06", "CS PC08")), /屏幕片选.*冲突/);
  await assert.rejects(build(text.replace("DC PB01", "DC PC07")), /屏幕指令.*冲突/);
  await assert.rejects(build(text + "，双屏"), /模板/);
});

test("只迁移已注明按机械小狗模板默认接线的旧简报，软硬件使用同一组新引脚", () => {
  const old = {
    ...brief, summary: "AI 玩具桌宠狗", userMessage: "做固件",
    softwareRequirement: text.replace("CS PH06、DC PB01", "CS PC08 / DC PC07") +
      "。前腿 PC01/PC05，后腿 PA08/PA07，尾部 PC06，按机械小狗模板默认引脚。",
    hardwareRequirement: "JL-17T1，屏幕 CS=PC08、DC=PC07，复位 PA10。",
    constraints: ["屏幕按模板默认引脚 CS PC08 / DC PC07"],
  } as any;
  const plan = planDog(toyText(old), images);
  assert.equal(plan.lighting, true);
  const hardware = hardwarePromptFromBrief(old);
  assert.match(hardware, /CS=PH06、DC=PB01/);
  assert.doesNotMatch(hardware, /PC08|PC07/);
  assert.match(old.hardwareRequirement, /CS=PC08/);
  for (const override of [
    { userMessage: "我指定 CS PC08" }, { hardwareRequirement: "已经确定，已焊接" },
    { softwareRequirement: old.softwareRequirement.replace("按机械小狗模板默认引脚", "自定义接线") },
  ]) assert.throws(() => planDog(toyText({ ...old, ...override }), images), /冲突/);
});

test("平台回读检查场景、目标 SDK、定时器、执行精度、图片和触发", async () => {
  const {
    compiled: { doc },
    spec,
  } = await build(AI_DESK_DOG_TEMPLATE.prompt);
  const v = doc._ver_list[0];
  v.id = 22;
  checkJlProduct(doc, 2, spec.dog, 22);
  assert.throws(() => checkJlProduct(doc, 2, spec.dog, 23), /SDK/);
  assert.throws(() => checkJlProduct({ ...doc, scene_id: 1 }, 2, spec.dog), /场景/);
  const corrupt = (key: string, fn: (data: any) => void) => {
    const d = structuredClone(doc),
      ver = d._ver_list[0],
      data = JSON.parse(ver[key]);
    fn(data);
    ver[key] = JSON.stringify(data);
    assert.throws(() => checkJlProduct(d, 2, spec.dog, 22));
  };
  corrupt("pin_config", (p) => (p.find((x: any) => x.pin === "4").params.frequency = 50));
  corrupt("pin_config", (p) => (p.find((x: any) => x.pin === "32").params.frequency = 2000));
  corrupt("cmd", (c) => (c.lvgl.lvglData.voiceChat.enabled = true));
  corrupt("action_config", (a) => (a.find((x: any) => x.action === "BrightnessUp").ctrl_items[1].command = "decrease"));
  corrupt("action_config", (a) => (a.find((x: any) => x.action === "LF_F").trigger_items[0].params = []));
  corrupt("ext_config", (x) => (x.timers = []));
  corrupt("cmd", (c) => (c.lvgl.lvglData.assets.images = []));
  corrupt("action_config", (a) => (a.find((x: any) => x.action === "tail_S").ctrl_items[0].params.duty = 7));
  corrupt("action_config", (a) => (a.find((x: any) => x.action === "KeyUp").trigger_items = []));
  corrupt(
    "action_config",
    (a) => (a.find((x: any) => x.action === "Sit").ctrl_items[1].params.sys_args.arg1 = "bad"),
  );
});

test("硬件仅读取本简报已完成版本的锁定表，拒绝产物漂移", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "dog-plan-"));
  const prev = process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR;
  process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR = dir;
  try {
    const record: any = { brief, taskId: "toytest", executionStatus: "running" };
    await assert.rejects(firmwarePins(record), /先完成/);
    record.executionStatus = "completed";
    await assert.rejects(firmwarePins(record), /缺少共享/);
    const { compiled, spec } = await build(AI_DESK_DOG_TEMPLATE.prompt);
    await saveProductJsonArtifacts({ taskId: record.taskId, spec, doc: compiled.doc, report: compiled });
    const prompt = await firmwarePins(record);
    assert.match(prompt, /左后腿 PC08 \/ 焊盘 6/);
    assert.match(prompt, /右后腿 PC07 \/ 焊盘 7/);
    assert.match(prompt, /屏幕片选 PH06 \/ 焊盘 34/);
    assert.match(prompt, /屏幕指令 PB01 \/ 焊盘 12/);
    assert.match(prompt, /PA08 \/ 焊盘 27 \/ PWM_1L/);
    assert.match(prompt, /PA07 \/ 焊盘 28 \/ PWM_1H/);
    assert.match(prompt, /调光 PWM 2000 Hz/);
    await appendFile(path.join(dir, record.taskId, "product.json"), " ");
    await assert.rejects(firmwarePins(record), /不一致/);
  } finally {
    if (prev === undefined) delete process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR;
    else process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR = prev;
    await rm(dir, { recursive: true, force: true });
  }
});

test("在线导入后回读场景不一致时绝不提交训练", async () => {
  const { runProductJsonLive } = await import("../src/software/productjson/live");
  const { loadProductJsonLib } = await import("../src/software/productjson/lib");
  const { getProductJsonSettings } = await import("../src/software/productjson/config");
  const { validateProductJsonDoc } = await import("../src/software/productjson/compile");
  const {
    compiled: { doc },
    spec,
  } = await build();
  const settings = getProductJsonSettings();
  const lib = await loadProductJsonLib(settings);
  const wrong = { ...doc, scene_id: 1 };
  assert.equal((await validateProductJsonDoc(wrong)).ok, false);
  const original = lib.LiveClient;
  const events: string[] = [];
  try {
    lib.LiveClient = class {
      async login() {}
      async scenes() {
        return [{ id: 2, name: "大模型" }];
      }
      async modules() {
        return [{ id: 52, p_system: "jl_ac791n" }];
      }
      async importProduct() {
        events.push("import");
        return { productId: 321, sdkId: 22 };
      }
      async exportProduct() {
        events.push("read");
        return wrong;
      }
      async generateSdk() {
        events.push("train");
        throw Error("禁止提交");
      }
    };
    await assert.rejects(
      runProductJsonLive({
        settings,
        doc,
        revision: { spec, doc, key: "test", taskId: "mock", stage: "ready" },
      }),
      /场景/,
    );
    assert.deepEqual(events, ["import", "read"]);
  } finally {
    lib.LiveClient = original;
  }
});

test("跨轮只改唤醒词时保留上一版动作、引脚和表情绑定", async () => {
  const { spec: previous, compiled: first } = await build();
  const requirement = "只把唤醒词改为你好旺仔";
  const { compiled: next } = await buildProductJsonSpec({
    brief: { ...brief, softwareRequirement: requirement },
    requirement,
    previous,
    module: { name: "JL-17T", pSystem: "jl_ac791n" },
  } as any);
  assert.deepEqual(next.summary.wakeupWords, ["你好旺仔"]);
  assert.equal(next.doc._ver_list[0].pin_config, first.doc._ver_list[0].pin_config);
  assert.equal(next.doc._ver_list[0].cmd, first.doc._ver_list[0].cmd);
  assert.deepEqual(
    JSON.parse(next.doc._ver_list[0].action_config).slice(1),
    JSON.parse(first.doc._ver_list[0].action_config).slice(1),
  );
});

test("追加生气图后保留三张原图，语音和小程序触发 3 秒后恢复，纯语音不分配触摸键", async () => {
  const requirement =
    text.replace("触摸短按和长按", "不做触摸输入，PA09 不分配触摸功能") + "。给小狗加上生气的表情图";
  const angry = { ...images[0], id: 4, title: "angry.png", url: images[0].url.replace("1.png", "angry.png") };
  const all = [...images, angry];
  assert.throws(() => planDog(requirement, images), /图片/);
  const {
    compiled: { doc, ok },
    spec,
  } = await buildProductJsonSpec({
    brief: { ...brief, softwareRequirement: requirement },
    requirement,
    module: { name: "JL-17T", pSystem: "jl_ac791n" },
    voice: {
      toyImages: all,
      language: "cn",
      speaker: "lingling",
      wakeupWord: "小狗小狗",
      welcome: "主人你好",
    },
  } as any);
  assert.equal(ok, true);
  const v = doc._ver_list[0],
    cmd = JSON.parse(v.cmd),
    acts = JSON.parse(v.action_config);
  assert.deepEqual(
    cmd.lvgl.lvglData.assets.images.map((x: any) => x.title),
    all.map((x) => x.title),
  );
  assert.equal(cmd.cmdWord.find((x: any) => x.action === "Angry").word.split("|")[0], "生气");
  assert.ok(cmd.agent.tools.some((x: any) => x.function.action === "Angry"));
  assert.ok(cmd.iot.ui_data[0].items.some((x: any) => x.params.name === "生气"));
  const frames = acts
    .find((a: any) => a.action === "Angry")
    .ctrl_items.filter((x: any) => x.params.sys_opr === "user_lv_img_change");
  assert.deepEqual(
    frames.map((x: any) => [x.params.sys_args.arg2, x.delayed_time]),
    [
      ["angry.png", 0],
      ["2.png", 3000],
    ],
  );
  assert.ok(!acts.some((a: any) => a.action.startsWith("Key")));
  assert.ok(!JSON.parse(v.pin_config).some((x: any) => x.function === "GPIO_PA09" && x.params.mode === "in"));
  frames[0].params.sys_args.arg2 = "1.png";
  v.action_config = JSON.stringify(acts);
  assert.throws(() => checkJlProduct(doc, 2, spec.dog), /Angry/);
});

test("按用户最终列表编译 1、5、20 张，删除或改名后不再引用旧图", async () => {
  const requirement = text + "，给小狗加上生气的表情图";
  for (const count of [1, 5, 20]) {
    const slots = [
      { key: "normal", label: "日常" },
      { key: "angry", label: "生气" },
      { key: "sleep", label: "睡觉" },
      { key: "face4", label: "害羞" },
      { key: "face5", label: "惊讶" },
      ...Array.from({ length: 15 }, (_, i) => ({
        key: "face" + (i + 6),
        label: "测试" + String.fromCharCode(0x4e00 + i),
      })),
    ].slice(0, count);
    const all = slots.map(({ key }, i) => ({
      ...images[0],
      id: i + 1,
      title: key + ".png",
      url: images[0].url.replace("1.png", key + ".png"),
    }));
    const {
      compiled: { doc, ok },
    } = await buildProductJsonSpec({
      brief: { ...brief, softwareRequirement: requirement },
      requirement,
      module: { name: "JL-17T", pSystem: "jl_ac791n" },
      voice: {
        toySlots: slots,
        toyImages: all,
        language: "cn",
        speaker: "lingling",
        wakeupWord: "小狗小狗",
        welcome: "主人你好",
      },
    } as any);
    assert.equal(ok, true);
    const v = doc._ver_list[0],
      cmd = JSON.parse(v.cmd),
      acts = JSON.parse(v.action_config);
    assert.equal(cmd.lvgl.lvglData.assets.images.length, count);
    const refs = acts
      .flatMap((x: any) => x.ctrl_items)
      .filter((x: any) => x.params.sys_opr === "user_lv_img_change")
      .map((x: any) => x.params.sys_args.arg2);
    assert.deepEqual(new Set(refs), new Set(all.map((x) => x.title)));
    assert.equal(
      acts.some((x: any) => x.action === "Angry"),
      count > 1,
    );
    assert.ok(!acts.some((x: any) => ["Blink", "AutoBlink"].includes(x.action)));
    assert.ok(!cmd.agent.tools.some((x: any) => x.function.action === "Blink"));
    if (count > 1) assert.ok(cmd.cmdWord.some((x: any) => x.word === "显示惊讶"));
  }
});
