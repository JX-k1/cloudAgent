import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CONVERSATION_HARDWARE_ENABLED,
  DEFAULT_REQUIREMENT_MAX_CHARS,
  DEFAULT_SPREAD_COST,
  DEFAULT_SPREAD_MIN_SLACK,
  DEFAULT_SPEC_AGENT_DEADLINE_SECONDS,
  MAX_REQUIREMENT_MAX_CHARS,
  MAX_SPREAD_COST,
  MAX_SPREAD_MIN_SLACK,
  MAX_SPEC_AGENT_DEADLINE_SECONDS,
  MIN_REQUIREMENT_MAX_CHARS,
  MIN_SPREAD_COST,
  MIN_SPREAD_MIN_SLACK,
  MIN_SPEC_AGENT_DEADLINE_SECONDS,
  isConversationHardwareEnabled,
  normalizeConversationHardwareEnabled,
  normalizeRequirementMaxChars,
  normalizeSpreadCost,
  normalizeSpreadMinSlack,
  normalizeSpecAgentDeadlineSeconds,
} from "../src/db/hardwareSettings";
import { spreadEnvFromSettings } from "../src/hardware/kicadPreview";
import { truncateHardwareRequirement } from "../src/server/services/requirementBrief";

test("硬件需求字段长度默认 600，范围 100–4000", () => {
  assert.equal(DEFAULT_REQUIREMENT_MAX_CHARS, 600);
  assert.equal(normalizeRequirementMaxChars(undefined), 600);
  assert.equal(normalizeRequirementMaxChars(10), MIN_REQUIREMENT_MAX_CHARS);
  assert.equal(normalizeRequirementMaxChars(99999), MAX_REQUIREMENT_MAX_CHARS);
});

test("工具循环时间上限默认 600 秒，范围 120–1800", () => {
  assert.equal(DEFAULT_SPEC_AGENT_DEADLINE_SECONDS, 600);
  assert.equal(normalizeSpecAgentDeadlineSeconds(undefined), 600);
  assert.equal(normalizeSpecAgentDeadlineSeconds(60), MIN_SPEC_AGENT_DEADLINE_SECONDS);
  assert.equal(normalizeSpecAgentDeadlineSeconds(99_999), MAX_SPEC_AGENT_DEADLINE_SECONDS);
  assert.equal(normalizeSpecAgentDeadlineSeconds("900"), 900);
});

test("硬件需求按配置的长度截断", () => {
  const long = "板".repeat(2000);
  assert.equal(truncateHardwareRequirement(long).length, DEFAULT_REQUIREMENT_MAX_CHARS);
  assert.equal(truncateHardwareRequirement(long, 1000).length, 1000);
  assert.equal(truncateHardwareRequirement(long, 4000).length, 2000);
});

test("放宽长度后仍会剥离软件产物", () => {
  const text = "2 层板，板框 50×50，USB-C 供电；交付固件、Web 控制端与源码";
  const value = truncateHardwareRequirement(text, 1000);
  assert.match(value, /2 层板/);
  assert.ok(!/固件|Web\s*控制端|源码/.test(value), value);
});

test("对话中的硬件生成默认开启，支持 0/1 与 on/off", () => {
  assert.equal(DEFAULT_CONVERSATION_HARDWARE_ENABLED, true);
  assert.equal(normalizeConversationHardwareEnabled(undefined), true);
  assert.equal(normalizeConversationHardwareEnabled(""), true);
  assert.equal(normalizeConversationHardwareEnabled(1), true);
  assert.equal(normalizeConversationHardwareEnabled("on"), true);
  assert.equal(normalizeConversationHardwareEnabled(0), false);
  assert.equal(normalizeConversationHardwareEnabled("0"), false);
  assert.equal(normalizeConversationHardwareEnabled("off"), false);
  // 未连数据库时读取进程内缓存：回落默认开启
  assert.equal(isConversationHardwareEnabled(), true);
});

test("PCB 布局分散代价默认关闭，权重 0–100", () => {
  assert.equal(DEFAULT_SPREAD_COST, 0);
  assert.equal(normalizeSpreadCost(undefined), DEFAULT_SPREAD_COST);
  assert.equal(normalizeSpreadCost(""), DEFAULT_SPREAD_COST);
  assert.equal(normalizeSpreadCost(20), 20);
  assert.equal(normalizeSpreadCost("30"), 30);
  assert.equal(normalizeSpreadCost(-5), MIN_SPREAD_COST);
  assert.equal(normalizeSpreadCost(999), MAX_SPREAD_COST);
});

test("分散代价余量阈值默认 175，范围 50–1000", () => {
  assert.equal(DEFAULT_SPREAD_MIN_SLACK, 175);
  assert.equal(normalizeSpreadMinSlack(undefined), DEFAULT_SPREAD_MIN_SLACK);
  assert.equal(normalizeSpreadMinSlack(178), 178);
  assert.equal(normalizeSpreadMinSlack(10), MIN_SPREAD_MIN_SLACK);
  assert.equal(normalizeSpreadMinSlack(99_999), MAX_SPREAD_MIN_SLACK);
});

test("后台分散设置映射成生成器环境变量：0 关闭、>0 覆盖", () => {
  assert.deepEqual(spreadEnvFromSettings({ spreadCost: 0, spreadMinSlack: 175 }), {});
  assert.deepEqual(spreadEnvFromSettings({ spreadCost: 20, spreadMinSlack: 175 }), {
    KICAD_SPREAD_COST: "20",
    KICAD_SPREAD_MIN_SLACK: "175",
  });
  // 阈值缺失/为 0 时回落 175，避免把 0 传给 Python（0 意味着任何板子都铺开）
  assert.deepEqual(spreadEnvFromSettings({ spreadCost: 30, spreadMinSlack: 0 }), {
    KICAD_SPREAD_COST: "30",
    KICAD_SPREAD_MIN_SLACK: "175",
  });
  assert.deepEqual(spreadEnvFromSettings({ spreadCost: -1, spreadMinSlack: 200 }), {});
});
