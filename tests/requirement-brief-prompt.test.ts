import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BRIEF_SYSTEM_PROMPT,
  HARDWARE_GENERATION_OFF_NOTE,
  assessSoftwareFeasibility,
  briefSystemPrompt,
  chipContextLine,
  guardOnlineVoiceRecommendations,
  normalizeBrief,
  type RequirementBrief,
} from "../src/server/services/requirementBrief";

test("主控未指定：简报要问用户选，不允许默认 ESP32-S3", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /主控选型规则/);
  assert.match(BRIEF_SYSTEM_PROMPT, /不要默认 ESP32-S3/);
  assert.match(BRIEF_SYSTEM_PROMPT, /questions 的第一条必须是/);
  assert.doesNotMatch(BRIEF_SYSTEM_PROMPT, /绝对不要向用户提问/);
  assert.doesNotMatch(BRIEF_SYSTEM_PROMPT, /由你自主判断/);

  const line = chipContextLine();
  assert.match(line, /未指定/);
  assert.match(line, /让用户选择主控/);
  assert.match(line, /不要默认 ESP32-S3/);
  assert.match(line, /用户已经指定过的不要再问/);
});

test("主控已指定：直接用，不再问", () => {
  const line = chipContextLine("CI-03T");
  assert.match(line, /CI-03T/);
  assert.doesNotMatch(line, /让用户选择主控/);

  const withChip = chipContextLine("ESP32S3");
  assert.match(withChip, /ESP32S3/);
  assert.doesNotMatch(withChip, /执行环境/);
});

test("主控未指定 + 离线语音：推荐项固定首推 CI-03T", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /离线语音类需求/);
  assert.match(BRIEF_SYSTEM_PROMPT, /\*\*CI-03T\*\*/);
  assert.match(BRIEF_SYSTEM_PROMPT, /默认首推/);

  const line = chipContextLine();
  assert.match(line, /CI-03T/);
  assert.match(line, /默认首推/);
});

test("B站语音游戏不要求选主控，过滤模型误推的离线模组", () => {
  const text = "帮我做一个适合在B站玩的小游戏，用上语音模块";
  const line = chipContextLine(undefined, text);
  assert.match(line, /浏览器语音识别/);
  assert.doesNotMatch(line, /让用户选择主控|默认首推/);
  const brief = briefWithHardware();
  brief.status = "clarifying";
  brief.questions = [{ id: "chip", question: "主控用哪颗", options: [{ label: "蓝牙双模", value: "SU63T" }] }];
  brief.recommendations = [
    { kind: "module", name: "SU-63T", required: true, source: "ai", catalogId: null },
    { kind: "cloud", name: "在线语音识别", required: false, source: "ai", catalogId: null },
  ];
  guardOnlineVoiceRecommendations(brief, text);
  assert.deepEqual(brief.recommendations.map(item => item.name), ["在线语音识别"]);
  assert.deepEqual(brief.questions, []);
  assert.equal(brief.status, "awaiting_confirmation");
});

test("voiceMode 是结构化枚举：提示词要求填写，归一化只接受合法值", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /voiceMode/);
  assert.match(BRIEF_SYSTEM_PROMPT, /"offline"/);
  assert.equal(normalizeBrief({ voiceMode: "offline" }).voiceMode, "offline");
  assert.equal(normalizeBrief({ voiceMode: "OFFLINE" }).voiceMode, "offline");
  assert.equal(normalizeBrief({ voiceMode: "bogus" }).voiceMode, undefined);
});

test("guardOnlineVoiceRecommendations 优先按结构化 voiceMode 判断", () => {
  const brief = briefWithHardware();
  brief.voiceMode = "offline";
  brief.status = "clarifying";
  brief.questions = [];
  brief.recommendations = [
    { kind: "module", name: "SU-63T", required: true, source: "ai", catalogId: null },
  ];
  guardOnlineVoiceRecommendations(brief, "网页语音控制");
  // voiceMode=offline 覆盖文本里的「网页」误触发，不把推荐项删掉
  assert.deepEqual(brief.recommendations.map((item) => item.name), ["SU-63T"]);
});

function briefWithHardware(): RequirementBrief {
  return {
    id: "switch-1",
    status: "awaiting_confirmation",
    summary: "做一块 ESP32-S3 温湿度采集板，2 层 PCB，USB-C 供电",
    hardwareRequirement: "2 层 PCB，板框 50×40，USB-C 供电，I2C 温湿度传感器",
    softwareRequirement: "固件采集温湿度并通过 Wi-Fi 上报",
    goals: ["采集温湿度", "上报云端"],
    constraints: ["板子尺寸 50×40mm"],
    assumptions: [],
    questions: [],
    plan: ["选型", "画原理图", "画 PCB", "写固件"],
    deliverables: ["KiCad 工程", "固件"],
    acceptance: ["ERC/DRC 通过"],
    taskName: "温湿度采集板",
    taskDescription: "ESP32-S3 温湿度采集板",
    userMessage: "做一块 ESP32-S3 温湿度采集板，2 层 PCB，USB-C 供电",
    updatedAt: new Date().toISOString(),
    recommendations: [],
    gaps: [],
  };
}

test("关闭对话硬件生成：提示词追加运行模式说明，且覆盖第 11 条", () => {
  assert.equal(briefSystemPrompt(true), BRIEF_SYSTEM_PROMPT);
  assert.doesNotMatch(briefSystemPrompt(true), /优先于上面第 11 条/);

  const offPrompt = briefSystemPrompt(false);
  assert.match(offPrompt, /优先于上面第 11 条/);
  assert.ok(offPrompt.startsWith(BRIEF_SYSTEM_PROMPT));
  assert.match(HARDWARE_GENERATION_OFF_NOTE, /hardwareRequirement 必须为空字符串/);
  assert.match(HARDWARE_GENERATION_OFF_NOTE, /不要承诺电路、PCB/);
});

test("关闭对话硬件生成：可行性判定按软件范围处理", () => {
  const brief = briefWithHardware();
  const on = assessSoftwareFeasibility(brief, { hardwareEnabled: true });
  assert.equal(on.softwareOnly, false);
  assert.equal(on.hardwareOnly, false);
  assert.ok(on.reasons.some((reason) => reason.includes("硬件设计范围")));

  const off = assessSoftwareFeasibility(brief, { hardwareEnabled: false });
  assert.equal(off.softwareOnly, true);
  assert.equal(off.hardwareOnly, false);
  assert.ok(!off.reasons.some((reason) => reason.includes("硬件设计范围")));
  assert.equal(off.level, "ok");
});

test("PWM 亮度记忆仅接受结构化枚举，旧简报和否定句不触发推断", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /pwmBrightnessMemory/);
  const softwareRequirement = "因此不实现恢复上次亮度或掉电记忆等动态行为。";
  for (const value of ["required", "not_required"]) {
    assert.equal(normalizeBrief({ softwareRequirement, pwmBrightnessMemory: value }).pwmBrightnessMemory, value);
    assert.equal(normalizeBrief({ pwm_brightness_memory: value }).pwmBrightnessMemory, value);
  }
  for (const value of [null, undefined, "恢复上次亮度", true]) {
    assert.equal(normalizeBrief({ softwareRequirement, pwmBrightnessMemory: value }).pwmBrightnessMemory, undefined);
  }
});
