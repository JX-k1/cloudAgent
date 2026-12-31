import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  findModuleByTokens,
  findModuleInText,
  getModuleCapability,
  listProductJsonModules,
  normalizeModuleToken,
  resetProductJsonLibCache,
} from "../src/software/productjson/lib";
import {
  applyVoicePreference,
  buildVoiceOptions,
  describeVoicePreference,
  validateVoicePreference,
} from "../src/software/productjson/voiceOptions";
import { buildProductManual } from "../src/software/docs/productManual";
import { compileProductJson, productJsonFileName, validateProductJsonDoc } from "../src/software/productjson/compile";
import { englishVoiceSpec } from "../src/software/productjson/englishVoice";
import { hasOnlineContext, looksLikeOfflineVoiceRequirement } from "../src/software/productjson/defaultModule";
import { alignVoiceModel, extractJsonObject, normalizeSpec, specSystemPrompt } from "../src/software/productjson/spec";
import {
  getProductJsonSettings,
  summarizeProductJsonSettings,
} from "../src/software/productjson/config";
import { resolveSoftwareBranch } from "../src/server/services/softwareBranch";
import { resolveTargetChipFromBrief } from "../src/server/services/targetChip";
import { jlFeatures } from "../src/software/productjson/jlFeatures";
import { buildModuleSupportMatrix } from "../src/software/productjson/supportMatrix";
import { createLocalTaskId } from "../src/server/services/productJsonFlow";
import type { RequirementBrief } from "../src/server/services/requirementBrief";

function makeBrief(overrides: Partial<RequirementBrief> = {}): RequirementBrief {  return {
    id: "brief-1",
    status: "awaiting_confirmation",
    summary: "",
    goals: [],
    constraints: [],
    assumptions: [],
    questions: [],
    plan: [],
    deliverables: [],
    acceptance: [],
    taskName: "",
    taskDescription: "",
    userMessage: "",
    updatedAt: new Date().toISOString(),
    recommendations: [],
    gaps: [],
    ...overrides,
  };
}

function withEnv<T>(patch: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  return fn().finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetProductJsonLibCache();
  });
}

test("能力字典里的模组可以被加载出来", async () => {
  const modules = await listProductJsonModules();
  assert.ok(modules.length >= 1, "至少要有一个模组");
  const ci = modules.find((item) => item.name === "CI-03T");
  assert.ok(ci, "应当包含 CI-03T");
  assert.equal(ci?.moduleId, 21);
  assert.equal(ci?.pSystem, "qytl_ci1302");
  assert.ok(ci?.pinCount && ci.pinCount >= 10, "CI-03T 应有完整引脚表");
});

test("模组名称匹配忽略大小写与符号，但不做包含匹配", async () => {
  const modules = await listProductJsonModules();
  const ci = modules.find((item) => item.name === "CI-03T");

  assert.equal(normalizeModuleToken(" CI-03T "), "ci03t");
  assert.equal(findModuleByTokens(["CI-03T"], modules)?.name, "CI-03T");
  assert.equal(findModuleByTokens(["ci03t"], modules)?.name, "CI-03T");
  assert.equal(findModuleByTokens(["qytl_ci1302"], modules)?.name, "CI-03T");
  assert.equal(findModuleByTokens(["CI1302"], modules)?.name, "CI-03T");
  assert.equal(findModuleByTokens(["CI-03T2"], modules), null);
  assert.equal(findModuleByTokens(["ESP32-S3"], modules), null);
  assert.equal(findModuleByTokens(["ESP32-S3", "CI-03T"], modules)?.name, ci?.name);
});

test("需求文本能识别模组，且不会把 ESP32 误判成 CI 模组", async () => {
  const modules = await listProductJsonModules();
  assert.equal(findModuleInText("做一个以 CI-03T 为核心的语音台灯", modules)?.name, "CI-03T");
  assert.equal(findModuleInText("用 ci03t 模组做开关灯", modules)?.name, "CI-03T");
  assert.equal(findModuleInText("qytl_ci1302 平台上的语音产品", modules)?.name, "CI-03T");
  assert.equal(findModuleInText("ESP32-S3 天气时钟，带 OLED", modules), null);
  assert.equal(findModuleInText("CI-03T2 是我们下一代模组", modules), null);
});

test("SU-63T 芯片名对齐正式服（US665P31，旧称 US665P3 仍可识别）", async () => {
  const modules = await listProductJsonModules();
  const su63t = modules.find((item) => item.name === "SU-63T");
  assert.ok(su63t, "应当包含 SU-63T");
  assert.equal(su63t?.chipType, "US665P31", "正式服 /product/getModule 的 chip 字段是 US665P31");
  assert.equal(findModuleByTokens(["US665P31"], modules)?.name, "SU-63T");
  assert.equal(findModuleByTokens(["us665p31"], modules)?.name, "SU-63T");
  assert.equal(findModuleByTokens(["US665P3"], modules)?.name, "SU-63T", "旧称保留为别名");
});

