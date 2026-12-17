import assert from "node:assert/strict";
import test from "node:test";

import { classifyNoStreamRecovery } from "../src/server/services/taskStreamRecovery";

// 回归：服务重启后内存任务流全部丢失。以前这里只要发现库里有阶段就回放后直接返回，
// 于是本地固件任务永远停在 running：需求简报一直显示「软件执行中…」，对话输入框锁死。
test("本地固件任务没有内存流时判为中断，阶段只用于回放", () => {
  assert.equal(
    classifyNoStreamRecovery({ executor: "productjson", link: null }),
    "interrupted",
  );
});

test("远端仍在跑的任务不会被判成服务中断", () => {
  for (const pollState of ["idle", "polling", "paused"]) {
    assert.equal(
      classifyNoStreamRecovery({ executor: "sf", link: { poll_state: pollState } }),
      "remote-active",
      `poll_state=${pollState}`,
    );
  }
});

test("远端映射已结束或缺失时判为中断", () => {
  assert.equal(
    classifyNoStreamRecovery({ executor: "sf", link: { poll_state: "done" } }),
    "interrupted",
  );
  assert.equal(classifyNoStreamRecovery({ executor: "sf", link: null }), "interrupted");
  assert.equal(classifyNoStreamRecovery({ executor: "sf", link: undefined }), "interrupted");
});
