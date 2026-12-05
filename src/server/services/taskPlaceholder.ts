// 对话内任务卡片的占位消息：任务创建后立刻落库一条 status=running 的 system 消息，
// 用户切会话/刷新后仍能看到任务卡；任务结束时用同一个消息 ID 覆盖成终态。

import { addMessage } from "../../db";
import { invalidateMessages } from "../../redis";
import { createChildLogger } from "../../logger";

const log = createChildLogger("chat");

export interface TaskProgressInput {
  taskId: string;
  name: string;
  description?: string | null;
  status: string;
  result?: string | null;
  firmwareLink?: string | null;
  phases?: unknown[];
}

/** task_progress 消息体（与前端 stores/chat.ts 的解析结构保持一致） */
export function taskProgressContent(input: TaskProgressInput): string {
  return JSON.stringify({
    type: "task_progress",
    task: {
      taskId: input.taskId,
      name: input.name,
      description: input.description || "",
      status: input.status,
      result: input.result || "",
      firmwareLink: input.firmwareLink || "",
    },
    phases: input.phases ?? [],
  });
}

export async function addTaskPlaceholder(
  convId: number,
  userId: number,
  taskId: string,
  name: string,
  description: string,
): Promise<number | null> {
  try {
    const row = await addMessage(
      convId,
      "system",
      taskProgressContent({ taskId, name, description, status: "running", phases: [] }),
    );
    try {
      invalidateMessages(userId, convId);
    } catch {
      // 缓存失效失败不影响写入
    }
    return row.id;
  } catch (err) {
    log.error(
      { convId, taskId, err: err instanceof Error ? err.message : err },
      "任务占位消息写入失败",
    );
    return null;
  }
}
