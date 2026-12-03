import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createTokenUsageMeter,
  mergeTokenUsage,
  usageModelName,
  type HardwareTokenCall,
} from "../src/hardware/modelUsage";

function call(
  label: string,
  model: string,
  inputTokens: number | null,
  outputTokens: number | null,
  totalTokens: number | null,
): HardwareTokenCall {
  return { label, model, inputTokens, outputTokens, totalTokens };
}

test("采集器按调用逐笔累加：生成失败时也能拿到已消耗的 token", () => {
  const meter = createTokenUsageMeter();
  // 一笔都没有时保持「无用量」语义，落库的是 NULL 而不是 0
  assert.equal(meter.snapshot(), null);

  meter.add(call("kicad_plan", "m1", 100, 20, 120));
  // null / undefined 直接忽略，调用方不用判空
  meter.add(null);
  meter.add(undefined);
  meter.add(call("kicad_part_selection", "m1", 300, 40, 340));

  const usage = meter.snapshot();
  assert.equal(usage?.inputTokens, 400);
  assert.equal(usage?.outputTokens, 60);
  assert.equal(usage?.totalTokens, 460);
  assert.equal(usage?.calls.length, 2);

  // snapshot 是拷贝：调用方改结果不能反过来污染采集器
  usage!.calls.pop();
  assert.equal(meter.snapshot()?.calls.length, 2);
  assert.equal(meter.list().length, 2);
});

test("单笔调用没有 token 明细时不影响其他调用的合计", () => {
  const meter = createTokenUsageMeter();
  meter.add(call("kicad_spec", "m1", null, null, null));
  meter.add(call("kicad_spec_repair", "m1", 10, 5, 15));

  const usage = meter.snapshot();
  assert.equal(usage?.inputTokens, 10);
  assert.equal(usage?.outputTokens, 5);
  assert.equal(usage?.totalTokens, 15);
  assert.equal(usage?.calls.length, 2);
});

test("失败记账的模型名取最后一笔已记录的调用", () => {
  const meter = createTokenUsageMeter();
  assert.equal(usageModelName(meter.snapshot()), "kicad");
  assert.equal(usageModelName(meter.snapshot(), "deepseek-chat"), "deepseek-chat");

  meter.add(call("kicad_plan", "deepseek-chat", 1, 1, 2));
  meter.add(call("kicad_part_selection", "qwen3-max", 1, 1, 2));
  assert.equal(usageModelName(meter.snapshot()), "qwen3-max");
  assert.equal(usageModelName(null, "fallback"), "fallback");
});

test("mergeTokenUsage 与采集器口径一致（同一批调用合计相同）", () => {
  const first = call("kicad", "m1", 10, 5, 15);
  const second = call("kicad_repair", "m1", 20, 8, 28);
  const merged = mergeTokenUsage(mergeTokenUsage(null, first), second);

  const meter = createTokenUsageMeter();
  meter.add(first);
  meter.add(second);
  const metered = meter.snapshot();

  assert.equal(merged?.inputTokens, metered?.inputTokens);
  assert.equal(merged?.outputTokens, metered?.outputTokens);
  assert.equal(merged?.totalTokens, metered?.totalTokens);
  assert.deepEqual(merged?.calls, metered?.calls);
});
