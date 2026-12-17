import assert from "node:assert/strict";
import test from "node:test";

import { SfError, isQuotaError, readableSfError } from "../src/executors/sf/errors";
import { externalCustomerIdToUserId, normalizeInboxFrame, resolveInboxWakeTarget } from "../src/executors/sf/inbox";
import { describeCancelResult, deriveCriteria, normalizeCancelReason } from "../src/executors/sf/provider";

/* ── 收件箱流 ── */

test("externalCustomerIdToUserId 只认本服务的 ca-user-<n> 形态", () => {
  assert.equal(externalCustomerIdToUserId("ca-user-42"), 42);
  assert.equal(externalCustomerIdToUserId("  ca-user-7  "), 7);
  assert.equal(externalCustomerIdToUserId("ca-user-0"), null);
  assert.equal(externalCustomerIdToUserId("ca-user-abc"), null);
  assert.equal(externalCustomerIdToUserId("billing-customer-42"), null);
  assert.equal(externalCustomerIdToUserId(undefined), null);
});

test("normalizeInboxFrame 解析 notification.created 的两种嵌套形态", () => {
  const nested = normalizeInboxFrame({
    type: "notification.created",
    notification: {
      eventId: "evt-1",
      seq: 12,
      kind: "delivery",
      customer: { externalCustomerId: "ca-user-9", projectId: "p1" },
      issueId: "issue-1",
      actorName: "全栈研发工程师",
      body: "任务已交付",
      createdAt: "2026-12-08T02:00:00.000Z",
    },
  });
  assert.equal(nested?.eventId, "evt-1");
  assert.equal(nested?.seq, 12);
  assert.equal(nested?.kind, "delivery");
  assert.equal(nested?.customer.externalCustomerId, "ca-user-9");
  assert.equal(nested?.issueId, "issue-1");

  const flat = normalizeInboxFrame({
    type: "notification.created",
    eventId: "evt-2",
    seq: 13,
    kind: "attention",
    customer: { externalCustomerId: "ca-user-9" },
  });
  assert.equal(flat?.eventId, "evt-2");
  assert.equal(flat?.kind, "attention");
});

test("normalizeInboxFrame 忽略非通知帧与缺 eventId 的帧", () => {
  assert.equal(normalizeInboxFrame({ type: "hello", stream: "inbox" }), null);
  assert.equal(normalizeInboxFrame({ type: "pong" }), null);
  assert.equal(normalizeInboxFrame({ type: "notification.created", notification: { seq: 1 } }), null);
  assert.equal(normalizeInboxFrame(null), null);
  assert.equal(normalizeInboxFrame("x"), null);
});

test("normalizeInboxFrame：v0.7.25 重要级/事件类型与 externalCustomerId 兜底", () => {
  const frame = normalizeInboxFrame({
    type: "notification.created",
    notification: {
      eventId: "evt-9",
      seq: 9,
      kind: "comment",
      importance: "low",
      eventType: "discussion_or_comment",
    },
    externalCustomerId: "ca-user-7",
  });
  assert.equal(frame?.importance, "low");
  assert.equal(frame?.eventType, "discussion_or_comment");
  assert.equal(frame?.customer.externalCustomerId, "ca-user-7");

  const viaCustomer = normalizeInboxFrame({
    type: "notification.created",
    notification: { eventId: "evt-10", customer: { externalCustomerId: "ca-user-3" }, importance: "high" },
  });
  assert.equal(viaCustomer?.customer.externalCustomerId, "ca-user-3");
  assert.equal(viaCustomer?.importance, "high");

  const bogus = normalizeInboxFrame({ type: "notification.created", notification: { eventId: "evt-11", importance: "urgent" } });
  assert.equal(bogus?.importance, undefined);
});

test("resolveInboxWakeTarget 优先客户映射，缺 customer 时退回 issueId", () => {
  const base = { eventId: "evt", seq: 1, kind: "comment", customer: {}, issueId: "issue-1" };

  assert.deepEqual(resolveInboxWakeTarget({ ...base, customer: { externalCustomerId: "ca-user-9" } }), {
    kind: "user",
    userId: 9,
  });
  // 平台实测帧：customer 恒为空对象，只能靠 issueId 归位
  assert.deepEqual(resolveInboxWakeTarget(base), { kind: "issue", issueId: "issue-1" });
  // 非本服务开通的客户（如账单系统）同样走 issueId 兜底
  assert.deepEqual(resolveInboxWakeTarget({ ...base, customer: { externalCustomerId: "billing-42" } }), {
    kind: "issue",
    issueId: "issue-1",
  });
  // 两样都没有：只能忽略
  assert.equal(resolveInboxWakeTarget({ ...base, issueId: undefined }), null);
  assert.equal(resolveInboxWakeTarget({ ...base, issueId: "   " }), null);
});

