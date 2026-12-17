import { Router } from "express";
import { requireAuth } from "../middleware";
import type { Session } from "../middleware";
import { getTask, updateTaskStatus } from "../../db";
import { getSfTaskLink } from "../../db/sfTaskLinks";
import { getSfBinding } from "../../db/sfBindings";
import { attachTaskStream, getTaskStreams, isTaskSettling } from "../../ws";
import { createChildLogger } from "../../logger";
import { handleSfAction, type SfActionKindInput } from "../../executors/sf/actions";
import { resolveSfBackend } from "../../executors/sf/backend";
import { masterKey, sfDownload, sfRequest, workspaceAuthFrom } from "../../executors/sf/client";
import { mapPlanArtifacts } from "../../executors/sf/mapping";
import { pollSfLinkOnce } from "../../executors/sf/poller";
import { syncBriefExecutionForTask } from "../services/taskSettlement";
import { classifyNoStreamRecovery } from "../services/taskStreamRecovery";
import type { TaskRow } from "../../types";

const log = createChildLogger("tasks");
const router = Router();

/** 刷新恢复任务流时，最多等这么久的 SF 对账结果 */
const SF_RECONCILE_WAIT_MS = 8_000;

router.use(requireAuth);

/** 任务的终态 SSE 帧（已完成 / 超时 / 失败），供终态回放复用 */
function terminalFrame(task: Pick<TaskRow, "task_id" | "status" | "result" | "firmware_link">) {
  if (task.status === "completed") {
    return {
      task_completed: {
        taskId: task.task_id,
        result: task.result || "",
        firmwareLink: task.firmware_link || "",
      },
    };
  }
  if (task.status === "timeout") {
    return { task_timeout: { taskId: task.task_id, result: task.result || "" } };
  }
  return { task_failed: { taskId: task.task_id, result: task.result || "" } };
}

/**
 * 人工待办动作（SF 任务）：真机验证、计划裁决、转交 lead、去平台确认等。
 * 仅任务归属者可用；仅 SF 任务有远端待办。
 */
router.post("/:taskId/action", async (req, res) => {
  const session = (req as any)._session as Session | undefined;
  if (!session) return res.status(401).json({ error: "未登录" });

  const taskId = String(req.params.taskId || "");
  const task = await getTask(taskId).catch(() => null);
  if (!task || task.user_id !== session.userId) {
    return res.status(404).json({ error: "任务不存在" });
  }
  if (task.executor !== "sf") {
    return res.status(400).json({ error: "当前任务不是 SF 任务，无需人工待办操作" });
  }

  const kind = String(req.body?.kind || "") as SfActionKindInput;
  const allowed: SfActionKindInput[] = [
    "plan_accept",
    "plan_feedback",
    "plan_resume",
    "plan_review",
    "plan_hil_authorize",
    "git_accept",
    "forward_lead",
    "sync_now",
  ];
  if (!allowed.includes(kind)) {
    return res.status(400).json({ error: `不支持的动作：${kind || "(空)"}` });
  }

  try {
    const result = await handleSfAction(taskId, kind, req.body?.payload ?? {});
    if (!result.ok && !result.needMemberSession) {
      return res.status(409).json({ error: result.detail || "操作未完成", ...result });
    }
    res.json(result);
  } catch (err: any) {
    log.warn({ taskId, kind, err: err?.message }, "SF 人工待办动作失败");
    res.status(500).json({ error: err instanceof Error ? err.message : "操作失败" });
  }
});

/**
 * 页面刷新/重连后恢复运行中任务的进度推送。
 * GET /api/tasks/:taskId/stream  (SSE)
 */
