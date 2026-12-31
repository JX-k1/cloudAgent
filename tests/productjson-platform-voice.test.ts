import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileProductJson, validateProductJsonDoc } from "../src/software/productjson/compile";
import { getProductJsonSettings } from "../src/software/productjson/config";
import { listProductJsonModules, loadProductJsonLib } from "../src/software/productjson/lib";
import { runProductJsonLive } from "../src/software/productjson/live";
import { openRevision } from "../src/software/productjson/revision";
import { runProductJsonPipeline } from "../src/software/productjson/service";
import { completeEditorActions, requestedWakeReplacement, verifySelectedVoice, verifyVersionVoice, wakeReplacementDefaults } from "../src/software/productjson/platformVoice";
import { applyVoicePreference, buildVoiceOptions, describeVoicePreference, validateVoicePreference,
  type VoicePreference } from "../src/software/productjson/voiceOptions";
import { normalizeSpec } from "../src/software/productjson/spec";
import { buildProductManual } from "../src/software/docs/productManual";

const selected = {
  language: "cn", wakeupWord: "你好小美", speaker: "tangtang", volume: 80,
  welcome: "设备已启动，很高兴为您服务",
};

async function build(module: string, voice: VoicePreference = selected, optimize: string[][] = []) {
  const spec = applyVoicePreference({
    product: { module, name: "语音测试" },
    version: { date: "20261231" },
    wakeup: { words: ["你好小智"], replies: ["我在"] },
    voice: { speaker: "kiyo", volume: 50, welcome: { enable: false } },
    behaviors: [{ action: "TestPlay", trigger: ["cmd"], words: ["播放声音"],
      controls: [{ type: "play", texts: ["好的"] }] }],
    timers: [{ name: "Demo", action: "TestPlay" }],
    optimize,
  }, voice);
  const result = await compileProductJson(spec);
  assert.equal(result.ok, true, `${module} ${result.errors.join()}`);
  return result.doc;
}

test("修改唤醒词仅预填明确的替换目标，保留上版 CI-03T 的音色、音量和播报", async () => {
  const lib = await loadProductJsonLib();
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const cap = lib.capability(module.name);
  const { defaults } = buildVoiceOptions(module, cap);
  const before: VoicePreference = {
    ...defaults, wakeupWord: "你好小云", wakeupWords: ["你好小云", "你好小美"],
    speaker: "xiaoying_wenhe", volume: 90, wakeReplies: ["请说"], wakeupSensitive: "high", welcome: "风扇已启动",
  };
  const previous = await build(module.name, before);
  const requirement = "在现有 CI-03T 语音风扇产品版本 JSON 上做配置修改：唤醒词替换为「小说小说」，并移除原来的「你好小云」「你好小美」。";
  const word = requestedWakeReplacement(requirement);
  assert.equal(word, "小说小说");
  assert.equal(requestedWakeReplacement("修改唤醒词为小说小说"), word);
  for (const text of ["不把唤醒词改为「小说小说」", "增加唤醒词「小说小说」", "唤醒词改为「词甲」、「词乙」", "唤醒词改为「词甲」，「词乙」"])
    assert.equal(requestedWakeReplacement(text), undefined, text);
  const next = wakeReplacementDefaults(module, cap, defaults, word, previous);
  assert.deepEqual(next, { ...before, speakerName: "小英-温和", wakeupWord: word, wakeupWords: [word] });
  assert.deepEqual(validateVoicePreference(module, cap, next, requirement), []);
  verifySelectedVoice(await build(module.name, next), next);
  verifySelectedVoice(previous, before);
  for (const other of [undefined, { ...previous, _module_name_: "JL-17T" }, { ...previous, p_language: "en" }]) {
    assert.deepEqual(wakeReplacementDefaults(module, cap, defaults, word, other), {
      ...defaults, wakeupWord: word, wakeupWords: [word],
    });
  }
});

