import assert from "node:assert/strict";
import test from "node:test";
import {
  assertNotCancelled,
  HardwareJobCancelledError,
  isHardwareCancelled,
} from "../src/hardware/cancellation";
import { cancelHardwareJobRun } from "../src/hardware/jobs";

test("未取消时 assertNotCancelled 不抛错", () => {
  assert.doesNotThrow(() => assertNotCancelled(undefined));
  assert.doesNotThrow(() => assertNotCancelled(new AbortController().signal));
});

test("取消后抛出 HardwareJobCancelledError", () => {
  const controller = new AbortController();
  controller.abort();
  assert.throws(() => assertNotCancelled(controller.signal), (err) => {
    assert.ok(err instanceof HardwareJobCancelledError);
    assert.equal(err.message, "任务已被用户停止");
    return true;
  });
});

test("isHardwareCancelled 能识别跨进程/序列化后的错误", () => {
  assert.equal(isHardwareCancelled(new HardwareJobCancelledError()), true);
  const named = Object.assign(new Error("aborted"), {
    name: "HardwareJobCancelledError",
  });
  assert.equal(isHardwareCancelled(named), true);
  assert.equal(isHardwareCancelled(new Error("other")), false);
  assert.equal(isHardwareCancelled(null), false);
});

test("取消一个没在跑的任务不会出错", () => {
  assert.doesNotThrow(() => cancelHardwareJobRun(999_999));
});
