import assert from "node:assert/strict";
import test from "node:test";
import { normalizeBrief } from "../src/server/services/requirementBrief";
import { compileProductJson } from "../src/software/productjson/compile";
import { listProductJsonModules } from "../src/software/productjson/lib";
import { buildProductJsonSpec } from "../src/software/productjson/spec";
import { verifySelectedVoice } from "../src/software/productjson/platformVoice";
import { verifyWakeRevision, wakeOnlyEdit } from "../src/software/productjson/wakeRevision";
import type { AppConfig } from "../src/types";

const request = "修改唤醒词为小说小说";
const supply = "1. 检测到硬件要求与器件规格冲突：供电方案与 CI-03T 规格冲突。\n   我的选择：按器件规格修正（推荐）";
const answers = (text: string) => `请根据下面的选择更新需求简报：\n${text}\n请据此更新计划。`;

test("唤醒词单项修改支持多轮简报选择，不吞掉批量需求、后续调速或改线", () => {
  assert.equal(wakeOnlyEdit([request, answers(supply + "\n2. 如何处理新唤醒词？\n   我的选择：唤醒词就定为「小说小说」"),
    answers(supply), answers(supply)]), "小说小说");
  assert.equal(wakeOnlyEdit(["请只把唤醒词改为「你好小风」，其余保持不变。"]), "你好小风");
  for (const messages of [[], ["增加唤醒词小说小说"], [request + "，同时改变风速"],
    [request, "把二档改成 60%"], [request, answers("1. PWM 接哪个脚？\n   我的选择：9 脚")],
    [request, answers("1. 要更换唤醒词吗？\n   我的选择：保留原来的")]]) {
    assert.equal(wakeOnlyEdit(messages), undefined, messages.join("/"));
  }
});

test("CI-03T 重试只改唤醒词，不调用模型，保留 PWM、命令和动作，拒绝错误基线", async () => {
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const voice = { language: "cn", wakeupWord: "小说小说", wakeupWords: ["小说小说"],
    wakeupSensitive: "middle" as const, wakeReplies: ["我在"], speaker: "xiaoying_wenhe", volume: 90, welcome: "设备已启动" };
  const base = {
    product: { name: "语音风扇", language: "cn", module: module.name, goods_name: "风扇" },
    version: { mode: 2, describe: "风扇初版", date: "20261230" },
    wakeup: { words: ["你好小云", "你好小美"], sensitive: "middle", replies: ["我在"] },
    voice: { speaker: voice.speaker, volume: voice.volume, welcome: { enable: true, text: voice.welcome } },
    pins: [{ pin: "16", function: "PWM0", params: { frequency: 1000 } }],
    behaviors: ["开机", "关机", "一档", "二档", "三档", "最大风"].map((word, i) => ({
      action: `Fan${i}`, trigger: ["cmd"], words: [word], reply: word,
      controls: [{ type: "gpio", function: "PWM0", op: "set", duty: [40, 0, 40, 70, 90, 100][i] }],
    })),
  };
  const before = structuredClone(base);
  const source = await compileProductJson(base);
  assert.ok(source.ok, source.errors.join());
  const brief = normalizeBrief({ id: "fan", status: "confirmed", userMessage: answers(supply),
    softwareRequirement: "在现有 CI-03T 上做一次配置修改：唤醒词替换为「小说小说」，移除旧词，保留全部行为、命令、引脚。" });
  const input = { config: {} as AppConfig, module, brief, requirement: request, voice,
    wakeRevision: { spec: base, doc: source.doc }, onAttempt: async () => assert.fail("不应重新生成整套配置") };
  const { compiled, spec, attempts } = await buildProductJsonSpec(input);
  assert.equal(attempts, 0);
  assert.deepEqual(base, before);
  assert.deepEqual(spec.pins, base.pins);
  assert.deepEqual(spec.behaviors, base.behaviors);
  assert.deepEqual(compiled.summary.wakeupWords, ["小说小说"]);
  assert.deepEqual([compiled.summary.actions, compiled.summary.commands, compiled.summary.pins], [7, 6, 10]);
  verifySelectedVoice(compiled.doc, voice);
  const v = compiled.doc._ver_list[0];
  assert.equal(v.pin_config, source.doc._ver_list[0].pin_config);
  assert.equal(v.cmd, source.doc._ver_list[0].cmd);
  assert.doesNotMatch(v.action_config, /DefaultOff|你好小云|你好小美/);
  assert.match(v.action_config, /小说小说/);
  for (const field of ["pin_config", "cmd", "action_config"]) {
    const changed = structuredClone(compiled.doc);
    changed._ver_list[0][field] = "[]";
    assert.throws(() => verifyWakeRevision(source.doc, changed), /已停止构建/);
  }
  await assert.rejects(buildProductJsonSpec({ ...input, voice: { ...voice, language: "en" } }), /不匹配/);
  await assert.rejects(buildProductJsonSpec({ ...input, wakeRevision: {
    spec: base, doc: { ...source.doc, _module_name_: "SU-03T" },
  } }), /不匹配/);
});