test("默认走产品版本 JSON 分支：命中的需求", async () => {
  const brief = makeBrief({
    summary: "语音控制台灯",
    softwareRequirement: "用 CI-03T 做语音开关灯与亮度调节，串口上报状态",
    taskName: "语音台灯",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "CI-03T");
});

test("默认分支：芯片名命中优先于文本", async () => {
  const brief = makeBrief({ summary: "做个语音小夜灯", softwareRequirement: "语音开灯" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI03T"] }),
  );
  assert.equal(decision.branch, "productjson");
  assert.match(decision.reason, /命中/);
});

test("需求不涉及已支持模组时保持远端执行器", async () => {
  const brief = makeBrief({
    summary: "企业官网",
    softwareRequirement: "用 Vue 做一个订单管理后台，接 MySQL",
    taskName: "订单后台",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["ESP32-S3"] }),
  );
  assert.equal(decision.branch, "remote");
  assert.equal(decision.module, null);
});

test("SOFTWARE_PRODUCTJSON=off 时完全不走新分支", async () => {
  const brief = makeBrief({ softwareRequirement: "用 CI-03T 做语音台灯" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "off" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "remote");
  assert.match(decision.reason, /off/);
});

test("生成器不可用：auto 回退远端链路，force 直接选分支并带上错误", async () => {
  const brief = makeBrief({ softwareRequirement: "用 CI-03T 做语音台灯" });
  const missing = path.join(process.cwd(), "vendor", "__missing_productjson__");
  const auto = await withEnv(
    { SOFTWARE_PRODUCTJSON: "auto", SOFTWARE_PRODUCTJSON_DIR: missing },
    () => resolveSoftwareBranch({ brief }),
  );
  assert.equal(auto.branch, "remote");
  assert.ok(auto.libError, "应当记录生成器加载失败原因");

  const force = await withEnv(
    { SOFTWARE_PRODUCTJSON: "force", SOFTWARE_PRODUCTJSON_DIR: missing },
    () => resolveSoftwareBranch({ brief }),
  );
  assert.equal(force.branch, "productjson");
  assert.equal(force.module, null);
  assert.equal(force.forced, true);
  assert.match(force.reason, /不可用/);
});

test("协议文档类需求即使点名 CI-03T 也不重新生成固件", async () => {
  // 线上真实简报：用户确认的是「输出协议文档」，但需求里出现了 CI-03T / 固件字样，
  // 之前会被误判成固件需求、再生成一遍固件。交付物是文档 → 走远端执行器。
  const brief = makeBrief({
    taskName: "语音空调串口协议文档",
    summary:
      "为已生成的 CI-03T 语音空调固件输出一份可直接对接的串口协议说明文档（Markdown + 指令表），" +
      "以确认的 9 条命令为准，不改动固件。",
    softwareRequirement:
      "整理《语音模组 → 空调控制板串口协议 V1.0》文档：命令表、ACK/状态帧、超时/重发/异常分支；" +
      "交付 Markdown + 指令表。",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "doc");
  assert.equal(decision.module?.name, "CI-03T");
  assert.match(decision.reason, /文档/);
  assert.match(decision.notice, /本地/);
  assert.match(decision.notice, /不重新生成固件/);
});

test("「已构建的固件」是名词，不能当成要重新生成固件", async () => {
  // 线上第二次误判的原文：简报里写「已构建的语音空调固件」，之前被固件动作正则命中。
  const brief = makeBrief({
    taskName: "语音空调控制协议文档",
    summary:
      "为已构建的语音空调固件（CI-03T · 32 条命令）输出一份完整的语音—空调控制协议文档和指令表，" +
      "供空调主板固件与语音模组对接使用。",
    softwareRequirement:
      "基于本次已构建的 CI-03T 语音空调固件（33 个行为 / 32 条命令 / 10 个引脚配置），" +
      "输出一份对接口径统一的控制协议文档与指令表。内容覆盖 UART 精简 ASCII 行协议的 CMD/ACK/STAT 帧格式、" +
      "把已构建固件中的 34 个行为、33 条命令逐条列出（含参数与语义）、超时重发与失败播报的容错机制、" +
      "语音播报与命令的映射关系、引脚定义表，以及机器可读指令表。" +
      "交付 Markdown 文档 + JSON/CSV 指令表，不涉及固件逻辑修改。",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "doc");
  assert.equal(decision.module?.name, "CI-03T");
  assert.match(decision.notice, /本地/);
});

test("既要生成固件又要写说明时仍然走固件分支", async () => {
  const brief = makeBrief({
    summary: "用 CI-03T 生成语音灯固件，并输出一份使用说明",
    softwareRequirement: "用 CI-03T 做语音开关灯，生成固件，并输出使用说明文档",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "CI-03T");
});

test("「做语音台灯 + 输出调试说明」仍是固件需求", async () => {
  const brief = makeBrief({
    summary: "做一款 CI-03T 语音台灯，并输出调试说明",
    softwareRequirement: "用 CI-03T 做语音台灯，开关灯与亮度调节，最后输出一份调试说明",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "productjson");
});

test("给现有固件写测试报告 / 对接说明：走本地文档分支", async () => {
  const brief = makeBrief({
    summary: "为已生成的 CI-03T 空调固件补一份测试报告与对接说明",
    softwareRequirement: "针对现有固件的命令词逐条验证，输出测试报告与对接说明（Markdown）",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "doc");
  assert.equal(decision.module?.name, "CI-03T");
});

test("不带模组的纯文档需求：判文档分支，但由调用方按有无本地 JSON 决定走不走远端", async () => {
  const brief = makeBrief({
    summary: "写一份订单后台的产品需求文档",
    softwareRequirement: "输出需求文档：页面清单、接口约定、验收标准，交付 Markdown",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "doc");
  assert.equal(decision.module, null);
  assert.match(decision.notice, /不涉及固件生成/);
});

test("CI-03T 英文配置使用英文声学模型，切回中文恢复默认模型", async () => {
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const spec = await alignVoiceModel({
    product: { name: "Heater", module: module.name, language: "en" },
    voice: { speaker: "Dora" },
    wakeup: { words: ["HI XIAOMEI"] },
    behaviors: [{ action: "TurnOn", trigger: ["cmd"], words: ["TURN ON"], reply: "OK" }],
  }, module);
  const result = await compileProductJson(spec);
  assert.ok(result.ok, result.errors.join("\n"));
  assert.equal(JSON.parse(result.doc._ver_list[0].signal).ACmodel, "V01111");
  const cn = await alignVoiceModel({ ...spec, product: { ...spec.product, language: "cn" } }, module);
  assert.equal(cn.signal.ACmodel, "V00864");
});

test("英文训练词与正常播报分开处理，旧中文退出默认值不会泄漏到英文版", async () => {
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const options = buildVoiceOptions(module, await getModuleCapability(module.name));
  assert.equal(options.groups.en.wakeWords[0], "SMART-ASSISTANT");
  const spec = normalizeSpec({
    product: { name: "Heater", language: "en" },
    signal: { ACmodel: "V01111" },
    wakeup: { words: ["smart assistant"], replies: ["Yes?"] },
    voice: { speaker: "Dora", exit: { cmds: ["退下"], replies: ["有需要再叫我"], time_replies: ["有需要再叫我"] } },
    behaviors: [{ action: "HeatOn", trigger: ["cmd"], words: ["start heating", "warm up"], reply: "Level one." }],
  }, module);
  const result = await compileProductJson(spec);
  assert.ok(result.ok, result.errors.join("\n"));
  const version = result.doc._ver_list[0];
  const actions = JSON.parse(version.action_config);
  assert.equal(actions[0].word, "SMART-ASSISTANT");
  assert.equal(actions[1].word, "START-HEATING|WARM-UP");
  const cmd = JSON.parse(version.cmd).cmdWord[0];
  assert.equal(cmd.word, actions[1].word);
  assert.equal(cmd.reply, "Level one.");
  const other = JSON.parse(version.other_config);
  assert.deepEqual(other.exitCmd, ["STOP-LISTENING"]);
  assert.deepEqual(other.exitReply, ["Goodbye."]);
  assert.deepEqual(other.timeExitReply, ["Goodbye."]);
  version.other_config = JSON.stringify({ ...other, exitCmd: ["退下"], timeExitReply: ["有需要再叫我"] });
  const invalid = await validateProductJsonDoc(result.doc);
  assert.match(invalid.errors.join(" "), /exitCmd/);
  assert.match(invalid.errors.join(" "), /timeExitReply/);
  spec.behaviors[0].reply = "第一档";
  assert.match((await compileProductJson(spec)).errors.join(" "), /英文播报/);
});

test("SU 英文用空格分词，自定义退出命令和两种回复分别保留", () => {
  const spec = englishVoiceSpec({
    product: { module: "SU-03T", language: "en" },
    wakeup: { words: ["Silver-Planet"] },
    voice: { exit: { cmds: ["Go-to-sleep"], replies: ["Bye."], time_replies: ["Ready."] } },
  });
  assert.deepEqual(spec.wakeup.words, ["Silver Planet"]);
  assert.deepEqual(spec.voice.exit, { cmds: ["Go to sleep"], replies: ["Bye."], time_replies: ["Ready."] });
});

test("示例 spec 能编译成通过校验的产品版本 JSON", async () => {
  const specPath = path.join(
    process.cwd(),
    "vendor",
    "productjson-ts",
    "examples",
    "spec_ci03t_lamp.json",
  );
  const spec = JSON.parse(readFileSync(specPath, "utf8"));
  const compiled = await compileProductJson(spec);
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  assert.equal(compiled.summary.moduleName, "CI-03T");
  assert.ok(compiled.summary.commands >= 1);
  assert.ok(compiled.summary.pins >= 10);
});

test("未知模组的 spec 编译会报可读错误", async () => {
  await assert.rejects(
    () => compileProductJson({ product: { name: "x", module: "NOPE-1", language: "cn" } }),
    /未知模组|NOPE/,
  );
});

function minimalSpec(extra: Record<string, any> = {}): any {
  return {
    env: { module_id: 21, goods_id: 3, scene_id: 2 },
    product: { name: "退出默认值测试", language: "cn", module: "CI-03T", goods_name: "智能家居" },
    version: { mode: 2, describe: "默认值", date: "20261205" },
    wakeup: { sensitive: "middle", words: ["你好小灯"], replies: [] },
    pins: [],
    behaviors: [
      {
        action: "LedOn",
        trigger: ["cmd"],
        words: ["开灯"],
        reply: "",
        controls: [{ type: "gpio", function: "GPIO_A0", op: "set", voltage: "high" }],
      },
    ],
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [],
    ...extra,
  };
}

function otherConfigOf(doc: any): any {
  const ver = doc._ver_list ? doc._ver_list[0] : doc;
  return typeof ver.other_config === "string" ? JSON.parse(ver.other_config) : ver.other_config;
}

function studyConfigOf(doc: any): any {
  const ver = doc._ver_list ? doc._ver_list[0] : doc;
  return typeof ver.study_config === "string" ? JSON.parse(ver.study_config) : ver.study_config;
}

test("study_config 必须带全 9 条 (CWSL_*)，open=0 也一样", async () => {
  // 平台版本详情页 updVerStudyCfg() 假定 (CWSL_REGISTRATION_WAKE) 一定在，
  // actions 为空会让页面初始化抛 Cannot read properties of null，
  // 结果就是 cannotSave=1、点保存只弹「保存失败」且不发请求。见 README。
  const compiled = await compileProductJson(minimalSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  const study = studyConfigOf(compiled.doc);
  assert.equal(study.open, "0");
  assert.ok(Array.isArray(study.actions), "actions 必须是数组");
  assert.equal(study.actions.length, 9, "固定 9 条 (CWSL_*) 回复模板");
  const wake = study.actions.find((a: any) => a.action === "(CWSL_REGISTRATION_WAKE)");
  assert.ok(wake, "必须有 (CWSL_REGISTRATION_WAKE)");
  assert.ok(Array.isArray(wake.replys) && wake.replys.length > 0, "它的 replys 不能为空");
  const ids = wake.replys.map((r: any) => r.id).filter(Boolean);
  assert.ok(ids.includes("(CWSL_REGISTRATION_NEXT)"));
  assert.ok(ids.includes("(CWSL_REG_FAILED_DEFAULT_CMD_CONFLICT)"));
});

test("退出配置默认：超时 15 秒、退出回复「有需要再叫我」、退出词「退下」", async () => {
  const compiled = await compileProductJson(minimalSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  const other = otherConfigOf(compiled.doc);
  assert.equal(other.exitTime, 15, "超时退出默认 15 秒");
  assert.deepEqual(other.exitReply, ["有需要再叫我"]);
  assert.deepEqual(other.timeExitReply, ["有需要再叫我"], "超时退出回复也用同一句默认");
  assert.deepEqual(other.exitCmd, ["退下"]);
});

test("退出配置：spec 显式指定时尊重用户值，不被默认值覆盖", async () => {
  const compiled = await compileProductJson(
    minimalSpec({
      voice: {
        welcome: { enable: false },
        exit: { time: 30, cmds: ["再见"], replies: ["好走"] },
      },
    }),
  );
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  const other = otherConfigOf(compiled.doc);
  assert.equal(other.exitTime, 30);
  assert.deepEqual(other.exitReply, ["好走"]);
  assert.deepEqual(other.timeExitReply, ["好走"]);
  assert.deepEqual(other.exitCmd, ["再见"]);
});

test("模型输出里的 JSON 能被取出来，spec 会被收敛到目标模组", async () => {
  const parsed = extractJsonObject(
    '这是配置：\n```json\n{"product":{"name":"小夜灯","language":"jp"},"env":{"module_id":9}}\n```\n完',
  );
  assert.ok(parsed, "应当取出 JSON");
  const modules = await listProductJsonModules();
  const ci = modules.find((item) => item.name === "CI-03T");
  assert.ok(ci);
  const spec = normalizeSpec(parsed?.value, ci);
  assert.equal(spec.product.module, "CI-03T");
  assert.equal(spec.product.language, "cn", "不支持的语言要回落到默认语言");
  assert.equal(spec.env, undefined, "env 交给能力字典默认值");
  assert.equal(spec.version.mode, 2);
});

test("本地任务 ID 满足 tasks.task_id VARCHAR(36)", () => {
  const id = createLocalTaskId();
  assert.match(id, /^pj[0-9a-f]{32}$/);
  assert.ok(id.length <= 36);
});

test("配置层：环境变量生效，缺省回落到内置默认值", async () => {
  const settings = await withEnv(
    {
      SOFTWARE_PRODUCTJSON: "force",
      SOFTWARE_PRODUCTJSON_LIVE: "required",
      PRODUCTJSON_USER: "voice-user",
      PRODUCTJSON_BASE: "https://example.test/home",
      PRODUCTJSON_TRAIN_TIMEOUT_SECONDS: "600",
    },
    async () => getProductJsonSettings(),
  );
  assert.equal(settings.mode, "force");
  assert.equal(settings.live, "required");
  assert.equal(settings.user, "voice-user");
  assert.equal(settings.base, "https://example.test/home");
  assert.equal(settings.trainTimeoutSec, 600);
  assert.equal(settings.firmwareTimeoutSec, 900, "未设置时用默认 900");
  assert.equal(settings.specAttempts, 2);
  assert.ok(settings.dir.endsWith("vendor\\productjson-ts") || settings.dir.endsWith("vendor/productjson-ts"));
});

test("配置摘要不泄露密码，只给是否已配置", async () => {
  const summary = await withEnv({ PRODUCTJSON_USER: "u", PRODUCTJSON_PWD: "secret" }, async () =>
    summarizeProductJsonSettings(),
  );
  assert.equal(summary.user, "u");
  assert.equal(summary.hasPassword, true);
  assert.equal("password" in summary, false);
});

test("下载文件名：保留中文、去掉非法字符、空值兜底任务 ID", () => {
  const name = productJsonFileName(
    { productName: "智能台灯", version: "20261204001" },
    "pjabc",
  );
  assert.equal(name, "智能台灯-20261204001.json");
  const sanitized = productJsonFileName({ productName: 'a/b:c*?"<>|', version: "1" }, "pjabc");
  assert.equal(sanitized, "a-b-c--1.json");
  assert.equal(productJsonFileName({ productName: "", version: "" }, "pjabc"), "pjabc-product.json");
});

test("JL-17T 已接入：命中 productjson 分支且不弹降级提示", async () => {
  for (const name of ["JL-17T"]) {
    const brief = makeBrief({
      summary: "JL-17T 语音灯",
      softwareRequirement: `用 ${name} 做语音开关灯与亮度调节`,
      taskName: "语音灯",
    });
    const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
      resolveSoftwareBranch({ brief, chipNames: [name] }),
    );
    assert.equal(decision.branch, "productjson", `${name} 应当命中产品版本 JSON 分支`);
    assert.equal(decision.module?.name, "JL-17T", `${name} 应解析到 JL-17T`);
    assert.equal(decision.notice, "");
    assert.deepEqual(decision.unsupportedModules, []);
  }
});

test("字典里没有的语音模组仍显式降级（防静默走远端）", async () => {
  // 真实能力字典已经覆盖全部内置语音模组，这里用「缩减到只剩 CI-03T 的字典」复现降级提示
  const { findUnsupportedModuleHits } = await import("../src/software/productjson/supportMatrix");
  const modules = await listProductJsonModules();
  const ci03t = modules.find((item) => item.name === "CI-03T");
  assert.ok(ci03t);
  const hits = findUnsupportedModuleHits({
    text: "用 SU-03T 做语音灯",
    chipNames: ["SU-03T"],
    modules: [ci03t!],
  });
  assert.deepEqual(
    hits.map((item) => item.name),
    ["SU-03T 离线语音模组"],
  );
  assert.match(hits[0]?.note ?? "", /未接入产品版本 JSON 生成器/);
  assert.match(hits[0]?.note ?? "", /走远端执行器/);
});

test("命中 CI-03T 时不出现降级提示", async () => {
  const brief = makeBrief({ softwareRequirement: "用 CI-03T 做语音台灯" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["CI-03T"] }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.notice, "");
  assert.deepEqual(decision.unsupportedModules, []);
});

test("ESP32-S3 等通用 MCU 不算降级：不弹「暂不支持自动生成固件」", async () => {
  const brief = makeBrief({ softwareRequirement: "ESP32-S3 天气时钟，带 OLED 屏" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["ESP32-S3"] }),
  );
  assert.equal(decision.branch, "remote");
  assert.deepEqual(decision.unsupportedModules, []);
  assert.equal(decision.notice, "");
});

test("SOFTWARE_PRODUCTJSON=off 是人为关闭，不弹降级提示", async () => {
  const brief = makeBrief({ softwareRequirement: "用 SU-03T 做语音灯" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "off" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["SU-03T"] }),
  );
  assert.equal(decision.branch, "remote");
  assert.equal(decision.notice, "");
});

test("支持矩阵：支持的模组排在前，硬件侧其余模组标为不支持", async () => {
  const modules = await listProductJsonModules();
  const rows = buildModuleSupportMatrix(modules);
  assert.ok(rows.length > modules.length, "除能力字典外还应列出硬件侧已知模组");

  const ci = rows.find((row) => row.name === "CI-03T");
  assert.ok(ci);
  assert.equal(ci?.supported, true);
  assert.equal(ci?.moduleId, 21);
  assert.equal(ci?.pSystem, "qytl_ci1302");
  assert.ok((ci?.pinCount ?? 0) >= 10);

  const su = rows.find((row) => row.name === "SU-03T");
  assert.ok(su, "SU-03T 应当出现在矩阵里");
  assert.equal(su?.supported, true, "SU-03T 已接入产品版本 JSON 生成");
  assert.equal(su?.moduleId, 6);
  assert.equal(su?.pSystem, "yzs1");

  const jl = rows.find((row) => row.name === "JL-17T");
  assert.ok(jl, "JL-17T 应当出现在矩阵里");
  assert.equal(jl?.supported, true, "JL-17T 已接入产品版本 JSON 生成");
  assert.equal(jl?.moduleId, 52);
  assert.equal(jl?.pSystem, "jl_ac791n");
  assert.equal(jl?.chipType, "JL-AC7911");
  assert.equal(jl?.pinCount, 25);
  assert.match(jl?.note ?? "", /已接入/);

  const esp = rows.find((row) => row.name.includes("ESP32-S3"));
  assert.ok(esp);
  assert.equal(esp?.supported, false);
  assert.match(esp?.note ?? "", /通用 MCU/);

  const firstUnsupported = rows.findIndex((row) => !row.supported);
  assert.ok(firstUnsupported > 0, "前面应当至少有一个支持的模组");
  assert.ok(
    rows.slice(firstUnsupported).every((row) => !row.supported),
    "不支持的行必须全部排在后面",
  );
});

test("生成器无能力字典时：整个矩阵降级，并在说明里写清原因", () => {
  const rows = buildModuleSupportMatrix([]);
  assert.ok(rows.length > 0, "硬件侧模组仍要列出来");
  assert.ok(rows.every((row) => !row.supported));
  assert.match(rows[0].note, /能力字典不可用/);
});

// ---------------------------------------------------------------- 新接入模组
/** 平台侧核对的 module_id / p_system / 芯片 / Flash / 引脚数（2026-12-08 实测） */
const NEW_MODULES: Array<{
  name: string;
  moduleId: number;
  pSystem: string;
  chip: string;
  flashKb: number;
  pins: number;
  languages: string[];
  /** 版本 mode：蜂鸟M/启英泰伦 2；蜂鸟B/LPro 必须 1（平台会把 mode=2 的 appType 覆盖成蜂鸟M） */
  mode: number;
}> = [
  { name: "SU-03T", moduleId: 6, pSystem: "yzs1", chip: "US516P6", flashKb: 2048, pins: 11, languages: ["cn", "en"], mode: 2 },
  { name: "SU-23T", moduleId: 24, pSystem: "yzs_hb_lpro2", chip: "US513U61", flashKb: 1024, pins: 13, languages: ["cn", "en"], mode: 1 },
  { name: "SU-63T", moduleId: 20, pSystem: "yzs_hb_b_bt", chip: "US665P31", flashKb: 1024, pins: 10, languages: ["cn"], mode: 1 },
  { name: "CI-95C1", moduleId: 39, pSystem: "qytl_ci1311", chip: "CI1311", flashKb: 1024, pins: 5, languages: ["cn", "en", "jp", "kr"], mode: 2 },
  { name: "CI-95C2", moduleId: 38, pSystem: "qytl_ci1312", chip: "CI1312", flashKb: 2048, pins: 5, languages: ["cn", "en", "jp", "kr"], mode: 2 },
  { name: "CI-73T1", moduleId: 42, pSystem: "qytl_ci13241", chip: "CI13241", flashKb: 1024, pins: 13, languages: ["cn", "en", "jp", "kr"], mode: 2 },
  { name: "CI-73T2", moduleId: 43, pSystem: "qytl_ci13242", chip: "CI13242", flashKb: 2048, pins: 13, languages: ["cn", "en", "jp", "kr"], mode: 2 },
  // JL-17T：杰理 AC791N，8MB Flash，中文单语言；走云知声算法族（family=yzs）但 mode 不强制 1
  { name: "JL-17T", moduleId: 52, pSystem: "jl_ac791n", chip: "JL-AC7911", flashKb: 8192, pins: 25, languages: ["cn"], mode: 2 },
];

/** 每个模组编译一份最小可用 spec（GPIO 开灯），确认能过 build()+validate() */
async function compileMinimalSpec(
  moduleName: string,
  overrides: Record<string, any> = {},
): Promise<any> {
  const cap = await getModuleCapability(moduleName);
  const pins: any[] = Array.isArray(cap.pins) ? cap.pins : [];
  const gpio = pins.find((pin) => String(pin.default_function).startsWith("GPIO")) ?? pins[0];
  const fn = String(gpio.default_function).startsWith("GPIO")
    ? gpio.default_function
    : (gpio.functions ?? []).find((item: string) => item.startsWith("GPIO"));
  const spec: any = {
    product: { name: "验证产品", language: "cn", module: moduleName },
    version: { date: "20261208", describe: "模组能力验证" },
    wakeup: { words: ["你好小美"], replies: ["我在"] },
    behaviors: [
      {
        action: "TurnOn",
        trigger: ["cmd"],
        words: ["打开台灯"],
        reply: "好的",
        controls: [{ type: "gpio", function: fn, op: "set", voltage: "high" }],
      },
    ],
  };
  return compileProductJson({
    ...spec,
    ...overrides,
    product: { ...spec.product, ...(overrides.product ?? {}) },
  });
}

function parseCmd(doc: any): any {
  return JSON.parse(doc._ver_list[0].cmd);
}

test("新接入的 8 类模组：能力字典完整，且都能编译出通过校验的产品版本 JSON", async () => {
  const modules = await listProductJsonModules();
  for (const expected of NEW_MODULES) {
    const module = modules.find((item) => item.name === expected.name);
    assert.ok(module, `${expected.name} 应当出现在能力字典里`);
    assert.equal(module?.moduleId, expected.moduleId, `${expected.name} module_id`);
    assert.equal(module?.pSystem, expected.pSystem, `${expected.name} p_system`);
    assert.equal(module?.chipType, expected.chip, `${expected.name} 芯片`);
    assert.equal(module?.flashLimitKb, expected.flashKb, `${expected.name} Flash`);
    assert.equal(module?.pinCount, expected.pins, `${expected.name} 引脚数`);
    assert.deepEqual(module?.languages, expected.languages, `${expected.name} 语言`);

    const compiled = await compileMinimalSpec(expected.name);
    assert.equal(
      compiled.ok,
      true,
      `${expected.name} 应当编译通过：${compiled.errors.slice(0, 3).join(" | ")}`,
    );
    const doc = compiled.doc as any;
    assert.equal(doc.module_id, expected.moduleId);
    assert.equal(doc._p_system_, expected.pSystem);
    assert.equal(doc._module_name_, expected.name);
    assert.equal(doc._ver_list[0].mode, expected.mode, `${expected.name} 版本 mode`);
    // 引脚表要全量输出（平台按整表导入）
    const pinConfig = JSON.parse(doc._ver_list[0].pin_config);
    assert.equal(pinConfig.length, expected.pins);
  }
});

test("JL-17T 版本 JSON 结构：comm_config / cmd 默认块与平台版本页硬依赖对齐", async () => {
  const compiled = await compileMinimalSpec("JL-17T", {
    product: { name: "JL 语音灯" },
  });
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  assert.equal((compiled.doc as any)._module_name_, "JL-17T");
  const ver = (compiled.doc as any)._ver_list[0];
  const parse = (text: any) => (typeof text === "string" ? JSON.parse(text) : text);

  // comm_config：JL 版本页 CommJlAc791n.vue 会直接读 wifi/ble/links/trans_rules，
  // 只写 {protocol_ids:[]} 会让页面打不开
  const comm = parse(ver.comm_config);
  assert.deepEqual(Object.keys(comm).sort(), [
    "ble",
    "links",
    "protocol_ids",
    "topics",
    "trans_rules",
    "wifi",
  ]);
  assert.equal(comm.wifi.name, "JL-17T");
  assert.equal(comm.ble.name, "JL-17T");
  assert.deepEqual(comm.links, []);
  assert.deepEqual(comm.protocol_ids, []);

  // cmd：CmdJlAc791n.vue 的 assignCmd()/updVerCmdCfg() 无条件读这些字段
  const cmd = parse(ver.cmd);
  for (const key of [
    "cmdOnlineDisable",
    "cmdPlayingDo",
    "agent",
    "mcp",
    "iot",
  ]) {
    assert.ok(key in cmd, `JL 的 cmd 必须包含 ${key}（平台版本页硬依赖）`);
  }
  // 默认开启小程序（平台真实产品都是 iotserver=enable）：页面/控件由产品模板生成
  assert.equal(cmd.iot.iotserver, "enable", "JL 默认开启小程序");
  assert.equal(cmd.iot.iot_profile.id, "JL_17T");
  assert.equal(cmd.iot.iot_profile.ble, "enable");
  assert.equal(cmd.iot.iot_profile.wifi, "enable");
  assert.ok(
    Array.isArray(cmd.iot.ui_data) && cmd.iot.ui_data.length === 1,
    "iot.ui_data 必须是页面数组（null/[] 会让平台版本页崩溃）",
  );
  assert.equal(cmd.iot.ui_data[0]?.page?.params?.id, "JL_17T");
  assert.ok(
    Array.isArray(cmd.iot.ui_data[0]?.items) && cmd.iot.ui_data[0].items.length > 0,
    "默认开启小程序时应有产品模板生成的控件",
  );
  assert.equal(cmd.mcp.is_publish, false);
  assert.equal(cmd.agent.agentserver, "disable");
  // 屏（LVGL）/4G（LTE）/OTA 先默认关闭（能力字典默认值，与平台版本页关闭态一致）
  assert.equal(cmd.lvgl.lvglserver, "disable");
  assert.equal(cmd.lte.enable, "disable");
  assert.equal(cmd.ota.enable, false);

  // signal：JL 的 SignalJlAc791n 默认带 aec_gain（平台真实导出是数字 70）
  const signal = parse(ver.signal);
  assert.equal(signal.aec_gain, 70);
  assert.equal(typeof signal.aec_gain, "number");

  // 自学习用 yzs 版模板（startStudy…），不是 qytl 的 (CWSL_*)
  const study = parse(ver.study_config);
  assert.ok(study.actions.some((item: any) => item.action === "startStudy"));

  // 用户明确不要小程序时关闭，但仍保留结构完整的关闭态（页面数组，不能是 []/null）
  const off = await compileMinimalSpec("JL-17T", { iot: { enable: false } });
  const offCmd = parse((off.doc as any)._ver_list[0].cmd);
  assert.equal(offCmd.iot.iotserver, "disable");
  assert.ok(Array.isArray(offCmd.iot.ui_data) && offCmd.iot.ui_data.length === 1);
  assert.equal(offCmd.iot.ui_data[0]?.page?.params?.id, "JL_17T");
});

test("生成前语音配置：唤醒词三个默认、音色取自模组库、试听地址按族", async () => {
  const modules = await listProductJsonModules();
  const su63t = modules.find((item) => item.name === "SU-63T");
  assert.ok(su63t);
  const suOptions = buildVoiceOptions(su63t!, await getModuleCapability("SU-63T"));
  assert.equal(suOptions.required, true);
  assert.equal(suOptions.groups.cn.wakeWords.length, 3);
  assert.equal(suOptions.groups.cn.welcomes.length, 3);
  // SU-63T 能力字典只有 7 个中文发音人，不能多也不能少
  assert.equal(suOptions.groups.cn.speakers.length, 7);
  assert.deepEqual(
    suOptions.groups.cn.speakers.map((item) => item.pinyin),
    ["xuanxuan", "lingling", "tangtang", "kiyo", "xiaowen", "xiaofeng", "tiantian"],
  );
  assert.ok(
    suOptions.groups.cn.speakers.every((item) =>
      item.previewUrl.startsWith("https://smartpi.cn/static/audios/"),
    ),
  );
  assert.equal(suOptions.defaults?.speaker, "kiyo");
  assert.equal(suOptions.defaults.volume, 100);

  const ci03t = modules.find((item) => item.name === "CI-03T");
  assert.ok(ci03t);
  const ciOptions = buildVoiceOptions(ci03t!, await getModuleCapability("CI-03T"));
  assert.equal(ciOptions.groups.cn.speakers.length, 14);
  assert.equal(ciOptions.groups.en.speakers.length, 6);
  assert.ok(ciOptions.groups.cn.speakers[0].previewUrl.endsWith("/static/audios_qytl/chengzi.wav"));
  assert.ok(ciOptions.groups.en.speakers[0].previewUrl.endsWith("/static/audios_qytl/Dora_en.wav"));
});

test("生成前语音配置：非法音色/唤醒词要拦下", async () => {
  const modules = await listProductJsonModules();
  const su63t = modules.find((item) => item.name === "SU-63T")!;
  const capability = await getModuleCapability("SU-63T");
  const base = {
    language: "cn",
    wakeupWord: "你好小美",
    speaker: "kiyo",
    welcome: "设备已启动",
  };
  assert.deepEqual(validateVoicePreference(su63t, capability, base), []);
  assert.match(
    validateVoicePreference(su63t, capability, { ...base, speaker: "not-a-speaker" }).join("；"),
    /不在 SU-63T/,
  );
  assert.match(
    validateVoicePreference(su63t, capability, { ...base, wakeupWord: "你好1" }).join("；"),
    /不能含数字/,
  );
  assert.match(
    validateVoicePreference(su63t, capability, { ...base, welcome: "已启动第1版" }).join("；"),
    /开机播报不能含数字/,
  );
  assert.match(
    validateVoicePreference(su63t, capability, { ...base, language: "en" }).join("；"),
    /不在 SU-63T 的支持范围/,
  );

  // CI-03T 支持英文：英文唤醒词可以带空格，不能被中文标点规则误杀
  const ci03t = modules.find((item) => item.name === "CI-03T")!;
  const ciCap = await getModuleCapability("CI-03T");
  const ciOptions = buildVoiceOptions(ci03t, ciCap);
  const enDefault = ciOptions.groups.en.speakers[0];
  assert.deepEqual(
    validateVoicePreference(ci03t, ciCap, {
      language: "en",
      wakeupWord: "HI XIAOMEI",
      speaker: enDefault.pinyin,
      welcome: "Device ready. How can I help you?",
    }),
    [],
  );
});

test("播报音量按模组预填，只接受 0–100 的整数，旧请求保留原配置", async () => {
  const module = (await listProductJsonModules()).find((item) => item.name === "JL-17T")!;
  const capability = await getModuleCapability(module.name);
  const { defaults } = buildVoiceOptions(module, capability);
  assert.equal(defaults.volume, 50);
  assert.equal(buildVoiceOptions(module, { ...capability, default_voice: { volume: 0 } }).defaults.volume, 0);
  for (const volume of [0, 37, 100]) {
    const voice = { ...defaults, volume };
    assert.deepEqual(validateVoicePreference(module, capability, voice), []);
    assert.equal(applyVoicePreference({ voice: { volume: 80 } }, voice).voice.volume, volume);
  }
  for (const volume of [-1, 101, 2.5, NaN, "50", null, false]) {
    const errors = validateVoicePreference(module, capability, { ...defaults, volume: volume as number });
    assert.match(errors.join("；"), /音量/);
  }
  const legacy = { ...defaults, volume: undefined };
  assert.deepEqual(validateVoicePreference(module, capability, legacy), []);
  assert.equal(applyVoicePreference({ voice: { volume: 80 } }, legacy).voice.volume, 80);
  assert.ok(!("volume" in applyVoicePreference({}, legacy).voice));
  assert.doesNotMatch(describeVoicePreference(legacy), /音量/);
});

test("用户选定的唤醒词、音色、静音和开机播报会写入产品版本 JSON", async () => {
  const voice = {
    language: "cn",
    wakeupWord: "你好小云",
    speaker: "lingling",
    volume: 0,
    welcome: "台灯已启动",
  };
  const spec = applyVoicePreference(
    {
      product: { name: "智能台灯", language: "cn", module: "SU-63T" },
      version: { date: "20261208" },
      wakeup: { words: ["你好小美"], replies: ["我在"] },
      voice: { volume: 85, speed: 42 },
      behaviors: [
        { action: "TurnOn", trigger: ["cmd"], words: ["打开台灯"], reply: "好的", controls: [{ type: "play", texts: ["开灯"] }] },
      ],
    },
    voice,
  );
  const compiled = await compileProductJson(spec);
  assert.equal(compiled.ok, true, compiled.errors.slice(0, 3).join(" | "));
  const wake = JSON.parse((compiled.doc as any)._ver_list[0].wakeup);
  assert.deepEqual(wake.wakeupWord.map((item: any) => item.word), ["你好小云"]);
  const customVoice = JSON.parse((compiled.doc as any)._ver_list[0].custom_voice);
  assert.equal(customVoice.speaker.name_pinyin, "lingling");
  assert.equal(customVoice.volume, 0);
  assert.equal(customVoice.speed, 42);
  assert.match(describeVoicePreference(voice), /音量 0%/);
  assert.match(buildProductManual(compiled.doc).markdown, /播报音量 \| 0%/);
  const other = JSON.parse((compiled.doc as any)._ver_list[0].other_config);
  assert.equal(other.welcome, "custom");
  assert.equal(other.text, "台灯已启动");
});

test("SU-63T 默认开启小程序，控件按产品模板填充", async () => {
  const compiled = await compileMinimalSpec("SU-63T");
  assert.equal(compiled.ok, true, compiled.errors.slice(0, 3).join(" | "));
  const cmd = parseCmd(compiled.doc);
  assert.equal(cmd.iot?.iotserver, "enable", "SU-63T 默认要开小程序");
  assert.equal(cmd.iot?.iot_profile?.id, "SU_63T", "蓝牙模组的设备 id 是 SU_63T");

  const page = cmd.iot.ui_data?.[0];
  assert.ok(page && Array.isArray(page.items), "小程序页面要有控件");
  // 产品名里的「台灯」命中吸顶灯模板；控件标识与物模型属性一一对应
  assert.ok(
    page.items.some((item: any) => item.params?.name === "电源"),
    `应使用产品模板控件，实际：${page.items.map((i: any) => i.params?.name).join("/")}`,
  );
  assert.equal(cmd.iot.iotserverJson.properties.length, page.items.length);
  assert.deepEqual(
    cmd.iot.iotserverJson.properties.map((item: any) => item.identifier),
    page.items.map((item: any) => item.params.identifier),
  );
  assert.ok(Array.isArray(cmd.iot.iot_act_items) && cmd.iot.iot_act_items.length > 0);
});

test("SU-63T 小程序控件自动绑定到已生成的语音行为", async () => {
  const compiled = await compileMinimalSpec("SU-63T", {
    product: { name: "智能台灯" },
    behaviors: [
      { action: "TurnOn", trigger: ["cmd"], words: ["打开台灯", "开灯"], reply: "已开灯", controls: [{ type: "gpio", function: "GPIO_B01", op: "set", voltage: "high" }] },
      { action: "TurnOff", trigger: ["cmd"], words: ["关闭台灯", "关灯"], reply: "已关灯", controls: [{ type: "gpio", function: "GPIO_B01", op: "set", voltage: "low" }] },
      { action: "Brighter", trigger: ["cmd"], words: ["调亮一点"], reply: "已调亮", controls: [{ type: "gpio", function: "GPIO_B01", op: "increase" }] },
      { action: "ReadScene", trigger: ["cmd"], words: ["阅读模式"], reply: "阅读模式", controls: [{ type: "play", texts: ["阅读模式"] }] },
    ],
  });
  assert.equal(compiled.ok, true, compiled.errors.slice(0, 3).join(" | "));
  const cmd = parseCmd(compiled.doc);
  const items = cmd.iot.ui_data[0].items;
  const byName = (name: string) => items.find((item: any) => item.params.name === name);
  const power = byName("电源");
  const powerMap = Object.fromEntries(power.params.do_items.map((d: any) => [d.label, d.doAction]));
  assert.deepEqual(powerMap, { 关闭: "TurnOff", 打开: "TurnOn" }, "电源两个值都要绑到开/关行为");

  const scene = byName("场景");
  const read = scene.params.do_items.find((d: any) => d.label === "阅读");
  assert.equal(read.doAction, "ReadScene", "场景「阅读」按命令词绑定");

  const brightness = byName("亮度");
  assert.equal((brightness.params.do_items ?? []).length, 0, "滑块控件没有可绑定的枚举值");
  const brightnessBind = cmd.iot.iot_act_items
    .find((group: any) => group.identifier === brightness.params.identifier)
    .act_items.find((entry: any) => entry.oprMode === "2");
  assert.equal(brightnessBind?.doAction, "Brighter", "亮度滑块要绑到调亮行为");

  const colorTemp = byName("色温");
  const colorBind = cmd.iot.iot_act_items
    .find((group: any) => group.identifier === colorTemp.params.identifier)
    .act_items.find((entry: any) => entry.oprMode === "2");
  assert.equal(colorBind, undefined, "没有对应行为时不要硬绑");

  const powerBindings = cmd.iot.iot_act_items
    .find((group: any) => group.identifier === power.params.identifier)
    .act_items.filter((entry: any) => entry.oprMode === "2")
    .map((entry: any) => `${entry.inputValue}:${entry.doAction}`)
    .sort();
  assert.deepEqual(powerBindings, ["0:TurnOff", "1:TurnOn"]);
});

test("显示类控件能关联到同名变量（oprMode=4）", async () => {
  const compiled = await compileMinimalSpec("SU-63T", {
    product: { name: "智能空调" },
    variables: [{ name: "temperature", type: "int", def_val: 26 }],
    behaviors: [
      { action: "PowerOn", trigger: ["cmd"], words: ["打开空调"], reply: "已打开", controls: [{ type: "gpio", function: "GPIO_B01", op: "set", voltage: "high" }] },
      { action: "CoolMode", trigger: ["cmd"], words: ["制冷模式"], reply: "制冷", controls: [{ type: "play", texts: ["制冷"] }] },
    ],
  });
  assert.equal(compiled.ok, true, compiled.errors.slice(0, 3).join(" | "));
  const cmd = parseCmd(compiled.doc);
  const display = cmd.iot.ui_data[0].items.find((item: any) => item.type === "display3");
  assert.ok(display, "空调模板应带当前温度显示");
  const bind = cmd.iot.iot_act_items
    .find((group: any) => group.identifier === display.params.identifier)
    .act_items.find((entry: any) => entry.oprMode === "4");
  assert.equal(bind?.doAction, "temperature");
});

test("SU-63T 可按品类选模板，也能显式关闭小程序", async () => {
  const fan = await compileMinimalSpec("SU-63T", { product: { name: "智能风扇" } });
  const fanCmd = parseCmd(fan.doc);
  const fanNames = fanCmd.iot.ui_data[0].items.map((item: any) => item.params.name);
  assert.ok(fanNames.includes("摇头") && fanNames.includes("风速"), `应命中风扇模板：${fanNames.join("/")}`);

  const aircon = await compileMinimalSpec("SU-63T", { iot: { template: "aircon" } });
  const airconNames = parseCmd(aircon.doc).iot.ui_data[0].items.map((item: any) => item.params.name);
  assert.ok(airconNames.includes("设定温度"), `应命中空调模板：${airconNames.join("/")}`);

  const off = await compileMinimalSpec("SU-63T", { iot: { enable: false } });
  assert.equal(parseCmd(off.doc).iot, undefined, "显式关闭后不应写小程序配置");

  const offText = await compileMinimalSpec("SU-63T", { iot: { enable: "false" } });
  assert.equal(parseCmd(offText.doc).iot, undefined, "字符串 false 也要当成关闭");
});

test("不支持小程序的模组默认不写 iot 字段", async () => {
  for (const name of ["CI-03T", "SU-03T", "SU-23T"]) {
    const compiled = await compileMinimalSpec(name);
    assert.equal(compiled.ok, true, `${name}: ${compiled.errors.slice(0, 2).join(" | ")}`);
    assert.equal(parseCmd(compiled.doc).iot, undefined, `${name} 不应写小程序配置`);
  }
});

test("spec 提示词按模组说明小程序默认与产品模板", async () => {
  const { capabilityPromptText } = await import("../src/software/productjson/lib");
  const modules = await listProductJsonModules();
  const su63t = modules.find((item) => item.name === "SU-63T");
  const ci03t = modules.find((item) => item.name === "CI-03T");
  assert.ok(su63t && ci03t);

  const suPrompt = specSystemPrompt(su63t!, capabilityPromptText(await getModuleCapability("SU-63T"), su63t!));
  assert.match(suPrompt, /小程序/);
  assert.match(suPrompt, /产品模板/);
  assert.match(suPrompt, /ceilinglight/);

  const ciPrompt = specSystemPrompt(ci03t!, capabilityPromptText(await getModuleCapability("CI-03T"), ci03t!));
  assert.match(ciPrompt, /不支持小程序/);
  assert.doesNotMatch(ciPrompt, /"iot": \{"enable": true/);

  const jl = modules.find((item) => item.name === "JL-17T");
  assert.ok(jl);
  const jlCapability = capabilityPromptText(await getModuleCapability("JL-17T"), jl!);
  const jlPrompt = specSystemPrompt(jl!, jlCapability);
  // JL 有 WiFi+BLE 小程序且默认开启，提示词要讲清「默认开、用户明确不要再关」
  assert.match(jlPrompt, /支持小程序/);
  assert.match(jlPrompt, /默认开启/);
  assert.match(jlPrompt, /"enable": false/);
  assert.match(jlPrompt, /JL_17T/);
  // 控制项只能用 GPIO/UART/PWM；LCD/MIC/USB 等专用功能要从能力字典摘要里滤掉
  assert.match(jlPrompt, /控制项只能选 GPIO_/);
  assert.match(jlCapability, /可用 GPIO_PA10 \/ PWM_T2/);
  // 显示/麦克风专用功能不在「可用」列表里（默认功能名还会出现在「默认」位置，属正常）
  assert.doesNotMatch(jlCapability, /可用 [^\n]*LCD_/);
  assert.doesNotMatch(jlCapability, /可用 [^\n]*MIC/);
});

test("新模组的需求文本能命中，Flash 版本按型号后缀区分", async () => {
  const modules = await listProductJsonModules();
  assert.equal(findModuleInText("用 SU-03T 做语音灯", modules)?.name, "SU-03T");
  assert.equal(findModuleInText("用 SU-23T 做低功耗门铃", modules)?.name, "SU-23T");
  assert.equal(findModuleInText("用 SU-63T 做蓝牙灯", modules)?.name, "SU-63T");
  // 只写通用型号时按 2MB 版本生成；写全称则精确命中
  assert.equal(findModuleInText("用 CI-95C 做取暖器", modules)?.name, "CI-95C2");
  assert.equal(findModuleInText("用 CI-95C1 做取暖器", modules)?.name, "CI-95C1");
  assert.equal(findModuleInText("用 CI-73T 做风扇", modules)?.name, "CI-73T2");
  assert.equal(findModuleInText("用 CI-73T1 做风扇", modules)?.name, "CI-73T1");
  assert.equal(findModuleInText("用 CI1324 做风扇", modules)?.name, "CI-73T2");
  assert.equal(findModuleInText("用 JL-17T 做语音灯", modules)?.name, "JL-17T");
  assert.equal(findModuleByTokens(["JL-17T"], modules)?.name, "JL-17T");
  for (const alias of ["JL_17T", "JL17T", "JL-17T1", "JX-17T", "JX_17T", "JX17T", "AC791N"]) {
    assert.equal(findModuleInText("用 " + alias + " 做语音灯", modules), null);
    assert.equal(findModuleByTokens([alias], modules), null);
  }
  assert.equal(findModuleByTokens(["CI13241"], modules)?.name, "CI-73T1");
  assert.equal(findModuleByTokens(["CI-95C2"], modules)?.name, "CI-95C2");
});

test("新模组命中后走 productjson 分支，且不再弹降级提示", async () => {
  for (const name of ["SU-03T", "SU-23T", "SU-63T", "CI-95C1", "CI-95C2", "CI-73T1", "CI-73T2", "JL-17T"]) {
    const brief = makeBrief({ softwareRequirement: `用 ${name} 做语音灯` });
    const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
      resolveSoftwareBranch({ brief, chipNames: [name] }),
    );
    assert.equal(decision.branch, "productjson", `${name} 应当走 productjson`);
    assert.equal(decision.module?.name, name);
    assert.equal(decision.notice, "");
    assert.deepEqual(decision.unsupportedModules, []);
  }
});

test("自学习模板按族区分：yzs 用 startStudy 系列，qytl 用 (CWSL_*) 系列", async () => {
  const yzs = await compileMinimalSpec("SU-03T");
  const yzsStudy = JSON.parse((yzs.doc as any)._ver_list[0].study_config);
  assert.equal(yzsStudy.open, "0");
  assert.deepEqual(
    yzsStudy.actions.map((item: any) => item.action),
    ["startStudy", "clearStudy", "clearStuCmd", "clearStuWakeup", "startStuWakeup", "startStuCmd"],
  );

  const qytl = await compileMinimalSpec("CI-95C2");
  const qytlStudy = JSON.parse((qytl.doc as any)._ver_list[0].study_config);
  assert.equal(qytlStudy.open, "0");
  assert.ok(
    qytlStudy.actions.some((item: any) => item.action === "(CWSL_REGISTRATION_WAKE)"),
    "qytl 族必须带 (CWSL_REGISTRATION_WAKE)（平台版本详情页读它）",
  );

  // JL-17T 走云知声算法（family=yzs），自学习模板也必须是 startStudy 系列
  const jl = await compileMinimalSpec("JL-17T");
  const jlStudy = JSON.parse((jl.doc as any)._ver_list[0].study_config);
  assert.deepEqual(
    jlStudy.actions.map((item: any) => item.action),
    ["startStudy", "clearStudy", "clearStuCmd", "clearStuWakeup", "startStuWakeup", "startStuCmd"],
  );
});

test("JL-17T 玩具跨轮确认：目录元件映射为平台模组，明确外设范围", async () => {
  const brief = makeBrief({
    userMessage: "生成软件",
    summary: "儿童桌宠",
    softwareRequirement: "本地唤醒词与云端大模型语音对话，百度/京东/体验版，双眼圆屏自定义屏幕表情，舵机与触摸",
    recommendations: [{kind: "component", catalogId: "part:jl17t:JL-17T1", name: "JL-17T1 离线语音+大模型模组", required: true, source: "catalog"}],
  });
  const target = resolveTargetChipFromBrief(brief);
  assert.deepEqual(target, { name: "JL-17T", type: "module" });
  for (const chipNames of [[target?.name], [undefined]]) {
    const d = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () => resolveSoftwareBranch({ brief, chipNames }));
    assert.equal(d.branch, "productjson");
    assert.equal(d.module?.name, "JL-17T");
    assert.match(d.notice, /实机验证/);
  }
  const features = jlFeatures(brief.summary + brief.softwareRequirement);
  assert.equal(features.binding, "choose");
  assert.equal(features.display, undefined);
  brief.userMessage = "改为浏览器网页语音对话";
  const web = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () => resolveSoftwareBranch({brief, chipNames: [target?.name]}));
  assert.equal(web.branch, "remote");
});

test("未指定主控的离在线桌宠首推 JL-17T，保留明确指定的其他主控", async () => {
  const text = "为 AI 玩具桌宠实现本地唤醒加云端大模型对话，两块圆屏分别显示一只眼睛，两路舵机与触摸互动";
  for (const prefix of ["", "ESP32-S3 ", "浏览器网页"]) {
    const brief = makeBrief({ userMessage: prefix + text });
    const d = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () => resolveSoftwareBranch({brief}));
    assert.equal(d.module?.name ?? null, prefix ? null : "JL-17T");
  }
});

test("在线语音需求不走离线固件，即使简报误推了 SU-63T", async () => {
  const userMessage = "帮我做一个适合在B站玩的小游戏，用上语音模块";
  for (const text of [userMessage, "网页语音控制", "在线语音识别", "浏览器声控游戏", "H5语音模块"]) {
    assert.equal(looksLikeOfflineVoiceRequirement(text), false, text);
  }
  assert.equal(looksLikeOfflineVoiceRequirement("无需联网的语音控制开关"), true);
  const brief = makeBrief({ userMessage, recommendations: [
    { kind: "module", name: "SU-63T", required: true, source: "ai", catalogId: null },
  ] });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: [undefined] }),
  );
  assert.equal(decision.branch, "remote");
  assert.equal(decision.module, null);
});

test("否定清单里的联网/云端不算在线语音需求：CI-1302 取暖器走 CI-03T 固件分支", async () => {
  assert.equal(
    hasOnlineContext("不实现联网、App/小程序、云端对话、掉电记忆与恢复上次档位"),
    false,
  );
  assert.equal(hasOnlineContext("不需要联网，但需要在线语音升级"), true);

  const brief = makeBrief({
    taskName: "CI-1302 取暖器语音控制设计",
    taskDescription:
      "基于 CI-03T 离线语音模组做智能取暖器语音控制。软件基于 CI-03T 产品版本 JSON " +
      "生成唤醒词与命令词固件（关=0%，低档=40%，高档=100%），上电默认关闭档，不联网、不做掉电记忆。",
    summary:
      "CI-1302 智能取暖器语音控制设计：基于 CI-03T 离线语音模组，用语音控制 12V/24V 低压直流发热负载的开关与高、低两档功率，并交付控制载板与可烧录固件。",
    softwareRequirement:
      "基于 CI-03T 产品版本 JSON 生成离线语音固件：配置唤醒词与命令词（打开取暖器 / 关闭取暖器 / 低档 / 高档），" +
      "命令词触发后按固定 PWM 占空比输出：关=0%、低档=40%、高档=100%，PWM 使用硬件 PWM 引脚 16（与载板一致）；" +
      "语音播报确认执行结果。上电默认处于关闭档。不实现联网、App/小程序、云端对话、掉电记忆与恢复上次档位。" +
      "固件可直接生成并通过 UART0 烧录调试。",
    userMessage:
      "请根据下面的选择更新需求简报：\n" +
      "1. 取暖器的发热负载用什么电压和驱动方式？\n" +
      "   我的选择：低压直流发热（12V/24V）+ 板载 MOSFET\n" +
      "2. 语音控制要支持几个功率档位？\n" +
      "   我的选择：三档：关 / 低 / 高\n" +
      "3. 整机给模组的 5V 供电从哪里输入？\n" +
      "   我的选择：5V 适配器经 2P 端子（或 DC 座）输入\n" +
      "请据此更新计划。",
    recommendations: [
      {
        kind: "component",
        catalogId: "part:ci03t:CI-03T",
        name: "CI-03T 离线语音模组",
        source: "catalog",
        required: true,
      },
    ],
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: [undefined] }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "CI-03T");
  assert.equal(decision.notice, "");
});

test("结构化 voiceMode 优先于文本启发式：离线语音带在线升级字样仍走 JSON 分支", async () => {
  const requirement = "做一个离线语音台灯，支持在线固件升级，唤醒后能开关灯";
  const brief = makeBrief({
    voiceMode: "offline",
    summary: "离线语音台灯",
    softwareRequirement: requirement,
    taskName: "语音台灯",
  });
  // 旧文本启发式会被「在线固件升级」误判为在线语音；结构化字段应覆盖它。
  assert.equal(hasOnlineContext(requirement), true);
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "CI-03T");
  assert.match(decision.reason, /默认首推 CI-03T/);
});

