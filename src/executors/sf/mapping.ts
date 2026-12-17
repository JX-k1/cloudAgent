// SF 语义 ↔ cloudAgent 语义的纯函数映射层（协作交付版）。
//
// 只保留协作交付需要的东西（原生 analysis/code 已按平台要求移除）：
//   - 需求文本 → brief 四字段（含长度截断与空串兜底）
//   - 任务 statusKey / 交付计划状态 → 本地任务状态 + 待人工动作
//   - timeline → 前端阶段帧
//   - 结果文本拼装（分支/提交/PR/合入状态，逐项取证）

import type { TaskPhaseEmit } from "../../types";

/**
 * 需要用户/管理员处理的待办类型（协作交付只会有这几种）。
 *   merge_review  —— 独立工作项产出提交，等人工合入
 *   plan_ready    —— 计划已合流主干（`git.mergedCommitSha` 非空），等客户验收
 *   plan_hil      —— 计划停在真机 HIL 授权门禁（v0.7.24+：需显式 authorize-hil）
 *   plan_review   —— 计划内审查需要取舍裁决（`pendingReviewDecision` 非空）
 *   plan_blocked  —— 计划受阻（总指挥未拆解 / 运行失败 / HIL 门禁），可 resume 重派
 *   plan_stalled  —— 总指挥运行长时间没有产出（平台执行卡住），只能取消后重派
 *   forwarded_lead—— 用户要求变更，已转交项目 lead agent
 */
export type SfActionKind =
  | "merge_review"
  | "plan_ready"
  | "plan_hil"
  | "plan_review"
  | "plan_blocked"
  | "plan_stalled"
  | "forwarded_lead";

/** 平台 brief 字段上限（按 JS 字符串长度计） */
export const BRIEF_LIMITS = {
  title: 200,
  goal: 8000,
  constraints: 4000,
  completionCriteria: 4000,
} as const;

export interface SfBriefPayload {
  title: string;
  goal: string;
  constraints: string;
  completionCriteria: string;
}

