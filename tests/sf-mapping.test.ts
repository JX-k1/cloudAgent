import assert from "node:assert/strict";
import test from "node:test";

import {
  attachFullQuestionTexts,
  BRIEF_LIMITS,
  buildSfBrief,
  composeResultText,
  cut,
  detectStalledCoordinator,
  diffPlanTasks,
  mapCollabStatus,
  mapPlanArtifacts,
  mapPlanStatus,
  mapPlanTasks,
  mapTimelineToPhases,
  normalizePendingQuestions,
  parseTaskContent,
  planStatusText,
  rewriteResultLinks,
  stripInternalLinks,
  toPublicUrl,
  workbenchTaskLink,
} from "../src/executors/sf/mapping";
import { composeTaskGoal, deriveCriteria } from "../src/executors/sf/provider";

const TASK_CONTENT = [
  "[产品上下文]",
  "产品名称：智能台灯",
  "",
  "[目标芯片] ESP32-S3（模组）",
  "",
  "【已确认的需求简报 · 仅软件范围】",
  "任务：台灯呼吸灯效果",
  "软件需求：按时间渐变亮度的呼吸灯",
  "目标：呼吸周期可配置；低亮度无频闪",
  "约束：不引入新依赖",
  "假设：使用板载 LED",
  "计划：先写驱动再调参",
  "验收标准：上电后呼吸平滑；日志无报错",
  "平台推荐：模板-灯控（平台已配置）",
  "",
  "本次只做软件范围……",
].join("\n");

/* ── brief ── */

test("parseTaskContent 解析产品/芯片前缀与各字段", () => {
  const parsed = parseTaskContent(TASK_CONTENT);
  assert.equal(parsed.productName, "智能台灯");
  assert.equal(parsed.chipName, "ESP32-S3");
  assert.equal(parsed.taskName, "台灯呼吸灯效果");
  assert.equal(parsed.requirement, "按时间渐变亮度的呼吸灯");
  assert.deepEqual(parsed.goals, ["呼吸周期可配置", "低亮度无频闪"]);
  assert.equal(parsed.constraints, "不引入新依赖");
  assert.equal(parsed.assumptions, "使用板载 LED");
  assert.equal(parsed.acceptance, "上电后呼吸平滑；日志无报错");
});

test("buildSfBrief 四个字段始终是字符串（空值用空串而非 undefined）", () => {
  const { title, payload } = buildSfBrief({
    taskName: "最小需求",
    taskDescription: "描述",
    taskContent: "只有一句没有字段前缀的需求",
  });
  assert.equal(title, "最小需求");
  assert.equal(payload.title, "最小需求");
  assert.ok(payload.goal.length > 0, "goal 为空时用描述/标题兜底");
  assert.equal(payload.constraints, "");
  assert.equal(payload.completionCriteria, "");
  for (const key of Object.keys(BRIEF_LIMITS)) {
    assert.equal(typeof (payload as any)[key], "string");
  }
});

test("buildSfBrief 按平台上限截断（200/8000/4000/4000）", () => {
  const { title, payload } = buildSfBrief({
    taskName: "标题".repeat(150),
    taskDescription: "",
    taskContent: [
      `软件需求：${"需求".repeat(6000)}`,
      `约束：${"约束".repeat(3000)}`,
      `验收标准：${"验收".repeat(3000)}`,
    ].join("\n"),
  });
  assert.ok(title.length <= BRIEF_LIMITS.title);
  assert.ok(payload.title.length <= BRIEF_LIMITS.title);
  assert.ok(payload.goal.length <= BRIEF_LIMITS.goal);
  assert.ok(payload.constraints.length <= BRIEF_LIMITS.constraints);
  assert.ok(payload.completionCriteria.length <= BRIEF_LIMITS.completionCriteria);
  assert.ok(payload.constraints.endsWith("…"));
});

test("cut 只在超长时加省略号", () => {
  assert.equal(cut("abc", 10), "abc");
  const cut5 = cut("abcdefghij", 5);
  assert.equal(cut5.length, 5);
  assert.ok(cut5.endsWith("…"));
});

/* ── 任务（assign）── */

