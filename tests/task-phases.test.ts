import assert from "node:assert/strict";
import test from "node:test";

import { dedupePhases, mergePhase } from "../frontend/src/utils/taskPhases";
import { mergePhaseLists } from "../src/ws/server";
import type { TaskPhase } from "../frontend/src/types";

const phase = (step: string, detail: string, seq?: number) => ({
  phase_name: "计划推进",
  step,
  detail,
  ...(seq === undefined ? {} : { seq }),
});

test("重连回放（老数据没有 seq）按内容去重，不再重复整段阶段", () => {
  // 模拟「刷新前已收到的 8 条 + 回放又推了一遍（开头多了 seed）」的顺序
  const first = [
    phase("coordinator_running", "Foreman 拆解（running）"),
    phase("plan_progress", "计划进度 0/0"),
    phase("plan_task_created", "T-14 实现固件"),
    phase("plan_progress", "计划进度 0/3"),
    phase("plan_task_status", "T-14 → 实施中"),
    phase("coordinator_success", "Foreman 拆解完成"),
  ];
  const replayed = [phase("sf_plan_started", "已创建交付计划"), ...first];
  const merged = dedupePhases([...first, ...replayed]);
  assert.equal(merged.length, first.length + 1);
  assert.equal(merged[0].detail, "Foreman 拆解（running）");
  assert.equal(merged[merged.length - 1].detail, "已创建交付计划");
});

test("带 seq 时按 seq 去重并按序号排序，回放不会叠加", () => {
  let list: TaskPhase[] = [];
  list = mergePhase(list, phase("coordinator_running", "拆解（running）", 2));
  list = mergePhase(list, phase("sf_plan_started", "已创建交付计划", 1));
  list = mergePhase(list, phase("plan_progress", "计划进度 0/0", 3));
  // 回放：seq 1/2/3 再来一遍
  list = mergePhase(list, phase("sf_plan_started", "已创建交付计划", 1));
  list = mergePhase(list, phase("coordinator_running", "拆解（running）", 2));
  assert.deepEqual(
    list.map((item) => item.seq),
    [1, 2, 3],
  );
});

test("seq 不同但内容相同保留两条（同一任务二次进入相同状态是合法重复）", () => {
  const list = dedupePhases([
    phase("plan_task_status", "T-14 → 实施中", 7),
    phase("plan_task_status", "T-14 → 待评审", 8),
    phase("plan_task_status", "T-14 → 实施中", 9),
  ]);
  assert.equal(list.length, 3);
  assert.deepEqual(
    list.map((item) => item.seq),
    [7, 8, 9],
  );
});

test("同一 seq 即使文案变化也视为同一条（服务端重发已存在的阶段）", () => {
  const list = mergePhase([phase("plan_progress", "计划进度 0/3", 4)], phase("plan_progress", "计划进度 0/3", 4));
  assert.equal(list.length, 1);
});

test("待人工阶段（action_*）原地替换：补上裁决项时不新增一行", () => {
  let list: TaskPhase[] = [
    { phase_name: "等待人工", step: "action_plan_review", detail: "计划内审查需要产品取舍裁决" },
  ];
  list = mergePhase(list, {
    phase_name: "等待人工",
    step: "action_plan_review",
    detail: "计划内审查有 2 项需要你裁决：第一条摘要",
    review: [{ summary: "第一条摘要" }, { summary: "第二条摘要" }],
  });
  assert.equal(list.length, 1);
  assert.match(list[0].detail, /2 项需要你裁决/);
  assert.equal(list[0].review?.length, 2);
});

test("待人工阶段补上 reviewGuide 时原地替换，不新增一行", () => {
  let list: TaskPhase[] = [
    {
      phase_name: "等待人工",
      step: "action_plan_review",
      detail: "有一个选择需要你确认",
      review: [{ summary: "原始技术摘要" }],
    },
  ];
  list = mergePhase(list, {
    phase_name: "等待人工",
    step: "action_plan_review",
    detail: "有一个选择需要你确认",
    review: [{ summary: "原始技术摘要" }],
    reviewGuide: {
      source: "agent",
      title: "有一个选择需要你确认",
      summary: "你希望保留现在的做法，还是让团队按建议修改？",
      options: [
        { id: "option_1", label: "按建议修改", description: "更稳妥", recommended: true },
        { id: "option_2", label: "保持当前方案", description: "不做改动" },
      ],
    },
  });
  assert.equal(list.length, 1);
  assert.equal(list[0].reviewGuide?.options.length, 2);
  assert.equal(list[0].reviewGuide?.source, "agent");
});

