// 执行后端抽象：把“把任务下到远端并跟踪到终态”从对话编排里解耦。
//
// 现状只有一个实现：sf（Software Factory 协作交付）。原 Studio/OmniHIL 链路已弃用并删除。
// 本地链路（productjson）不实现该接口，它由 productJsonFlow 直接驱动。

import { randomUUID } from "node:crypto";

import type { TaskPhaseEmit, TaskRow } from "../types";

export type ExecutorKind = "sf";

/** 取消层级：run=单次 Agent 运行 / plan=整条交付计划 */
export type CancelLevel = "run" | "plan";

export interface DispatchContext {
  /** 本地任务 ID：sf = "sf"+32hex（productjson 的 "pj"+32hex 由本地链路自己生成） */
  taskId: string;
  userId: number;
  conversationId: number;
  productId: number | null;
  taskName: string;
  taskDescription: string;
  /** 只含软件范围的任务文本（composeSoftwareTaskContent 的产物） */
  taskContent: string;
  /** 任务总时长上限（与 SSE 超时一致） */
  timeoutMs: number;
}

export interface DispatchResult {
  /** 远端任务标识（SF：planId / issueId） */
  externalId: string;
  /** 派发后立即产生的阶段（随 {task} 帧一起推给前端） */
  seedPhases?: TaskPhaseEmit[];
}

export interface CancelResult {
  ok: boolean;
  /** 已执行的层级与实际远端标识，用于写进 tasks.result 附注 */
  detail?: string;
}

export interface ExecutorProvider {
  readonly kind: ExecutorKind;
  /** 只负责“下到远端并返回句柄”；阶段与终态由轮询器负责 */
  dispatch(ctx: DispatchContext): Promise<DispatchResult>;
  /** 仅管理后台“强制终止远端”路径调用 */
  cancel(taskId: string, level: CancelLevel, reason: string): Promise<CancelResult>;
  /** 用户侧“停止/改需求”统一入口：转发项目 lead agent，不调用 cancel */
  forwardToLeadAgent(taskId: string, intent: string): Promise<CancelResult>;
  health(): Promise<{ ok: boolean; detail?: string }>;
}

export function isSfTask(task: Pick<TaskRow, "executor">): boolean {
  return task.executor === "sf";
}

/** 生成本地任务 ID：前缀 + 32 位 hex，长度 < tasks.task_id 的 VARCHAR(36) */
export function createExecutorTaskId(prefix: "sf" | "pj"): string {
  return `${prefix}${randomUUID().replace(/-/g, "")}`;
}