test("mapCollabStatus：todo/in_progress 视为运行中", () => {
  assert.deepEqual(mapCollabStatus({ statusKey: "todo" }), { status: "running" });
  assert.deepEqual(mapCollabStatus({ statusKey: "in_progress" }), { status: "running" });
  assert.deepEqual(mapCollabStatus({ statusKey: null }), { status: "running" });
});

test("mapCollabStatus：in_review 挂合入待办而不是失败", () => {
  const mapped = mapCollabStatus({ statusKey: "in_review", git: { mergeBlockedReason: "需交付计划独立审查" } });
  assert.equal(mapped.status, "running");
  assert.equal(mapped.action, "merge_review");
  assert.match(mapped.label ?? "", /需交付计划独立审查/);
});

test("mapCollabStatus：done 直接完成（未合入体现在结果文案里）", () => {
  assert.deepEqual(mapCollabStatus({ statusKey: "done" }), { status: "completed" });
  assert.deepEqual(mapCollabStatus({ statusKey: "DONE" }), { status: "completed" });
  const merged = composeResultText({ merged: false, mergeBlockedReason: "待审查" });
  assert.match(merged, /合入状态：未合入（待审查）/);
});

test("mapCollabStatus：cancelled 判定失败", () => {
  assert.equal(mapCollabStatus({ statusKey: "cancelled" }).status, "failed");
  assert.match(mapCollabStatus({ statusKey: "canceled" }).reason ?? "", /平台取消/);
});

/* ── 计划（plan）── */

test("mapPlanStatus：proposed/active 视为运行中并带进度", () => {
  assert.deepEqual(mapPlanStatus({ status: "active", displayStatus: "active", done: 1, total: 3 }), {
    status: "running",
    progress: { done: 1, total: 3 },
  });
  assert.equal(mapPlanStatus({ status: "proposed" }).status, "running");
});

test("mapPlanStatus：ready 挂验收待办（不是完成），并说明已合流主干", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "ready",
    done: 2,
    total: 2,
    git: { mergedCommitSha: "abc1234def" },
  });
  assert.equal(mapped.status, "running");
  assert.equal(mapped.action, "plan_ready");
  assert.match(mapped.label ?? "", /验收/);
  assert.match(mapped.label ?? "", /abc1234d/);
});

test("mapPlanStatus：ready 但无合流提交（计划没产生代码变更）也要说清", () => {
  const mapped = mapPlanStatus({ status: "active", displayStatus: "ready", done: 1, total: 1, git: { mergedCommitSha: null } });
  assert.equal(mapped.action, "plan_ready");
  assert.match(mapped.label ?? "", /无合流提交/);
});

test("mapPlanStatus：ready 带 PR 号（实测 pullRequestNumber=1）", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "ready",
    git: { mergedCommitSha: "a3564adab3c7", pullRequestNumber: 1 },
  });
  assert.match(mapped.label ?? "", /PR #1/);
});

/* v0.7.23：start 同事务派发总指挥时 displayStatus 也是 blocked，属正常推进 */
test("mapPlanStatus：总指挥正在拆解时不算受阻（displayStatus=blocked + coordinatorRun 运行中）", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "项目总指挥正在根据交付计划拆解任务",
    coordinatorRun: { id: "r1", status: "pending", agentName: "项目总指挥" },
  });
  assert.equal(mapped.status, "running");
  assert.equal(mapped.action, undefined);
  assert.match(mapped.label ?? "", /正在根据交付计划拆解任务/);
});

test("mapPlanStatus：总指挥跑完但未拆解 → 受阻待 resume", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "项目总指挥未提交交付任务拆解",
    coordinatorRun: { id: "r1", status: "success" },
  });
  assert.equal(mapped.action, "plan_blocked");
  assert.match(mapped.label ?? "", /未提交交付任务拆解/);
  assert.match(mapped.label ?? "", /resume/);
});

test("mapPlanStatus：pendingReviewDecision 非空 → 计划裁决待办，并带出裁决项内容", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    pendingReviewDecision: { question: "是否接受取巧实现" },
  });
  assert.equal(mapped.action, "plan_review");
});

