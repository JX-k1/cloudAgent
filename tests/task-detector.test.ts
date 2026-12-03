import assert from "node:assert/strict";
import test from "node:test";
import {
  detectTaskCategory,
  isHardwareContinuation,
  looksLikeHardwareDesignTask,
} from "../src/taskDetector";

const POWER_SUPPLY =
  "设计一个220VAC输入，输出24VDC/1.5A的开关电源，输入输出带端子，有3C要求，低成本，板子尺寸50*50mm";

test("硬件设计请求不再被当成技术问答", () => {
  assert.equal(looksLikeHardwareDesignTask(POWER_SUPPLY), true);
  assert.equal(
    looksLikeHardwareDesignTask("帮我画一块 ESP32-S3 的灯带控制板，2 层，板框 50×40"),
    true,
  );
  assert.equal(
    looksLikeHardwareDesignTask("帮我选一下反激变压器的匝比和 MOS 管"),
    true,
  );
});

test("纯原理/讨论类问题仍然走问答", () => {
  assert.equal(looksLikeHardwareDesignTask("什么是反激拓扑？"), false);
  assert.equal(looksLikeHardwareDesignTask("这个电源方案有什么风险？"), false);
  assert.equal(looksLikeHardwareDesignTask("你好，介绍一下你自己"), false);
});

test("上一轮是硬件方案时，短回复视为继续做设计", () => {
  const proposal = [
    "## 先说结论",
    "50×50mm 做 36W 可行，建议反激拓扑。",
    "方案 A：EE25 变压器；方案 B：EE22 + 更高频率。",
    "下面是原理图和 PCB 布局规划…",
  ].join("\n");
  assert.equal(isHardwareContinuation("B", proposal), true);
  assert.equal(isHardwareContinuation("按方案B", proposal), true);
  assert.equal(isHardwareContinuation("直接出硬件设计图", proposal), true);
  // 没有上一轮上下文时不能猜
  assert.equal(isHardwareContinuation("B", undefined), false);
  // 上一轮只是讲原理，用户说“好的”不算继续做设计
  assert.equal(
    isHardwareContinuation("好的", "反激拓扑通过变压器储能传递能量，工作原理是…"),
    false,
  );
});

test("detectTaskCategory 对硬件设计请求直接判定为 code", async () => {
  const detection = await detectTaskCategory(POWER_SUPPLY);
  assert.ok(detection);
  assert.equal(detection?.category, "code");
  assert.ok((detection?.taskName || "").length > 0);
});

test("detectTaskCategory 结合上一轮方案识别 B 选项", async () => {
  const proposal = "方案 A：EE25 变压器；方案 B：EE22 变压器。原理图与 PCB 布局如下…";
  const detection = await detectTaskCategory("B", { previousReply: proposal });
  assert.equal(detection?.category, "code");
});
