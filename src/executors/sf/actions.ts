// SF 任务的“人工待办”动作处理（协作交付版）。
//
// 权限现实（2026-12-08 平台答复）：
//   - 交付计划 `/accept`、`/feedback`、`/review-decision`、`/resume`：项目所有者 `sfu_ + issues:write` 可调；
//   - 独立工作项 `git-delivery/accept`：项目所有者 API key 可调，但本模板会 409（要求走计划内独立审查）；
//   - 用户侧“停止/改需求”：不取消，只转发 lead agent。
//
// 原生 analysis/code 已移除，因此不再有 HIL 启动、Spec 裁决、结果验收这些动作。

import { createHash } from "node:crypto";
import { createChildLogger } from "../../logger";
import { getSfBinding } from "../../db/sfBindings";
import { getSfTaskLink } from "../../db/sfTaskLinks";
import { loadConfig } from "../../config";

import { resolveSfBackend } from "./backend";
import { masterKey, sfMcpTool, sfRequest, workspaceAuthFrom } from "./client";
import { readableSfError } from "./errors";
import { getProvider } from "../registry";
import { resolveReviewDecisionChoice } from "./reviewAgent";
import { normalizePendingQuestions } from "./mapping";
import type { TaskReviewGuide } from "../../ws/types";

const log = createChildLogger("sf-actions");

export type SfActionKindInput =
  | "plan_accept"
  | "plan_feedback"
  | "plan_resume"
  | "plan_review"
  | "plan_hil_authorize"
  | "git_accept"
  | "forward_lead"
  | "sync_now";

export interface ActionResult {
  ok: boolean;
  detail?: string;
  /** 需要客户成员会话才能完成：前端据此展示“去平台确认” */
  needMemberSession?: boolean;
  url?: string;
  runId?: string;
  message?: string;
}

function platformUrl(): string {
  const cfg = loadConfig().sf;
  const base = (cfg.publicBase || cfg.base || "").replace(/\/+$/, "");
  return base ? `${base}/platform` : "";
}

/** 同一问题、同一回答的重试使用同一幂等键，避免重复在讨论区发消息。 */
function questionAnswerRequestId(taskId: string, questionMessageId: string, text: string): string {
  const digest = createHash("sha256")
    .update(`${questionMessageId}\n${text}`)
    .digest("hex")
    .slice(0, 16);
  return `ca-${taskId}-answer-${digest}`;
}

export interface PlanFeedbackDeps {
  getDetail(): Promise<Record<string, any>>;
  postRoomMessage(input: { content: string; replyToMessageId: string; requestId: string }): Promise<unknown>;
  resume(input: { body?: Record<string, unknown>; requestId: string }): Promise<unknown>;
  submitFeedback(input: { text: string; requestId: string }): Promise<{ status?: string }>;
  answerRequestId?(questionMessageId: string, text: string): string;
  now?(): number;
}

/**
 * 交付计划“提交计划反馈”按钮的服务端流程：
 *   - 有 pendingQuestions：讨论区回复每个 questionMessageId → resume(confirmHardware:false)
 *   - 无 pendingQuestions：普通返工/修订意见 → /feedback
 * 抽成依赖注入函数便于用单测锁定平台 0.7.29 的正确调用顺序。
 */
export async function submitPlanFeedback(
  taskId: string,
  planId: string,
  text: string,
  deps: PlanFeedbackDeps,
): Promise<ActionResult> {
  const bodyText = text.slice(0, 4000);
  const now = deps.now ?? Date.now;
  let detail: Record<string, any>;
  try {
    detail = await deps.getDetail();
  } catch (err) {
    return { ok: false, detail: readableSfError(err) };
  }
  const pendingQuestions = normalizePendingQuestions(detail?.pendingQuestions).filter(
    (question) => Boolean(question.questionMessageId),
  );
  if (pendingQuestions.length) {
    let answered = 0;
    try {
      for (const question of pendingQuestions) {
        const questionMessageId = question.questionMessageId!;
        await deps.postRoomMessage({
          content: bodyText,
          replyToMessageId: questionMessageId,
          requestId: (deps.answerRequestId ?? ((id, answer) => questionAnswerRequestId(taskId, id, answer)))(
            questionMessageId,
            bodyText,
          ),
        });
        answered += 1;
      }
      const modernResume = Object.prototype.hasOwnProperty.call(detail, "resumeGrantsHardwareAuthorization");
      await deps.resume({
        ...(modernResume ? { body: { confirmHardware: false } } : {}),
        requestId: `ca-${taskId}-plan-resume-${now()}`,
      });
      log.info(
        { taskId, planId, answered },
        "已通过讨论区回复总指挥的待回答问题并恢复计划",
      );
      return { ok: true, detail: "回答已提交，总指挥会继续处理。" };
    } catch (err) {
      const reason = readableSfError(err);
      return {
        ok: false,
        detail: answered > 0
          ? `回答已提交，但计划未能自动继续：${reason}`
          : `提交回答失败：${reason}`,
      };
    }
  }
  try {
    const requestId = `ca-${taskId}-plan-feedback-${now()}`;
    const res = await deps.submitFeedback({ text: bodyText, requestId });
    return { ok: true, detail: `已提交计划反馈${res?.status ? `（status=${res.status}）` : ""}` };
  } catch (err) {
    return { ok: false, detail: readableSfError(err) };
  }
}