/** 超长截断：保留 n-1 个字符再加省略号，保证不超上限 */
export function cut(text: string, limit: number): string {
  const value = String(text ?? "");
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 1))}…`;
}

interface ParsedTaskContent {
  productName: string;
  chipName: string;
  taskName: string;
  requirement: string;
  goals: string[];
  constraints: string;
  assumptions: string;
  plan: string;
  acceptance: string;
}

const FIELD_PREFIXES: Array<[string, keyof ParsedTaskContent]> = [
  ["软件需求：", "requirement"],
  ["目标：", "goals"],
  ["约束：", "constraints"],
  ["假设：", "assumptions"],
  ["计划：", "plan"],
  ["验收标准：", "acceptance"],
  ["任务：", "taskName"],
];

/**
 * 解析 `composeSoftwareTaskContent()` 的产物。
 * 兼容 chat.ts 追加的 `[产品上下文]` 与 `[目标芯片]` 前缀。
 */
export function parseTaskContent(taskContent: string): ParsedTaskContent {
  const parsed: ParsedTaskContent = {
    productName: "",
    chipName: "",
    taskName: "",
    requirement: "",
    goals: [],
    constraints: "",
    assumptions: "",
    plan: "",
    acceptance: "",
  };
  const lines = String(taskContent || "").split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("产品名称：")) {
      parsed.productName = line.slice("产品名称：".length).trim();
      continue;
    }
    if (line.startsWith("[目标芯片]")) {
      parsed.chipName = line.replace("[目标芯片]", "").replace(/（[^）]*）/g, "").trim();
      continue;
    }
    for (const [prefix, key] of FIELD_PREFIXES) {
      if (!line.startsWith(prefix)) continue;
      const value = line.slice(prefix.length).trim();
      if (key === "goals") {
        parsed.goals = value
          .split(/；|;/)
          .map((item) => item.trim())
          .filter(Boolean);
      } else if (typeof (parsed as any)[key] === "string" && !(parsed as any)[key]) {
        (parsed as any)[key] = value;
      }
      break;
    }
  }
  return parsed;
}

/**
 * 组装 SF brief 四字段。
 * 平台要求四个字段都存在（`constraints`/`completionCriteria` 可为空串），
 * 否则返回 400 `invalid constraints`；所以这里永远给出字符串。
 */
export function buildSfBrief(input: {
  taskName: string;
  taskDescription: string;
  taskContent: string;
}): { title: string; payload: SfBriefPayload } {
  const parsed = parseTaskContent(input.taskContent);
  const title = cut(input.taskName || parsed.taskName || "软件任务", BRIEF_LIMITS.title);

  const goalParts: string[] = [];
  const requirement = parsed.requirement || input.taskDescription || "";
  if (requirement) goalParts.push(requirement);
  if (parsed.goals.length) goalParts.push(...parsed.goals.map((goal) => `- ${goal}`));

  const payload: SfBriefPayload = {
    title,
    goal: cut(goalParts.join("\n") || input.taskName || "按需求实现软件功能", BRIEF_LIMITS.goal),
    constraints: cut(parsed.constraints || "", BRIEF_LIMITS.constraints),
    completionCriteria: cut(parsed.acceptance || "", BRIEF_LIMITS.completionCriteria),
  };
  return { title, payload };
}

/* ────────────────────── 状态映射 ────────────────────── */

/**
 * 计划内审查的一项裁决内容（平台 `pendingReviewDecision.items[]` 实测字段）。
 * 只有把 summary/impact/suggestion 一起给用户看，用户才知道要裁决什么。
 */
export interface SfReviewItem {
  category?: string;
  summary: string;
  impact?: string;
  suggestion?: string;
  path?: string;
  line?: number;
}

/** 平台返回的 `pendingReviewDecision`（实测结构，字段都可能缺失） */
export interface SfPendingReviewDecisionLike {
  items?: Array<{
    category?: string | null;
    summary?: string | null;
    impact?: string | null;
    suggestion?: string | null;
    path?: string | null;
    line?: number | null;
  }> | null;
  findings?: string | null;
  reviewerName?: string | null;
  reviewedCommitSha?: string | null;
}

/** 总指挥反问客户时的一条待回答问题（平台 0.7.25+ 返回对象，不再是纯字符串） */
export interface SfPendingQuestion {
  excerpt: string;
  /** 从项目讨论区消息取到的完整正文（平台 excerpt 只有截断版时用于展示） */
  fullText?: string;
  agentName?: string;
  questionMessageId?: string;
  runId?: string;
  workItemId?: string;
  createdAt?: string;
}

/** 用 list_room_messages 的原始消息补全被平台截断的 pendingQuestions.excerpt。 */
export function attachFullQuestionTexts(
  questions: SfPendingQuestion[],
  messages: unknown,
): SfPendingQuestion[] {
  const items = Array.isArray(messages)
    ? messages
    : messages && typeof messages === "object" && Array.isArray((messages as { items?: unknown }).items)
      ? (messages as { items: unknown[] }).items
      : [];
  const bodies = new Map<string, string>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id === "string" && typeof row.body === "string" && row.body.trim()) {
      bodies.set(row.id, cut(row.body.trim(), 4000));
    }
  }
  return questions.map((question) => {
    if (question.fullText || !question.questionMessageId) return question;
    const fullText = bodies.get(question.questionMessageId);
    return fullText ? { ...question, fullText } : question;
  });
}

export interface MappedWorkflow {
  status: "running" | "completed" | "failed";
  action?: SfActionKind;
  label?: string;
  reason?: string;
  /** plan_blocked 且总指挥在等客户回答时携带，供任务卡完整展示问题 */
  pendingQuestions?: SfPendingQuestion[];
  /** plan_review 的裁决项（给前端渲染“到底要裁决什么”） */
  review?: SfReviewItem[];
}

export const ACTION_LABELS: Record<SfActionKind, string> = {
  merge_review: "等待合入评审",
  plan_ready: "交付计划已合流，待确认验收",
  plan_hil: "真机验证待授权（授权后继续烧录与硬件验证）",
  plan_review: "计划内审查需要裁决",
  plan_blocked: "交付计划受阻，可重派总指挥",
  plan_stalled: "总指挥运行卡住，建议取消后重派",
  forwarded_lead: "已转交项目 lead",
};

/** 计划详情里我方需要的字段（v0.7.23 起 start 返回 coordinatorRunId/coordinatorRun） */
export interface SfPlanDetailLike {
  status?: string | null;
  displayStatus?: string | null;
  /**
   * 0.7.31+：客户在计划详情里看到的当前交付版本。
   * 验收时原样作为 expectedDeliveryVersion 回传；未产生交付前为 null。
   */
  deliveryVersion?: string | null;
  done?: number | null;
  total?: number | null;
  blockedReason?: string | null;
  /**
   * v0.7.25+：受阻时给出的待回答客户问题。
   * 平台实际返回对象数组 `{runId,workItemId,agentName,questionMessageId,excerpt,createdAt}`；
   * 旧版/单测可能给字符串，映射层两者都兼容。
   */
  pendingQuestions?: unknown[] | null;
  /** v0.7.24+：显式真机 HIL 授权时间；为空表示尚未授权 */
  hilAuthorizedAt?: string | null;
  /** 0.7.29+：当前是否有需要客户处理的事项（提问/授权/验收/裁决） */
  requiresCustomerAction?: boolean;
  /** 0.7.29+：只有 customer 才暴露 pendingReviewDecision 给客户裁决 */
  reviewHandling?: "coordinator" | "platform" | "customer" | null;
  /** 0.7.29+：是否正在等待所有者授权实板验证 */
  waitingForHardwareAuthorization?: boolean;
  /** 0.7.29+：resume 可能授予新的硬件访问权限，必须先取得所有者明确确认 */
  resumeGrantsHardwareAuthorization?: boolean;
  canRetryReviewTriage?: boolean;
  acceptedAt?: string | null;
  pendingReviewDecision?: SfPendingReviewDecisionLike | null;
  coordinatorRun?: {
    id?: string | null;
    status?: string | null;
    agentName?: string | null;
    startedAt?: string | null;
  } | null;
  git?: {
    mergedCommitSha?: string | null;
    mergedAt?: string | null;
    planBranch?: string | null;
    pullRequestNumber?: number | null;
    pullRequestUrl?: string | null;
    headCommitSha?: string | null;
  } | null;
}

/** 总指挥正在拆解时 displayStatus 也是 blocked（实测），用这组取值区分“拆解中”与“真受阻” */
const COORDINATOR_BUSY = new Set(["pending", "running", "queued", "in_progress"]);

/** 裁决项展示上限：平台一次可能给 5–10 项，卡片上逐条渲染，超出部分在文案里注明 */
const REVIEW_ITEMS_MAX = 8;

function textField(value: unknown, limit: number): string | undefined {
  return typeof value === "string" && value.trim() ? cut(value.trim(), limit) : undefined;
}

/**
 * 把平台的 pendingQuestions 统一成可展示的问题。
 * 关键：对象项必须取 `excerpt`（或兼容的文本字段），不能 String(object) 变成
 * `[object Object]`——否则用户只看到“1 条待回答”却不知道问的是什么。
 */
export function normalizePendingQuestions(raw: unknown): SfPendingQuestion[] {
  if (!Array.isArray(raw)) return [];
  const result: SfPendingQuestion[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const excerpt = textField(item, 4000);
      if (excerpt) result.push({ excerpt });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const text = [row.excerpt, row.question, row.text, row.content, row.message, row.prompt]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0);
    if (!text) continue;
    result.push({
      excerpt: cut(text.trim(), 4000),
      agentName: textField(row.agentName, 120),
      questionMessageId: textField(row.questionMessageId, 120),
      runId: textField(row.runId, 120),
      workItemId: textField(row.workItemId, 120),
      createdAt: textField(row.createdAt, 80),
    });
  }
  return result;
}

/**
 * 平台 `pendingReviewDecision` 实测结构：
 * `{ items:[{category, summary, impact, suggestion, path, line}], findings, reviewerName, reviewedCommitSha }`。
 * 之前只把它当布尔用，用户只看到一句「需要产品取舍裁决」，不知道要裁决什么；
 * 这里把每一项的 summary / impact / suggestion 抽出来交给前端渲染。
 */
export function describePendingReview(review: unknown): { label: string; items: SfReviewItem[] } {
  const value = (review && typeof review === "object" ? review : {}) as SfPendingReviewDecisionLike;
  const rawItems = Array.isArray(value.items) ? value.items : [];
  const items: SfReviewItem[] = [];
  for (const raw of rawItems) {
    const summary = cut(String(raw?.summary ?? "").trim(), 240);
    if (!summary) continue;
    const line = Number(raw?.line);
    items.push({
      category: cut(String(raw?.category ?? "").trim(), 40) || undefined,
      summary,
      impact: cut(String(raw?.impact ?? "").trim(), 260) || undefined,
      suggestion: cut(String(raw?.suggestion ?? "").trim(), 260) || undefined,
      path: cut(String(raw?.path ?? "").trim(), 200) || undefined,
      line: Number.isFinite(line) && line > 0 ? line : undefined,
    });
    if (items.length >= REVIEW_ITEMS_MAX) break;
  }
  const findings = cut(String(value.findings ?? "").trim(), 300);
  const omitted = rawItems.length > items.length ? `（显示前 ${items.length} 项）` : "";
  const first = items[0]?.summary ?? findings.slice(0, 160);
  const label = items.length
    ? `计划内审查有 ${rawItems.length} 项需要你裁决${omitted}：${first}`
    : findings
      ? `计划内审查需要产品取舍裁决：${findings.slice(0, 160)}`
      : "计划内审查需要产品取舍裁决";
  return { label: cut(label, 400), items };
}

/**
 * 交付计划详情 → 本地状态。
 *   status:        proposed | active | completed | cancelled
 *   displayStatus: proposed | active | blocked | ready | completed | cancelled
 *
 * 关键实测（v0.7.23）：`start` 会在同事务内派发项目总指挥，此时
 * `status=active` 但 `displayStatus=blocked` + `blockedReason="项目总指挥正在根据交付计划拆解任务"`
 * + `coordinatorRun.status=running` —— 这是**正常推进**，不能挂“受阻”待办。
 */
export function mapPlanStatus(
  detail: SfPlanDetailLike,
): MappedWorkflow & { progress?: { done: number; total: number } } {
  const status = String(detail.status ?? "").toLowerCase();
  const display = String(detail.displayStatus ?? "").toLowerCase();
  const progress = { done: Number(detail.done ?? 0), total: Number(detail.total ?? 0) };
  const coordinator = String(detail.coordinatorRun?.status ?? "").toLowerCase();
  const mergedSha = String(detail.git?.mergedCommitSha ?? "");
  const reason = String(detail.blockedReason ?? "").trim();
  const questions = normalizePendingQuestions(detail.pendingQuestions);
  const hilAuthorized = Boolean(detail.hilAuthorizedAt);
  const mergedLabel = mergedSha
    ? `已合流主干 ${mergedSha.slice(0, 8)}${detail.git?.pullRequestNumber ? `（PR #${detail.git.pullRequestNumber}）` : ""}`
    : "无合流提交（本次未产生代码变更）";

  if (status === "cancelled" || display === "cancelled") {
    return { status: "failed", reason: "交付计划已在平台取消" };
  }
  if (status === "completed" || display === "completed") {
    return { status: "completed", progress };
  }
  if (display === "ready") {
    // v0.7.25 契约：只有 `status=active` 且 `displayStatus=ready` 才可验收（accept）
    if (status && status !== "active") {
      return {
        status: "running",
        label: `计划已就绪但平台 status=${status}（尚未进入可验收的 active/ready）`,
        progress,
      };
    }
    // ready = 全部完成 + 审查通过 + 已合流主干；accept 才是客户决定（项目所有者 sfu_）
    return {
      status: "running",
      action: "plan_ready",
      label: `交付计划${mergedLabel}，确认后由我方以项目所有者身份验收`,
      progress,
    };
  }
  const reviewForCustomer =
    detail.reviewHandling === undefined || detail.reviewHandling === null || detail.reviewHandling === "customer";
  if (detail.pendingReviewDecision && reviewForCustomer) {
    const review = describePendingReview(detail.pendingReviewDecision);
    return {
      status: "running",
      action: "plan_review",
      label: review.label,
      review: review.items,
      progress,
    };
  }
  if (COORDINATOR_BUSY.has(coordinator)) {
    return {
      status: "running",
      label: reason || "项目总指挥正在拆解任务",
      progress,
    };
  }
  // 真机 HIL 门禁（v0.7.24+）：计划停在"等待硬件授权"，必须显式调用 authorize-hil 才继续。
  // 0.7.29+ 优先用显式字段；旧平台没有这些字段时才回退 blockedReason 关键词。
  const hardwareFlag = detail.waitingForHardwareAuthorization === true ||
    detail.resumeGrantsHardwareAuthorization === true;
  const legacyHilGate = detail.waitingForHardwareAuthorization === undefined &&
    detail.resumeGrantsHardwareAuthorization === undefined &&
    /hil|真机|硬件|烧录|hardware|device|固件验证/i.test(reason);
  if (!hilAuthorized && (hardwareFlag || legacyHilGate)) {
    const why = reason || (detail.resumeGrantsHardwareAuthorization
      ? "继续恢复计划需要授权使用实板"
      : "平台等待硬件授权");
    return {
      status: "running",
      action: "plan_hil",
      label: `真机验证待授权：${why}（授权后继续烧录与验证）`,
      progress,
    };
  }
  if (display === "blocked" || reason) {
    // 实测：总指挥拆解前会反问客户（blockedReason="等待客户回答"），此时 resume 无用，
    // 正确动作是「提交计划反馈」（feedback）把答案给总指挥。
    const asking =
      questions.length > 0 || /等待客户回答|待客户回复|等待回答|需要客户确认|answer|question/i.test(reason);
    if (asking) {
      const firstQuestion = questions[0]?.excerpt
        ? cut(questions[0].excerpt.replace(/\s+/g, " ").trim(), 180)
        : "";
      const more = questions.length > 1 ? `（共 ${questions.length} 条待回答）` : "";
      const label = firstQuestion
        ? `总指挥在等你回答：${firstQuestion}${more}（用「提交计划反馈」回答后继续）`
        : `总指挥在等你回答：${reason || "等待客户回答"}（用「提交计划反馈」回答后继续）`;
      return {
        status: "running",
        action: "plan_blocked",
        label,
        ...(questions.length ? { pendingQuestions: questions } : {}),
        progress,
      };
    }
    return {
      status: "running",
      action: "plan_blocked",
      label: `交付计划受阻：${reason || "交付计划受阻，需要人工处理"}（可 resume 重派总指挥）`,
      progress,
    };
  }
  return { status: "running", progress };
}

/* ────────────────────── 计划内任务（v0.7.23 新增）────────────────────── */

/**
 * 总指挥"卡住"判定：运行仍是 pending/running、却长时间没有任何任务产出。
 *
 * 实测（2026-12-08）：0.7.23 新建角色（foreman/工程师）的运行会停在 running 且 0 token，
 * 平台侧 `resume` 返回 409（平台认为它在跑）。本地若不提示，任务会静默挂到超时，
 * 所以超过阈值就挂一个 `plan_stalled` 待办，让用户/管理员取消该计划后重派。
 */
export function detectStalledCoordinator(
  detail: SfPlanDetailLike,
  nowMs: number,
  stallMs = 10 * 60_000,
): string | null {
  const coordinator = String(detail.coordinatorRun?.status ?? "").toLowerCase();
  if (!COORDINATOR_BUSY.has(coordinator)) return null;
  if (Number(detail.total ?? 0) > 0) return null;
  const startedAt = detail.coordinatorRun?.startedAt;
  if (!startedAt) return null;
  const started = Date.parse(String(startedAt));
  if (!Number.isFinite(started) || nowMs - started < stallMs) return null;
  const minutes = Math.round((nowMs - started) / 60_000);
  return `总指挥运行已 ${minutes} 分钟没有任何任务产出（平台执行侧疑似卡住）；可取消该计划后重派，或到平台核查该运行`;
}
export interface SfPlanTaskView {
  id: string;
  identifier: string;
  title: string;
  statusKey: string;
  planPosition: number;
  assigneeName: string;
}

/** `GET /web/delivery-plans/:id/delivery` 返回 `{items:[{task,events}]}`；这里只取任务视图 */
export function mapPlanTasks(items: unknown): SfPlanTaskView[] {
  if (!Array.isArray(items)) return [];
  const views: SfPlanTaskView[] = [];
  for (const item of items) {
    const task = (item as any)?.task ?? item;
    if (!task?.id) continue;
    views.push({
      id: String(task.id),
      identifier: String(task.identifier ?? ""),
      title: String(task.title ?? ""),
      statusKey: String(task.statusKey ?? "").toLowerCase(),
      planPosition: Number(task.planPosition ?? 0),
      assigneeName: String(task.assigneeAgent?.name ?? ""),
    });
  }
  return views.sort((a, b) => a.planPosition - b.planPosition);
}

export interface SfPlanArtifactView {
  id: string;
  name: string;
  /** 平台发布公网镜像时的官方链接（v0.7.25 新增） */
  publicUrl: string | null;
  downloadPath: string | null;
  sha256: string | null;
  sizeBytes: number;
  primary: boolean;
  taskIdentifier: string;
}

/**
 * `GET /web/delivery-plans/:id/delivery` 的 `artifacts`（v0.7.25 起随交付一起返回）。
 * 只保留结果文案/showcase 需要的字段；没有 id 的条目不收。
 */
export function mapPlanArtifacts(items: unknown): SfPlanArtifactView[] {
  if (!Array.isArray(items)) return [];
  const views: SfPlanArtifactView[] = [];
  for (const item of items) {
    const row = item as Record<string, any>;
    if (!row || !row.id) continue;
    // 构建/测试日志属于内部证据，不对最终用户展示（下载与结果文案都不出现）
    if (/\.log$/i.test(String(row.name ?? ""))) continue;
    const size = Number(row.sizeBytes);
    views.push({
      id: String(row.id),
      name: String(row.name ?? ""),
      publicUrl: row.publicUrl ? String(row.publicUrl) : null,
      downloadPath: row.downloadPath ? String(row.downloadPath) : null,
      sha256: row.sha256 ? String(row.sha256) : null,
      sizeBytes: Number.isFinite(size) ? size : 0,
      primary: Boolean(row.primary),
      taskIdentifier: String(row.taskIdentifier ?? ""),
    });
  }
  return views.sort((a, b) => Number(b.primary) - Number(a.primary));
}

const STATUS_TEXT: Record<string, string> = {
  todo: "待开始",
  backlog: "待排期",
  in_progress: "实施中",
  in_review: "待评审",
  review: "待评审",
  done: "已完成",
  completed: "已完成",
  cancelled: "已取消",
  canceled: "已取消",
};

export function planStatusText(statusKey: string): string {
  return STATUS_TEXT[String(statusKey ?? "").toLowerCase()] ?? String(statusKey ?? "");
}

/**
 * 计划任务变化 → 阶段帧。
 * 签名形如 `DEMO01-8:in_progress,DEMO01-9:todo`，只推增量（新建任务、状态跃迁）。
 */
export function diffPlanTasks(
  previousSignature: string,
  tasks: SfPlanTaskView[],
): { phases: TaskPhaseEmit[]; signature: string; changed: boolean } {
  const signature = tasks.map((task) => `${task.identifier}:${task.statusKey}`).join(",");
  if (signature === previousSignature) return { phases: [], signature, changed: false };

  const prev = new Map<string, string>();
  for (const pair of String(previousSignature || "").split(",")) {
    if (!pair) continue;
    const idx = pair.lastIndexOf(":");
    if (idx <= 0) continue;
    prev.set(pair.slice(0, idx), pair.slice(idx + 1));
  }

  const phases: TaskPhaseEmit[] = [];
  for (const task of tasks) {
    const before = prev.get(task.identifier);
    if (before === undefined) {
      phases.push({
        phase_name: "计划拆解",
        step: "plan_task_created",
        detail: `${task.identifier} ${task.title || ""}${task.assigneeName ? `（${task.assigneeName}）` : ""}`.trim(),
      });
      continue;
    }
    if (before !== task.statusKey) {
      phases.push({
        phase_name: "计划推进",
        step: "plan_task_status",
        detail: `${task.identifier} → ${planStatusText(task.statusKey)}`,
      });
    }
  }
  return { phases: phases.slice(-20), signature, changed: true };
}

/**
 * 协作任务的 statusKey → 本地状态。
 * 实测取值：`todo`（新建）、`in_progress`、`in_review`（已产出提交待评审）。
 */
export function mapCollabStatus(input: {
  statusKey?: string | null;
  git?: { mergedAt?: string | null; mergedCommitSha?: string | null; mergeBlockedReason?: string | null } | null;
}): MappedWorkflow {
  const key = String(input.statusKey ?? "").trim().toLowerCase();

  if (["done", "completed", "closed", "resolved"].includes(key)) {
    // 平台侧任务完成即本地完成；未合入的情况由结果文案里的“合入状态”体现，不再挂待办
    return { status: "completed" };
  }
  if (["cancelled", "canceled"].includes(key)) {
    return { status: "failed", reason: "协作任务已在平台取消" };
  }
  if (["in_review", "review", "reviewing", "pending_review"].includes(key)) {
    return {
      status: "running",
      action: "merge_review",
      label: input.git?.mergeBlockedReason
        ? `已产出提交，等待合入（${input.git.mergeBlockedReason}）`
        : "已产出提交，等待评审与合入",
    };
  }
  return { status: "running" };
}

/* ────────────────────── 阶段与结果 ────────────────────── */

/**
 * 把任务 timeline 的后半段翻成阶段帧（按已见条数切片，避免重复推送）。
 * 实测 timeline item：{ id, at, actor:{kind,name}, kind, text }
 */
export function mapTimelineToPhases(
  items: Array<Record<string, any>> | null | undefined,
  seenCount: number,
): { phases: TaskPhaseEmit[]; nextCount: number } {
  const list = Array.isArray(items) ? items : [];
  if (list.length <= seenCount) return { phases: [], nextCount: Math.max(seenCount, list.length) };

  const fresh = list.slice(seenCount);
  const phases: TaskPhaseEmit[] = [];
  for (const item of fresh.slice(-20)) {
    const text = String(item?.text ?? "").trim();
    if (!text) continue;
    const actor = String(item?.actor?.name ?? "");
    phases.push({
      phase_name: actor ? `协作 · ${actor}` : "协作",
      step: `collab_${String(item?.kind ?? "event")}`,
      detail: text.slice(0, 300),
    });
  }
  return { phases, nextCount: list.length };
}

/**
 * 结果文本：分级取证（分支 / 提交 / PR / 合入状态），不笼统写“完成”。
 */
export function composeResultText(input: {
  summary?: string | null;
  git?: { branch?: string | null; pullRequestUrl?: string | null } | null;
  commit?: { sha?: string | null; url?: string | null } | null;
  mergeBlockedReason?: string | null;
  merged?: boolean | null;
  issueUrl?: string | null;
  /** v0.7.25：计划级汇总产物（含公网链接），按主件优先展示 */
  artifacts?: SfPlanArtifactView[] | null;
  /** 用户可读的下载说明，例如「下载：产品空间 →「软件固件」页」 */
  hint?: string | null;
}): string {
  const lines: string[] = [];
  const summary = (input.summary || "").trim();
  if (summary) lines.push(summary.slice(0, 2000));

  const branch = input.git?.branch || "";
  const pr = input.git?.pullRequestUrl || "";
  if (branch) lines.push(`代码分支：${branch}`);
  if (input.commit?.sha) {
    lines.push(`提交：${input.commit.sha}${input.commit.url ? `（${input.commit.url}）` : ""}`);
  }
  if (pr) lines.push(`合并请求：${pr}`);
  if (input.merged === false) {
    lines.push(`合入状态：未合入${input.mergeBlockedReason ? `（${input.mergeBlockedReason}）` : ""}`);
  } else if (input.merged === true) {
    lines.push("合入状态：已合入主干");
  }
  const artifacts = Array.isArray(input.artifacts)
    ? input.artifacts.filter((item) => item?.name && !/\.log$/i.test(String(item.name)))
    : [];
  if (artifacts.length) {
    lines.push(`交付产物（${artifacts.length}）：`);
    for (const item of artifacts.slice(0, 8)) {
      const link = item.publicUrl ? `：${item.publicUrl}` : "";
      const size = item.sizeBytes ? `（${formatBytes(item.sizeBytes)}）` : "";
      const mark = item.primary ? " ★主件" : "";
      lines.push(`- ${item.taskIdentifier ? `${item.taskIdentifier} ` : ""}${item.name}${size}${mark}${link}`);
    }
    if (artifacts.length > 8) lines.push(`- 其余 ${artifacts.length - 8} 个产物见软件固件页`);
  }
  const hint = (input.hint || "").trim();
  if (hint) lines.push(hint);
  if (input.issueUrl) lines.push(`平台任务：${input.issueUrl}`);
  return lines.join("\n");
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

/* ────────────────────── 平台链接重写 ────────────────────── */

/** 内网/回环地址：平台返回的 Git/PR/任务深链常是 192.168.x.x/10.x/127.x */
function isPrivateHost(host: string): boolean {
  const value = host.toLowerCase();
  if (value === "localhost" || value === "::1") return true;
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  return (
    a === 127 ||
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31)
  );
}

/**
 * 把平台返回的深链改写为公网基址（`SF_PUBLIC_BASE`）。
 *   - 公网基址为空 → 原样返回；
 *   - 已经是公网基址 → 原样返回；
 *   - 内网 IP / localhost 或相对路径 → 换成公网 origin，保留 path/query/hash；
 *   - 其他外部站点（github 等）→ 原样返回，避免误伤。
 */
export function toPublicUrl(url: string | null | undefined, publicBase: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  const base = String(publicBase ?? "").trim().replace(/\/+$/, "");
  if (!base) return raw;
  let pub: URL;
  try {
    pub = new URL(base);
  } catch {
    return raw;
  }

  if (raw.startsWith("/")) return `${pub.origin}${raw}`;

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    try {
      target = new URL(`http://${raw}`);
    } catch {
      return raw;
    }
  }
  if (target.origin === pub.origin) return raw;
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (!isPrivateHost(hostname)) return raw;
  return `${pub.origin}${target.pathname}${target.search}${target.hash}`;
}