test("mapPlanStatus：plan_review 带出 summary/影响/建议/文件，用户才知道要裁决什么", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "等待客户确认审查裁决项",
    pendingReviewDecision: {
      items: [
        {
          category: "unambiguous",
          summary: "固件产物没有 stage_artifacts",
          impact: "无法绑定镜像摘要，HIL/发布门禁过不去",
          suggestion: "重新构建并把 firmware.bin 作为唯一 primary 上传",
          path: "voicepet/.pio/artifacts/esp32s3/firmware.bin",
        },
        {
          category: "judgment_call",
          summary: "命令词只能靠重新编译修改",
          impact: "用户无法在串口或网页改命令词",
          suggestion: "把命令表暴露到串口或网页入口",
        },
      ],
      findings: "review found 2 issues",
    },
  });
  assert.equal(mapped.action, "plan_review");
  assert.equal(mapped.review?.length, 2);
  assert.match(mapped.review![0].summary, /固件产物没有 stage_artifacts/);
  assert.match(mapped.review![0].impact ?? "", /镜像摘要/);
  assert.match(mapped.review![0].suggestion ?? "", /firmware\.bin/);
  assert.equal(mapped.review![0].path, "voicepet/.pio/artifacts/esp32s3/firmware.bin");
  // 阶段行上的摘要也要能看出第一条在说什么
  assert.match(mapped.label ?? "", /2 项需要你裁决/);
  assert.match(mapped.label ?? "", /固件产物没有 stage_artifacts/);
});

test("mapPlanStatus：总指挥反问客户时提示用 feedback 回答（实测 blockedReason=等待客户回答）", () => {
  const mapped = mapPlanStatus({ status: "active", displayStatus: "blocked", blockedReason: "等待客户回答" });
  assert.equal(mapped.action, "plan_blocked");
  assert.match(mapped.label ?? "", /提交计划反馈/);
});

test("mapPlanStatus：总指挥没提交拆解（missing_mcp_publish_action）提示 resume", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "missing_mcp_publish_action: agent read get_task_context and exited 0 without calling a publishing MCP tool",
  });
  assert.equal(mapped.action, "plan_blocked");
  assert.match(mapped.label ?? "", /resume/);
});

test("mapPlanStatus：completed/cancelled 与 blockedReason", () => {
  assert.equal(mapPlanStatus({ status: "completed", acceptedAt: "2026-12-08T03:00:00Z" }).status, "completed");
  assert.equal(mapPlanStatus({ status: "cancelled" }).status, "failed");
  const blocked = mapPlanStatus({ status: "active", displayStatus: "blocked", blockedReason: "等待客户确认真机授权" });
  assert.equal(blocked.status, "running");
  assert.match(blocked.label ?? "", /真机授权/);
});

/* v0.7.25：ready 也要 status=active 才可验收；HIL 门禁与待回答清单单独识别 */

test("mapPlanStatus：v0.7.25 只有 active+ready 才挂验收待办", () => {
  const proposedReady = mapPlanStatus({ status: "proposed", displayStatus: "ready" });
  assert.equal(proposedReady.action, undefined);
  assert.match(proposedReady.label ?? "", /proposed/);
});

test("mapPlanStatus：真机 HIL 门禁 → plan_hil，授权后不再提示", () => {
  const gated = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "等待项目所有者授权真机 HIL 烧录与验证",
  });
  assert.equal(gated.action, "plan_hil");
  assert.match(gated.label ?? "", /授权/);

  const authorized = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "真机 HIL 验证失败",
    hilAuthorizedAt: "2026-12-10T08:00:00Z",
  });
  assert.notEqual(authorized.action, "plan_hil");
});

test("mapPlanStatus：0.7.29 显式硬件授权标志优先于 blockedReason 关键词", () => {
  const waiting = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "请补充生产凭据",
    waitingForHardwareAuthorization: true,
  });
  assert.equal(waiting.action, "plan_hil");
  assert.match(waiting.label ?? "", /真机验证待授权/);

  const resumeNeedsPermission = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "等待恢复",
    resumeGrantsHardwareAuthorization: true,
  });
  assert.equal(resumeNeedsPermission.action, "plan_hil");

  const notHardware = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "硬件资料暂时找不到",
    waitingForHardwareAuthorization: false,
    resumeGrantsHardwareAuthorization: false,
    pendingQuestions: [{ questionMessageId: "q1", excerpt: "要如何处理？" }],
  });
  assert.equal(notHardware.action, "plan_blocked");
});

