// 「协议文档」分支在对话确认里的执行流程（纯本地，不经过远端执行器）。
//
// 为什么本地：文档必须严格对齐本服务生成的产品版本 JSON（命令词、串口帧、引脚、播报词条），
// 远端执行器拿不到这份 JSON，只能猜命令。这里读本地 product.json，确定性生成
// Markdown 协议文档 + 指令表 CSV，再走与固件分支一致的任务卡/SSE/产物登记流程。

import { STOP_REASON, type ChatRun } from "./chatRuns";
import { briefOutcome } from "./briefOutcome";
import { randomUUID } from "node:crypto";

import {
  addMessage,
  createTask,
  getTask,
  updateMessage,
  updateTaskPhases,
} from "../../db";
import { setRequirementBriefExecution } from "../../db/requirementBriefs";
import { upsertSoftwareArtifact } from "../../db/softwareArtifacts";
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
import { buildProtocolDoc } from "../../software/docs/protocolDoc";
import { readProductJsonFile } from "../../software/docs/protocolDoc";
import { resolveArtifactFile, saveProtocolDocArtifacts } from "../../software/docs/store";
import { signDocDownload } from "../../software/docs/downloadToken";

import type { RequirementBrief } from "./requirementBrief";
import { addTaskPlaceholder, taskProgressContent } from "./taskPlaceholder";

const log = createChildLogger("productdoc");

/** 与固件分支同一套 ID 规则：pd + 32 位 hex */
export function createDocTaskId(): string {
  return `pd${randomUUID().replace(/-/g, "")}`;
}

export interface ProductDocFlowParams {
  run: ChatRun;
  res: any;
  write: (chunk: string) => void;
  end: () => void;
  userId: number;
  conversationId: number;
  briefId: string;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本 */
  taskContent: string;
  /** software_artifacts 里那一行产品版本 JSON（已按会话/产品找到） */
  productArtifact: { task_id: string; filename: string; storage_key: string };
  config: AppConfig;
  timeoutMs: number;
}

function textOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function humanBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)}MB`;
  if (size >= 1024) return `${Math.round(size / 1024)}KB`;
  return `${size}B`;
}

function safeFileName(value: string, fallback: string): string {
  const cleaned = String(value ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

export async function runProductDocFlow(params: ProductDocFlowParams): Promise<void> {
  const { write, end } = params;
  const taskId = createDocTaskId();
  const taskName = (params.brief.taskName || "协议文档").slice(0, 100);
  const description = (params.brief.taskDescription || params.brief.summary || "").slice(0, 500);

  log.info(
    {
      taskId,
      conversationId: params.conversationId,
      briefId: params.briefId,
      sourceTaskId: params.productArtifact.task_id,
    },
    "文档需求走本地协议文档分支",
  );

  await createTask({
    taskId,
    conversationId: params.conversationId,
    userId: params.userId,
    taskName,
    taskDescription: description,
    userMessage: params.taskContent,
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
  const timeout = setTimeout(() => {
    if (timedOut || controller.signal.aborted) return;
    timedOut = true;
    controller.abort();
    log.warn({ taskId }, "协议文档任务超时");
    void expireTaskStream(taskId);
  }, params.timeoutMs);

  createTaskStream(taskId, {
    res: params.res,
    conversationId: params.conversationId,
    userId: params.userId,
    phasesEmitted,
    timeout,
  });

  write(`data: ${JSON.stringify({ task: { taskId, name: taskName, description } })}\n\n`);
  pushPhaseToStream(taskId, {
    phase_name: "分支",
    step: "software_branch",
    detail: "文档需求：由本地智能体基于已生成的产品版本 JSON 输出文档（不重新生成固件）",
  });

  const done = getTaskStreams().get(taskId)?.donePromise;
  const stop = () => {
    if (!timedOut) failTaskStream(taskId, STOP_REASON);
  };
  if (controller.signal.aborted) stop();
  else controller.signal.addEventListener("abort", stop, { once: true });
  if (!controller.signal.aborted) void (async () => {
    try {
      pushPhaseToStream(taskId, {
        phase_name: "读取",
        step: "read_product_json",
        detail: `读取产品版本 JSON（来源任务 ${params.productArtifact.task_id}）`,
      });
      const doc = readProductJsonFile(resolveArtifactFile(params.productArtifact.storage_key));
      const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0]?.version : "";
      pushPhaseToStream(taskId, {
        phase_name: "读取",
        step: "read_product_json_done",
        detail: `${String(doc?.p_name ?? "产品")} · ${String(doc?._module_name_ ?? "")} · 版本 ${String(version ?? "")}`,
      });

      const built = buildProtocolDoc(doc, { requirement: params.taskContent });
      pushPhaseToStream(taskId, {
        phase_name: "生成",
        step: "build_doc",
        detail:
          `协议文档：${built.stats.commands} 个行为 / ${built.stats.pins} 项引脚 / ` +
          `${built.stats.voiceEntries} 条播报词条 · ${built.stats.txFunction} @ ${built.stats.baudRate}bps`,
      });

      const saved = await saveProtocolDocArtifacts(taskId, built);
      pushPhaseToStream(taskId, {
        phase_name: "落盘",
        step: "save_doc",
        detail: `已保存 protocol.md（${humanBytes(saved.markdown.sizeBytes)}）与 commands.csv（${humanBytes(saved.csv.sizeBytes)}）`,
      });

      const base = safeFileName(`${built.stats.productName}-串口通信协议`, "串口通信协议");
      controller.signal.throwIfAborted();
      await upsertSoftwareArtifact({
        taskId,
        userId: params.userId,
        conversationId: params.conversationId,
        kind: "doc",
        filename: `${base}.md`,
        storageKey: saved.markdown.storageKey,
        sizeBytes: saved.markdown.sizeBytes,
        sha256: saved.markdown.sha256,
      }).catch((err) => log.warn({ taskId, err: textOf(err) }, "协议文档登记失败"));
      controller.signal.throwIfAborted();
      await upsertSoftwareArtifact({
        taskId,
        userId: params.userId,
        conversationId: params.conversationId,
        kind: "doc_csv",
        filename: `${base}-指令表.csv`,
        storageKey: saved.csv.storageKey,
        sizeBytes: saved.csv.sizeBytes,
        sha256: saved.csv.sha256,
      }).catch((err) => log.warn({ taskId, err: textOf(err) }, "指令表登记失败"));

      controller.signal.throwIfAborted();
      const secret = String(params.config?.sf?.keyEncSecret ?? "");
      const docLink = secret
        ? `/api/software/docs/${taskId}/doc?token=${signDocDownload(secret, taskId, "doc")}`
        : "";
      const csvLink = secret
        ? `/api/software/docs/${taskId}/doc_csv?token=${signDocDownload(secret, taskId, "doc_csv")}`
        : "";
      const docLine = [
        `文档：\`${base}.md\`（${humanBytes(saved.markdown.sizeBytes)}）`,
        docLink ? `[下载文档](${docLink})` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const csvLine = [
        `指令表：\`${base}-指令表.csv\`（${humanBytes(saved.csv.sizeBytes)}）`,
        csvLink ? `[下载指令表](${csvLink})` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const resultText = [
        `已基于产品版本 JSON 生成协议文档：${built.stats.productName} · ${built.stats.moduleName} · 版本 ${built.stats.version}。`,
        docLine,
        csvLine,
        `覆盖 ${built.stats.commands} 个语音行为（命令词、串口帧 ASCII/HEX、播报回执）、${built.stats.pins} 项引脚配置、${built.stats.voiceEntries} 条播报词条。`,
        `串口：${built.stats.txFunction}，${built.stats.baudRate} bps 8N1，ASCII 行协议（\\r\\n 分帧）。`,
        `也可以在「产品 → 软件固件」里下载；任务 ID ${taskId}。`,
        `说明：ACK / STAT 为协议约定，本版固件只发送不解析回包。`,
      ].join("\n");
      completeTaskStream(taskId, resultText);
    } catch (err) {
      if (!timedOut && !controller.signal.aborted) failTaskStream(taskId, `协议文档生成失败：${textOf(err)}`);
    } finally {
      clearTimeout(timeout);
    }
  })();

  await done;
  controller.signal.removeEventListener("abort", stop);

  const task = await getTask(taskId);
  const finalStatus =
    task?.status === "completed" ? "completed" : task?.status === "timeout" ? "timeout" : "failed";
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
        firmwareLink: "",
        phases: phasesEmitted,
      }),
    ).catch(() => {});
    try {
      invalidateMessages(params.userId, params.conversationId);
    } catch {
      // 忽略
    }
  }

  const text = briefOutcome(finalStatus, task?.result);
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
