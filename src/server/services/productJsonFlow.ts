// 「产品版本 JSON → 固件」分支在对话确认里的执行流程。
//
// 复用远端链已有的基础设施，外观与远端任务完全一致：
//   tasks 行 + task_progress 占位消息 + 内存任务流（SSE 帧：task / phase / task_completed / task_failed）
// 因此前端不需要任何改动，产品工作台的「软件固件」也会因为 tasks.firmware_link 自动出现固件。
//
// 与远端链的唯一区别：任务 ID 是本地生成的（pj + 32 位 hex），不经过远端执行器。

import { STOP_REASON, type ChatRun } from "./chatRuns";
import { briefOutcome } from "./briefOutcome";
import { hardwareCompletionHint } from "./hardwareContinuation";
import { randomUUID } from "node:crypto";

import {
  addMessage,
  createTask,
  getTask,
  updateMessage,
  updateTaskPhases,
} from "../../db";
import { setRequirementBriefExecution } from "../../db/requirementBriefs";
import { invalidateConversationList, invalidateMessages } from "../../redis";
import {
  completeTaskStream,
  createTaskStream,
  failTaskStream,
  getTaskStreams,
  pushPhaseToStream,
  expireTaskStream,
} from "../../ws";
import { createChildLogger } from "../../logger";
import type { AppConfig, TaskPhaseEmit } from "../../types";
import type { ProductJsonModule } from "../../software/productjson/lib";
import { getProductJsonSettings } from "../../software/productjson/config";
import { runProductJsonPipeline } from "../../software/productjson/service";
import { describeVoicePreference, type VoicePreference } from "../../software/productjson/voiceOptions";

import type { RequirementBrief } from "./requirementBrief";
import { addTaskPlaceholder, taskProgressContent } from "./taskPlaceholder";

const log = createChildLogger("productjson");

/** tasks.task_id 是 VARCHAR(36)，这里用 pj + 32 位 hex = 34 字符 */
export function createLocalTaskId(): string {
  return `pj${randomUUID().replace(/-/g, "")}`;
}

export interface ProductJsonFlowParams {
  run: ChatRun;
  /** SSE 响应对象（createTaskStream 需要绑定/解绑） */
  res: any;
  write: (chunk: string) => void;
  end: () => void;
  userId: number;
  conversationId: number;
  productId: number | null;
  briefId: string;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本 */
  taskContent: string;
  module: ProductJsonModule;
  /** 用户在生成前选定的语音配置 */
  voice?: VoicePreference;
  config: AppConfig;
  /** 任务总超时（与远端任务一致，默认 1 小时） */
  timeoutMs: number;
}

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 走完「spec → 校验 → 平台训练 → 固件」并把结果落成对话里的任务卡片。
 * 调用方（chat 确认接口）在这之后直接结束 SSE，不再走远端派发。
 */
