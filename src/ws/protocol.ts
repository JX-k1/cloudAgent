export const SCHEMA_VERSION = 1 as const;

export type StudioRole = "lead" | "dev" | "reviewer";
export type StudioMention = "customer" | "lead" | "dev" | "reviewer";
export type StudioTurnState = "running" | "done" | "error" | "cancelled";
export type StudioSource = "studio" | "node" | "forgejo" | "stack-runner";

/** 事件信封通用字段（PublicActivityEventV1） */
export interface StudioEventEnvelope {
  schemaVersion?: number;
  type: string;
  eventId?: string;
  occurredAt?: string;
  source?: StudioSource | string;
  payload?: Record<string, any>;
  taskId?: string;
  conversationId?: string;
  userId?: string;
  messageId?: string;
  sourceVersion?: number;
  /** 实现附加的顶层便捷字段（语义等同 payload 内同名字段） */
  role?: StudioRole | string;
  mentions?: string[];
  reason?: string;
}

export interface StudioUserMessageCreated extends StudioEventEnvelope {
  type: "user.message.created";
  payload: { content: string; mentions?: string[] };
}
export interface StudioAgentProgress extends StudioEventEnvelope {
  type: "agent.progress";
  payload: {
    stepDetail: string;
    progressSource: "agent";
    currentStep: string;
  };
}
export interface StudioAgentStarted extends StudioEventEnvelope {
  type: "agent.started";
  payload: { role: StudioRole | string; description?: string };
}
export interface StudioAgentMessageCreated extends StudioEventEnvelope {
  type: "agent.message.created";
  payload: {
    role: StudioRole | string;
    content: string;
    mentions?: string[];
    requiresResponse?: boolean;
  };
}
export interface StudioAgentCompleted extends StudioEventEnvelope {
  type: "agent.completed";
  payload: { role: StudioRole | string; description?: string; success?: boolean };
}
export interface StudioAgentFailed extends StudioEventEnvelope {
  type: "agent.failed";
  payload: {
    role: StudioRole | string;
    description?: string;
    success?: false;
    reason?: string;
  };
}
export interface StudioTurnStateChanged extends StudioEventEnvelope {
  type: "turn.state.changed";
  payload: { state: StudioTurnState; result?: string };
}
export interface StudioTurnPhaseChanged extends StudioEventEnvelope {
  type: "turn.phase.changed";
  payload: {
    state?: StudioTurnState;
    level?: string;
    parentLevel?: string;
    step?: string;
    phase_name?: string;
    name?: string;
    detail?: string;
    description?: string;
  };
}
export interface StudioPullRequestEvent extends StudioEventEnvelope {
  type: "pull_request.opened" | "pull_request.merged";
  payload: { prNumber?: number; title?: string; description?: string };
}
export interface StudioReviewSubmitted extends StudioEventEnvelope {
  type: "review.submitted";
  payload: { description?: string; summary?: string; approved?: boolean };
}
export interface StudioReleaseCreated extends StudioEventEnvelope {
  type: "release.created";
  payload: { description?: string; title?: string; tag?: string };
}
export interface StudioDeliveryReady extends StudioEventEnvelope {
  type: "delivery.ready";
  payload: { firmwareLink: string };
}
export interface StudioRecoveryRequired extends StudioEventEnvelope {
  type: "recovery.required";
  payload?: { reason?: string };
}

export type StudioActivityEvent =
  | StudioUserMessageCreated
  | StudioAgentStarted
  | StudioAgentMessageCreated
  | StudioAgentCompleted
  | StudioAgentFailed
  | StudioAgentProgress
  | StudioTurnStateChanged
  | StudioTurnPhaseChanged
  | StudioPullRequestEvent
  | StudioReviewSubmitted
  | StudioReleaseCreated
  | StudioDeliveryReady
  | StudioRecoveryRequired
  | StudioEventEnvelope;

export const STUDIO_EVENT_TYPES = [
  "user.message.created",
  "agent.started",
  "agent.message.created",
  "agent.completed",
  "agent.failed",
  "agent.progress",
  "turn.state.changed",
  "turn.phase.changed",
  "pull_request.opened",
  "pull_request.merged",
  "review.submitted",
  "release.created",
  "delivery.ready",
  "recovery.required",
] as const;

export type StudioEventType = (typeof STUDIO_EVENT_TYPES)[number];

const KNOWN_STUDIO_EVENT_TYPES = new Set<string>(STUDIO_EVENT_TYPES);

const CONTROL_TYPES = new Set<string>([
  "auth",
  "pong",
  "ping",
  "task_ack",
  "welcome",
  "auth_ok",
  "auth_failed",
  "task_assigned",
]);

