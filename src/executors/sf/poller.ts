// SF 轮询器（协作交付版）：把远端事实翻译成既有的阶段帧与终态落库。
//
// 只处理两条协作路径：
//   - 任务路径（assign）：GET /web/tasks/:id（statusKey + latestRun + git）+ /timeline
//   - 计划路径（plan）：GET /web/delivery-plans/:planId（status/displayStatus/done/total）
// 原生 analysis/code 已按平台要求移除，不再有 runs/events/workflow 轮询。
//
// 设计要点：单飞 tick；claimSfPoll 乐观锁（多实例互斥）；启动先对账；
// 等待人工（合入评审 / 计划就绪）时暂停本地超时。

import { loadConfig } from "../../config";
import { createChildLogger } from "../../logger";
import { getSfBinding } from "../../db/sfBindings";
import {
  claimSfPoll,
  getSfTaskLink,
  listActiveSfLinks,
  listActiveSfLinksByUser,
  listPollableSfLinks,
  markSfLinkDone,
  releaseSfPoll,
  updateSfTaskLink,
  type SfTaskLinkRow,
} from "../../db/sfTaskLinks";
import {
  completeTaskStream,
  getTaskStreams,
  failTaskStream,
  pauseTaskTimeout,
  persistTaskTerminal,
  pushFrameToStream,
  pushPhaseToStream,
  resumeTaskTimeout,
} from "../../ws";
import type { TaskPendingQuestion, TaskReviewGuide, TaskReviewItem } from "../../ws/types";
import { getTask } from "../../db/tasks";
import { addMessage } from "../../db/conversations";
import { addChatUsage } from "../../db/chatUsage";
import { resolveModelConfigForUser } from "../../db/modelConfigs";
import {
  getRequirementBriefByTaskId,
  setRequirementBriefExecution,
} from "../../db/requirementBriefs";
import { invalidateMessages } from "../../redis";

import { resolveSfBackend } from "./backend";
import { masterKey, sfMcpTool, sfRequest, workspaceAuthFrom } from "./client";
import { handleSfAction } from "./actions";
import { invalidateProductSfArtifacts } from "./artifacts";
import {
  buildFallbackReviewGuide,
  buildReviewDecisionInput,
  decidePlanReview,
  normalizeReviewItemsForAgent,
  type PlanReviewAgentResult,
} from "./reviewAgent";
import {
  composeResultText,
  attachFullQuestionTexts,
  detectStalledCoordinator,
  diffPlanTasks,
  mapCollabStatus,
  mapPlanArtifacts,
  mapPlanStatus,
  mapPlanTasks,
  mapTimelineToPhases,
  type SfActionKind,
  type SfPendingQuestion,
  type SfPlanArtifactView,
} from "./mapping";

const log = createChildLogger("sf-poller");

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let started = false;

const TERMINAL_LOCAL = new Set(["completed", "failed"]);

const ACTION_TEXT: Record<SfActionKind, string> = {
  merge_review: "已产出提交，等待评审与合入（需项目成员在平台处理）",
  plan_ready: "交付计划已合流主干，确认后由我方以项目所有者密钥验收",
  plan_hil: "真机验证待授权：确认后授权烧录与硬件验证，计划会继续",
  plan_review: "计划内审查需要取舍裁决，请给出决定",
  plan_blocked: "交付计划受阻，可重派项目总指挥继续",
  plan_stalled: "总指挥运行长时间没有产出，疑似平台执行侧卡住；建议取消该计划后重派",
  forwarded_lead: "已转交项目 lead agent 处理",
};

/** 裁决项签名：只取稳定字段，避免 JSON 列重排键/字段顺序导致误判为“内容变了” */
function reviewSignature(review: unknown): string {
  if (!Array.isArray(review)) return "";
  return review
    .map((item: any) =>
      [item?.category, item?.summary, item?.path, item?.line, item?.impact, item?.suggestion]
        .map((value) => String(value ?? ""))
        .join("|"),
    )
    .join("~~~");
}

type ReviewAgentStatus = "deciding" | "asking_user" | "submitted";

/** 持久化在 sf_task_links.pending_payload 里的裁决助手轨迹 */
interface ReviewAgentTrace {
  signature: string;
  status: ReviewAgentStatus;
  guide?: TaskReviewGuide;
  summary?: string;
  model?: string | null;
  error?: string;
  at: string;
}

/** 稳定比较 reviewGuide，避免 MySQL JSON 重排键导致每条轮询都误判为“内容变了” */
function reviewGuideSignature(guide: unknown): string {
  if (!guide || typeof guide !== "object") return "";
  const row = guide as Partial<TaskReviewGuide>;
  return JSON.stringify([
    row.source ?? "",
    row.title ?? "",
    row.summary ?? "",
    row.reason ?? "",
    (Array.isArray(row.options) ? row.options : []).map((option) => [
      option.id,
      option.label,
      option.description ?? "",
      option.recommended === true,
      option.decision,
    ]),
  ]);
}