test("结构化 voiceMode=online/hybrid 时交远端执行器，不再被文本里的离线措辞带偏", async () => {
  for (const voiceMode of ["online", "hybrid"] as const) {
    const brief = makeBrief({
      voiceMode,
      summary: "语音识别服务",
      softwareRequirement: "做一个本地语音识别工具",
    });
    const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
      resolveSoftwareBranch({ brief }),
    );
    assert.equal(decision.branch, "remote");
    assert.equal(decision.module, null);
    assert.match(decision.reason, new RegExp(`语音模式为 ${voiceMode}`));
  }
});

test("未指定模组的离线语音需求：默认首推 CI-03T 并提示用户", async () => {
  const brief = makeBrief({
    summary: "离线语音台灯",
    softwareRequirement: "做一个离线语音台灯，唤醒后能开关灯、调亮度",
    taskName: "语音台灯",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "CI-03T");
  assert.match(decision.reason, /默认首推 CI-03T/);
  assert.match(decision.notice, /未指定语音模组/);
  assert.match(decision.notice, /CI-03T/);
  assert.deepEqual(decision.unsupportedModules, []);
});

test("点名 ESP32-S3 的语音需求：不套默认 CI-03T", async () => {
  const brief = makeBrief({
    summary: "ESP32-S3 语音助手",
    softwareRequirement: "用 ESP32-S3 做离线语音助手，唤醒后播报天气",
    taskName: "语音助手",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief, chipNames: ["ESP32-S3"] }),
  );
  assert.equal(decision.branch, "remote");
  assert.equal(decision.module, null);
  assert.equal(decision.notice, "");

  // 只写 ESP32（没有 -S3）同样视为用户已指定主控
  const generic = makeBrief({
    summary: "ESP32 语音灯",
    softwareRequirement: "用 ESP32 做离线语音灯，唤醒后开关灯",
    taskName: "语音灯",
  });
  const genericDecision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief: generic }),
  );
  assert.equal(genericDecision.branch, "remote");
  assert.equal(genericDecision.notice, "");
});