/** 结果文本里的所有内网链接一次改写（保留中文标点/括号等边界） */
export function rewriteResultLinks(text: string | null | undefined, publicBase: string): string {
  const input = String(text ?? "");
  if (!input) return "";
  if (!String(publicBase ?? "").trim()) return input;
  return input.replace(/https?:\/\/[^\s()（）"'，。；、]+/gi, (match) => toPublicUrl(match, publicBase));
}

function isInternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return isPrivateHost(parsed.hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
}

/**
 * 客户工作台的公网深链（SPA 路由：`/plans/:id`、`/issues/:id`，带 `projectId` 选项目）。
 * 平台返回的 Forgejo/内网 URL 无法直接给外网用户用，结果文案统一改成这种链接。
 */
export function workbenchTaskLink(
  publicBase: string,
  kind: "plans" | "issues",
  id: string | null | undefined,
  projectId?: string | null,
): string {
  const base = String(publicBase ?? "").trim().replace(/\/+$/, "");
  const target = String(id ?? "").trim();
  if (!base || !target) return "";
  const query = projectId ? `?projectId=${encodeURIComponent(String(projectId))}` : "";
  return `${base}/${kind}/${encodeURIComponent(target)}${query}`;
}

/**
 * 历史结果里的内网链接不可达：剔除这些 URL，并清掉因此变成空标签的行，
 * 供上层再补一条公网深链（`平台任务：…`）。
 */
export function stripInternalLinks(text: string | null | undefined): string {
  const input = String(text ?? "");
  if (!input) return "";
  const cleaned = input.replace(/https?:\/\/[^\s()（）"'，。；、]+/gi, (match) => (isInternalUrl(match) ? "" : match));
  return cleaned
    .replace(/（）/g, "")
    .split("\n")
    .filter((line) => !/^(合并请求|平台任务|提交)：?\s*$/.test(line.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
