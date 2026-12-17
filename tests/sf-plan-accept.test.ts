import assert from "node:assert/strict";
import test from "node:test";

import { submitPlanAccept } from "../src/executors/sf/actions";

test("plan_accept 回传客户看到的 deliveryVersion，并带同一 requestId", async () => {
  let detailRead = 0;
  const accepted: Array<{ expectedDeliveryVersion: string; requestId: string }> = [];
  const result = await submitPlanAccept("sf-task", "plan-1", {
    reviewedVersion: "11111111-1111-4111-8111-111111111111",
    getDetail: async () => {
      detailRead += 1;
      return { deliveryVersion: "22222222-2222-4222-8222-222222222222" };
    },
    accept: async (input) => {
      accepted.push(input);
      return { status: "completed", acceptedAt: "2026-12-17T02:40:00.000Z" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(detailRead, 0, "有展示版本时不应回读并改用最新版本");
  assert.deepEqual(accepted, [{
    expectedDeliveryVersion: "11111111-1111-4111-8111-111111111111",
    requestId: "ca-sf-task-plan-accept-11111111-1111-4111-8111-111111111111",
  }]);
  assert.match(result.detail ?? "", /acceptedAt=2026-12-17T02:40:00.000Z/);
});

test("旧待办没有保存 deliveryVersion 时先读取计划再验收", async () => {
  const accepted: Array<{ expectedDeliveryVersion: string; requestId: string }> = [];
  const result = await submitPlanAccept("sf-old", "plan-2", {
    getDetail: async () => ({ deliveryVersion: "33333333-3333-4333-8333-333333333333" }),
    accept: async (input) => {
      accepted.push(input);
      return {};
    },
  });

  assert.equal(result.ok, true);
  assert.equal(accepted[0].expectedDeliveryVersion, "33333333-3333-4333-8333-333333333333");
});

test("计划尚未产生交付版本时不调用 accept", async () => {
  let called = 0;
  const result = await submitPlanAccept("sf-task", "plan-1", {
    getDetail: async () => ({ deliveryVersion: null }),
    accept: async () => {
      called += 1;
      return {};
    },
  });

  assert.equal(result.ok, false);
  assert.equal(called, 0);
  assert.match(result.detail ?? "", /交付版本/);
});
