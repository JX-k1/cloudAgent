import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createPinia } from "pinia";
import { createRenderer, createSSRApp, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { templateVoiceChanges, readFirmwareReplacement } = await vite.ssrLoadModule("/src/composables/useVoicePreference.ts");
const { default: Dialog } = await vite.ssrLoadModule("/src/components/VoiceConfigDialog.vue");
const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");

function makeOptions(editable = []) {
  return {
    required: true,
    module: { name: "JL-17T", languages: ["cn", "en"] },
    defaults: { language: "cn", wakeupWord: "", speaker: "", volume: 0, welcome: "" },
    groups: { cn: { wakeWords: ["普通预设"], speakers: [], welcomes: ["普通欢迎语"] } },
    firmware: {
      name: "桌面宠物", version: 3, editable,
      commands: [
        { action: "Light", words: "开灯", reply: "灯已打开" },
        { action: "Close", words: "关灯", reply: "" },
      ],
      images: [{ title: "test.png", width: 320, height: 240 }],
    },
  };
}

function wakeOptions(editable) {
  const options = makeOptions(editable);
  if (!editable) delete options.firmware;
  options.module.family = "qytl";
  options.module.name = "CI-03T";
  options.maxWakeupWords = 3;
  const speaker = { pinyin: "xiaoying", name: "小英" };
  options.groups = {
    cn: { wakeWords: ["你好小美", "你好小智", "你好小云"], wakeReplies: ["我在"], speakers: [speaker], welcomes: ["已开机"] },
    en: { wakeWords: ["SMART-ASSISTANT"], wakeReplies: ["I am here."], speakers: [speaker], welcomes: ["Ready."] },
  };
  options.defaults = { ...options.defaults, wakeupWord: "你好小美", wakeupWords: ["你好小美", "你好小智"],
    wakeupSensitive: "low", wakeReplies: ["我在", "你说"], speaker: "xiaoying", welcome: "已开机" };
  return options;
}

function setupDialog(t, options) {
  const submitted = [];
  let state;
  const renderer = createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {},
  });
  const app = renderer.createApp({
    setup() {
      state = Dialog.setup({ open: true, options }, {
        expose() {}, emit(event, voice) { if (event === "submit") submitted.push(voice); },
      });
      return () => null;
    },
  });
  app.provide(ssrContextKey, {});
  app.mount({});
  t.after(() => app.unmount());
  return { state, submitted };
}

test("普通简报支持多条候选、自定义唤醒词、灵敏度和删除全部回复", async t => {
  const options = wakeOptions();
  const html = await renderToString(createSSRApp(Dialog, { open: true, options }));
  assert.match(html, /添加唤醒词/);
  assert.match(html, /唤醒词 2/);
  assert.match(html, /唤醒灵敏度/);
  assert.match(html, /唤醒回复 2/);
  const { state, submitted } = setupDialog(t, options);
  state.chooseWake("你好小美");
  await state.addWakeField("word");
  state.chooseWake("你好小云");
  await state.addWakeField("word");
  state.wakeWords.value[2] = " 小狗旺仔 ";
  await state.addWakeField("word");
  assert.equal(state.wakeWords.value.length, 3);
  state.wakeupSensitive.value = "high";
  state.wakeReplies.value.splice(0);
  await state.submit();
  assert.equal(submitted[0].wakeupWord, "你好小智");
  assert.deepEqual(submitted[0].wakeupWords, ["你好小智", "你好小云", "小狗旺仔"]);
  assert.deepEqual(submitted[0].wakeReplies, []);
  assert.equal(submitted[0].wakeupSensitive, "high");
  assert.deepEqual(options.defaults, wakeOptions().defaults);
});