test("normalizeInboxFrame：v0.7.26 计划级通知解析 planId（嵌套/平铺/plan 对象）", () => {
  const nested = normalizeInboxFrame({
    type: "notification.created",
    notification: { eventId: "e1", seq: 1, kind: "attention", planId: "plan-1" },
  });
  assert.equal(nested?.planId, "plan-1");
  assert.equal(nested?.issueId, undefined);

  const flat = normalizeInboxFrame({ type: "notification.created", eventId: "e2", planId: "plan-2" });
  assert.equal(flat?.planId, "plan-2");

  const viaPlanObject = normalizeInboxFrame({
    type: "notification.created",
    notification: { eventId: "e3", plan: { id: "plan-3" } },
  });
  assert.equal(viaPlanObject?.planId, "plan-3");

  const none = normalizeInboxFrame({ type: "notification.created", notification: { eventId: "e4" } });
  assert.equal(none?.planId, undefined);
});

test("resolveInboxWakeTarget：v0.7.26 planId 优先于 issueId", () => {
  const base = {
    eventId: "evt",
    seq: 1,
    kind: "attention",
    customer: {},
    planId: "plan-1",
    issueId: "task-inside-plan",
    importance: "high" as const,
  };

  // 计划级通知：issueId 是计划内部任务 id，本地对不上；planId 才是可归位标识
  assert.deepEqual(resolveInboxWakeTarget(base), { kind: "plan", planId: "plan-1" });
  // 能映射到本服务开通的用户时，仍按用户定向（覆盖该用户全部未完成任务）
  assert.deepEqual(resolveInboxWakeTarget({ ...base, customer: { externalCustomerId: "ca-user-9" } }), {
    kind: "user",
    userId: 9,
  });
  // 只有 issueId 时退回 issue
  assert.deepEqual(resolveInboxWakeTarget({ ...base, planId: undefined }), {
    kind: "issue",
    issueId: "task-inside-plan",
  });
  // planId 为空白串时也当没有
  assert.deepEqual(resolveInboxWakeTarget({ ...base, planId: "   " }), {
    kind: "issue",
    issueId: "task-inside-plan",
  });
});

/* ── 取消 ── */

test("normalizeCancelReason：去首尾空格、拒绝控制字符与超长", () => {
  assert.equal(normalizeCancelReason("  已被管理员终止  "), "已被管理员终止");
  assert.equal(normalizeCancelReason("a".repeat(500)), "a".repeat(500));
  assert.equal(normalizeCancelReason("a".repeat(501)), null);
  assert.equal(normalizeCancelReason("line1\nline2"), null);
  assert.equal(normalizeCancelReason("tab\there"), null);
  assert.equal(normalizeCancelReason("   "), null);
  assert.equal(normalizeCancelReason(""), null);
});

test("describeCancelResult：already_terminal / requested / 409 指引", () => {
  assert.deepEqual(describeCancelResult({ disposition: "already_terminal" }, "已取消", "run-1"), {
    ok: true,
    detail: "运行 run-1 已终态，无需取消",
  });
  const requested = describeCancelResult({ disposition: "requested" }, "已取消", "run-2");
  assert.equal(requested.ok, true);
  assert.match(requested.detail ?? "", /正在释放/);

  const blocked = describeCancelResult(
    { __handled: true, ok: false, detail: "平台拒绝取消（409）：…；请改用“计划级取消”" },
    "已取消",
    "run-3",
  );
  assert.equal(blocked.ok, false);
  assert.match(blocked.detail ?? "", /计划级取消/);

  assert.deepEqual(describeCancelResult({}, "已取消运行 run-4", "run-4"), {
    ok: true,
    detail: "已取消运行 run-4",
  });
});

/* ── 配额 ── */

test("配额 429 文案映射为可操作建议", () => {
  const concurrent = new SfError({ status: 429, message: "workspace concurrent run limit reached" });
  assert.match(readableSfError(concurrent), /并发运行已达上限/);
  assert.equal(isQuotaError(concurrent), true);

  const daily = new SfError({ status: 429, message: "workspace daily run limit reached" });
  assert.match(readableSfError(daily), /今日运行次数已达上限/);
  assert.equal(isQuotaError(daily), true);

  assert.equal(isQuotaError(new SfError({ status: 400, message: "invalid constraints" })), false);
});

test("deriveCriteria 从 brief 推导验收条目", () => {
  assert.deepEqual(deriveCriteria({ goal: "g", constraints: "", completionCriteria: "A；B" }), ["A", "B"]);
  assert.deepEqual(deriveCriteria({ goal: "第一行\n第二行", constraints: "", completionCriteria: "" }), ["第一行"]);
});