test("mapPlanStatus：pendingQuestions 字符串旧格式仍按等待回答处理，并带出问题原文", () => {
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "等待客户回答",
    pendingQuestions: ["CI-03T 产品版本 JSON 从哪里取？"],
  });
  assert.equal(mapped.action, "plan_blocked");
  assert.match(mapped.label ?? "", /CI-03T 产品版本 JSON 从哪里取/);
  assert.equal(mapped.pendingQuestions?.[0]?.excerpt, "CI-03T 产品版本 JSON 从哪里取？");
});

test("mapPlanStatus：pendingQuestions 官方对象格式取 excerpt，不出现 [object Object]", () => {
  const detail = {
    runId: "c27e83e2-1761-458f-9a4f-38d79488163d",
    workItemId: "bcafde4a-f299-4d28-9097-a7ba7796f029",
    agentName: "Foreman（项目总指挥）",
    questionMessageId: "eb880b49-d91f-40c2-b610-3231dfc858cc",
    excerpt: "实板 HIL 任务 T-61 目前只缺硬件使用授权。请选择：1）授权；2）先不授权，按已通过审查的软件收尾。",
    createdAt: "2026-12-16T04:55:37.163Z",
  };
  const mapped = mapPlanStatus({
    status: "active",
    displayStatus: "blocked",
    blockedReason: "等待客户回答",
    pendingQuestions: [detail],
  });
  assert.equal(mapped.action, "plan_blocked");
  assert.match(mapped.label ?? "", /实板 HIL 任务 T\-61 目前只缺硬件使用授权/);
  assert.doesNotMatch(mapped.label ?? "", /\[object Object\]/);
  assert.equal(mapped.pendingQuestions?.[0]?.excerpt, detail.excerpt);
  assert.equal(mapped.pendingQuestions?.[0]?.agentName, detail.agentName);
  assert.equal(mapped.pendingQuestions?.[0]?.questionMessageId, detail.questionMessageId);
});

test("normalizePendingQuestions：兼容字符串/对象/兼容文本字段，并丢弃空问题", () => {
  const items = normalizePendingQuestions([
    "旧格式问题",
    { excerpt: " 官方问题原文 ", agentName: "Foreman", questionMessageId: "m1" },
    { question: "另一种文本字段" },
    { summary: "没有可显示文本的其它字段" },
    null,
    "",
  ]);
  assert.deepEqual(items.map((item) => item.excerpt), ["旧格式问题", "官方问题原文", "另一种文本字段"]);
  assert.equal(items[1].agentName, "Foreman");
  assert.equal(items[1].questionMessageId, "m1");
});

test("attachFullQuestionTexts：用讨论区消息正文补全被平台截断的 excerpt", () => {
  const questions = normalizePendingQuestions([
    {
      questionMessageId: "q1",
      excerpt: "@cloudAgent-1 实板 HIL 任务只缺授权。请选择：1）授权",
      agentName: "Foreman",
    },
    { questionMessageId: "q2", excerpt: "第二个问题" },
  ]);
  const [first, second] = attachFullQuestionTexts(questions, [
    {
      id: "q1",
      body: "实板 HIL 任务只缺授权。请选择：1）授权平台 ESP32-S3 实板 HIL；2）不授权，按软件交付收尾。",
    },
  ]);
  assert.match(first.fullText ?? "", /2）不授权/);
  assert.equal(second.fullText, undefined);
  assert.equal(second.excerpt, "第二个问题");
});

test("mapPlanArtifacts：主件优先，保留公网链接", () => {
  const views = mapPlanArtifacts([
    { id: "a1", name: "firmware.bin", sizeBytes: 1024, primary: false, downloadPath: "/web/x", taskIdentifier: "T-2" },
    {
      id: "a2",
      name: "panel.pdf",
      sizeBytes: 2048,
      primary: true,
      publicUrl: "https://cdn.example/p.pdf",
      sha256: "f".repeat(64),
      taskIdentifier: "T-1",
    },
  ]);
  assert.equal(views.length, 2);
  assert.equal(views[0].id, "a2");
  assert.equal(views[0].publicUrl, "https://cdn.example/p.pdf");
  assert.equal(views[1].id, "a1");
});

