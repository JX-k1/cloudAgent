import { briefOutcome } from "../services/briefOutcome";
import { briefStage } from "../services/briefProgress";
import { getConversationBriefState } from "../../db/requirementBriefs";
import { Router } from "express";
import { requireAuth, saveSession } from "../middleware";
import type { Session } from "../middleware";
import {
  listConversations,
  createConversation,
  deleteConversation,
  getMessages,
  getConversation,
  updateConversationProduct,
} from "../../db";
import { parseMessageAttachments } from "../../db/conversations";
import { getProduct, touchProduct } from "../../db/products";
import { getTask } from "../../db/tasks";
import { getSfTaskLink } from "../../db/sfTaskLinks";
import { loadConfig } from "../../config";
import { stripInternalLinks, workbenchTaskLink } from "../../executors/sf/mapping";
import {
  cacheMessages,
  getCachedMessages,
  invalidateMessages,
  invalidateConversationList,
} from "../../redis";

const router = Router();

router.use(requireAuth);

type MessageRowLike = { id?: number; role: string; content: string };

/** SF 任务的公网深链（计划优先，其次独立工作项） */
function taskDeepLink(link: any, base: string): string {
  if (!link) return "";
  if (link.plan_id) return workbenchTaskLink(base, "plans", link.plan_id, link.project_id);
  if (link.issue_id) return workbenchTaskLink(base, "issues", link.issue_id, link.project_id);
  return "";
}

/**
 * 历史里的任务卡只存了派发时的快照（phases 为空），页面刷新后会显示“等待任务开始…”。
 * 这里用 `tasks.phases`（阶段已增量落库）与 SF 的 `pending_action` 补偿，
 * 保证刷新后仍能看到进度、且待办按钮（验收/授权/裁决）能出现。
 *
 * 消息体形状：`{ type:"task_progress", task:{ taskId, name, status, ... }, phases:[] }`。
 */
export async function hydrateTaskMessages<T extends MessageRowLike>(msgs: T[]): Promise<T[]> {
  const parsed = msgs.map((m) => {
    try {
      const data = JSON.parse(m.content);
      const taskId = data?.task?.taskId ?? data?.taskId;
      return data && data.type === "task_progress" && typeof taskId === "string" ? { data, taskId } : null;
    } catch {
      return null;
    }
  });
  const taskIds = Array.from(new Set(parsed.filter(Boolean).map((hit) => hit!.taskId)));
  if (!taskIds.length) return msgs;

  const sfCfg = loadConfig().sf;
  const linksBase = sfCfg.publicBase || sfCfg.base;

  const hydrated = new Map<string, { task: any; link: any }>();
  await Promise.all(
    taskIds.map(async (taskId) => {
      const [task, link] = await Promise.all([
        getTask(taskId).catch(() => null),
        getSfTaskLink(taskId).catch(() => null),
      ]);
      if (task) hydrated.set(taskId, { task, link });
    }),
  );

  return msgs.map((m, index) => {
    const hit = parsed[index];
    if (!hit) {
      // 旧版任务卡后的固定收尾语按已落库终态纠正，不改写用户消息和普通回复。
      const previous = parsed[index - 1];
      if (previous && m.role === "ai" && /^已按确认的计划执行，任务已结束。(?:\n|$)/.test(m.content)) {
        const task = hydrated.get(previous.taskId)?.task;
        if (task) return { ...m, content: briefOutcome(task.status, stripInternalLinks(task.result || "")) };
      }
      return m;
    }
    const { data, taskId } = hit;
    const row = hydrated.get(taskId);
    if (!row) return m;
    const { task, link } = row;

    let phases: any[] = Array.isArray(task.phases) ? task.phases : [];
    if (!phases.length && Array.isArray(data.phases)) phases = data.phases;
    // 阶段帧尚未落库但 SF 侧仍挂着待办：补一条“等待人工”，保证卡片按钮可用
    if (link?.pending_action) {
      const step = `action_${link.pending_action}`;
      if (!phases.some((phase) => phase?.step === step)) {
        phases = [
          ...phases,
          {
            phase_name: "等待人工",
            step,
            detail: String(link.pending_payload?.label || "需要你在平台确认"),
          },
        ];
      }
    }

    const stillActive = link?.poll_state !== "done";
    const status =
      task.status === "pending" && phases.length && stillActive ? "running" : task.status || data.task?.status;
    const result = (() => {
      let text = stripInternalLinks(task.result ?? data.task?.result ?? "");
      const deepLink = taskDeepLink(link, linksBase);
      if (deepLink && !text.includes(deepLink)) text = `${text}\n平台任务：${deepLink}`.trim();
      return text;
    })();
    const firmwareLink = task.firmware_link ?? data.task?.firmwareLink ?? "";
    return {
      ...m,
      content: JSON.stringify({
        ...data,
        task: { ...(data.task ?? {}), taskId, status, result, firmwareLink },
        status,
        result,
        firmwareLink,
        phases,
      }),
    };
  });
}

