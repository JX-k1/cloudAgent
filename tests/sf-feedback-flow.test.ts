import assert from "node:assert/strict";
import test from "node:test";

import { submitPlanFeedback } from "../src/executors/sf/actions";

type RoomInput = { content: string; replyToMessageId: string; requestId: string };

function makeDeps(overrides: Partial<Parameters<typeof submitPlanFeedback>[3]> = {}) {
  const calls = {
    room: [] as RoomInput[],
    resume: [] as Array<{ body?: Record<string, unknown>; requestId: string }>,
    feedback: [] as Array<{ text: string; requestId: string }>,
  };
  const deps: Parameters<typeof submitPlanFeedback>[3] = {
    getDetail: async () => ({ pendingQuestions: [], resumeGrantsHardwareAuthorization: false }),
    postRoomMessage: async (input) => { calls.room.push(input); },
    resume: async (input) => { calls.resume.push(input); },
    submitFeedback: async (input) => { calls.feedback.push(input); return { status: "active" }; },
    answerRequestId: (questionMessageId, text) => `req-${questionMessageId}-${text.length}`,
    now: () => 1_700_000_000_000,
    ...overrides,
  };
  return { calls, deps };
}

test("submitPlanFeedback：有 pendingQuestions 时先按 questionMessageId 回复讨论区，再 resume，绝不调用 /feedback", async () => {
  const { calls, deps } = makeDeps({
    getDetail: async () => ({
      pendingQuestions: [
        {
          runId: "run-1",
          workItemId: "wi-1",
          agentName: "Foreman（项目总指挥）",
          questionMessageId: "q-1",
          excerpt: "请选择：1）授权",
        },
      ],
      resumeGrantsHardwareAuthorization: false,
    }),
  });
  const result = await submitPlanFeedback("sf-task", "plan-1", "授权", deps);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.room, [
    { content: "授权", replyToMessageId: "q-1", requestId: "req-q-1-2" },
  ]);
  assert.deepEqual(calls.resume, [
    { body: { confirmHardware: false }, requestId: "ca-sf-task-plan-resume-1700000000000" },
  ]);
  assert.equal(calls.feedback.length, 0);
});

test("submitPlanFeedback：多个待回答问题逐个回复，然后只 resume 一次", async () => {
  const { calls, deps } = makeDeps({
    getDetail: async () => ({
      pendingQuestions: [
        { questionMessageId: "q-2", excerpt: "问题二" },
        { questionMessageId: "q-1", excerpt: "问题一" },
      ],
      resumeGrantsHardwareAuthorization: false,
    }),
  });
  const result = await submitPlanFeedback("sf-task", "plan-1", "选择方案一", deps);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.room.map((item) => item.replyToMessageId), ["q-2", "q-1"]);
  assert.equal(calls.resume.length, 1);
  assert.equal(calls.feedback.length, 0);
});

test("submitPlanFeedback：没有待回答问题仍走原 /feedback，普通返工意见不被误当成回复", async () => {
  const { calls, deps } = makeDeps({
    getDetail: async () => ({ pendingQuestions: [], resumeGrantsHardwareAuthorization: false }),
  });
  const result = await submitPlanFeedback("sf-task", "plan-1", "把亮度改成 50%", deps);
  assert.equal(result.ok, true);
  assert.equal(calls.room.length, 0);
  assert.equal(calls.resume.length, 0);
  assert.deepEqual(calls.feedback, [
    { text: "把亮度改成 50%", requestId: "ca-sf-task-plan-feedback-1700000000000" },
  ]);
});

test("submitPlanFeedback：旧版详情无授权字段时不发送 confirmHardware，保留旧 REST 形态", async () => {
  const { calls, deps } = makeDeps({
    getDetail: async () => ({ pendingQuestions: [{ questionMessageId: "q-1", excerpt: "旧问题" }] }),
  });
  const result = await submitPlanFeedback("sf-task", "plan-1", "回答", deps);
  assert.equal(result.ok, true);
  assert.equal(calls.resume[0].body, undefined);
});

test("submitPlanFeedback：已回复但 resume 失败时返回可重试错误，并说明回答已提交", async () => {
  const { calls, deps } = makeDeps({
    getDetail: async () => ({
      pendingQuestions: [{ questionMessageId: "q-1", excerpt: "问题" }],
      resumeGrantsHardwareAuthorization: false,
    }),
    resume: async () => { throw new Error("平台暂时不可用"); },
  });
  const result = await submitPlanFeedback("sf-task", "plan-1", "回答", deps);
  assert.equal(result.ok, false);
  assert.match(result.detail ?? "", /回答已提交/);
  assert.match(result.detail ?? "", /平台暂时不可用/);
  assert.equal(calls.room.length, 1);
  assert.equal(calls.feedback.length, 0);
});