test("mapPlanArtifacts：构建/测试日志不下发（.log 过滤）", () => {
  const views = mapPlanArtifacts([
    { id: "a1", name: "firmware.bin", sizeBytes: 1024, primary: true },
    { id: "a2", name: "build-esp32dev.log", sizeBytes: 300 },
    { id: "a3", name: "native-tests.LOG", sizeBytes: 100 },
  ]);
  assert.deepEqual(
    views.map((item) => item.name),
    ["firmware.bin"],
  );
});

test("composeResultText：交付产物带公网链接与主件标记", () => {
  const text = composeResultText({
    summary: "完成",
    artifacts: [
      {
        id: "a1",
        name: "firmware.bin",
        publicUrl: "https://cdn.example/fw.bin",
        downloadPath: null,
        sha256: null,
        sizeBytes: 2048,
        primary: true,
        taskIdentifier: "T-3",
      },
    ],
  });
  assert.match(text, /交付产物（1）/);
  assert.match(text, /T-3 firmware\.bin/);
  assert.match(text, /https:\/\/cdn\.example\/fw\.bin/);
  assert.match(text, /主件/);
});

/* ── 计划内任务（v0.7.23 delivery 视图）── */

const DELIVERY_ITEMS = [
  {
    task: {
      id: "t9",
      identifier: "DEMO01-9",
      title: "独立审查",
      statusKey: "todo",
      planPosition: 1,
      assigneeAgent: { id: "a1", name: "独立代码审查员" },
    },
    events: [],
  },
  {
    task: {
      id: "t8",
      identifier: "DEMO01-8",
      title: "采集证据",
      statusKey: "in_progress",
      planPosition: 0,
      assigneeAgent: { id: "a2", name: "全栈研发工程师" },
    },
    events: [{ id: "run:1", kind: "finished", text: "运行失败" }],
  },
];

test("mapPlanTasks 按 planPosition 排序并取任务摘要", () => {
  const tasks = mapPlanTasks(DELIVERY_ITEMS);
  assert.deepEqual(
    tasks.map((t) => t.identifier),
    ["DEMO01-8", "DEMO01-9"],
  );
  assert.equal(tasks[0].assigneeName, "全栈研发工程师");
  assert.equal(tasks[0].statusKey, "in_progress");
  assert.deepEqual(mapPlanTasks(null), []);
  assert.deepEqual(mapPlanTasks([]), []);
});

test("diffPlanTasks 只推新增任务与状态跃迁", () => {
  const tasks = mapPlanTasks(DELIVERY_ITEMS);
  const first = diffPlanTasks("", tasks);
  assert.equal(first.phases.length, 2);
  assert.equal(first.signature, "DEMO01-8:in_progress,DEMO01-9:todo");
  assert.match(first.phases[0].detail, /DEMO01-8/);

  const same = diffPlanTasks(first.signature, tasks);
  assert.deepEqual(same.phases, []);
  assert.equal(same.changed, false);

  const advanced = mapPlanTasks([
    DELIVERY_ITEMS[1],
    { task: { ...DELIVERY_ITEMS[0].task, statusKey: "done" }, events: [] },
  ]);
  const diff = diffPlanTasks(first.signature, advanced);
  assert.equal(diff.phases.length, 1);
  assert.equal(diff.phases[0].step, "plan_task_status");
  assert.match(diff.phases[0].detail, /已完成/);
});

test("detectStalledCoordinator：运行过久且零产出才算卡住", () => {
  const now = Date.parse("2026-12-08T10:40:00Z");
  const base = { status: "active", displayStatus: "blocked", total: 0 };
  assert.match(
    String(detectStalledCoordinator({ ...base, coordinatorRun: { status: "running", startedAt: "2026-12-08T10:25:00Z" } }, now)),
    /15 分钟/,
  );
  // 刚开始跑，不算
  assert.equal(
    detectStalledCoordinator({ ...base, coordinatorRun: { status: "running", startedAt: "2026-12-08T10:39:00Z" } }, now),
    null,
  );
  // 已经跑完（success/failed）交给 mapPlanStatus 判断
  assert.equal(
    detectStalledCoordinator({ ...base, coordinatorRun: { status: "success", startedAt: "2026-12-08T10:25:00Z" } }, now),
    null,
  );
  // 已经拆出任务就不算卡
  assert.equal(
    detectStalledCoordinator(
      { ...base, total: 3, coordinatorRun: { status: "running", startedAt: "2026-12-08T10:25:00Z" } },
      now,
    ),
    null,
  );
  // 缺 startedAt 无法判断
  assert.equal(detectStalledCoordinator({ ...base, coordinatorRun: { status: "running" } }, now), null);
});

