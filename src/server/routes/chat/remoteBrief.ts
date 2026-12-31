import { STOP_REASON, type ChatRun } from "../../services/chatRuns";
import { briefOutcome } from "../../services/briefOutcome";
import { hardwareCompletionHint } from "../../services/hardwareContinuation";
import { addMessage, updateMessage, createTask, updateTaskStatus, getTask } from "../../../db";
import { invalidateMessages, invalidateConversationList } from "../../../redis";
import { startRemoteTask } from "../../../executors/dispatch";
import { createExecutorTaskId } from "../../../executors/types";
import { addTaskPlaceholder, taskProgressContent } from "../../services/taskPlaceholder";
import { type RequirementBrief } from "../../services/requirementBrief";
import { setRequirementBriefExecution, markRequirementBriefExecutionFailed } from "../../../db/requirementBriefs";
import { createTaskStream, expireTaskStream, getTaskStreams, pushPhaseToStream } from "../../../ws";
import { createChildLogger } from "../../../logger";
import type { Session } from "../../middleware";
import type { AppConfig, TaskPhaseEmit } from "../../../types";
import { syncBriefMessage, openChatStream, type ChatContext } from "./shared";

const log = createChildLogger("chat");

interface RemoteBriefInput extends ReturnType<typeof openChatStream> {
  run: ChatRun;
  res: ChatContext["res"];
  session: Session;
  brief: RequirementBrief;
  briefId: string;
  convId: number;
  productId: number | null;
  taskContent: string;
  config: AppConfig;
}

export async function runRemoteBrief({
  run, res, session, brief, briefId, convId, productId, taskContent, config, safeWrite, safeEnd,
}: RemoteBriefInput) {
  // SF 的链路映射表对 tasks 有外键：必须先落 tasks 行再派发，否则 poller 看不到任务。
  const sfTaskId = createExecutorTaskId("sf");
  const created = await createTask({
    taskId: sfTaskId,
    conversationId: convId,
    userId: session.userId,
    taskName: brief.taskName,
    taskDescription: brief.taskDescription || brief.summary,
    userMessage: taskContent,
    executor: "sf",
  }).catch((err) => {
    log.error({ convId, taskId: sfTaskId, err: err instanceof Error ? err.message : err }, "SF 任务行预建失败");
  });

  if (run.signal.aborted) {
    if (created) await updateTaskStatus(sfTaskId, "failed", STOP_REASON);
    run.signal.throwIfAborted();
  }
  const dispatched = created ? await startRemoteTask({
    localTaskId: sfTaskId,
    taskName: brief.taskName,
    taskDescription: brief.taskDescription || brief.summary,
    taskContent,
    userId: session.userId,
    conversationId: convId,
    productId,
    timeoutMs: config.taskTimeoutMs,
  }) : { ok: false as const, error: "本地任务保存失败，未派发" };

  if (!dispatched.ok) {
    log.warn({ convId, error: dispatched.error }, "确认计划后创建远端任务失败");
    await updateTaskStatus(sfTaskId, "failed", `派发失败：${dispatched.error}`).catch(err => log.error({ taskId: sfTaskId, err }, "派发失败状态保存失败"));
    const failed = await markRequirementBriefExecutionFailed(
      briefId,
      `无法创建执行任务：${dispatched.error}`.slice(0, 500),
    );
    if (failed) {
      await syncBriefMessage(convId, session.userId, failed);
      // 保持“已确认”，前端不再显示确认/取消按钮，只展示后续兜底操作
      safeWrite(`data: ${JSON.stringify({ brief: failed.brief })}\n\n`);
    }
    safeWrite(`data: ${JSON.stringify({
      text: `软件任务未能启动：${dispatched.error}。你可以先继续硬件设计，或稍后重试软件。`,
    })}\n\n`);
    safeWrite("data: [DONE]\n\n");
    safeEnd();
    return;
  }

  const tid = dispatched.taskId;
  const phasesEmitted: TaskPhaseEmit[] = [];
  await setRequirementBriefExecution(briefId, tid, "running").catch(err =>
    log.error({ taskId: tid, briefId, err }, "任务已派发，简报关联失败"));
  const placeholderId = await addTaskPlaceholder(
    convId,
    session.userId,
    tid,
    brief.taskName,
    brief.taskDescription || brief.summary,
  );
  createTaskStream(tid, {
    res,
    conversationId: convId,
    userId: session.userId,
    phasesEmitted,
    timeout: setTimeout(() => void expireTaskStream(tid), config.taskTimeoutMs),
  });
  // 先发 {task} 帧，再发派发阶段帧：否则前端还不知道 currentTaskId，会把阶段帧丢掉，
  // 导致实时进度少一行、刷新后回放又多出来（前后端不一致）。
  safeWrite(`data: ${JSON.stringify({
    task: { taskId: tid, name: brief.taskName, description: brief.taskDescription || brief.summary },
  })}\n\n`);
  for (const phase of dispatched.seedPhases) {
    pushPhaseToStream(tid, phase);
  }

  run.taskReady();
  const stream = getTaskStreams().get(tid);
  if (stream?.donePromise) await stream.donePromise;
  const task = await getTask(tid);
  if (!task || task.status === "pending" || task.status === "running") {
    throw new Error("任务终态尚未同步，请稍后刷新查看");
  }
  await setRequirementBriefExecution(briefId, tid, task.status).catch(err =>
    log.error({ taskId: tid, briefId, err }, "简报终态保存失败，等待定时同步"));
  if (placeholderId) {
    await updateMessage(
      placeholderId,
      taskProgressContent({
        taskId: tid,
        name: brief.taskName,
        description: brief.taskDescription || brief.summary,
        status: task?.status || "completed",
        result: task?.result || "",
        firmwareLink: task?.firmware_link || "",
        phases: phasesEmitted,
      }),
    ).catch(() => {});
    try { invalidateMessages(session.userId, convId); } catch {}
  }

  const text = briefOutcome(task.status, task?.result) +
    (task.status === "completed" ? await hardwareCompletionHint(session.userId, productId, brief) : "");
  safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
  await addMessage(convId, "ai", text).catch(() => {});
  try { invalidateMessages(session.userId, convId); } catch {}
  invalidateConversationList(session.userId);
  safeWrite("data: [DONE]\n\n");
  safeEnd();
}
