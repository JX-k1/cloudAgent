// 远端派发入口（SF 单一路径）。
//
// 任务行、占位消息、SSE 帧与终态处理都在 chat.ts / ws 里，本函数只负责“下单并拿到远端句柄”。

import type { TaskPhaseEmit } from "../types";
import { createChildLogger } from "../logger";

import { createExecutorTaskId } from "./types";
import { getProvider } from "./registry";
import { readableSfError } from "./sf/errors";

const log = createChildLogger("executor-dispatch");

export interface StartRemoteInput {
  taskName: string;
  taskDescription: string;
  taskContent: string;
  userId: number;
  conversationId: number;
  productId: number | null;
  timeoutMs: number;
  /**
   * 调用方预生成的本地任务 ID（必填：`sf_task_links` 对 `tasks` 有外键，
   * 必须在派发前先把 tasks 行落库，否则链路映射写不进去、轮询器永远看不到任务）。
   */
  localTaskId?: string;
}

export type StartRemoteResult =
  | {
      ok: true;
      /** 本地任务 ID（sf+32hex） */
      taskId: string;
      /** 远端标识（SF：planId） */
      externalId: string | null;
      seedPhases: TaskPhaseEmit[];
    }
  | { ok: false; error: string };

export async function startRemoteTask(input: StartRemoteInput): Promise<StartRemoteResult> {
  const provider = getProvider("sf");
  const localTaskId = input.localTaskId ?? createExecutorTaskId("sf");

  try {
    const result = await provider.dispatch({
      taskId: localTaskId,
      userId: input.userId,
      conversationId: input.conversationId,
      productId: input.productId,
      taskName: input.taskName,
      taskDescription: input.taskDescription,
      taskContent: input.taskContent,
      timeoutMs: input.timeoutMs,
    });

    return {
      ok: true,
      taskId: localTaskId,
      externalId: result.externalId,
      seedPhases: result.seedPhases ?? [],
    };
  } catch (err) {
    const error = readableSfError(err);
    log.warn(
      { userId: input.userId, conversationId: input.conversationId, error },
      "远端任务派发失败",
    );
    return { ok: false, error };
  }
}
