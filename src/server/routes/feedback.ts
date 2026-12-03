import { Router } from "express";
import { requireAuth } from "../middleware";
import {
  upsertFeedback,
  deleteFeedback,
  getFeedbackBatch,
  getMessageById,
  getConversation,
} from "../../db";

const router = Router();

router.use(requireAuth);

router.put("/:messageId", async (req, res) => {
  const session = (req as any)._session!;
  const messageId = parseInt(req.params.messageId as string, 10);
  if (isNaN(messageId)) return res.status(400).json({ error: "无效的消息ID" });

  const { rating, comment } = req.body;
  if (rating !== 1 && rating !== -1) return res.status(400).json({ error: "rating 须为 1 或 -1" });

  try {
    const msg = await getMessageById(messageId);
    if (!msg) return res.status(404).json({ error: "消息不存在" });
    const conv = await getConversation(session.userId, msg.conversation_id);
    if (!conv) return res.status(403).json({ error: "无权操作此消息" });

    await upsertFeedback(messageId, session.userId, rating, comment || undefined);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:messageId", async (req, res) => {
  const session = (req as any)._session!;
  const messageId = parseInt(req.params.messageId as string, 10);
  if (isNaN(messageId)) return res.status(400).json({ error: "无效的消息ID" });

  try {
    const msg = await getMessageById(messageId);
    if (!msg) return res.status(404).json({ error: "消息不存在" });
    const conv = await getConversation(session.userId, msg.conversation_id);
    if (!conv) return res.status(403).json({ error: "无权操作此消息" });

    await deleteFeedback(messageId, session.userId);
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/batch", async (req, res) => {
  const session = (req as any)._session!;
  const ids = (req.query.ids as string || "").split(",").map(Number).filter((n) => !isNaN(n));
  if (!ids.length) return res.json({});

  try {
    const map = await getFeedbackBatch(ids, session.userId);
    const obj: Record<number, { rating: number; comment: string | null }> = {};
    for (const [mid, fb] of map) {
      obj[mid] = { rating: fb.rating, comment: fb.comment };
    }
    res.json(obj);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