router.get("/", async (req, res) => {
  const session = (req as any)._session!;
  try {
    const list = await listConversations(session.userId);
    res.json(
      list.map((c) => ({
        ...c,
        isCurrent: c.id === session.conversationId,
      }))
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id/messages", async (req, res) => {
  const session = (req as any)._session!;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });

  try {
    const conv = await getConversation(session.userId, id);
    if (!conv) return res.status(403).json({ error: "无权访问此对话" });

    // 读取历史前记录阶段，避免读到生成完成前的快照却误报已完成。
    const stage = briefStage(id);
    if (stage) res.setHeader("X-Brief-Stage", stage);
    const checkingBrief = req.query.checkBrief === "1";
    // 客户端已有等待中的快照，生成期间只返回阶段；结束后从数据库读取最终版本。
    if (checkingBrief && stage) return res.json([]);
    let msgs = checkingBrief ? null : await getCachedMessages(session.userId, id);
    if (msgs && msgs.length > 0 && msgs[0].id == null) {
      msgs = null;
    }
    if (!msgs) {
      const rows = await getMessages(id);
      msgs = rows.map((r) => ({
        id: r.id,
        role: r.role,
        content: r.content,
        // MySQL 的 JSON 列可能返回字符串，统一解析成附件数组
        attachments: parseMessageAttachments(r.attachments),
      }));
      if (msgs.length && !stage) {
        await cacheMessages(session.userId, id, msgs);
      }
    }
    const [messages, briefState] = await Promise.all([
      hydrateTaskMessages(msgs),
      msgs.some(m => m.role === "system" && m.content.includes("requirement_brief"))
        ? getConversationBriefState(id, session.userId) : null,
    ]);
    const confirmed = briefState?.confirmed;
    if (confirmed) {
      for (const message of messages) {
        if (message.role !== "system" || !message.content.includes("requirement_brief")) continue;
        try {
          const data = JSON.parse(message.content);
          if (data.type === "requirement_brief" && data.brief?.id === confirmed.id) {
            if (briefState.recovery) data.recovery = briefState.recovery;
            if (confirmed.productId === conv.product_id && !confirmed.projectId &&
                (confirmed.executionStatus === "completed" || confirmed.executionStatus === "running")) {
              data.softwareTaskId = confirmed.taskId;
            }
            message.content = JSON.stringify(data);
          }
        } catch { /* 旧的纯文本系统消息 */ }
      }
    }
    res.json(messages);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/:id/select", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });

  try {
    const conv = await getConversation(session.userId, id);
    if (!conv) return res.status(403).json({ error: "无权访问此对话" });

    session.conversationId = id;
    const token = req.headers["x-auth-token"] as string;
    saveSession(token, session);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  const session = (req as any)._session as Session;
  try {
    const productId = req.body.productId ? parseInt(req.body.productId, 10) : undefined;
    if (productId) {
      const product = await getProduct(session.userId, productId);
      if (!product) return res.status(404).json({ error: "产品不存在" });
      if (product.status === "archived") {
        return res.status(409).json({
          error: "产品已归档，仅支持查看，不能新建对话。请先恢复产品。",
        });
      }
    }
    const conv = await createConversation(
      session.userId,
      undefined,
      productId || null,
    );
    session.conversationId = conv.id;
    const token = req.headers["x-auth-token"] as string;
    saveSession(token, session);
    invalidateConversationList(session.userId);
    if (productId) await touchProduct(productId);
    res.json(conv);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id/product", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });
  const raw = req.body?.productId;
  const productId = raw == null || raw === "" ? null : parseInt(String(raw), 10);
  if (productId !== null && isNaN(productId)) {
    return res.status(400).json({ error: "无效的产品ID" });
  }
  try {
    const conv = await getConversation(session.userId, id);
    if (!conv) return res.status(404).json({ error: "对话不存在" });
    if (conv.product_id) {
      const owner = await getProduct(session.userId, conv.product_id);
      if (owner?.status === "archived") {
        return res.status(409).json({
          error: "产品已归档，仅支持查看，不能移动对话。请先恢复产品。",
        });
      }
    }
    if (productId) {
      const product = await getProduct(session.userId, productId);
      if (!product) return res.status(404).json({ error: "产品不存在" });
      if (product.status === "archived") {
        return res.status(409).json({
          error: "产品已归档，仅支持查看，不能把对话移入该产品。请先恢复产品。",
        });
      }
    }
    await updateConversationProduct(session.userId, id, productId);
    invalidateConversationList(session.userId);
    if (productId) await touchProduct(productId);
    res.json(await getConversation(session.userId, id));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });

  try {
    const deleted = await deleteConversation(session.userId, id);
    if (deleted) {
      invalidateMessages(session.userId, id);
      invalidateConversationList(session.userId);
      if (session.conversationId === id) {
        session.conversationId = null;
        const token = req.headers["x-auth-token"] as string;
        saveSession(token, session);
      }
    }
    res.json({ deleted });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