function pendingQuestionsSignature(questions: unknown): string {
  if (!Array.isArray(questions)) return "";
  return questions
    .map((question: any) =>
      [
        String(question?.excerpt ?? ""),
        String(question?.fullText ?? ""),
        String(question?.agentName ?? ""),
        String(question?.questionMessageId ?? ""),
      ].join("|"),
    )
    .join("~~~");
}

const questionBodyMissAt = new Map<string, number>();
const QUESTION_BODY_LOOKUP_INTERVAL_MS = 60_000;

/**
 * 平台 pendingQuestions.excerpt 会截断长问题；用 list_room_messages 读取
 * 对应 questionMessageId 的完整正文，供任务卡展示（失败时自动回退 excerpt）。
 */
async function hydratePendingQuestions(
  base: { baseUrl: string; auth: any; projectId: string; trace: any },
  questions: SfPendingQuestion[] | undefined,
  previous: unknown,
): Promise<SfPendingQuestion[]> {
  if (!questions?.length) return [];
  const previousById = new Map<string, string>();
  if (Array.isArray(previous)) {
    for (const item of previous) {
      const row = item as { questionMessageId?: unknown; fullText?: unknown };
      if (typeof row.questionMessageId === "string" && typeof row.fullText === "string") {
        previousById.set(row.questionMessageId, row.fullText);
      }
    }
  }
  const withPrevious = questions.map((question) => {
    if (question.fullText || !question.questionMessageId) return question;
    const fullText = previousById.get(question.questionMessageId);
    return fullText ? { ...question, fullText } : question;
  });
  const missing = withPrevious.filter((question) => question.questionMessageId && !question.fullText);
  if (!missing.length) return withPrevious;
  const now = Date.now();
  if (missing.every((question) => now - (questionBodyMissAt.get(question.questionMessageId!) ?? 0) < QUESTION_BODY_LOOKUP_INTERVAL_MS)) {
    return withPrevious;
  }
  try {
    const since = withPrevious
      .map((question) => question.createdAt)
      .filter((value): value is string => Boolean(value))
      .sort()[0];
    const room = await sfMcpTool<{ items?: unknown[] }>({
      ...base,
      name: "list_room_messages",
      args: { limit: 100, ...(since ? { since } : {}) },
      timeoutMs: 8_000,
    });
    const merged = attachFullQuestionTexts(withPrevious, room);
    for (const question of merged) {
      if (question.questionMessageId && !question.fullText) {
        questionBodyMissAt.set(question.questionMessageId, now);
      }
    }
    if (questionBodyMissAt.size > 500) {
      const oldest = questionBodyMissAt.keys().next().value;
      if (oldest) questionBodyMissAt.delete(oldest);
    }
    return merged;
  } catch (err) {
    for (const question of missing) {
      if (question.questionMessageId) questionBodyMissAt.set(question.questionMessageId, now);
    }
    log.debug({ taskId: base.trace?.taskId, err: msg(err) }, "读取讨论区完整问题失败，回退 excerpt");
    return withPrevious;
  }
}

/**
 * 一次审查事件的签名：同一份审查内容在平台推进前的多次轮询必须保持稳定；
 * 新的审查轮次（reviewRunId / commit 变化）即使措辞相同也要重新判断。
 */
function reviewAgentSignature(review: unknown, pendingReview: Record<string, unknown>): string {
  return JSON.stringify([
    reviewSignature(review),
    typeof pendingReview.findings === "string" ? pendingReview.findings.slice(0, 1200) : "",
    String(pendingReview.reviewedCommitSha ?? ""),
    String(pendingReview.reviewRunId ?? ""),
    String(pendingReview.reviewTaskId ?? ""),
  ]);
}

/**
 * 计划内审查需要拍板时：先让智能体判断能否依据已确认需求直接决定；
 * 能决定就自动调用 `/review-decision`，不能决定才下发简化选项给用户。
 */