test("模板唤醒词、灵敏度、回复独立授权，恢复时不丢第二个词和多条回复", async t => {
  const options = wakeOptions(["wakeReplies"]);
  const html = await renderToString(createSSRApp(Dialog, { open: true, options }));
  assert.match(html, /你好小美、你好小智/);
  assert.match(html, /唤醒灵敏度<\/dt><dd[^>]*>低/);
  assert.doesNotMatch(html, /添加唤醒词/);
  const { state, submitted } = setupDialog(t, options);
  state.wakeWords.value.pop();
  state.wakeupSensitive.value = "high";
  state.wakeReplies.value = [" 好的 ", "听着呢"];
  await state.submit();
  assert.deepEqual(submitted[0].wakeupWords, options.defaults.wakeupWords);
  assert.equal(submitted[0].wakeupSensitive, "low");
  assert.deepEqual(submitted[0].wakeReplies, ["好的", "听着呢"]);
  state.resetToDefaults();
  assert.deepEqual(state.wakeWords.value, options.defaults.wakeupWords);
  assert.deepEqual(state.wakeReplies.value, options.defaults.wakeReplies);
  const changes = templateVoiceChanges(wakeOptions(["wakeupWord", "wakeupSensitive"]),
    { ...options.defaults, wakeupWords: ["小美同学"], wakeupSensitive: "high", wakeReplies: [] }, [], new Map());
  assert.equal(changes.wakeupWord, "小美同学");
  assert.equal(changes.wakeupSensitive, "high");
  assert.deepEqual(changes.wakeReplies, options.defaults.wakeReplies);
});

test("切换语言后替换默认词和回复，校验每个条目和英文归一化后的重复", async t => {
  for (const family of ["qytl", "yzs"]) {
    const options = wakeOptions();
    options.module.family = family;
    const { state, submitted } = setupDialog(t, options);
    state.switchLanguage("en");
    assert.deepEqual(state.wakeReplies.value, ["I am here."]);
    state.wakeWords.value.push("Smart assistant");
    await state.submit();
    assert.match(state.errors.value.join(), /重复/);
    state.wakeWords.value[1] = "Magic speaker";
    for (const bad of ["", "hello|ok", "第一个", "hi!", "no2", "a".repeat(501)]) {
      state.wakeReplies.value = ["I am here.", bad];
      await state.submit();
      assert.match(state.errors.value.join(), /第 2 条唤醒回复/);
    }
    assert.equal(submitted.length, 0);
    state.wakeReplies.value = ["Yes?"];
    await state.submit();
    assert.deepEqual(submitted[0].wakeupWords, family === "qytl" ? ["SMART-ASSISTANT", "MAGIC-SPEAKER"] : ["SMART ASSISTANT", "Magic speaker"]);
    state.switchLanguage("cn");
    assert.deepEqual(state.wakeWords.value, ["你好小美"]);
    assert.deepEqual(state.wakeReplies.value, ["我在"]);
  }
});

test("旧版单唤醒词可以继续提交，中文无效词和第六条回复被拦截", async t => {
  const options = wakeOptions();
  delete options.defaults.wakeupWords;
  delete options.defaults.wakeReplies;
  delete options.defaults.wakeupSensitive;
  const { state, submitted } = setupDialog(t, options);
  await state.submit();
  assert.deepEqual(submitted[0].wakeupWords, [options.defaults.wakeupWord]);
  assert.equal(submitted[0].wakeupSensitive, "middle");
  assert.deepEqual(submitted[0].wakeReplies, ["我在"]);
  for (const bad of ["", "你", "小美2", "你，好", "hello"]) {
    state.wakeWords.value = ["你好小美", bad];
    await state.submit();
    assert.match(state.errors.value.join(), /第 2 条唤醒词/);
  }
  state.wakeWords.value.pop();
  state.wakeReplies.value = Array(5).fill("我在");
  await state.addWakeField("reply");
  assert.equal(state.wakeReplies.value.length, 5);
  state.wakeReplies.value.push("您好");
  await state.submit();
  assert.match(state.errors.value.join(), /最多 5 条/);
  assert.equal(submitted.length, 1);
});

test("模板仅余一个唤醒词名额时，仍可切换候选词，回复保持模板锁定值", async t => {
  const options = wakeOptions(["wakeupWord"]);
  options.defaults.wakeupWords = ["你好小美"];
  options.maxWakeupWords = 1;
  const { state, submitted } = setupDialog(t, options);
  state.chooseWake("你好小云");
  await state.addWakeField("word");
  await state.submit();
  assert.deepEqual(submitted[0].wakeupWords, ["你好小云"]);
  assert.equal(submitted[0].wakeupWord, "你好小云");
  assert.deepEqual(submitted[0].wakeReplies, options.defaults.wakeReplies);
});