export interface PlanAcceptDeps {
  /** 客户在待办卡片上看到的交付版本（由 pollPlan 落库）。 */
  reviewedVersion?: unknown;
  /** 旧待办没有保存版本时回读一次交付计划，取当前 deliveryVersion。 */
  getDetail(): Promise<Record<string, any>>;
  accept(input: {
    expectedDeliveryVersion: string;
    requestId: string;
  }): Promise<{ status?: string; acceptedAt?: string }>;
}

function asDeliveryVersion(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 验收交付计划（SF 0.7.31+）。
 *
 * `/accept` 现在强制要求 expectedDeliveryVersion，且必须是客户实际看到的
 * 交付版本；同一 requestId + version 重放才会返回原回执。只发空 body 会被
 * 平台以 409「请重新读取交付计划并确认所见版本（expectedDeliveryVersion）」拒绝。
 */
export async function submitPlanAccept(
  taskId: string,
  planId: string,
  deps: PlanAcceptDeps,
): Promise<ActionResult> {
  let expected = asDeliveryVersion(deps.reviewedVersion);
  if (!expected) {
    try {
      const detail = await deps.getDetail();
      expected = asDeliveryVersion(detail?.deliveryVersion);
    } catch (err) {
      return { ok: false, detail: `读取交付计划失败：${readableSfError(err)}` };
    }
  }
  if (!expected) {
    return {
      ok: false,
      detail: "交付计划还没有可验收的交付版本，请刷新交付计划后再试",
    };
  }

  const requestId = `ca-${taskId}-plan-accept-${expected}`.slice(0, 200);
  try {
    const res = await deps.accept({ expectedDeliveryVersion: expected, requestId });
    log.info(
      { taskId, planId, deliveryVersion: expected, acceptedAt: res?.acceptedAt },
      "交付计划已验收",
    );
    return {
      ok: true,
      detail: `计划已验收${res?.acceptedAt ? `（acceptedAt=${res.acceptedAt}）` : ""}；合入结果请以 Git 证据为准`,
    };
  } catch (err) {
    return { ok: false, detail: readableSfError(err) };
  }
}

async function context(taskId: string) {
  const link = await getSfTaskLink(taskId);
  if (!link) throw new Error("该任务没有 SF 映射");
  const binding = await getSfBinding(link.user_id);
  if (!binding) throw new Error("该用户没有 SF 绑定");
  const backend = await resolveSfBackend();
  return {
    link,
    binding,
    backend,
    base: {
      baseUrl: backend.base_url,
      auth: workspaceAuthFrom(binding, masterKey()),
      projectId: link.project_id,
      trace: { userId: link.user_id, taskId },
    },
  };
}

export async function handleSfAction(
  taskId: string,
  kind: SfActionKindInput,
  payload: Record<string, any> = {},
): Promise<ActionResult> {
  if (kind === "forward_lead") {
    const result = await getProvider("sf").forwardToLeadAgent(taskId, String(payload.intent || "用户请求变更"));
    return { ok: result.ok, detail: result.detail };
  }

  if (kind === "sync_now") {
    const { pollSfLinkOnce } = await import("./poller");
    const result = await pollSfLinkOnce(taskId);
    return { ok: result.ok, detail: result.detail ?? "已同步" };
  }

  const { link, base } = await context(taskId);

  // 计划验收：平台确认“项目所有者 sfu_ + issues:write”可调用（无需成员会话）。
  // 前提 displayStatus=ready；未就绪返回 409，原样提示。
  if (kind === "plan_accept") {
    if (!link.plan_id) return { ok: false, detail: "该任务没有关联交付计划（planId）" };
    return submitPlanAccept(taskId, link.plan_id, {
      // 优先使用展示给用户的那一版；老待办还没落库时再回读计划补版本。
      reviewedVersion: link.pending_payload?.deliveryVersion,
      getDetail: () => sfRequest<Record<string, any>>({
        ...base,
        path: `/web/delivery-plans/${link.plan_id}`,
      }),
      accept: ({ expectedDeliveryVersion, requestId }) => sfRequest<{
        status?: string;
        acceptedAt?: string;
      }>({
        ...base,
        method: "POST",
        path: `/web/delivery-plans/${link.plan_id}/accept`,
        body: { expectedDeliveryVersion, requestId },
        requestId,
      }),
    });
  }

  // 计划修订/催办：向协调员提交反馈（项目须已配置讨论区与协调员，否则 409）
  if (kind === "plan_feedback") {
    if (!link.plan_id) return { ok: false, detail: "该任务没有关联交付计划（planId）" };
    const text = String(payload.text || "").trim();
    if (!text) return { ok: false, detail: "缺少反馈内容 text" };
    return submitPlanFeedback(taskId, link.plan_id, text, {
      getDetail: () => sfRequest<Record<string, any>>({
        ...base,
        path: `/web/delivery-plans/${link.plan_id}`,
      }),
      postRoomMessage: (args) => sfMcpTool({ ...base, name: "post_room_message", args }),
      resume: ({ body, requestId }) => sfRequest({
        ...base,
        method: "POST",
        path: `/web/delivery-plans/${link.plan_id}/resume`,
        ...(body ? { body } : {}),
        requestId,
      }),
      submitFeedback: ({ text: feedbackText, requestId }) => sfRequest<{ status?: string }>({
        ...base,
        method: "POST",
        path: `/web/delivery-plans/${link.plan_id}/feedback`,
        body: { text: feedbackText, requestId },
        requestId,
      }),
      answerRequestId: (questionMessageId, answer) => questionAnswerRequestId(taskId, questionMessageId, answer),
    });
  }

  // 真机 HIL 显式授权（v0.7.24+）：计划停在"等待硬件授权"门禁时调用；支持提前预授权
  if (kind === "plan_hil_authorize") {
    if (!link.plan_id) return { ok: false, detail: "该任务没有关联交付计划（planId）" };
    try {
      const res = await sfRequest<{
        planId?: string;
        hilAuthorizedAt?: string;
        alreadyAuthorized?: boolean;
        resumed?: boolean;
        created?: boolean;
        externalRunId?: string;
      }>({
        ...base,
        method: "POST",
        path: `/web/delivery-plans/${link.plan_id}/authorize-hil`,
        requestId: `ca-${taskId}-plan-hil`,
      });
      log.info({ taskId, planId: link.plan_id, resumed: res?.resumed }, "交付计划已授权真机 HIL");
      const parts = [`已授权真机硬件验证${res?.hilAuthorizedAt ? `（${res.hilAuthorizedAt}）` : ""}`];
      if (res?.resumed) parts.push("已解锁 HIL 门禁并派发验证波次");
      else if (res?.alreadyAuthorized) parts.push("此前已授权");
      return { ok: true, detail: parts.join("，") };
    } catch (err) {
      return { ok: false, detail: readableSfError(err) };
    }
  }

  // 独立工作项的验收合入（模板允许时可用；本模板返回 409，原文透传）
  // 计划内任务禁止走这里：平台会在 ready 之前自动合流主干（v0.7.23 §6 明确 409）
  if (kind === "git_accept") {
    if (link.plan_id) {
      return {
        ok: false,
        detail: "该任务属于交付计划：平台会在计划 ready 前自动合流主干，禁止调用单任务合入接口（会 409）",
      };
    }
    try {
      const res = await sfRequest<{ mergedCommitSha?: string; alreadyMerged?: boolean }>({
        ...base,
        method: "POST",
        path: `/web/tasks/${link.issue_id}/git-delivery/accept`,
        body: {},
        requestId: `ca-${taskId}-git-accept`,
      });
      return {
        ok: true,
        detail: res?.alreadyMerged
          ? "该提交此前已合入"
          : `已验收并合入${res?.mergedCommitSha ? `（${res.mergedCommitSha.slice(0, 12)}）` : ""}`,
      };
    } catch (err) {
      return { ok: false, detail: readableSfError(err) };
    }
  }

  if (!link.plan_id) {
    return { ok: false, detail: "该任务没有关联交付计划（planId）" };
  }

  if (kind === "plan_resume") {
    await sfRequest({
      ...base,
      method: "POST",
      path: `/web/delivery-plans/${link.plan_id}/resume`,
      body: { confirmHardware: false },
      requestId: `ca-${taskId}-plan-resume-${Date.now()}`,
    });
    return { ok: true, detail: "已授权继续交付计划" };
  }

  // plan_review：计划级裁决（项目所有者 sfu_ 可用）。
  // 新前端提交简化选项的 choiceId，由服务端从持久化的 reviewGuide 查完整 decision；
  // 旧的自由文本 decision 继续兼容。用户不需要自己写审查意见。
  const choice = resolveReviewDecisionChoice(
    payload,
    link.pending_payload?.reviewGuide as TaskReviewGuide | undefined,
  );
  if (!choice.ok) return { ok: false, detail: choice.detail };
  const decision = choice.decision.slice(0, 4000);
  await sfRequest({
    ...base,
    method: "POST",
    path: `/web/delivery-plans/${link.plan_id}/review-decision`,
    body: { requestId: `ca-${taskId}-plan-review-${Date.now()}`, decision: decision.slice(0, 4000) },
    requestId: `ca-${taskId}-plan-review`,
  });
  return { ok: true, detail: "已提交交付计划裁决" };
}