async function handlePlanReviewWithAgent(
  link: SfTaskLinkRow,
  payload: Record<string, unknown>,
  mapped: ReturnType<typeof mapPlanStatus>,
  pendingReview: Record<string, unknown>,
): Promise<void> {
  const reviewItems = mapped.review ?? [];
  const agentItems = normalizeReviewItemsForAgent(pendingReview.items, reviewItems);
  const signature = reviewAgentSignature(pendingReview.items ?? reviewItems, pendingReview);
  const previous = payload.reviewAgent as ReviewAgentTrace | undefined;

  // 同一审查事件已处理过：不重复调用模型 / 不重复推送“等待人工”。
  if (previous?.signature === signature) {
    if (previous.status === "submitted") return;
    if (previous.status === "deciding") {
      // 另一实例正在判断时不要重复调用模型；崩溃留下的 deciding 过一段时间会自动重试。
      const age = Date.now() - Date.parse(previous.at);
      if (Number.isFinite(age) && age >= 0 && age < 90_000) return;
    }
    if (previous.status === "asking_user" && previous.guide) {
      await onAction(link, "plan_review", previous.guide.title, {
        ...payload,
        review: reviewItems,
        reviewGuide: previous.guide,
        reviewAgent: previous,
      });
      return;
    }
  }

  const cfg = loadConfig();
  const working: Record<string, unknown> = {
    ...payload,
    reviewAgent: { signature, status: "deciding", at: new Date().toISOString() } satisfies ReviewAgentTrace,
  };
  delete working.review;
  delete working.reviewGuide;
  await updateSfTaskLink(link.task_id, { pending_payload: working }).catch((err) =>
    log.warn({ taskId: link.task_id, err: msg(err) }, "审查裁决助手状态保存失败"),
  );
  pushPhaseToStream(link.task_id, {
    phase_name: "智能助手",
    step: "ai_review_deciding",
    detail: "助手正在先帮你判断这件事，尽量不让你操心…",
  });

  const startedAt = Date.now();
  let modelConfig: Awaited<ReturnType<typeof resolveModelConfigForUser>> = null;
  let outcome: PlanReviewAgentResult | null = null;
  let failure = "";
  const task = await getTask(link.task_id).catch(() => null);

  if (cfg.sf.reviewAgentEnabled) {
    try {
      modelConfig = await resolveModelConfigForUser(link.user_id, "chat");
      if (!modelConfig?.apiKey) throw new Error("没有可用的对话模型，请在后台配置对话模型 API Key");
      outcome = await decidePlanReview(
        buildReviewDecisionInput(task, agentItems, pendingReview),
        modelConfig,
        { timeoutMs: cfg.sf.reviewAgentTimeoutMs },
      );
      if (outcome.usage) {
        await addChatUsage({
          userId: link.user_id,
          conversationId: task?.conversation_id ?? null,
          model: outcome.model,
          kind: "sf_review",
          inputTokens: outcome.usage.inputTokens,
          outputTokens: outcome.usage.outputTokens,
          totalTokens: outcome.usage.totalTokens,
          durationMs: Date.now() - startedAt,
        });
      }
    } catch (err) {
      failure = msg(err).slice(0, 300);
      log.warn({ taskId: link.task_id, err: failure }, "审查裁决助手调用失败，降级为简化人工选项");
    }
  } else {
    failure = "审查裁决智能体已关闭";
  }

  // 模型有高置信决定：自动回写 SF；成功即恢复轮询并告知用户“已替你决定”。
  if (outcome?.mode === "auto") {
    let submitted: Awaited<ReturnType<typeof handleSfAction>> | null = null;
    try {
      submitted = await handleSfAction(link.task_id, "plan_review", { decision: outcome.decision });
      if (!submitted.ok) throw new Error(submitted.detail || "平台未受理审查裁决");
    } catch (err) {
      failure = `自动提交审查裁决失败：${msg(err)}`.slice(0, 300);
      log.warn({ taskId: link.task_id, err: failure }, "审查裁决自动提交失败，转为人工确认");
    }
    if (submitted?.ok) {
      const submittedPayload: Record<string, unknown> = {
        ...payload,
        reviewAgent: {
          signature,
          status: "submitted",
          summary: outcome.summary,
          model: outcome.model,
          at: new Date().toISOString(),
        } satisfies ReviewAgentTrace,
      };
      delete submittedPayload.review;
      delete submittedPayload.reviewGuide;
      await updateSfTaskLink(link.task_id, {
        pending_action: null,
        poll_state: "polling",
        pending_payload: submittedPayload,
      }).catch((err) => log.warn({ taskId: link.task_id, err: msg(err) }, "审查自动裁决状态保存失败"));
      if (link.pending_action || link.poll_state === "paused") {
        resumeTaskTimeout(link.task_id, cfg.taskTimeoutMs);
      }
      if (link.pending_action && link.pending_action !== "forwarded_lead") {
        pushPhaseToStream(link.task_id, {
          phase_name: "继续执行",
          step: "manual_action_cleared",
          detail: "人工事项已处理，计划继续自动推进。",
        });
      }
      pushPhaseToStream(link.task_id, {
        phase_name: "智能助手",
        step: "ai_review_decided",
        detail: `助手已代你决定：${outcome.summary}。已提交给项目团队，计划继续推进。`,
      });
      log.info(
        { taskId: link.task_id, model: outcome.model, signature: signature.slice(0, 120) },
        "审查裁决已由智能体自动决定并回写 SF",
      );
      return;
    }
  }

  // 模型明确需要用户决定，或模型/提交失败：给普通用户一份简单、可直接点的选择卡。
  const guide: TaskReviewGuide = outcome?.mode === "ask_user"
    ? outcome.guide
    : buildFallbackReviewGuide(agentItems, {
        findings: typeof pendingReview.findings === "string" ? pendingReview.findings : "",
        reason: failure || undefined,
        suggestedDecision: outcome?.mode === "auto" ? outcome.decision : undefined,
        suggestedSummary: outcome?.mode === "auto" ? outcome.summary : undefined,
      });
  const trace: ReviewAgentTrace = {
    signature,
    status: "asking_user",
    guide,
    model: outcome?.model ?? modelConfig?.modelName ?? null,
    error: failure || undefined,
    at: new Date().toISOString(),
  };
  pushPhaseToStream(link.task_id, {
    phase_name: "智能助手",
    step: "ai_review_to_user",
    detail: outcome?.mode === "ask_user"
      ? "助手判断这件事需要你来选，已整理成简单选项。"
      : outcome?.mode === "auto"
        ? "助手已给出建议但自动提交未成功，已整理成简单选项，请你确认。"
        : "助手暂时无法直接判断，已整理成简单选项，请你选择。",
  });
  await onAction(link, "plan_review", guide.title, {
    ...payload,
    review: reviewItems,
    reviewGuide: guide,
    reviewAgent: trace,
  });
}

