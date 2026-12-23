import assert from "node:assert/strict";
import test from "node:test";
import {
  composeHardwareRequirement,
  HARDWARE_REQUIREMENT_LIMIT,
} from "../src/hardware/kicadAuto";
import { HARDWARE_SCOPE_NOTE } from "../src/hardware/requirementScope";
import { normalizeBrief } from "../src/server/services/requirementBrief";

const NOTE_LEN = HARDWARE_SCOPE_NOTE.length;

test("正常需求直接保留并追加范围说明", () => {
  const prompt = "设计一个 220VAC 转 24VDC/1.5A 的开关电源，板子 50×50mm";
  const requirement = composeHardwareRequirement(prompt);
  assert.ok(requirement.startsWith(prompt));
  assert.ok(requirement.endsWith(HARDWARE_SCOPE_NOTE));
});

test("超长需求拒绝静默截断", () => {
  assert.throws(() => composeHardwareRequirement("x".repeat(50_000)), /需求过长/);
});

test("用户可用长度 = 20000 - 范围说明", () => {
  const budget = HARDWARE_REQUIREMENT_LIMIT - NOTE_LEN - 2;
  // 范围说明是可维护的文案，不把某个历史字符数写死；只需为它留出预算即可。
  assert.ok(budget > 19_000 && budget < HARDWARE_REQUIREMENT_LIMIT);
  const requirement = composeHardwareRequirement("y".repeat(budget));
  assert.equal(requirement.length, HARDWARE_REQUIREMENT_LIMIT);
});

test("空需求只保留范围说明", () => {
  assert.equal(composeHardwareRequirement("   "), HARDWARE_SCOPE_NOTE);
});

test("超过旧的 600 字上限仍保留完整需求", () => {
  const brief = normalizeBrief({
    id: "limit-1",
    status: "awaiting_confirmation",
    summary: "电源",
    hardwareRequirement: "板".repeat(2000),
  });
  assert.equal((brief.hardwareRequirement || "").length, 2000);
});

test("超限保留原文并阻止直接确认", () => {
  const hardwareRequirement = "板".repeat(4000) + "板框不超过 100×100mm";
  const brief = normalizeBrief({status:"awaiting_confirmation", hardwareRequirement});
  assert.equal(brief.status,"clarifying");
  assert.equal(brief.hardwareRequirement,hardwareRequirement);
  assert.match(brief.questions[0].question,/4000/);
});
