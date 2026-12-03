import type { StudioActivityEvent } from "./protocol";

export interface TaskPhaseUpdate {
  step: string;
  phase_name: string;
  detail: string;
  level?: string;
  parentLevel?: string;
}

export interface TaskAckPayload {
  taskId: string;
  userId?: string;
  conversationId?: string;
}

export type WsExecutorMessage = StudioActivityEvent;

export type WsServerMessage =
  | { type: "welcome"; challenge: string; ts: number }
  | { type: "auth_ok" }
  | { type: "auth_failed"; message: string }
  | { type: "recovery.required"; message?: string }
  | { type: "ping" };

export interface ConnectedExecutor {
  ws: import("ws").WebSocket;
  id: string;
  siteId?: string;
  connectedAt: Date;
  /** messageId -> 已处理的最大 sourceVersion（last-version-wins） */
  seenMessages: Map<string, number>;
  /** taskId -> 最近一次 occurredAt 毫秒值（顺序观测） */
  lastOccurredAt: Map<string, number>;
}