test("非语音需求：不套默认 CI-03T", async () => {
  const brief = makeBrief({
    summary: "订单管理后台",
    softwareRequirement: "用 Vue 做订单管理后台，接 MySQL",
    taskName: "订单后台",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "remote");
  assert.equal(decision.notice, "");
});

test("点名 JL-17T：走 productjson，不被默认 CI-03T 改判", async () => {
  const brief = makeBrief({
    softwareRequirement: "用 JL-17T 做离线语音灯",
    summary: "JL-17T 语音灯",
  });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "auto" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "productjson");
  assert.equal(decision.module?.name, "JL-17T", "JL-17T 应解析到已接入的 JL-17T");
  assert.doesNotMatch(decision.notice, /默认首推/);
  assert.equal(decision.notice, "");
});

test("离线语音意图判定：常见说法命中，纯软件「语音」不误判", () => {
  assert.equal(looksLikeOfflineVoiceRequirement("做一个离线语音台灯"), true);
  assert.equal(looksLikeOfflineVoiceRequirement("语音控制窗帘，唤醒词小白小白"), true);
  assert.equal(looksLikeOfflineVoiceRequirement("声控开关"), true);
  assert.equal(looksLikeOfflineVoiceRequirement("给客服系统加语音转写"), false);
  assert.equal(looksLikeOfflineVoiceRequirement("网页支持语音朗读"), false);
  assert.equal(looksLikeOfflineVoiceRequirement("企业官网与订单后台"), false);
});