router.get("/:taskId/stream", async (req, res) => {
  const session = (req as any)._session as Session | undefined;
  if (!session) return res.status(401).json({ error: "未登录" });

  const taskId = req.params.taskId;
  const task = await getTask(taskId);
  if (!task || task.user_id !== session.userId) {
    log.warn({ taskId, userId: session.userId }, "恢复任务流失败：任务不存在或无权访问");
    return res.status(404).json({ error: "任务不存在" });
  }
  log.info(
    { taskId, userId: session.userId, status: task.status, result: task.result, hasStream: getTaskStreams().has(taskId) },
    "恢复任务流请求"
  );

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  // 禁用 Nginx 缓冲，保证 SSE 实时下发
  res.setHeader("X-Accel-Buffering", "no");

  let closed = false;
  res.on("close", () => { closed = true; });
  const safeWrite = (chunk: string) => {
    if (closed || res.writableEnded) return;
    try { res.write(chunk); } catch {}
  };
  const safeEnd = () => {
    if (closed || res.writableEnded) return;
    try { res.end(); } catch {}
  };

  // 已是终态：直接回放终态帧
  if (task.status !== "pending" && task.status !== "running") {
    safeWrite(`data: ${JSON.stringify(terminalFrame(task))}\n\n`);
    safeWrite("data: [DONE]\n\n");
    safeEnd();
    return;
  }

  // 运行中但内存已无对应任务流：页面刷新/服务重启后仍能看到已落库的进度。
  // 但“没有内存流”不等于“任务已经停了”——远端 SF 任务由平台推进，
  // 本地 productjson 任务则只存在于执行它的那个进程里，两者要分开处理。
  if (!getTaskStreams().has(taskId)) {
    if (isTaskSettling(taskId)) {
      // 任务正在落库终态，稍后重连即可拿到终态，避免此刻误判
      log.info({ taskId }, "恢复任务流：任务正在落库终态，稍后重试");
      safeWrite("data: [DONE]\n\n");
      safeEnd();
      return;
    }

    const link = await getSfTaskLink(taskId).catch(() => null);
    const storedPhases: any[] = Array.isArray(task.phases) ? task.phases : [];
    const phases = [...storedPhases];
    if (link?.pending_action) {
      const step = `action_${link.pending_action}`;
      const review = Array.isArray(link.pending_payload?.review)
        ? link.pending_payload.review
        : undefined;
      const existing = phases.find((phase) => phase?.step === step);
      if (existing) {
        // 老阶段没带裁决项时补上（pending_payload 里存着，刷新后才知道要裁决什么）；
        // 文案也一并刷新成最新（例如从「需要产品取舍裁决」变成「有 5 项需要你裁决：…」）
        const label = String(link.pending_payload?.label || "").trim();
        if (label) existing.detail = label;
        if (!existing.review && review?.length) existing.review = review;
      } else {
        phases.push({
          phase_name: "等待人工",
          step,
          detail: String(link.pending_payload?.label || "需要你在平台确认"),
          ...(review?.length ? { review } : {}),
        });
      }
    }

    // 远端 SF 任务：内存流丢失只说明本进程重启过，远端可能还在跑。
    // 先向平台对账一次：拿到终态就回放终态帧；仍在跑就只回放阶段，绝不能把活任务判死。
    if (classifyNoStreamRecovery({ executor: task.executor, link }) === "remote-active") {
      // 对账最多等这么久：平台抖动时不能让刷新页面的请求一直挂着，
      // 超时后照常回放阶段，后续由轮询器继续推进。
      await Promise.race([
        pollSfLinkOnce(taskId).catch(() => {}),
        new Promise<void>((resolve) => {
          setTimeout(resolve, SF_RECONCILE_WAIT_MS).unref?.();
        }),
      ]);
      const fresh = await getTask(taskId).catch(() => null);
      if (fresh && fresh.status !== "pending" && fresh.status !== "running") {
        log.info({ taskId, status: fresh.status }, "恢复任务流：对账后远端已终态，回放终态帧");
        safeWrite(`data: ${JSON.stringify(terminalFrame(fresh))}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      log.info({ taskId, phases: phases.length }, "恢复任务流：远端仍在执行，回放已落库阶段");
      for (const phase of phases) {
        safeWrite(`data: ${JSON.stringify({ phase })}\n\n`);
      }
      safeWrite("data: [DONE]\n\n");
      safeEnd();
      return;
    }

    // 本地任务（productjson）或已无远端映射的任务：进程重启后不会再有任何东西推进它。
    // 阶段照常回放，但必须同时判终态并回写需求简报，否则任务永远停在 running：
    // 简报一直显示「软件执行中…」，对话输入框也会一直锁着。
    log.warn(
      { taskId, executor: task.executor, phases: phases.length },
      "恢复任务流：执行进程已不在，判定服务中断并置为 timeout",
    );
    for (const phase of phases) {
      safeWrite(`data: ${JSON.stringify({ phase })}\n\n`);
    }
    await updateTaskStatus(taskId, "timeout", "服务中断，任务未完成").catch(() => {});
    await syncBriefExecutionForTask(taskId, "timeout").catch(() => {});
    safeWrite(`data: ${JSON.stringify({ task_timeout: { taskId, result: "服务中断，任务未完成" } })}\n\n`);
    safeWrite("data: [DONE]\n\n");
    safeEnd();
    return;
  }

  // 先告知前端任务基础信息，再重连流（重连会回放已有阶段）
  safeWrite(`data: ${JSON.stringify({
    task: { taskId, name: task.task_name, description: task.task_description || "" },
  })}\n\n`);

  const ok = attachTaskStream(taskId, res, {
    conversationId: task.conversation_id,
    userId: task.user_id,
  });
  if (!ok) {
    safeWrite(`data: ${JSON.stringify({ error: "无法恢复任务流" })}\n\n`);
    safeEnd();
    return;
  }
  log.info({ taskId, userId: session.userId }, "已恢复任务进度流");

  const stream = getTaskStreams().get(taskId);
  stream?.donePromise?.then(() => {
    safeWrite("data: [DONE]\n\n");
    safeEnd();
    log.info({ taskId }, "任务已终态，恢复流结束");
  }).catch(() => {
    safeEnd();
  });
});

/**
 * 计划级产物上下文：任务 → SF 绑定 → 平台 delivery（含 artifacts）。
 * 平台默认不发布公网镜像（publicUrl=null），下载路径需要 sfu_ 鉴权，
 * 所以由本服务代下载后再交给浏览器。
 *
 * 这是对话页里唯一的平台往返（任务卡挂载就会调），所以按任务缓存 + 短超时：
 * 平台抖动时最多让任务卡晚 3.5s，不会像以前那样重试 4 次、每次 30s。
 */
const ARTIFACT_CACHE_TTL_MS = 60_000;
/** 空清单（任务刚完成、平台还没发布产物）只缓存很短时间，过一会儿能自动补上 */
const ARTIFACT_EMPTY_TTL_MS = 10_000;
const ARTIFACT_REQUEST_TIMEOUT_MS = 3_500;
const ARTIFACT_CACHE_MAX = 500;

async function loadPlanArtifacts(taskId: string) {
  const link = await getSfTaskLink(taskId);
  if (!link?.plan_id) return null;
  const binding = await getSfBinding(link.user_id);
  if (!binding) return null;
  const backend = await resolveSfBackend();
  const base = {
    baseUrl: backend.base_url,
    auth: workspaceAuthFrom(binding, masterKey()),
    projectId: link.project_id,
    trace: { userId: link.user_id, taskId },
  };
  const delivery = await sfRequest<{ artifacts?: unknown[] }>({
    ...base,
    path: `/web/delivery-plans/${link.plan_id}/delivery`,
    timeoutMs: ARTIFACT_REQUEST_TIMEOUT_MS,
    maxRetries: 0,
    // 读清单不落交互日志：以前每开一次对话就多一条 ~20KB 日志
    skipLog: true,
  });
  return { link, base, artifacts: mapPlanArtifacts(delivery?.artifacts) };
}

type PlanArtifactsResult = Awaited<ReturnType<typeof loadPlanArtifacts>>;

const artifactCache = new Map<string, { at: number; ttlMs: number; ctx: PlanArtifactsResult }>();
const artifactInflight = new Map<string, Promise<PlanArtifactsResult>>();

async function resolvePlanArtifacts(taskId: string): Promise<PlanArtifactsResult> {
  const hit = artifactCache.get(taskId);
  if (hit && Date.now() - hit.at < hit.ttlMs) return hit.ctx;

  const pending = artifactInflight.get(taskId);
  if (pending) return pending;

  const task = loadPlanArtifacts(taskId)
    .then((ctx) => {
      if (artifactCache.size >= ARTIFACT_CACHE_MAX) {
        const oldest = artifactCache.keys().next().value;
        if (oldest !== undefined) artifactCache.delete(oldest);
      }
      const ttlMs = ctx?.artifacts.length ? ARTIFACT_CACHE_TTL_MS : ARTIFACT_EMPTY_TTL_MS;
      artifactCache.set(taskId, { at: Date.now(), ttlMs, ctx });
      return ctx;
    })
    .finally(() => artifactInflight.delete(taskId));

  artifactInflight.set(taskId, task);
  return task;
}

/** 任务产物清单（完成态展示下载入口） */
router.get("/:taskId/artifacts", async (req, res) => {
  const session = (req as any)._session as Session | undefined;
  if (!session) return res.status(401).json({ error: "未登录" });
  const taskId = String(req.params.taskId || "");
  const task = await getTask(taskId).catch(() => null);
  if (!task || task.user_id !== session.userId) {
    return res.status(404).json({ error: "任务不存在" });
  }
  try {
    const ctx = await resolvePlanArtifacts(taskId);
    const items = (ctx?.artifacts ?? []).map((artifact) => ({
      id: artifact.id,
      name: artifact.name,
      sizeBytes: artifact.sizeBytes,
      primary: artifact.primary,
      taskIdentifier: artifact.taskIdentifier,
      downloadUrl: `/api/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifact.id)}/download`,
    }));
    res.json({ items });
  } catch (err: any) {
    log.warn({ taskId, err: err?.message }, "读取任务产物失败");
    res.status(502).json({ error: "读取平台产物失败，请稍后重试" });
  }
});

/** 产物下载代理：用 sfu_ 从平台取字节，再以附件形式给浏览器 */
router.get("/:taskId/artifacts/:artifactId/download", async (req, res) => {
  const session = (req as any)._session as Session | undefined;
  if (!session) return res.status(401).json({ error: "未登录" });
  const taskId = String(req.params.taskId || "");
  const artifactId = String(req.params.artifactId || "");
  const task = await getTask(taskId).catch(() => null);
  if (!task || task.user_id !== session.userId) {
    return res.status(404).json({ error: "任务不存在" });
  }
  try {
    const ctx = await resolvePlanArtifacts(taskId);
    const artifact = ctx?.artifacts.find((item) => item.id === artifactId);
    if (!ctx || !artifact?.downloadPath) return res.status(404).json({ error: "产物不存在或不可下载" });
    const file = await sfDownload({
      ...ctx.base,
      path: artifact.downloadPath,
      filenameHint: artifact.name,
    });
    res.setHeader("Content-Type", file.contentType || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(artifact.name || "artifact")}`,
    );
    res.setHeader("Content-Length", String(file.buffer.length));
    res.send(file.buffer);
  } catch (err: any) {
    log.warn({ taskId, artifactId, err: err?.message }, "产物下载失败");
    res.status(502).json({ error: "产物下载失败，请稍后重试" });
  }
});

export default router;
