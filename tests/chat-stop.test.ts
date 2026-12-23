import test from "node:test";
import assert from "node:assert/strict";
import { ChatRun, interruptRuns, STOP_REASON } from "../src/server/services/chatRuns";
import { briefOutcome } from "../src/server/services/briefOutcome";
import { streamChat } from "../src/server/services/chatService";

test("停止只中断同一用户在指定对话的所有执行，后续轮次不受影响", async () => {
  const message = new ChatRun(1, 10);
  const task = new ChatRun(1, 10, "software");
  const other = new ChatRun(1, 11);
  const foreign = new ChatRun(2, 10);
  const pending = interruptRuns(1, 10);
  const next = new ChatRun(1, 10);
  assert.ok(message.signal.aborted && task.signal.aborted);
  assert.ok(!other.signal.aborted && !foreign.signal.aborted && !next.signal.aborted);
  for (const run of [message, task, other, foreign, next]) run.finish();
  await Promise.all([pending.software, pending.hardware]);
  interruptRuns(1, 10);
  assert.equal(next.signal.aborted, false);
});

test("远端派发和硬件排队独立等待，不能漏掉正在创建的任务", async () => {
  const remote = new ChatRun(1, 12, "software");
  const job = new ChatRun(1, 12, "hardware");
  const pending = interruptRuns(1, 12);
  let ready = false;
  void pending.software.then(() => { ready = true; });
  job.finish();
  await pending.hardware;
  assert.equal(ready, false);
  remote.taskReady();
  await pending.software;
  assert.equal(ready, true);
  remote.finish();
  assert.equal(briefOutcome("failed", STOP_REASON), "软件任务已停止。");
});

test("模型收到停止信号，迟到的片段不会继续输出", async () => {
  const controller = new AbortController();
  const output: string[] = [];
  const model = {
    async *stream(_: unknown, options: { signal: AbortSignal }) {
      assert.equal(options.signal, controller.signal);
      yield { content: "第一段" };
      yield { content: "迟到的片段" };
    },
  };
  await assert.rejects(streamChat({
    model: model as any, signal: controller.signal, input: "问题", systemPrompt: "",
    history: [], maxHistoryTokens: 1000, tools: [],
  }, {
    onText(text) { output.push(text); controller.abort(); },
  }), { name: "AbortError" });
  assert.deepEqual(output, ["第一段"]);
});

test("固件平台请求同时接受超时和用户停止信号", async t => {
  const { LiveClient } = await import("../vendor/productjson-ts/src/live");
  const controller = new AbortController();
  const client = new LiveClient({ signal: controller.signal, timeout: 120 });
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    assert.ok(init.signal);
    controller.abort();
    init.signal.throwIfAborted();
    throw new Error("没有中断平台请求");
  });
  await assert.rejects(client.sdkDetail(1), { name: "AbortError" });
});

test("同会话批量停止计划、运行及硬件，单个远端拒绝不影响其余任务", async () => {
  const { stopChat } = await import("../src/server/services/stopChat");
  const calls: string[] = [];
  const result = await stopChat(3, 12, {
    async listRunningTasksByConversation(id) {
      assert.equal(id, 12);
      return ["plan", "run", "local", "foreign"].map(task_id => ({
        task_id, user_id: task_id === "foreign" ? 4 : 3,
        executor: task_id === "local" ? "productjson" : "sf",
      })) as any;
    },
    async getSfTaskLink(id) { return id === "plan" ? { plan_id: "p" } as any : null; },
    async cancelRemote(id, level) {
      calls.push(id + ":" + level);
      return { ok: id !== "run", detail: "远端拒绝" };
    },
    async settle(id) { calls.push("settle:" + id); },
    async listActiveHardwareJobs(user, id) {
      assert.deepEqual([user, id], [3, 12]);
      return [{ id: 7 }, { id: 8 }, { id: 9 }];
    },
    async updateHardwareJob(id, patch) {
      assert.deepEqual(patch, { status: "cancelled", phase: "cancelled" });
      return id !== 9;
    },
    cancelHardwareJobRun(id) { calls.push("hardware:" + id); },
  });
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors, ["软件任务 run停止失败：远端拒绝"]);
  assert.deepEqual(calls.sort(), [
    "hardware:7", "hardware:8", "plan:plan", "run:run", "settle:local", "settle:plan",
  ]);
});