function timerSpec(overrides: Record<string, any> = {}): any {
  return {
    product: { name: "定时风扇测试", language: "cn", goods_name: "智能风扇", module: "CI-03T" },
    version: { mode: 2, describe: "定时测试", date: "20261208" },
    wakeup: { sensitive: "middle", words: ["你好小云"], replies: ["我在"] },
    voice: {
      welcome: { enable: false },
      exit: { time: 15, cmds: ["退下"], replies: ["有需要再叫我"] },
    },
    pins: [],
    behaviors: [
      {
        action: "FanOn",
        trigger: ["cmd"],
        words: ["打开风扇"],
        reply: "已打开风扇",
        controls: [{ type: "gpio", function: "GPIO_A0", op: "set", voltage: "high" }],
      },
      {
        action: "StartTimer",
        trigger: ["cmd"],
        words: ["定时一小时"],
        reply: "已定时一小时",
        controls: [{ type: "sys", sys_type: "timer", sys_opr: "timer_start", data: "timer1h" }],
      },
      {
        action: "CancelTimer",
        trigger: ["cmd"],
        words: ["取消定时"],
        reply: "已取消定时",
        controls: [{ type: "sys", sys_type: "timer", sys_opr: "timer_stop" }],
      },
    ],
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [
      { name: "timer1h", time: 3600, action: "FanOn", reply: "定时结束" },
      { name: "timer2h", time: 7200, action: "FanOn", reply: "定时结束" },
    ],
    ...overrides,
  };
}