test("九款模组全部中文音色保留选择，系统初始音量、合成音量和下限按模组处理", async () => {
  const lib = await loadProductJsonLib();
  const modules = await listProductJsonModules();
  assert.ok(modules.length >= 9);
  for (const m of modules) {
    const speakers = buildVoiceOptions(m, lib.capability(m.name)).groups.cn.speakers;
    assert.ok(speakers.length);
    for (const speaker of speakers) for (const volume of [0, 37, 80, 100]) {
      const voice = { ...selected, speaker: speaker.pinyin, volume };
      const doc = await build(m.name, voice);
      const v = doc._ver_list[0];
      verifySelectedVoice(doc, voice);
      const custom = JSON.parse(v.custom_voice);
      assert.equal(custom.speaker.id, speaker.id);
      assert.equal(custom.speaker.name, speaker.name);
      assert.equal(custom.volume, volume);
      const levels = Object.fromEntries(JSON.parse(v.optimize_config).map(([, k, val]: string[]) => [k, val]));
      assert.equal(levels.USER_AUDIO_VOL_DEF, m.name === "JL-17T" ? String(volume) : undefined);
      assert.equal(levels.USER_AUDIO_VOL_TTS, undefined);
      if ((m.family === "qytl" && volume < 40) || (m.name === "JL-17T" && volume < 20))
        assert.ok(Number(levels.USER_AUDIO_VOL_MIN) <= volume);
      else assert.equal(levels.USER_AUDIO_VOL_MIN, undefined);
      const actions = JSON.parse(v.action_config);
      assert.ok(actions.some((a: any) => a.trigger_items.length));
      for (const a of actions) for (const t of a.trigger_items) assert.ok(Array.isArray(t.params.condition));
      verifyVersionVoice(v, { ...v, custom_voice: custom, action_config: actions }, "回读");
    }
  }
});

test("旧桌宠狗触发器会中断语音加载，修复后保留原动作和触发事件", async () => {
  const doc = await build("JL-17T", selected, [["sys_set", "USER_AUDIO_VOL_DEF", "50"], ["sys_set", "USER_AUDIO_VOL_LEVEL", "5"]]);
  const v = doc._ver_list[0];
  assert.deepEqual(JSON.parse(v.optimize_config), [["sys_set", "USER_AUDIO_VOL_LEVEL", "5"], ["sys_set", "USER_AUDIO_VOL_DEF", "80"]]);
  const actions = JSON.parse(v.action_config);
  const timer = actions.find((a: any) => a.trigger_items.length);
  const event = timer.trigger_items[0];
  const original = structuredClone(event.params.event_in);
  event.params = { event_in: original };
  const legacy = [{ action: "LF_F", trigger_items: [{ triggerType: "inter_call", params: {} }],
    ctrl_items: [{ params: { sys_opr: "goto_action" } }] }, timer];
  v.action_config = JSON.stringify(actions);
  assert.match((await validateProductJsonDoc(doc)).errors.join(), /params.condition/);
  assert.throws(() => verifyVersionVoice(v, { ...v, action_config: legacy }, "回读"), /LF_F.*condition/);
  assert.equal(completeEditorActions(legacy, true), true);
  assert.equal(completeEditorActions(legacy, true), false);
  assert.deepEqual(legacy[0].trigger_items[0].params.condition, [[]]);
  assert.deepEqual(legacy[0].ctrl_items[0].params.goto_args, []);
  assert.deepEqual(event.params.event_in, original);
  v.action_config = JSON.stringify(actions);
  assert.equal((await validateProductJsonDoc(doc)).ok, true);
  verifySelectedVoice(doc, selected);
});

