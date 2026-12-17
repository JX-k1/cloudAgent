import assert from "node:assert/strict";
import test from "node:test";

import { compileProductJson } from "../src/software/productjson/compile";
import {
  analyzeVoiceBudget,
  explainAudioSizeFailure,
  optimizeSpecBroadcast,
  planCombination,
  recommendedVoiceChars,
  splitBroadcastText,
  voiceBudgetItems,
} from "../src/software/productjson/voiceBudget";
import {
  capabilityPromptText,
  getModuleCapability,
  listProductJsonModules,
  loadProductJsonLib,
} from "../src/software/productjson/lib";
import { specSystemPrompt } from "../src/software/productjson/spec";

const CN_NUMBERS = [
  "十六",
  "十七",
  "十八",
  "十九",
  "二十",
  "二十一",
  "二十二",
  "二十三",
  "二十四",
  "二十五",
  "二十六",
  "二十七",
  "二十八",
  "二十九",
  "三十",
];

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

/** 1–99 的中文数字（命令词里不能出现阿拉伯数字） */
function cnNumber(value: number): string {
  if (value < 10) return CN_DIGITS[value];
  if (value < 20) return value === 10 ? "十" : `十${CN_DIGITS[value % 10]}`;
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  return `${CN_DIGITS[tens]}十${ones ? CN_DIGITS[ones] : ""}`;
}

/** 复刻线上失败的那类配置：每个状态一句完整长播报（用命令词触发，避开各模组 UART 引脚差异） */
function statusSpec(entryCount: number, moduleName = "CI-03T"): any {
  const behaviors: any[] = [
    {
      action: "PowerOn",
      trigger: ["cmd"],
      words: ["开机"],
      reply: "已开机",
      controls: [{ type: "play", texts: ["已开机"] }],
    },
  ];
  for (let index = 0; index < entryCount; index += 1) {
    // 模式/温度/风速各自独立取值，保证每条文本都不同（与线上 94 种状态组合一致）
    const mode = ["制冷模式", "制热模式", "送风模式"][Math.floor(index / 45) % 3];
    const temperature = CN_NUMBERS[index % CN_NUMBERS.length];
    const wind = ["低", "中", "高"][Math.floor(index / 15) % 3];
    behaviors.push({
      action: `S${index}`,
      trigger: ["cmd"],
      words: [`查询状态${cnNumber(index + 1)}`],
      controls: [
        {
          type: "play",
          texts: [`已开机，${mode}，${temperature}度，风速${wind}，已是最低温度`],
        },
      ],
    });
  }
  return {
    product: { name: "播报体积测试", language: "cn", goods_name: "智能家居", module: moduleName },
    version: { mode: 2, describe: "播报体积与组合播报", date: "20261210" },
    wakeup: { sensitive: "middle", words: ["你好小云"], replies: ["我在"] },
    voice: {
      welcome: { enable: false },
      exit: { time: 15, cmds: ["退下"], replies: ["有需要再叫我"] },
    },
    pins: [],
    behaviors,
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [],
  };
}

test("播报文本按标点拆词条，保留标点并补句尾", () => {
  assert.deepEqual(splitBroadcastText("已开机，制冷模式，十六度"), ["已开机，", "制冷模式，", "十六度。"]);
  assert.deepEqual(splitBroadcastText("已关机"), ["已关机。"]);
  assert.deepEqual(splitBroadcastText("已关机。"), ["已关机。"]);
  assert.deepEqual(splitBroadcastText("温度过高！"), ["温度过高！"]);
  assert.deepEqual(splitBroadcastText("  "), []);
});

test("组合播报：重复片段拆开后去重字数大幅下降", () => {
  const texts = [
    "已开机，制冷模式，十六度，风速低，已是最低温度",
    "已开机，制冷模式，十六度，风速中，已是最低温度",
    "已开机，制冷模式，十七度，风速低",
    "已开机，制热模式，十七度，风速高，已是最高温度",
    "已关机",
  ];
  const plan = planCombination(texts);
  assert.ok(plan.split >= 4, `应当拆开多条：${plan.split}`);
  assert.ok(plan.after.chars < plan.before.chars * 0.7, `${plan.before.chars} -> ${plan.after.chars}`);
  assert.ok(plan.after.entries < plan.before.entries + 10, `词条数不应爆炸：${plan.after.entries}`);
  // 「已关机」没有重复片段，保持一条，只补句尾标点
  assert.deepEqual(plan.texts[4], ["已关机。"]);
});