test("planStatusText 覆盖平台常见 statusKey", () => {  assert.equal(planStatusText("in_review"), "待评审");
  assert.equal(planStatusText("todo"), "待开始");
  assert.equal(planStatusText("unknown_x"), "unknown_x");
});

test("deriveCriteria：优先用验收条目，空则回落到目标首行，且截断到 30 条", () => {
  assert.deepEqual(deriveCriteria({ goal: "g", constraints: "", completionCriteria: "A；B\nC" }), ["A", "B", "C"]);
  assert.deepEqual(deriveCriteria({ goal: "第一行\n第二行", constraints: "", completionCriteria: "" }), ["第一行"]);
  const many = Array.from({ length: 40 }, (_, i) => `条目${i}`).join("；");
  assert.equal(deriveCriteria({ goal: "g", constraints: "", completionCriteria: many }).length, 30);
});

test("composeTaskGoal 把目标/约束/验收拼成一个 goal，且不超过平台上限", () => {
  const goal = composeTaskGoal({
    goal: "把首页文案改成简体中文",
    constraints: "不动其他页面",
    completionCriteria: "首页文案为简体中文；构建通过",
  });
  assert.match(goal, /把首页文案改成简体中文/);
  assert.match(goal, /约束：不动其他页面/);
  assert.match(goal, /验收标准：首页文案为简体中文；构建通过/);

  const huge = composeTaskGoal({
    goal: "目标".repeat(5000),
    constraints: "约束".repeat(3000),
    completionCriteria: "验收".repeat(3000),
  });
  assert.ok(huge.length <= BRIEF_LIMITS.goal);
  assert.ok(huge.endsWith("…"));

  // 全空也要给平台一个非空 goal（否则 400 invalid goal）
  assert.equal(composeTaskGoal({ goal: "", constraints: "", completionCriteria: "" }), "按需求实现软件功能");
});

/* ── timeline / 结果 ── */

test("mapTimelineToPhases 只推新增条目，并按已见条数推进游标", () => {
  const items = [
    { id: "created:1", at: "t1", actor: { kind: "system", name: "系统" }, kind: "created", text: "创建任务" },
    { id: "agent:2", at: "t2", actor: { kind: "agent", name: "全栈研发工程师" }, kind: "agent_started", text: "开始实现" },
    { id: "agent:3", at: "t3", actor: { kind: "agent", name: "全栈研发工程师" }, kind: "comment", text: "已提交 248d2fc2" },
  ];

  const first = mapTimelineToPhases(items, 0);
  assert.equal(first.phases.length, 3);
  assert.equal(first.nextCount, 3);
  assert.equal(first.phases[1].phase_name, "协作 · 全栈研发工程师");
  assert.match(first.phases[2].detail, /已提交 248d2fc2/);

  assert.deepEqual(mapTimelineToPhases(items, 3), { phases: [], nextCount: 3 });

  const grown = mapTimelineToPhases([...items, { id: "x", kind: "status", text: "进入评审" }], 3);
  assert.equal(grown.phases.length, 1);
  assert.equal(grown.nextCount, 4);

  assert.deepEqual(mapTimelineToPhases(null, 0), { phases: [], nextCount: 0 });
});