test("定时器控制生成对象型 sys_args，并自动展开 timer_stop 与超时行为", async () => {
  const compiled = await compileProductJson(timerSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  const version = compiled.doc._ver_list[0];
  const acts = JSON.parse(version.action_config);
  const cmds = JSON.parse(version.cmd).cmdWord;

  // 平台编译脚本按字典读 sys_args；生成器不能再写出 []（会 TypeError）
  for (const act of acts) {
    for (const ctrl of act.ctrl_items || []) {
      if (ctrl.params && ctrl.params.sys_args !== undefined) {
        assert.equal(Array.isArray(ctrl.params.sys_args), false, `${act.action} 的 sys_args 不能是数组`);
        assert.equal(typeof ctrl.params.sys_args, "object");
      }
    }
  }

  const timerCtrls = acts.flatMap((act: any) =>
    (act.ctrl_items || []).filter((ctrl: any) => ctrl.params?.sys_type === "timer"),
  );
  const starts = timerCtrls.filter((ctrl: any) => ctrl.params.sys_opr === "timer_start");
  assert.deepEqual(starts.map((ctrl: any) => ctrl.params.sys_args), [
    { arg1: "timer1h", arg2: 3600, arg3: "1" },
  ]);

  // 未指定 data 的 timer_stop 展开成「停止所有已声明定时器」
  const stops = timerCtrls.filter((ctrl: any) => ctrl.params.sys_opr === "timer_stop");
  assert.deepEqual(stops.map((ctrl: any) => ctrl.params.sys_args), [
    { arg1: "timer1h" },
    { arg1: "timer2h" },
  ]);

  // timers[].action 自动生成 _TIMER_OUT_ 超时行为（与平台真实配置一致）
  const eventActs = acts.filter((act: any) =>
    (act.trigger_items || []).some(
      (trig: any) => trig.triggerType === "event_in" && trig.params?.event_in?.event_name === "_TIMER_OUT_",
    ),
  );
  assert.deepEqual(eventActs.map((act: any) => act.action).sort(), ["t_timer1h", "t_timer2h"]);
  for (const act of eventActs) {
    assert.ok((act.ctrl_items || []).length > 0, `${act.action} 应复制目标行为的控制项`);
  }
  for (const name of ["t_timer1h", "t_timer2h"]) {
    const cmd = cmds.find((item: any) => item.action === name);
    assert.ok(cmd, `cmdWord 应包含 ${name}`);
    assert.deepEqual(cmd.trigger, ["event_in"]);
    assert.equal(cmd.isCMD, false);
  }
});

test("定时器缺少 time 时校验失败，不会带病生成", async () => {
  const compiled = await compileProductJson(
    timerSpec({ timers: [{ name: "timer1h", action: "FanOn" }] }),
  );
  assert.equal(compiled.ok, false);
  assert.ok(
    compiled.errors.some((line) => line.includes("arg2")),
    `应报告 timer_start 缺少时长：\n${compiled.errors.join("\n")}`,
  );
});

function suSpec(overrides: Record<string, any> = {}): any {
  return {
    product: { name: "SU规则测试", language: "cn", goods_name: "智能家居", module: "SU-63T" },
    version: { mode: 2, describe: "SU 规则", date: "20261208" },
    wakeup: { sensitive: "middle", words: ["你好小美"], replies: ["我在"] },
    voice: {
      welcome: { enable: false },
      exit: { time: 15, cmds: ["退下"], replies: ["有需要再叫我"] },
    },
    pins: [],
    behaviors: [
      {
        action: "TurnOn",
        trigger: ["cmd"],
        words: ["打开灯"],
        reply: "已打开",
        controls: [{ type: "gpio", function: "GPIO_B11", op: "set", voltage: "high" }],
      },
    ],
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [],
    iot: { enable: false },
    ...overrides,
  };
}

test("SU 系列：播放文本数字 / 变量引用 / 跳转行为在生成阶段被拦截", async () => {
  const playDigit = await compileProductJson(
    suSpec({
      behaviors: [
        {
          action: "Say",
          trigger: ["cmd"],
          words: ["播报"],
          reply: "",
          controls: [{ type: "play", texts: ["温度25度"] }],
        },
      ],
    }),
  );
  assert.equal(playDigit.ok, false);
  assert.ok(playDigit.errors.some((line) => line.includes("播放语音内容")));

  const missingVar = await compileProductJson(
    suSpec({
      behaviors: [
        {
          action: "SetVar",
          trigger: ["cmd"],
          words: ["设置"],
          reply: "",
          controls: [{ type: "var", name: "notDefined", op: "set", mode: "data", data: "1" }],
        },
      ],
    }),
  );
  assert.equal(missingVar.ok, false);
  assert.ok(missingVar.errors.some((line) => line.includes("变量设置的变量名错误")));

  const missingGoto = await compileProductJson(
    suSpec({
      behaviors: [
        {
          action: "Go",
          trigger: ["cmd"],
          words: ["跳转"],
          reply: "",
          controls: [{ type: "sys", sys_type: "process", sys_opr: "goto_action", data: "nope" }],
        },
      ],
    }),
  );
  assert.equal(missingGoto.ok, false);
  assert.ok(missingGoto.errors.some((line) => line.includes("跳转行为[nope]不存在")));
});

test("SU 系列：平台合法系统动作 resetReboot 不被生成器白名单误拦", async () => {
  const compiled = await compileProductJson(
    suSpec({
      behaviors: [
        {
          action: "Reboot",
          trigger: ["cmd"],
          words: ["重启"],
          reply: "",
          controls: [{ type: "sys", sys_type: "boot", sys_opr: "resetReboot" }],
        },
      ],
    }),
  );
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
});

test("SU-63T 语音指令总数超过 50 条时按平台规则报错", async () => {
  const chars = Array.from("甲乙丙丁戊己庚辛壬癸");
  const words: string[] = [];
  for (let i = 0; i < chars.length && words.length < 51; i += 1) {
    for (let j = 0; j < chars.length && words.length < 51; j += 1) {
      words.push(chars[i] + chars[j]);
    }
  }
  const compiled = await compileProductJson(
    suSpec({
      behaviors: [
        {
          action: "Many",
          trigger: ["cmd"],
          words,
          reply: "",
          controls: [{ type: "gpio", function: "GPIO_B11", op: "set", voltage: "high" }],
        },
      ],
    }),
  );
  assert.equal(compiled.ok, false);
  assert.ok(
    compiled.errors.some((line) => line.includes("语音指令总数不要超过50条")),
    compiled.errors.join("\n"),
  );
});

function qytlSpec(overrides: Record<string, any> = {}): any {
  return {
    product: { name: "CI规则测试", language: "cn", goods_name: "智能家居", module: "CI-03T" },
    version: { mode: 2, describe: "CI 规则", date: "20261208" },
    wakeup: { sensitive: "middle", words: ["你好小云"], replies: ["我在"] },
    voice: {
      welcome: { enable: false },
      exit: { time: 15, cmds: ["退下"], replies: ["有需要再叫我"] },
    },
    pins: [],
    behaviors: [
      {
        action: "TurnOn",
        trigger: ["cmd"],
        words: ["打开灯"],
        reply: "已打开",
        controls: [{ type: "gpio", function: "GPIO_A0", op: "set", voltage: "high" }],
      },
    ],
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [],
    ...overrides,
  };
}

test("CI-03T：play 文本数字 / 变量引用 / 跳转行为在生成阶段被拦截", async () => {
  const playDigit = await compileProductJson(
    qytlSpec({
      behaviors: [
        {
          action: "Say",
          trigger: ["cmd"],
          words: ["播报"],
          reply: "",
          controls: [{ type: "play", texts: ["温度25度"] }],
        },
      ],
    }),
  );
  assert.equal(playDigit.ok, false);
  assert.ok(playDigit.errors.some((line) => line.includes("播放语音内容")));

  const missingVar = await compileProductJson(
    qytlSpec({
      behaviors: [
        {
          action: "SetVar",
          trigger: ["cmd"],
          words: ["设置"],
          reply: "",
          controls: [{ type: "var", name: "notDefined", op: "set", mode: "data", data: "1" }],
        },
      ],
    }),
  );
  assert.equal(missingVar.ok, false);
  assert.ok(missingVar.errors.some((line) => line.includes("变量设置的变量名错误")));

  const missingGoto = await compileProductJson(
    qytlSpec({
      behaviors: [
        {
          action: "Go",
          trigger: ["cmd"],
          words: ["跳转"],
          reply: "",
          controls: [{ type: "sys", sys_type: "process", sys_opr: "goto_action", data: "nope" }],
        },
      ],
    }),
  );
  assert.equal(missingGoto.ok, false);
  assert.ok(missingGoto.errors.some((line) => line.includes("跳转行为[nope]不存在")));
});

test("CI-03T：红外控制缺设备 / 缺命令时被拦截", async () => {
  const compiled = await compileProductJson(qytlSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));
  const doc = compiled.doc;
  const ver = doc._ver_list[0];
  const acts = JSON.parse(ver.action_config);
  // 给 TurnOn 追加一个缺 send_ir_key 的红外控制
  acts[1].ctrl_items.push({
    actionType: "ir_control",
    command: "ir_send",
    params: { send_ir_key: -1 },
  });
  acts[1].ctrl_items.push({
    actionType: "ir_control",
    command: "ir_macth",
    params: { device: "" },
  });
  ver.action_config = JSON.stringify(acts);
  const report = await validateProductJsonDoc(doc);
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((line) => line.includes("发送的命令为空")));
  assert.ok(report.errors.some((line) => line.includes("匹配的设备为空")));
});