export function startSfPoller(): void {
  const cfg = loadConfig().sf;
  if (!cfg.enabled) {
    log.info("SF 执行后端未启用，跳过轮询器");
    return;
  }
  if (started) return;
  started = true;

  const interval = cfg.pollIntervalMs + Math.floor(Math.random() * cfg.pollJitterMs);
  timer = setInterval(() => {
    void tick();
  }, interval);
  timer.unref?.();

  void reconcileOnBoot();
  log.info({ interval }, "SF 轮询器已启动");
}

export function stopSfPoller(): void {
  if (timer) clearInterval(timer);
  timer = null;
  started = false;
  log.info("SF 轮询器已停止");
}

async function reconcileOnBoot(): Promise<void> {
  try {
    const links = await listActiveSfLinks(200);
    if (!links.length) return;
    log.info({ count: links.length }, "SF 启动对账：发现未完成任务");
    for (const link of links) {
      try {
        await tickOne(link);
      } catch (err) {
        log.warn({ taskId: link.task_id, err: msg(err) }, "启动对账单条失败");
      }
    }
  } catch (err) {
    log.warn({ err: msg(err) }, "SF 启动对账失败（不影响后续轮询）");
  }
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const cfg = loadConfig().sf;
    const links = await listPollableSfLinks(cfg.maxPollPerTick);
    if (!links.length) return;
    for (let i = 0; i < links.length; i += 4) {
      const batch = links.slice(i, i + 4);
      await Promise.all(batch.map((link) => tickOne(link)));
    }
  } catch (err) {
    log.warn({ err: msg(err) }, "SF 轮询轮次失败");
  } finally {
    ticking = false;
  }
}

async function tickOne(link: SfTaskLinkRow): Promise<void> {
  if (!(await claimSfPoll(link.task_id, 60))) return;
  try {
    await pollOne(link);
  } catch (err) {
    log.warn({ taskId: link.task_id, err: msg(err) }, "SF 单条轮询失败");
  } finally {
    await releaseSfPoll(link.task_id).catch(() => {});
  }
}

async function pollOne(link: SfTaskLinkRow): Promise<void> {
  const binding = await getSfBinding(link.user_id);
  if (!binding) {
    await finalize(link, "failed", "无法找到任务对应的 SF 工作区绑定");
    return;
  }
  const backend = await resolveSfBackend();
  const base = {
    baseUrl: backend.base_url,
    auth: workspaceAuthFrom(binding, masterKey()),
    projectId: link.project_id,
    trace: { userId: link.user_id, taskId: link.task_id },
  };

  // 计划模式：以交付计划状态为准
  if (link.plan_id) {
    await pollPlan(link, base);
    return;
  }
  await pollCollab(link, base);
}

/**
 * 任务路径（assign）：任务状态（statusKey）+ timeline 翻阶段 + 结果 / Git 取证。
 */