test("平台按目标 SDK 回读，语音设置或动作加载异常时不提交训练", async () => {
  const settings = getProductJsonSettings();
  const lib = await loadProductJsonLib(settings);
  const original = lib.LiveClient;
  try {
    for (const module of ["JL-17T", "SU-03T", "CI-03T"]) {
      const doc = await build(module, { ...selected, speaker: lib.capability(module).speakers.cn[0].name_pinyin,
        wakeupWords: [selected.wakeupWord, "小美同学"], wakeupSensitive: "high", wakeReplies: ["我在", "请说"] });
      const v = doc._ver_list[0];
      const wake = JSON.parse(v.wakeup);
      const custom = JSON.parse(v.custom_voice);
      let target: any;
      let submitted = false;
      lib.LiveClient = class {
        async login() {}
        async scenes() { return [{ id: 2, name: "大模型" }]; }
        async modules() { return [{ id: 52, p_system: "jl_ac791n" }]; }
        async importProduct() { return { productId: 10, sdkId: "22" }; }
        async exportProduct() { return { ...doc, _ver_list: [{ ...v, id: 21 }, target] }; }
        async generateSdk() { submitted = true; throw Error("不应训练"); }
      };
      for (const [change, pattern] of [
        [{ id: 23 }, /目标 SDK/],
        [{ wakeup: { wakeupWord: [{ word: "你好小智" }] } }, /唤醒词/],
        [{ wakeup: { ...wake, wakeupWord: wake.wakeupWord.slice(0, 1) } }, /唤醒词/],
        [{ wakeup: { ...wake, wakeupSensitive: "middle" } }, /唤醒灵敏度/],
        [{ wakeup: { ...wake, wakeReply: ["我在"] } }, /唤醒回复/],
        [{ custom_voice: { ...custom, speaker: { ...custom.speaker, name_pinyin: "other" } } }, /音色/],
        [{ custom_voice: JSON.stringify({ ...custom, volume: 50 }) }, /音量/],
        [{ optimize_config: [["sys_set", "USER_AUDIO_VOL_DEF", "45"]] }, /系统音量/],
        [{ other_config: { welcome: "none", text: selected.welcome } }, /开机播报/],
        [{ other_config: { welcome: "custom", text: "不同内容" } }, /开机播报/],
        [{ action_config: [{ action: "LF_F", trigger_items: [{ params: {} }], ctrl_items: [] }] }, /LF_F/],
      ] as const) {
        target = { ...v, id: 22, ...change };
        await assert.rejects(runProductJsonLive({ settings, doc }), pattern);
        assert.equal(submitted, false);
      }
      target = { ...v, id: 22, custom_voice: custom, wakeup: JSON.parse(v.wakeup) };
      target.wakeup.wakeupWord[0].piny = "ni3 hao3 xiao3 mei3";
      await assert.rejects(runProductJsonLive({ settings, doc }), /不应训练/);
      assert.equal(submitted, true, "平台只补充拼音时应允许提交");
    }
  } finally {
    lib.LiveClient = original;
  }
});

test("各模组完整保留多条唤醒词、灵敏度、五条回复或不回复，并同步到动作和说明文档", async () => {
  const lib = await loadProductJsonLib();
  const wakeupWords = ["你好小美", "小美同学", "小美你好", "小美管家"];
  const wakeReplies = ["我在", "你好", "请说", "在这里", "有什么可以帮你"];
  for (const module of await listProductJsonModules()) {
    const cap = lib.capability(module.name);
    const options = buildVoiceOptions(module, cap);
    assert.equal(options.maxWakeupWords, module.name.startsWith("CI-") ? 20 : 10);
    assert.equal(options.defaults.wakeupSensitive, "middle");
    assert.deepEqual(options.defaults.wakeReplies, ["我在"]);
    const spec = normalizeSpec({ wakeup: { words: wakeupWords, replies: wakeReplies } }, module);
    assert.deepEqual(spec.wakeup, { words: wakeupWords, replies: wakeReplies });
    for (const replies of [wakeReplies, []]) {
      const voice: VoicePreference = { ...options.defaults, wakeupWords, wakeupSensitive: "low", wakeReplies: replies };
      assert.deepEqual(validateVoicePreference(module, cap, voice), []);
      const doc = await build(module.name, voice);
      const v = doc._ver_list[0];
      const wake = JSON.parse(v.wakeup);
      assert.deepEqual(wake.wakeupWord.map((w: any) => w.word), wakeupWords);
      assert.equal(wake.wakeupSensitive, "low");
      assert.deepEqual(wake.wakeReply, replies);
      assert.equal(JSON.parse(v.action_config).find((a: any) => a.action === "wakeup_uni").word, wakeupWords.join("|"));
      verifySelectedVoice(doc, voice);
      assert.throws(() => verifySelectedVoice(doc, { ...voice, wakeupWords: wakeupWords.slice(0, 2) }), /唤醒词/);
      assert.throws(() => verifySelectedVoice(doc, { ...voice, wakeupSensitive: "high" }), /灵敏度/);
      assert.throws(() => verifySelectedVoice(doc, { ...voice, wakeReplies: ["不一样"] }), /唤醒回复/);
      for (const text of [describeVoicePreference(voice), buildProductManual(doc).markdown]) {
        assert.match(text, /小美管家/);
        assert.match(text, /唤醒灵敏度.*低/);
        assert.match(text, replies.length ? /有什么可以帮你/ : /不回复/);
      }
    }
  }
});