test("CI-03T 七段摆手只生成一个语音行为，旧 timers 也补齐参数并在导入前拒绝数组", async () => {
  const spec = timerSpec();
  const duties = [7, 11, 7, 11, 7, 11, 9];
  const start = (n: number) => ({ type: "sys", sys_type: "timers", sys_opr: "timer_start", data: "swing" + n });
  spec.pins = [{ pin: "16", function: "PWM0", params: { frequency: 60 } }];
  spec.timers = duties.map((_, i) => ({ name: "swing" + (i+1), time: 400, action: "Step" + i }));
  spec.behaviors = [
    { action: "Wave", trigger: ["cmd"], words: ["摆摆手"], controls: [
      { type: "sys", sys_type: "timers", sys_opr: "timer_stop" }, start(1),
    ] },
    ...duties.map((duty, i) => ({ action: "Step" + i, trigger: [], controls: [
      { type: "gpio", function: "PWM0", op: "set", duty },
      ...(i < 6 ? [start(i+2)] : []),
    ] })),
  ];
  const result = await compileProductJson(spec);
  assert.ok(result.ok, result.errors.join("\n"));
  const version = result.doc._ver_list[0];
  const acts = JSON.parse(version.action_config);
  assert.equal(acts.length, 9);
  assert.equal(acts[1].ctrl_items.length, 8);
  for (let i = 0; i < 7; i++) {
    const params = acts[i+1].ctrl_items.at(-1).params;
    assert.equal(params.sys_type, "timer");
    assert.deepEqual(params.sys_args, {arg1: "swing" + (i+1), arg2: 400, arg3: "1"});
    assert.equal(acts[i+2].ctrl_items[0].params.duty, duties[i]);
  }
  assert.equal(acts[8].ctrl_items.length, 1);
  const broken = acts[2].ctrl_items[1].params;
  broken.sys_type = "timers";
  broken.sys_args = [];
  version.action_config = JSON.stringify(acts);
  const {runProductJsonLive} = await import("../src/software/productjson/live");
  await assert.rejects(runProductJsonLive({settings: getProductJsonSettings(), doc: result.doc}), /导入前配置校验失败[\s\S]*sys_args/);
});