async function pollCollab(
  link: SfTaskLinkRow,
  base: { baseUrl: string; auth: any; projectId: string; trace: any },
): Promise<void> {
  let detail: any = null;
  try {
    detail = await sfRequest<any>({ ...base, path: `/web/tasks/${link.issue_id}` });
  } catch (err) {
    log.warn({ taskId: link.task_id, issueId: link.issue_id, err: msg(err) }, "读取协作任务详情失败");
    return;
  }

  // timeline → 阶段（按已见条数切片，避免重复）
  try {
    const timeline = await sfRequest<{ items?: Array<Record<string, any>> }>({
      ...base,
      path: `/web/tasks/${link.issue_id}/timeline`,
    });
    const { phases, nextCount } = mapTimelineToPhases(timeline?.items, Number(link.event_seq || 0));
    for (const phase of phases) pushPhaseToStream(link.task_id, phase);
    if (phases.length) await updateSfTaskLink(link.task_id, { event_seq: nextCount }).catch(() => {});
  } catch (err) {
    log.debug({ taskId: link.task_id, err: msg(err) }, "读取 timeline 失败");
  }

  const git = detail?.git ?? null;
  const latestRun = detail?.latestRun ?? null;
  if (latestRun?.id && latestRun.id !== link.external_run_id) {
    // 记录本轮外部运行 ID：管理后台“强制终止单次运行”需要它
    await updateSfTaskLink(link.task_id, { external_run_id: String(latestRun.id) }).catch(() => {});
  }

  const mapped = mapCollabStatus({ statusKey: detail?.statusKey, git });
  if (mapped.action) {
    await onAction(link, mapped.action, mapped.label);
    return;
  }
  await clearAction(link);

  if (mapped.status === "running") return;

  if (mapped.status === "failed") {
    await finalize(link, "failed", mapped.reason || "协作任务已取消");
    return;
  }

  // completed：结果摘要优先取 results.current，其次 latestRun.outputSummary
  let summary = "";
  try {
    const results = await sfRequest<any>({ ...base, path: `/web/tasks/${link.issue_id}/results` });
    const current = results?.current ?? results?.items?.[0] ?? null;
    summary = String(current?.summary ?? current?.text ?? current?.body ?? "").slice(0, 2000);
  } catch (err) {
    log.debug({ taskId: link.task_id, err: msg(err) }, "读取协作任务结果失败");
  }
  if (!summary && typeof latestRun?.outputSummary === "string") {
    summary = latestRun.outputSummary.slice(0, 2000);
  }

  const merged = Boolean(git?.mergedAt || git?.mergedCommitSha);
  const text = composeResultText({
    summary,
    commit: { sha: git?.outputCommitSha },
    merged,
    mergeBlockedReason: git?.mergeBlockedReason,
  });
  await finalize(link, "completed", text || "协作交付完成");
}

/**
 * 计划路径（plan）：交付计划是唯一事实源。
 *
 * v0.7.23 起可读三样东西：
 *   - `GET /web/delivery-plans/:id`：状态机 + `coordinatorRun`（项目总指挥拆解运行）+ `git`
 *   - `GET /web/delivery-plans/:id/delivery`：`{items:[{task,events}]}`，计划内任务与指派/运行摘要
 *   - `GET /web/tasks?plan=<id>`：任务分页枚举（REST 参数名是 plan，MCP 是 planId）
 *
 * 就绪（displayStatus=ready）时平台**已自动合流主干**，`git.mergedCommitSha` 非空；
 * accept 只是客户验收，`status=completed` + `acceptedAt` 才是终态。
 */
