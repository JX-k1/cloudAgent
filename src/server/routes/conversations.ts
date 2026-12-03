import { Router } from "express";
import { requireAuth, saveSession } from "../middleware";
import type { Session } from "../middleware";
import {
  listConversations,
  createConversation,
  deleteConversation,
  getMessages,
  getConversation,
  updateConversationChip,
  updateConversationProduct,
} from "../../db";
import { getProduct, touchProduct } from "../../db/products";
import {
  cacheMessages,
  getCachedMessages,
  invalidateMessages,
  invalidateConversationList,
} from "../../redis";

const router = Router();

router.use(requireAuth);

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

    let msgs = await getCachedMessages(session.userId, id);
    if (msgs && msgs.length > 0 && msgs[0].id == null) {
      msgs = null;
    }
    if (!msgs) {
      const rows = await getMessages(id);
      msgs = rows.map((r) => ({ id: r.id, role: r.role, content: r.content }));
      if (msgs.length) {
        await cacheMessages(session.userId, id, msgs);
      }
    }
    res.json(msgs);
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
    const moduleChipId = req.body.moduleChipId ? parseInt(req.body.moduleChipId, 10) : undefined;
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
      moduleChipId || null,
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

router.put("/:id/chip", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });
  const raw = req.body?.moduleChipId;
  const moduleChipId = raw == null || raw === "" ? null : parseInt(String(raw), 10);
  if (moduleChipId !== null && isNaN(moduleChipId)) {
    return res.status(400).json({ error: "无效的芯片ID" });
  }
  try {
    const conv = await getConversation(session.userId, id);
    if (!conv) return res.status(404).json({ error: "对话不存在" });
    if (conv.product_id) {
      const owner = await getProduct(session.userId, conv.product_id);
      if (owner?.status === "archived") {
        return res.status(409).json({
          error: "产品已归档，仅支持查看，不能修改对话。请先恢复产品。",
        });
      }
    }
    await updateConversationChip(session.userId, id, moduleChipId);
    invalidateConversationList(session.userId);
    if (conv.product_id) await touchProduct(conv.product_id);
    res.json(await getConversation(session.userId, id));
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