test("校验每个唤醒词和回复，计入免唤醒命令，拒绝归一化后的重复词", async () => {
  const lib = await loadProductJsonLib();
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const cap = lib.capability(module.name);
  const { defaults } = buildVoiceOptions(module, cap);
  const invalid = (patch: Record<string, unknown>, used = 0) =>
    validateVoicePreference(module, cap, { ...defaults, ...patch }, "", used).join("、");
  assert.match(invalid({ wakeupWords: [] }), /至少一个/);
  assert.match(invalid({ wakeupWords: ["你好小美", ""] }), /第 2 个唤醒词/);
  assert.match(invalid({ wakeupWords: ["你好小美", "小美2"] }), /数字/);
  assert.match(invalid({ wakeupWords: ["你好小美", "小美同学"] }, 19), /最多可设置 1/);
  assert.match(invalid({ language: "en", wakeupWords: ["Magic Speaker", "MAGIC-SPEAKER"] }), /重复/);
  assert.match(invalid({ wakeupSensitive: "medium" }), /灵敏度/);
  for (const wakeReplies of [["我在", " "], ["a|b"], ["第1次"], Array(6).fill("在"), "好的", null])
    assert.match(invalid({ wakeReplies }), /唤醒回复/);
});

test("单唤醒词旧任务升级后仅允许恢复实际值一致的词表、灵敏度和回复", async t => {
  const artifactDir = await mkdtemp(path.join(tmpdir(), "wake-revision-"));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  const settings = { ...getProductJsonSettings(), artifactDir, user: "test" };
  const input = { settings, userId: 7, conversationId: 2, requirement: "音箱", voice: selected };
  const doc = await build("JL-17T");
  const old = await openRevision(input);
  await old.save({ key: old.key, spec: {}, doc, taskId: "old", stage: "training" });
  await old.close();
  const voice: VoicePreference = { ...selected, wakeupWords: [selected.wakeupWord], wakeupSensitive: "middle", wakeReplies: ["我在"] };
  for (const change of [{ wakeReplies: [] }, { wakeupSensitive: "high" as const }, { wakeupWords: [selected.wakeupWord, "你好小智"] }])
    await assert.rejects(openRevision({ ...input, voice: { ...voice, ...change } }), /尚未结束/);
  const resumed = await openRevision({ ...input, voice });
  assert.equal(resumed.key, old.key);
  await resumed.close();
});

test("恢复任务发现旧 SDK 的语音配置与简报不一致，终止旧版本并允许重建", async t => {
  const artifactDir = await mkdtemp(path.join(tmpdir(), "voice-revision-"));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  const settings = { ...getProductJsonSettings(), artifactDir, live: "required" as const,
    base: "https://example.invalid", user: "test", password: "test" };
  const input = { settings, userId: 1, conversationId: 2, requirement: "语音灯", voice: selected };
  const spec = applyVoicePreference({
    product: { module: "JL-17T", name: "语音灯" }, version: { date: "20261231" },
    wakeup: { replies: ["我在"] }, behaviors: [{ action: "Start", trigger: ["cmd"], words: ["开灯"],
      controls: [{ type: "play", texts: ["好的"] }] }],
  }, selected);
  const { doc } = await compileProductJson(spec);
  const v = doc._ver_list[0];
  v.custom_voice = JSON.stringify({ ...JSON.parse(v.custom_voice), volume: 50 });
  const journal = await openRevision(input);
  await journal.save({ key: journal.key, taskId: "previous", spec, doc, stage: "training" });
  await journal.close();
  const result = await runProductJsonPipeline({ ...input, taskId: "retry", brief: { softwareRequirement: input.requirement },
    module: { name: "JL-17T", pSystem: "jl_ac791n" } } as any);
  assert.equal(result.ok, false);
  assert.match(result.error!, /未完成版本的音量.*重新生成/);
  const reopened = await openRevision(input);
  assert.equal(reopened.state.pending, undefined);
  await reopened.close();
});