async function pollPlan(
  link: SfTaskLinkRow,
  base: { baseUrl: string; auth: any; projectId: string; trace: any },
): Promise<void> {
  let detail: any = null;
  try {
    detail = await sfRequest<any>({ ...base, path: `/web/delivery-plans/${link.plan_id}` });
  } catch (err) {
    log.warn({ taskId: link.task_id, planId: link.plan_id, err: msg(err) }, "读取交付计划失败");
    return;
  }

  const payload: Record<string, unknown> = { ...(link.pending_payload ?? {}) };
  // 验收（SF 0.7.31+）必须回传客户实际看到的 deliveryVersion，不能只靠
  // 点击时再取一次最新值，否则计划在点击前变更会被静默验收成新版本。
  // 在这里随轮询一起落库，plan_accept 直接取用。
  const deliveryVersion = String(detail?.deliveryVersion ?? "").trim();
  if (deliveryVersion) payload.deliveryVersion = deliveryVersion;
  else delete payload.deliveryVersion;

  // 计划内任务：新建/状态跃迁各推一帧（delivery 失败不影响状态机推进）
  try {
    const delivery = await sfRequest<{ items?: unknown[]; artifacts?: unknown[] }>({
      ...base,
      path: `/web/delivery-plans/${link.plan_id}/delivery`,
    });
    const tasks = mapPlanTasks(delivery?.items);
    const diff = diffPlanTasks(String(payload.planTasks ?? ""), tasks);
    for (const phase of diff.phases) pushPhaseToStream(link.task_id, phase);
    if (diff.changed) payload.planTasks = diff.signature;

    // v0.7.25：delivery 同时返回计划级汇总产物（含 publicUrl），新产物推一帧并留档给结果文案
    const artifacts = mapPlanArtifacts(delivery?.artifacts);
    if (artifacts.length) {
      payload.artifacts = artifacts;
      const signature = artifacts.map((item) => item.id).join(",");
      if (signature !== String(payload.artifactSig ?? "")) {
        const primary = artifacts.find((item) => item.primary);
        pushPhaseToStream(link.task_id, {
          phase_name: "交付产物",
          step: "plan_artifact",
          detail: `计划已有 ${artifacts.length} 个产物${primary ? `，主件：${primary.name}` : ""}${
            primary?.publicUrl ? "（已发布公网链接）" : ""
          }`,
        });
        payload.artifactSig = signature;
      }
    }
  } catch (err) {
    log.debug({ taskId: link.task_id, err: msg(err) }, "读取计划任务失败");
  }

  // 总指挥拆解运行：记录 id/状态跃迁（管理台“查拆解详情”与排障都要它）
  const coordinatorRun = detail?.coordinatorRun ?? null;
  const coordinatorId = String(detail?.coordinatorRunId ?? coordinatorRun?.id ?? "");
  if (coordinatorId) {
    const status = String(coordinatorRun?.status ?? "");
    const previous = String(payload.coordinatorStatus ?? "");
    if (status && status !== previous) {
      payload.coordinatorRunId = coordinatorId;
      payload.coordinatorStatus = status;
      if (previous) {
        pushPhaseToStream(link.task_id, {
          phase_name: "项目总指挥",
          step: `coordinator_${status}`,
          detail: `${coordinatorRun?.agentName ?? "项目总指挥"} 拆解${status === "success" ? "完成" : status === "failed" ? "失败" : `（${status}）`}`,
        });
      }
    }
  }

  const mapped = mapPlanStatus(detail);
  // 平台执行侧卡住（0.7.23 新角色实测会停在 running + 0 token）：挂待办，别让任务静默挂到超时
  const stalled = detectStalledCoordinator(detail, Date.now());
  if (stalled && !mapped.action && mapped.status === "running") {
    await onAction(link, "plan_stalled", stalled, payload);
    return;
  }
  if (mapped.progress) {
    const marker = `${mapped.progress.done}/${mapped.progress.total}`;
    if (marker !== String(payload.progress ?? "")) {
      pushPhaseToStream(link.task_id, {
        phase_name: "交付计划",
        step: "plan_progress",
        detail: `计划进度 ${marker}（${String(detail?.displayStatus ?? detail?.status ?? "")}）`,
      });
      payload.progress = marker;
    }
  }
  if (JSON.stringify(payload) !== JSON.stringify(link.pending_payload ?? {})) {
    await updateSfTaskLink(link.task_id, { pending_payload: payload }).catch(() => {});
  }

  if (mapped.action) {
    // 计划内审查先交给裁决助手：能依据已确认需求决定就自动回写 SF；
    // 只有真正需要用户取舍时才挂 plan_review 等待人工。
    if (mapped.action === "plan_review") {
      const pendingReview = (detail?.pendingReviewDecision ?? {}) as Record<string, unknown>;
      await handlePlanReviewWithAgent(link, payload, mapped, pendingReview);
      return;
    }
    const blockQuestions = mapped.action === "plan_blocked" && mapped.pendingQuestions?.length
      ? await hydratePendingQuestions(base, mapped.pendingQuestions, payload.questions)
      : undefined;
    // 把本轮算出的 payload 一起落库，避免 onAction 用旧行覆盖掉刚刚记录的任务签名/总指挥运行。
    await onAction(link, mapped.action, mapped.label, {
      ...payload,
      review: mapped.review?.length ? mapped.review : undefined,
      ...(blockQuestions?.length
        ? { questions: blockQuestions }
        : {}),
    });
    return;
  }
  await clearAction(link, payload);

  if (mapped.status === "failed") {
    await finalize(link, "failed", mapped.reason || "交付计划已取消");
    return;
  }
  if (mapped.status === "completed") {
    const artifacts = Array.isArray(payload.artifacts) ? (payload.artifacts as SfPlanArtifactView[]) : [];
    const visibleArtifacts = artifacts.filter((item) => !/\.log$/i.test(String(item.name || "")));
    const text = composeResultText({
      summary: "全部任务已完成并通过独立审查，代码已合入主干。",
      commit: detail?.git?.mergedCommitSha ? { sha: String(detail.git.mergedCommitSha) } : null,
      merged: Boolean(detail?.git?.mergedAt || detail?.git?.mergedCommitSha),
      artifacts: visibleArtifacts,
      hint: visibleArtifacts.length ? "下载：产品空间 →「软件固件」页（主件可直接烧录）" : "",
    });
    await finalize(link, "completed", text || "交付计划已完成");
  }
}