export function isStudioActivityEvent(msg: any): msg is StudioActivityEvent {
  if (!msg || typeof msg !== "object") return false;
  const t = msg.type;
  if (typeof t !== "string" || !t) return false;
  if (CONTROL_TYPES.has(t)) return false;
  if (KNOWN_STUDIO_EVENT_TYPES.has(t)) return true;
  return typeof msg.schemaVersion === "number" && !!msg.payload && typeof msg.payload === "object";
}

/** SSE 阶段帧（与前端 task_progress / phase 渲染结构保持一致） */
export interface StudioPhase {
  step: string;
  phase_name: string;
  detail: string;
  level?: string;
  parentLevel?: string;
}

const FIRMWARE_LINK_RE = /FIRMWARE_LINK:\s*(\S+)/i;

/** 从 result 文本中提取 `FIRMWARE_LINK: <url>` */
export function extractFirmwareLink(text?: string): string | undefined {
  if (!text) return undefined;
  const m = FIRMWARE_LINK_RE.exec(text);
  return m ? m[1] : undefined;
}

/**
 * 解析本地会话 ID：仅接受 `45` 或 `conv-45` 形式。
 * Studio 的 `rc-*` 会话标识无法映射为本地数字 ID，返回 undefined。
 */
export function parseConversationNumericId(conversationId?: string): number | undefined {
  if (!conversationId) return undefined;
  const m = /^(?:conv-)?(\d+)$/.exec(conversationId.trim());
  if (!m) return undefined;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) ? n : undefined;
}

function summarize(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

function roleOf(ev: StudioEventEnvelope): string {
  const p = ev.payload || {};
  return String(p.role || ev.role || "agent");
}

/**
 * 将 Studio 活动事件映射为进度阶段帧。
 * 终态事件（turn.state.changed done/error）与身份事件（user.message.created）返回 null，
 * 由服务端单独处理。
 */
export function studioEventToPhase(ev: StudioEventEnvelope): StudioPhase | null {
  const p = ev.payload || {};

  switch (ev.type) {
    case "turn.state.changed": {
      if (String(p.state) === "running") {
        return { phase_name: "回合", step: "turn_running", detail: "任务执行中" };
      }
      return null;
    }

    case "turn.phase.changed": {
      const phase: StudioPhase = {
        phase_name: String(p.phase_name || p.name || "阶段"),
        step: String(p.step || "phase"),
        detail: String(p.detail || p.description || ""),
      };
      if (p.level) phase.level = String(p.level);
      if (p.parentLevel) phase.parentLevel = String(p.parentLevel);
      return phase;
    }

    case "agent.started":
      return {
        phase_name: `Agent · ${roleOf(ev)}`,
        step: "agent_started",
        detail: String(p.description || `${roleOf(ev)} 开始工作`),
      };

    case "agent.completed":
      return {
        phase_name: `Agent · ${roleOf(ev)}`,
        step: "agent_completed",
        detail: String(p.description || `${roleOf(ev)} 完成任务`),
      };

    case "agent.failed":
      return {
        phase_name: `Agent · ${roleOf(ev)}`,
        step: "agent_failed",
        detail: String(p.reason || ev.reason || p.description || `${roleOf(ev)} 执行失败`),
      };

    case "agent.message.created": {
      const content = String(p.content || "");
      const mentions = Array.isArray(p.mentions) ? p.mentions.join(",") : "";
      const detail = summarize(content, 200) || "产出消息";
      return {
        phase_name: `Agent · ${roleOf(ev)}`,
        step: "agent_message",
        detail: mentions ? `${detail} @${mentions}` : detail,
      };
    }

    case "pull_request.opened":
      return {
        phase_name: "Pull Request",
        step: "pr_opened",
        detail: String(p.description || `PR #${p.prNumber ?? "?"} 已创建`),
      };

    case "pull_request.merged":
      return {
        phase_name: "Pull Request",
        step: "pr_merged",
        detail: String(p.description || `PR #${p.prNumber ?? "?"} 已合并`),
      };

    case "review.submitted":
      return {
        phase_name: "Review",
        step: "review_submitted",
        detail: String(p.description || p.summary || "评审已提交"),
      };

    case "release.created":
      return {
        phase_name: "Release",
        step: "release_created",
        detail: String(p.description || p.title || p.tag || "Release 已创建"),
      };

    case "agent.progress":
      return {
        phase_name: `Agent 进度`,
        step: String(p.currentStep || "progress"),
        detail: String(p.stepDetail || ""),
      };

    case "delivery.ready":
      return {
        phase_name: "交付",
        step: "delivery_ready",
        detail: `固件已就绪: ${String(p.firmwareLink || "")}`,
      };

    default:
      return null;
  }
}
