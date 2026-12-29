import assert from "node:assert/strict";
import test from "node:test";
import {
  briefHardwareState,
  formatLogTime,
  isJobRunning,
  jobTimestamp,
  mergeJobLogs,
  shouldRestorePreviewJob,
} from "../frontend/src/utils/hardwareJob";

test("需求简报按来源绑定硬件项目，区分生成中、正式版本、草稿和失败", () => {
  const state = (status: string, currentDesignId: number | null, pendingReview = false, sourceBriefId: string | null = "brief-a") =>
    briefHardwareState({
      project: { id: 67, productId: 119, currentDesignId, sourceBriefId },
      job: { status, result: { pendingReview, degraded: pendingReview, previewId: "draft" } },
      design: null,
    } as Parameters<typeof briefHardwareState>[0]);
  assert.deepEqual(state("succeeded", 89), { briefId: "brief-a", projectId: 67, productId: 119, status: "ready" });
  assert.equal(state("running", 89)?.status, "running");
  assert.equal(state("queued", null)?.status, "running");
  assert.equal(state("succeeded", null, true)?.status, "draft");
  assert.equal(state("failed", null)?.status, "failed");
  assert.equal(state("failed", 89)?.status, "ready");
  assert.equal(state("succeeded", 89, false, null), null);
});

const RUNNING = { id: 1, status: "running", updatedAt: "2026-12-01 09:10:00" };
const QUEUED = { id: 2, status: "queued", updatedAt: "2026-12-01 09:10:00" };

test("运行中/排队中的任务一定要恢复", () => {
  assert.equal(isJobRunning(RUNNING), true);
  assert.equal(isJobRunning(QUEUED), true);
  assert.equal(isJobRunning({ id: 3, status: "succeeded" }), false);
  assert.equal(shouldRestorePreviewJob(RUNNING, { createdAt: "2026-12-01 10:00:00" }), true);
  assert.equal(shouldRestorePreviewJob(QUEUED, null), true);
});

test("已结束的任务比当前版本新才恢复", () => {
  const done = { id: 4, status: "succeeded", updatedAt: "2026-12-01 09:30:00" };
  assert.equal(
    shouldRestorePreviewJob(done, { createdAt: "2026-12-01 09:00:00" }),
    true,
    "未保存的新结果应当展示",
  );
  assert.equal(
    shouldRestorePreviewJob(done, { createdAt: "2026-12-01 10:00:00" }),
    false,
    "已经保存过更晚的版本时不应翻出旧预览",
  );
  assert.equal(
    shouldRestorePreviewJob({ ...done, status: "failed" }, { createdAt: "2026-12-01 09:00:00" }),
    true,
    "新近失败也要提示",
  );
});

test("取消的任务不恢复", () => {
  assert.equal(
    shouldRestorePreviewJob(
      { id: 5, status: "cancelled", updatedAt: "2026-12-01 11:00:00" },
      null,
    ),
    false,
  );
});

test("没有任务时不恢复", () => {
  assert.equal(shouldRestorePreviewJob(null, { createdAt: "2026-12-01 09:00:00" }), false);
  assert.equal(shouldRestorePreviewJob(undefined, null), false);
});

test("时间戳兼容后端 DATETIME 与 ISO 两种格式", () => {
  const space = jobTimestamp("2026-12-01 09:30:00");
  const iso = jobTimestamp("2026-12-01T09:30:00");
  assert.equal(space, iso);
  assert.ok(space > jobTimestamp("2026-12-01 09:00:00"));
  assert.equal(jobTimestamp(""), 0);
  assert.equal(jobTimestamp(null), 0);
  assert.equal(jobTimestamp("not-a-date"), 0);
});

test("只有 updatedAt 时也能比较", () => {
  assert.equal(
    shouldRestorePreviewJob(
      { id: 6, status: "succeeded", updatedAt: "2026-12-01 12:00:00" },
      { createdAt: "2026-12-01 08:00:00" },
    ),
    true,
  );
});
test("生成日志增量合并：去重、保序、游标取最大 id", () => {
  const first = mergeJobLogs([], [
    { id: 1, message: "开始" },
    { id: 2, message: "阶段：spec" },
  ]);
  assert.deepEqual(first.logs.map((item) => item.id), [1, 2]);
  assert.equal(first.cursor, 2);

  // 轮询重复返回旧日志时不重复追加
  const second = mergeJobLogs(first.logs, [
    { id: 2, message: "阶段：spec" },
    { id: 3, message: "第 1/3 轮" },
  ]);
  assert.deepEqual(second.logs.map((item) => item.id), [1, 2, 3]);
  assert.equal(second.cursor, 3);
});

test("没有新日志时保持原数组与游标", () => {
  const logs = [{ id: 5, message: "完成" }];
  const merged = mergeJobLogs(logs, []);
  assert.equal(merged.logs, logs);
  assert.equal(merged.cursor, 5);
});

test("日志超过上限只保留最近 N 行", () => {
  const existing = Array.from({ length: 5 }, (_, index) => ({
    id: index + 1,
    message: `line-${index + 1}`,
  }));
  const merged = mergeJobLogs(existing, [{ id: 6, message: "line-6" }], 3);
  assert.deepEqual(merged.logs.map((item) => item.id), [4, 5, 6]);
  assert.equal(merged.cursor, 6);
});

test("日志时间格式化成 HH:mm:ss", () => {
  assert.equal(formatLogTime("2026-12-01 14:30:12.123"), "14:30:12");
  assert.equal(formatLogTime("2026-12-01T14:30:12.000Z"), "14:30:12");
  assert.equal(formatLogTime(""), "");
  assert.equal(formatLogTime(null), "");
});
test("不同需求的已完成预览不覆盖当前项目，运行中的任务仍可跟踪", () => {
  const job = {id: 52, status: "succeeded", updatedAt: "2026-12-17 15:35:46", previewPrompt: "JL-17T模组控制4舵机"};
  assert.equal(shouldRestorePreviewJob(job, null, "ESP32-S3 灯带"), false);
  assert.equal(shouldRestorePreviewJob(job, null, job.previewPrompt), true);
  assert.equal(shouldRestorePreviewJob({...job, status:"running"}, null, "ESP32-S3 灯带"), true);
});