async function onAction(
  link: SfTaskLinkRow,
  action: SfActionKind,
  label?: string,
  extraPayload: Record<string, unknown> = {},
): Promise<void> {
  const nextLabel = label || ACTION_TEXT[action];
  const review = Array.isArray(extraPayload.review)
    ? (extraPayload.review as TaskReviewItem[])
    : undefined;
  const reviewGuide =
    action === "plan_review" && extraPayload.reviewGuide && typeof extraPayload.reviewGuide === "object"
      ? (extraPayload.reviewGuide as TaskReviewGuide)
      : undefined;
  const questions =
    action === "plan_blocked" && Array.isArray(extraPayload.questions)
      ? (extraPayload.questions as TaskPendingQuestion[])
      : undefined;
  // 动作/文案/裁决项/简化选项卡都没变就不重复推送；任一项变了要更新卡片。
  // 注意：pending_payload 是 JSON 列，MySQL 会重排对象键，不能用 JSON.stringify 逐字比较。
  const sameAction = link.pending_action === action;
  const sameLabel = String(link.pending_payload?.label ?? "") === nextLabel;
  const sameReview = reviewSignature(link.pending_payload?.review) === reviewSignature(review);
  const sameGuide = reviewGuideSignature(link.pending_payload?.reviewGuide) === reviewGuideSignature(reviewGuide);
  const sameQuestions = pendingQuestionsSignature(link.pending_payload?.questions) === pendingQuestionsSignature(questions);
  const sameDeliveryVersion =
    action !== "plan_ready" ||
    String(link.pending_payload?.deliveryVersion ?? "") === String(extraPayload.deliveryVersion ?? "");
  if (sameAction && sameLabel && sameReview && sameGuide && sameQuestions && sameDeliveryVersion) return;
  const nextPayload: Record<string, unknown> = {
    ...(link.pending_payload ?? {}),
    ...extraPayload,
    label: nextLabel,
    at: new Date().toISOString(),
  };
  if (action !== "plan_review") {
    delete nextPayload.review;
    delete nextPayload.reviewGuide;
    delete nextPayload.reviewAgent;
  }
  if (action !== "plan_blocked" || !questions?.length) delete nextPayload.questions;
  await updateSfTaskLink(link.task_id, {
    pending_action: action,
    poll_state: "paused",
    pending_payload: nextPayload,
  }).catch(() => {});
  pauseTaskTimeout(link.task_id);
  pushPhaseToStream(link.task_id, {
    phase_name: "等待人工",
    step: `action_${action}`,
    detail: nextLabel,
    ...(review?.length ? { review } : {}),
    ...(reviewGuide ? { reviewGuide } : {}),
    ...(questions?.length ? { questions } : {}),
  });
  // 可选帧：前端据此展示待办入口；老前端忽略
  pushFrameToStream(link.task_id, {
    action_required: {
      taskId: link.task_id,
      kind: action,
      label: nextLabel,
      ...(review?.length ? { review } : {}),
      ...(reviewGuide ? { reviewGuide } : {}),
      ...(questions?.length ? { questions } : {}),
    },
  });
  log.info({ taskId: link.task_id, action }, "SF 任务进入等待人工");
}

async function clearAction(
  link: SfTaskLinkRow,
  payload: Record<string, unknown> = link.pending_payload ?? {},
): Promise<void> {
  if (link.pending_action === "forwarded_lead") return;
  const nextPayload: Record<string, unknown> = { ...payload };
  let cleanedReview = false;
  for (const key of ["review", "reviewGuide", "reviewAgent", "questions"]) {
    if (key in nextPayload) {
      delete nextPayload[key];
      cleanedReview = true;
    }
  }
  if (!link.pending_action) {
    // 自动裁决已回写、平台仍在推进时 pending_action 为 null；等审查真正消失后再清掉助手轨迹，
    // 否则同一审查签名会被误当作“已提交”而不再重新判断。
    if (cleanedReview) {
      await updateSfTaskLink(link.task_id, { pending_payload: nextPayload }).catch(() => {});
    }
    return;
  }
  await updateSfTaskLink(link.task_id, {
    pending_action: null,
    poll_state: "polling",
    ...(cleanedReview ? { pending_payload: nextPayload } : {}),
  }).catch(() => {});
  // 显式发一条“待办已清除”阶段：前端按最后一个 action_* 阶段渲染待办，
  // 否则计划恢复运行后旧的审查/验收面板仍会残留。
  pushPhaseToStream(link.task_id, {
    phase_name: "继续执行",
    step: "manual_action_cleared",
    detail: "人工事项已处理，计划继续自动推进。",
  });
  const cfg = loadConfig().sf;
  if (cfg.pauseTimeoutOnAction) {
    resumeTaskTimeout(link.task_id, loadConfig().taskTimeoutMs);
    log.info({ taskId: link.task_id }, "人工处理完成，恢复超时计时");
  }
}