test("composeResultText 分级取证：分支/提交/PR/未合入原因", () => {
  const text = composeResultText({
    summary: "已实现呼吸灯",
    git: { branch: "sf/issues/1/head", pullRequestUrl: "https://git/pr/3" },
    commit: { sha: "d1306d1", url: "https://git/commit/d1306d1" },
    merged: false,
    mergeBlockedReason: "需交付计划独立审查",
    issueUrl: "http://git/repo",
  });
  assert.match(text, /已实现呼吸灯/);
  assert.match(text, /代码分支：sf\/issues\/1\/head/);
  assert.match(text, /提交：d1306d1（https:\/\/git\/commit\/d1306d1）/);
  assert.match(text, /合并请求：https:\/\/git\/pr\/3/);
  assert.match(text, /合入状态：未合入（需交付计划独立审查）/);
  assert.match(text, /平台任务：http:\/\/git\/repo/);
});

test("composeResultText 空输入不产生脏行", () => {
  assert.equal(composeResultText({}), "");
  assert.equal(composeResultText({ merged: true }), "合入状态：已合入主干");
});

/* ── 平台深链重写（v0.7.25 内网链接 → 公网）── */

test("toPublicUrl：内网深链换公网基址，外部链接保持原样", () => {
  const base = "https://soft--demo.code.run";
  assert.equal(
    toPublicUrl("http://192.168.1.234:3190/u-clouda-cea926/sf-clouda-00518e0e/pulls/2", base),
    "https://soft--demo.code.run/u-clouda-cea926/sf-clouda-00518e0e/pulls/2",
  );
  assert.equal(
    toPublicUrl("http://10.0.0.5/platform/tasks/1?x=2#y", base),
    "https://soft--demo.code.run/platform/tasks/1?x=2#y",
  );
  assert.equal(toPublicUrl("http://localhost:3000/a", base), "https://soft--demo.code.run/a");
  assert.equal(toPublicUrl("https://soft--demo.code.run/pulls/2", base), "https://soft--demo.code.run/pulls/2");
  assert.equal(toPublicUrl("https://github.com/foo/bar", base), "https://github.com/foo/bar");
  assert.equal(toPublicUrl("/platform/x", base), "https://soft--demo.code.run/platform/x");
  assert.equal(toPublicUrl("", base), "");
  assert.equal(toPublicUrl("http://192.168.1.2:3190/a", ""), "http://192.168.1.2:3190/a");
});

test("rewriteResultLinks：只替换文本内的内网链接，保留中文标点边界", () => {
  const text = [
    "合并请求：http://192.168.1.234:3190/u-x/sf-x/pulls/2",
    "平台任务：http://192.168.1.234:3190/platform/tasks/9（需登录）",
    "外部：https://github.com/a/b",
  ].join("\n");
  const out = rewriteResultLinks(text, "https://soft--demo.code.run");
  assert.match(out, /https:\/\/soft--demo\.code\.run\/u-x\/sf-x\/pulls\/2/);
  assert.match(out, /https:\/\/soft--demo\.code\.run\/platform\/tasks\/9（需登录）/);
  assert.match(out, /https:\/\/github\.com\/a\/b/);
  assert.doesNotMatch(out, /192\.168\.1\.234/);
});

test("workbenchTaskLink：计划/任务公网深链带 projectId", () => {
  const base = "https://soft--demo.code.run/";
  assert.equal(
    workbenchTaskLink(base, "plans", "439369d3-c254", "00518e0e"),
    "https://soft--demo.code.run/plans/439369d3-c254?projectId=00518e0e",
  );
  assert.equal(
    workbenchTaskLink(base, "issues", "abc", null),
    "https://soft--demo.code.run/issues/abc",
  );
  assert.equal(workbenchTaskLink("", "plans", "x"), "");
});

test("stripInternalLinks：剔除内网 URL 与因此变空的行，保留外部链接", () => {
  const text = [
    "交付计划已完成",
    "提交：281d499b（http://192.168.1.234:3190/u-x/sf-x/commit/281d499b）",
    "合并请求：http://192.168.1.234:3190/u-x/sf-x/pulls/2",
    "平台任务：http://192.168.1.234:3190/platform/tasks/9",
    "外部文档：https://github.com/a/b",
  ].join("\n");
  const out = stripInternalLinks(text);
  assert.doesNotMatch(out, /192\.168/);
  assert.match(out, /提交：281d499b/);
  assert.match(out, /外部文档：https:\/\/github\.com\/a\/b/);
  assert.doesNotMatch(out, /合并请求：\s*$/m);
});