test("待人工阶段补上总指挥问题原文 questions 时原地替换", () => {
  let list: TaskPhase[] = [
    { phase_name: "等待人工", step: "action_plan_blocked", detail: "总指挥在等你回答：等待客户回答" },
  ];
  list = mergePhase(list, {
    phase_name: "等待人工",
    step: "action_plan_blocked",
    detail: "总指挥在等你回答：实板 HIL 任务只缺硬件使用授权",
    questions: [
      {
        excerpt: "实板 HIL 任务只缺硬件使用授权。请选择：1）授权；2）先不授权。",
        agentName: "Foreman（项目总指挥）",
        questionMessageId: "m1",
      },
    ],
  });
  assert.equal(list.length, 1);
  assert.match(list[0].detail, /硬件使用授权/);
  assert.equal(list[0].questions?.[0]?.questionMessageId, "m1");
});

test("清除标记之后再次进入同一个 action_*：新待办追加在标记后，不会被上一轮覆盖或挡住", () => {
  const list: TaskPhase[] = [
    { phase_name: "等待人工", step: "action_plan_review", detail: "上一轮审查", seq: 1 },
    { phase_name: "继续执行", step: "manual_action_cleared", detail: "人工事项已处理", seq: 2 },
    { phase_name: "等待人工", step: "action_plan_review", detail: "新一轮审查", seq: 3 },
  ];
  assert.equal(dedupePhases(list).length, 3);

  const updated = mergePhase(list, {
    phase_name: "等待人工",
    step: "action_plan_review",
    detail: "新一轮审查",
    seq: 4,
    reviewGuide: {
      source: "agent",
      title: "新一轮审查",
      summary: "请确认如何处理。",
      options: [
        { id: "a", label: "按建议修改", description: "推荐", recommended: true },
        { id: "b", label: "保持现状", description: "不改" },
      ],
    },
  });
  assert.equal(updated.length, 3);
  assert.equal(updated[0].detail, "上一轮审查", "上一轮阶段保持原样");
  assert.equal(updated[2].seq, 4);
  assert.equal(updated[2].reviewGuide?.options.length, 2);
});

test("服务端阶段合并：清除标记后的新 action 阶段不会被旧同 step 覆盖", () => {
  const stored = [
    { phase_name: "等待人工", step: "action_plan_review", detail: "上一轮审查", seq: 1 },
    { phase_name: "继续执行", step: "manual_action_cleared", detail: "人工事项已处理", seq: 2 },
  ];
  const incoming = [
    { phase_name: "等待人工", step: "action_plan_review", detail: "新一轮审查", seq: 3 },
  ];
  const merged = mergePhaseLists(stored, incoming);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].detail, "上一轮审查");
  assert.equal(merged[2].detail, "新一轮审查");
});

test("落库阶段与已存阶段合并：服务重启后只缓冲了新阶段，也不会把历史进度覆盖掉", () => {
  const stored = [
    { phase_name: "派发", step: "sf_plan_started", detail: "已创建交付计划", seq: 1 },
    { phase_name: "交付计划", step: "plan_progress", detail: "计划进度 0/3", seq: 2 },
    { phase_name: "等待人工", step: "action_plan_review", detail: "计划内审查需要产品取舍裁决", seq: 3 },
  ];
  // 重启后缓冲里只有一条新的待裁决阶段（带裁决项）
  const buffered = [
    {
      phase_name: "等待人工",
      step: "action_plan_review",
      detail: "计划内审查有 5 项需要你裁决：第一条摘要",
      seq: 99,
    },
  ];
  const merged = mergePhaseLists(stored, buffered);
  assert.equal(merged.length, 3, "历史阶段不能被清空");
  assert.equal(merged[0].step, "sf_plan_started");
  assert.match(merged[2].detail, /5 项需要你裁决/);
});