test("固定模板保留默认空值、静音和语言，不显示可变数量表情或允许换图", async () => {
  const options = { ...makeOptions(), toyFacesEnabled: true };
  const html = await renderToString(createSSRApp(Dialog, { open: true, options }));
  assert.match(html, /桌面宠物.*第 3 版/);
  assert.match(html, /未启用/);
  assert.match(html, /0%/);
  assert.match(html, /test\.png/);
  assert.doesNotMatch(html, /普通预设|普通欢迎语|English|小狗表情|添加图片|换图/);
  const result = templateVoiceChanges(options, { language: "en", wakeupWord: "错误", speaker: "other", volume: 88,
    welcome: "覆盖", toySlots: [1], toyImages: [2] }, [], new Map([["test.png", "file"]]));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), options.defaults);
});

test("允许编辑的字段及原动作可修改，未修改的命令和取消替换的图片不回传", async () => {
  const options = makeOptions(["volume", "images", "commands"]);
  const html = await renderToString(createSSRApp(Dialog, { open: true, options }));
  assert.match(html, /换图/);
  assert.match(html, /vc-volume/);
  assert.doesNotMatch(html, /普通预设|添加图片|小狗表情|English/);
  const changed = structuredClone(options.firmware.commands);
  changed[1].words = "关一下灯 | 关闭灯光";
  const replacements = new Map([["test.png", "data:image/png;base64,YQ=="]]);
  const edits = templateVoiceChanges(options, { ...options.defaults, volume: 47 }, changed, replacements);
  assert.equal(edits.volume, 47);
  assert.deepEqual(edits.templateCommands, [{action: "Close", words: "关一下灯|关闭灯光", reply: ""}]);
  assert.deepEqual(edits.templateImages, Object.fromEntries(replacements));
  replacements.clear();
  const original = templateVoiceChanges(options, options.defaults, options.firmware.commands, replacements);
  assert.ok(!("templateCommands" in original) && !("templateImages" in original));
  assert.equal(options.firmware.commands[1].words, "关灯");
});

test("不允许新增图片、未知动作、超长回复和空命令词", () => {
  const options = makeOptions(["commands", "images"]);
  const commands = structuredClone(options.firmware.commands);
  const submit = () => templateVoiceChanges(options, options.defaults, commands, new Map());
  assert.throws(() => templateVoiceChanges(options, options.defaults, [...commands, commands[0]], new Map()), /命令列表/);
  assert.throws(() => templateVoiceChanges(options, options.defaults, commands, new Map([["new.png", "data"]])), /图片列表/);
  commands[0].reply = "好".repeat(201);
  assert.throws(submit, /200/);
  commands[0].reply = "";
  commands[0].words = "开灯| |点亮";
  assert.throws(submit, /命令词/);
  commands[0].action = "Unknown";
  assert.throws(submit, /命令列表/);
});

test("替换图解码前校验格式、字节上限和分辨率", async () => {
  const png = (bytes) => new File([bytes], "sample.png", { type: "image/png" });
  await assert.rejects(readFirmwareReplacement(new File(["x"], "x.jpg", {type:"image/jpeg"})), /PNG/);
  await assert.rejects(readFirmwareReplacement(png(new Uint8Array(400001))), /400 KB/);
  await assert.rejects(readFirmwareReplacement(png(new Uint8Array(8))), /320/);
  const header = Buffer.from("89504e470d0a1a0a0000000d494844520000014000000001", "hex");
  await assert.rejects(readFirmwareReplacement(png(header)), /320/);
});

test("软件确认和重试只为实际提交替换图的请求加上传标记", async t => {
  const store = useChatStore(createPinia());
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {getItem: () => null} });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, request) => {
    requests.push({ headers: request.headers, body: JSON.parse(request.body) });
    return new Response("data: [DONE]\n\n");
  });
  const voice = { ...makeOptions().defaults, templateImages: { "test.png": "data:image/png;base64,YQ==" } };
  await store.confirmBrief("brief", 1, "software", undefined, {voice});
  await store.retrySoftware("brief", 1, voice);
  await store.retrySoftware("brief", 1, { ...voice, templateImages: {} });
  await store.confirmBrief("brief", 1, "software", undefined, {voice: makeOptions().defaults});
  assert.deepEqual(requests.map(({headers}) => headers["x-firmware-images"]), ["1", "1", undefined, undefined]);
  assert.deepEqual(requests.map(({body}) => body.action), ["confirm", "retry", "retry", "confirm"]);
  assert.deepEqual(requests[1].body.voice.templateImages, voice.templateImages);
});