test("optimizeSpecBroadcast 改写播放控制且幂等", () => {
  const spec = statusSpec(6);
  const before = JSON.parse(JSON.stringify(spec));
  const optimized = optimizeSpecBroadcast(spec);
  assert.equal(optimized.changed, 7);
  assert.ok(optimized.plan, "应当有组合播报统计");
  // 输入不被修改
  assert.deepEqual(spec, before);
  const playTexts = optimized.spec.behaviors[1].controls[0].texts;
  assert.deepEqual(playTexts, ["已开机，", "制冷模式，", "十六度，", "风速低，", "已是最低温度。"]);

  const again = optimizeSpecBroadcast(optimized.spec);
  assert.equal(again.changed, 0, "已经拆好就不该再改");
});

test("长播报配置在编译阶段被判超体积，组合播报后通过", async () => {
  const spec = statusSpec(94);
  const raw = await compileProductJson(spec);
  assert.equal(raw.ok, false, "94 句长播报应当被拦下");
  const message = raw.errors.join("\n");
  assert.ok(message.includes("M20"), message);
  assert.ok(message.includes("播报音频会撑爆固件"), message);
  assert.ok(raw.summary.voiceEstimatedKb > 1000, `估算应当很大：${raw.summary.voiceEstimatedKb}KB`);

  const optimized = optimizeSpecBroadcast(spec);
  assert.equal(optimized.changed, 95);
  const fixed = await compileProductJson(optimized.spec);
  assert.equal(fixed.ok, true, fixed.errors.join("\n"));
  assert.ok(fixed.summary.voiceEstimatedKb < 400, `组合播报后应明显变小：${fixed.summary.voiceEstimatedKb}KB`);
  assert.ok(fixed.summary.voiceEntries < 40, `词条数应明显变少：${fixed.summary.voiceEntries}`);
});

test("声学模型比模组 Flash 还大时直接报错", () => {
  const doc = {
    _module_name_: "CI-73T1",
    _ver_list: [
      {
        signal: JSON.stringify({ ACmodel: "V00942" }),
        wakeup: JSON.stringify({ wakeUpWord: [], wakeReply: ["我在"] }),
        cmd: JSON.stringify({ cmdWord: [] }),
        action_config: "[]",
        other_config: JSON.stringify({ welcome: "none", exitTime: 15 }),
      },
    ],
  };
  const fakeLib = {
    capability: () => ({ flash_limit_kb: 1024 }),
    acousticModel: () => ({ value: "V00942", size: 1.3, level: 2, lang: "cn" }),
  };
  const budget = analyzeVoiceBudget(doc, fakeLib as any);
  assert.ok(budget, "应当能算出预算");
  assert.equal(budget?.modelKb, 1331);
  const items = voiceBudgetItems(budget!);
  assert.equal(items[0]?.severity, "error");
  assert.ok(items[0]?.message.includes("超过模组 Flash"), items[0]?.message);
});

test("播报字数预算按模组 Flash 与声学模型折算", async () => {
  const ci95c1 = recommendedVoiceChars(1024, 0.6);
  const ci03t = recommendedVoiceChars(2048, 1);
  const su03t = recommendedVoiceChars(2048, null);
  assert.ok(ci95c1 < ci03t && ci03t < su03t, `${ci95c1} < ${ci03t} < ${su03t}`);
  assert.ok(ci95c1 >= 60 && su03t <= 300, "夹在 60–300 字");

  const modules = await listProductJsonModules();
  const ci95 = modules.find((item) => item.name === "CI-95C1");
  assert.ok(ci95);
  const prompt = specSystemPrompt(
    ci95!,
    capabilityPromptText(await getModuleCapability("CI-95C1"), ci95!),
    ci95c1,
  );
  assert.match(prompt, new RegExp(`控制在 ${ci95c1} 字`), "提示词应使用按模组算出的预算");
});

