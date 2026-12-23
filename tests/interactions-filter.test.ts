import assert from "node:assert/strict";
import { test } from "node:test";

import { buildInteractionLogFilter, usesKeywordPageLookup } from "../src/db/interactions";

// 背景（实测 2 万行 / 280MB 的 interaction_logs）：
//   - payload 是 MEDIUMTEXT，`payload LIKE '%…%'` 要整表扫描，10s+；
//   - 关键词条件里一旦 OR 上 `task_id = ?`，MySQL 就放弃 idx_il_kw_time 覆盖索引，退回全表扫描
//     （3~10s）；只留 event_type/path 的 LIKE 才能走覆盖索引（10~30ms）。
// 任务 ID 检索统一走 taskIds（精确、走 idx_il_task）。这里把这些约定锁进单测。

const recent = "WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)";

test("buildInteractionLogFilter 空条件也只显示最近 7 天", () => {
  assert.deepEqual(buildInteractionLogFilter(), { where: recent, params: [] });
  assert.deepEqual(buildInteractionLogFilter({ keyword: "   " }), { where: recent, params: [] });
  assert.deepEqual(buildInteractionLogFilter({ taskIds: [] }), { where: recent, params: [] });
});

test("buildInteractionLogFilter 会话/用户/渠道走等值条件", () => {
  const { where, params } = buildInteractionLogFilter({
    conversationId: 196,
    userId: 1,
    channel: "sf",
  });
  assert.equal(where, recent + " AND conversation_id = ? AND user_id = ? AND channel = ?");
  assert.deepEqual(params, [196, 1, "sf"]);
});

test("buildInteractionLogFilter 任务筛选走 IN 并去重", () => {
  const { where, params } = buildInteractionLogFilter({
    taskIds: ["sfd4bf0a029f994eaa875943291d518d2d", " e43331f2-f6df-46c9-b154-1808e7035c17 ", "", null, undefined],
  });
  assert.equal(where, recent + " AND task_id IN (?, ?)");
  assert.deepEqual(params, [
    "sfd4bf0a029f994eaa875943291d518d2d",
    "e43331f2-f6df-46c9-b154-1808e7035c17",
  ]);
});

test("buildInteractionLogFilter 关键词只匹配 event_type/path（可走覆盖索引）", () => {
  const { where, params } = buildInteractionLogFilter({ keyword: "delivery" });
  assert.equal(where, recent + " AND (event_type LIKE ? OR path LIKE ?)");
  assert.deepEqual(params, ["%delivery%", "%delivery%"]);
  assert.ok(!where.includes("payload"), "默认条件里不能出现 payload LIKE");
  assert.ok(!where.includes("task_id ="), "关键词条件里不能 OR 主键等值，否则会退化成全表扫描");
});

test("buildInteractionLogFilter 关键词首尾空格会被裁掉", () => {
  const { where, params } = buildInteractionLogFilter({ keyword: "  GET /web  " });
  assert.equal(where, recent + " AND (event_type LIKE ? OR path LIKE ?)");
  assert.deepEqual(params, ["%GET /web%", "%GET /web%"]);
});

test("buildInteractionLogFilter 只有 includePayload 才带上 payload LIKE", () => {
  const { where, params } = buildInteractionLogFilter({ keyword: "sf8bcd", includePayload: true });
  assert.equal(where, recent + " AND (event_type LIKE ? OR path LIKE ? OR payload LIKE ?)");
  assert.deepEqual(params, ["%sf8bcd%", "%sf8bcd%", "%sf8bcd%"]);
});

test("buildInteractionLogFilter 任务筛选与关键词是 AND 关系", () => {
  const { where, params } = buildInteractionLogFilter({
    taskIds: ["sfd4bf0a029f994eaa875943291d518d2d"],
    keyword: "GET",
  });
  assert.equal(where, recent + " AND task_id IN (?) AND (event_type LIKE ? OR path LIKE ?)");
  assert.deepEqual(params, ["sfd4bf0a029f994eaa875943291d518d2d", "%GET%", "%GET%"]);
});

test("usesKeywordPageLookup 纯关键词检索才用“先取 id 再回表”", () => {
  // 纯关键词：ORDER BY id DESC 会让优化器倒序扫主键，必须改成先走覆盖索引取 id
  assert.equal(usesKeywordPageLookup({ keyword: "delivery" }), true);

  // 有更 selective 的条件 / payload 检索时保持单查询
  assert.equal(usesKeywordPageLookup({ keyword: "delivery", taskIds: ["sfabc"] }), false);
  assert.equal(usesKeywordPageLookup({ keyword: "delivery", conversationId: 196 }), false);
  assert.equal(usesKeywordPageLookup({ keyword: "delivery", includePayload: true }), false);

  // 没有关键词时列表本来就走主键倒序，不需要回表
  assert.equal(usesKeywordPageLookup({}), false);
  assert.equal(usesKeywordPageLookup({ taskIds: ["sfabc"] }), false);
});
