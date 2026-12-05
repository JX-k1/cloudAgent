import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  findModuleByTokens,
  findModuleInText,
  listProductJsonModules,
  normalizeModuleToken,
  resetProductJsonLibCache,
} from "../src/software/productjson/lib";
import { compileProductJson, productJsonFileName } from "../src/software/productjson/compile";
import { extractJsonObject, normalizeSpec } from "../src/software/productjson/spec";
import {
  getProductJsonSettings,
  summarizeProductJsonSettings,
} from "../src/software/productjson/config";
import { resolveSoftwareBranch } from "../src/server/services/softwareBranch";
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
  assert.equal(decision.branch, "studio");
  assert.equal(decision.module, null);
});

test("SOFTWARE_PRODUCTJSON=off 时完全不走新分支", async () => {
  const brief = makeBrief({ softwareRequirement: "用 CI-03T 做语音台灯" });
  const decision = await withEnv({ SOFTWARE_PRODUCTJSON: "off" }, () =>
    resolveSoftwareBranch({ brief }),
  );
  assert.equal(decision.branch, "studio");
  assert.match(decision.reason, /off/);
});

test("生成器不可用：auto 回退 studio，force 直接选分支并带上错误", async () => {
  const brief = makeBrief({ softwareRequirement: "用 CI-03T 做语音台灯" });
  const missing = path.join(process.cwd(), "vendor", "__missing_productjson__");
  const auto = await withEnv(
    { SOFTWARE_PRODUCTJSON: "auto", SOFTWARE_PRODUCTJSON_DIR: missing },
    () => resolveSoftwareBranch({ brief }),
  );
  assert.equal(auto.branch, "studio");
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