test("平台「固件超大」失败翻译成可执行建议", () => {
  const budget = {
    entries: 94,
    chars: 1504,
    estimatedKb: 2767,
    budgetKb: 512,
    flashKb: 2048,
    modelKb: 1024,
    modelName: "V00864",
    family: "qytl",
    reserveKb: 400,
    texts: [],
    longest: "",
  };
  const text = explainAudioSizeFailure("固件构建失败", "生成失败，生成的固件超大", budget);
  assert.ok(text.includes("固件超大"));
  assert.ok(text.includes("本地估算"));
  assert.ok(text.includes("组合播报"));
  // 与体积无关的失败不硬塞建议
  const other = explainAudioSizeFailure("固件构建失败", "UART1 配置错误", budget);
  assert.equal(other, "固件构建失败：UART1 配置错误");
});

test("组合播报与体积预算对所有已支持语音模组生效", async () => {
  const modules = await listProductJsonModules();
  assert.ok(modules.length >= 9, `平台应支持 9 个模组条目（含 JL-17T），实际 ${modules.length}`);
  for (const module of modules) {
    const spec = statusSpec(30, module.name);
    const raw = await compileProductJson(spec);
    const optimized = optimizeSpecBroadcast(spec);
    assert.ok(
      optimized.changed >= 29,
      `${module.name} 应拆分状态播报（实际 ${optimized.changed} 处）`,
    );
    assert.ok(optimized.plan && optimized.plan.after.chars < optimized.plan.before.chars);

    const fixed = await compileProductJson(optimized.spec);
    assert.equal(fixed.ok, true, `${module.name}: ${fixed.errors.slice(0, 3).join(" | ")}`);
    assert.ok(
      fixed.summary.voiceEntries < raw.summary.voiceEntries,
      `${module.name} 词条应减少：${raw.summary.voiceEntries} -> ${fixed.summary.voiceEntries}`,
    );
    assert.ok(
      fixed.summary.voiceBudgetKb > 0,
      `${module.name} 应能按 flash_limit_kb 算出可用预算`,
    );

    const lib = await loadProductJsonLib();
    const budget = analyzeVoiceBudget(fixed.doc, lib);
    assert.ok(budget, `${module.name} 应能估算播报体积`);
    assert.equal(budget?.flashKb > 0, true, `${module.name} 应有 Flash 上限`);
    assert.equal(typeof budget?.family, "string");
  }
});

test("提示词对所有模组都带组合播报与字数预算约束", async () => {
  const modules = await listProductJsonModules();
  for (const module of modules) {
    const prompt = specSystemPrompt(
      module,
      capabilityPromptText(await getModuleCapability(module.name), module),
    );
    assert.match(prompt, /状态播报必须用组合播报/, module.name);
    const chars = module.flashLimitKb >= 2048 ? 240 : 120;
    assert.match(prompt, new RegExp(`控制在 ${chars} 字`), `${module.name} 的播报字数预算`);
  }
});

test("超体积建议按芯片族区分：yzs 不提 ACmodel", () => {
  const base = {
    entries: 100,
    chars: 2000,
    estimatedKb: 4000,
    budgetKb: 200,
    flashKb: 1024,
    modelKb: 0,
    modelName: "",
    reserveKb: 200,
    texts: [],
    longest: "",
  };
  const yzsItems = voiceBudgetItems({ ...base, family: "yzs" } as any);
  assert.equal(yzsItems[0]?.severity, "error");
  assert.match(String(yzsItems[0]?.suggestion), /Flash 更大的模组/);
  assert.doesNotMatch(String(yzsItems[0]?.suggestion), /ACmodel/);

  const qytlItems = voiceBudgetItems({ ...base, family: "qytl", modelKb: 614 } as any);
  assert.match(String(qytlItems[0]?.suggestion), /ACmodel/);
});