export async function runProductJsonFirmwareFlow(
  params: ProductJsonFlowParams,
): Promise<void> {
  const { write, end } = params;
  const settings = getProductJsonSettings();
  const taskId = createLocalTaskId();
  const taskName = (params.brief.taskName || "固件生成").slice(0, 100);
  const description = (
    params.brief.taskDescription ||
    params.brief.summary ||
    ""
  ).slice(0, 500);

  log.info(
    {
      taskId,
      conversationId: params.conversationId,
      briefId: params.briefId,
      module: params.module.name,
      live: settings.live,
      liveConfigured: Boolean(settings.user && settings.password),
    },
    "软件生成走产品版本 JSON / 固件分支",
  );

  await createTask({
    taskId,
    conversationId: params.conversationId,
    userId: params.userId,
    taskName,
    taskDescription: description,
    userMessage: params.taskContent,
    // 标记执行后端：后台任务列表据此区分「本地固件 JSON」与远端 SF 任务
    executor: "productjson",
  }).catch((err) => {
    log.warn({ taskId, err: textOf(err) }, "任务写入失败，继续执行");
  });
  await setRequirementBriefExecution(params.briefId, taskId, "running").catch(() => {});
  const placeholderId = await addTaskPlaceholder(
    params.conversationId,
    params.userId,
    taskId,
    taskName,
    description,
  );

  const phasesEmitted: TaskPhaseEmit[] = [];
  const controller = params.run.controller;
  let timedOut = false;

  createTaskStream(taskId, {
    res: params.res,
    conversationId: params.conversationId,
    userId: params.userId,
    phasesEmitted,
    timeout: setTimeout(() => {
      if (timedOut || controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
      log.warn({ taskId }, "产品版本固件任务超时");
      void expireTaskStream(taskId);
    }, params.timeoutMs),
  });

  write(
    `data: ${JSON.stringify({ task: { taskId, name: taskName, description } })}\n\n`,
  );
  pushPhaseToStream(taskId, {
    phase_name: "分支",
    step: "software_branch",
    detail: `模组 ${params.module.name}：走产品版本 JSON / 固件生成分支`,
  });
  if (params.voice) {
    pushPhaseToStream(taskId, {
      phase_name: "语音",
      step: "voice_config",
      detail: describeVoicePreference(params.voice),
    });
  }

  let submittedToPlatform = false;
  const done = getTaskStreams().get(taskId)?.donePromise;
  const stop = () => {
    if (!timedOut) failTaskStream(taskId, STOP_REASON);
  };
  if (controller.signal.aborted) stop();
  else controller.signal.addEventListener("abort", stop, { once: true });
  if (!controller.signal.aborted) void runProductJsonPipeline({
    config: params.config,
    settings,
    module: params.module,
    brief: params.brief,
    requirement: params.taskContent,
    voice: params.voice,
    taskId,
    userId: params.userId,
    conversationId: params.conversationId,
    signal: controller.signal,
    onPhase: (name, step, detail) => {
      if (timedOut || controller.signal.aborted) return;
      if (step === "train_submit" || step === "firmware_wait") submittedToPlatform = true;
      pushPhaseToStream(taskId, { phase_name: name, step, detail });
    },
    onLog: (line) => {
      if (timedOut || controller.signal.aborted) return;
      log.info({ taskId }, line);
    },
  })
    .then((result) => {
      if (timedOut || controller.signal.aborted) return;
      if (result.ok) {
        completeTaskStream(taskId, result.resultText, result.firmwareLink || undefined);
      } else {
        failTaskStream(taskId, result.error || "产品版本固件生成失败");
      }
    })
    .catch((err) => {
      if (timedOut || controller.signal.aborted) return;
      failTaskStream(taskId, textOf(err));
    });

  await done;
  controller.signal.removeEventListener("abort", stop);

  const task = await getTask(taskId);
  const finalStatus =
    task?.status === "completed"
      ? "completed"
      : task?.status === "timeout"
        ? "timeout"
        : "failed";
  await setRequirementBriefExecution(params.briefId, taskId, finalStatus).catch(() => {});
  await updateTaskPhases(taskId, phasesEmitted).catch(() => {});

  if (placeholderId) {
    await updateMessage(
      placeholderId,
      taskProgressContent({
        taskId,
        name: taskName,
        description,
        status: finalStatus,
        result: task?.result || "",
        firmwareLink: task?.firmware_link || "",
        phases: phasesEmitted,
      }),
    ).catch(() => {});
    try {
      invalidateMessages(params.userId, params.conversationId);
    } catch {
      // 缓存失效失败不影响返回
    }
  }

  const text = briefOutcome(finalStatus, task?.result) +
    (finalStatus === "completed" ? await hardwareCompletionHint(params.userId, params.productId, params.brief) : "") +
    (submittedToPlatform && task?.result === STOP_REASON
      ? " 外部固件平台不提供取消接口，已提交的训练或构建可能继续运行。" : "");
  write(`data: ${JSON.stringify({ text })}\n\n`);
  await addMessage(params.conversationId, "ai", text).catch(() => {});
  try {
    invalidateMessages(params.userId, params.conversationId);
  } catch {
    // 忽略
  }
  invalidateConversationList(params.userId);
  write("data: [DONE]\n\n");
  end();
}