async function finalize(
  link: SfTaskLinkRow,
  status: "completed" | "failed",
  result?: string,
  firmwareLink?: string,
): Promise<void> {
  const task = await getTask(link.task_id);
  if (task && TERMINAL_LOCAL.has(task.status)) {
    await markSfLinkDone(link.task_id);
    return;
  }
  // 先取得等待句柄，complete/fail 会同步从内存中移除流。
  const done = getTaskStreams().get(link.task_id)?.donePromise;

  const streamed =
    status === "completed"
      ? completeTaskStream(link.task_id, result, firmwareLink)
      : failTaskStream(link.task_id, result || "远端执行失败");
  if (!streamed) {
    await persistTaskTerminal(link.task_id, status, result, firmwareLink);
  } else {
    await done;
  }
  // 终态未写入时保留轮询资格，下一轮重新同步，避免任务卡死。
  const saved = await getTask(link.task_id);
  if (saved?.status !== status) throw new Error("SF 任务终态尚未落库");
  await updateSfTaskLink(link.task_id, { poll_state: "done", pending_action: null });
  // 有新的终态产物时清掉进程内的产物列表缓存，避免刚完成却读到之前的空结果。
  invalidateProductSfArtifacts();
  if (!streamed) await appendCompletionMessage(link.task_id, status, result);
  await syncBriefExecution(link.task_id, status);
  log.info({ taskId: link.task_id, status, firmwareLink }, "SF 任务已终态");
}

/** 异步终态也要回写需求简报，否则产品页会一直显示“软件任务执行中” */
async function syncBriefExecution(
  taskId: string,
  status: "completed" | "failed",
): Promise<void> {
  try {
    const brief = await getRequirementBriefByTaskId(taskId);
    if (!brief || brief.executionStatus === status) return;
    await setRequirementBriefExecution(brief.id, taskId, status);
  } catch (err) {
    log.warn({ taskId, err: msg(err) }, "回写需求简报执行状态失败");
  }
}

/**
 * 异步终态（没有打开的 SSE）时，往对话里补一条助手消息。
 * 否则用户点完验收只看到任务卡刷新，对话里没有任何“已完成”的总结。
 */
async function appendCompletionMessage(
  taskId: string,
  status: "completed" | "failed",
  result?: string,
): Promise<void> {
  try {
    const task = await getTask(taskId);
    if (!task?.conversation_id) return;
    const label = status === "completed" ? "已完成" : "执行失败";
    let text = `任务${label}：${task.task_name || ""}`.trim();
    if (result) text += `\n\n${result.slice(0, 1500)}`;
    await addMessage(task.conversation_id, "ai", text);
    invalidateMessages(task.user_id, task.conversation_id);
  } catch (err) {
    log.warn({ taskId, err: msg(err) }, "终态总结消息写入失败");
  }
}

/**
 * 立即轮询一条任务（管理台“立即同步”与单测复用）：
 * 走与常规轮次完全相同的认领/释放与终态逻辑。
 */
export async function pollSfLinkOnce(taskId: string): Promise<{ ok: boolean; detail?: string }> {
  const link = await getSfTaskLink(taskId);
  if (!link) return { ok: false, detail: "无 SF 任务映射" };
  if (link.poll_state === "done") return { ok: false, detail: "任务已终态" };
  if (!(await claimSfPoll(taskId, 0))) return { ok: false, detail: "该任务正被其他进程轮询" };
  try {
    await pollOne(link);
    return { ok: true };
  } catch (err) {
    return { ok: false, detail: msg(err) };
  } finally {
    await releaseSfPoll(taskId).catch(() => {});
  }
}

/**
 * 定向唤醒：收件箱通知到达时，只轮询该用户的未完成任务（而不是整表）。
 */
export async function pollUserOnce(userId: number): Promise<number> {
  const links = await listActiveSfLinksByUser(userId, 10);
  let count = 0;
  for (const link of links) {
    try {
      await tickOne(link);
      count += 1;
    } catch (err) {
      log.warn({ taskId: link.task_id, err: msg(err) }, "收件箱唤醒轮询失败");
    }
  }
  return count;
}

/**
 * 收件箱通知的兜底唤醒：通知里既没有可用客户映射、`issueId` 又对不上本地任务时，
 * 立刻跑一轮与定时器完全相同的 `tick`（单飞 + 每条认领，不会并发重复拉）。调用方负责限频。
 */
export async function wakeSfPollNow(): Promise<void> {
  await tick();
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
