import { Router } from "express";
import { requireAuth } from "../middleware";
import type { Session } from "../middleware";
import { getTask, updateTaskStatus } from "../../db";
import { attachTaskStream, getTaskStreams, isTaskSettling } from "../../ws";
import { createChildLogger } from "../../logger";

const log = createChildLogger("tasks");
const router = Router();

router.use(requireAuth);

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
    const frame =
      task.status === "completed"
        ? { task_completed: { taskId, result: task.result || "", firmwareLink: task.firmware_link || "" } }
        : task.status === "timeout"
        ? { task_timeout: { taskId, result: task.result || "" } }
        : { task_failed: { taskId, result: task.result || "" } };
    safeWrite(`data: ${JSON.stringify(frame)}\n\n`);
    safeWrite("data: [DONE]\n\n");
    safeEnd();
    return;
  }

  // 运行中但内存已无对应任务流：服务中断/流已丢失，判定为超时，避免前端反复重连
  if (!getTaskStreams().has(taskId)) {
    if (isTaskSettling(taskId)) {
      // 任务正在落库终态，稍后重连即可拿到终态，避免此刻误判
      log.info({ taskId }, "恢复任务流：任务正在落库终态，稍后重试");
      safeWrite("data: [DONE]\n\n");
      safeEnd();
      return;
    }
    log.warn({ taskId }, "恢复任务流：内存无任务流，判定服务中断并置为 timeout");
    await updateTaskStatus(taskId, "timeout", "服务中断，任务未完成").catch(() => {});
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

export default router;
