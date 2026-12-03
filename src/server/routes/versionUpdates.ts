import { Router } from "express";
import { requireAdmin, requireAuth, type Session } from "../middleware";
import {
  acknowledgeVersion,
  createVersionUpdate,
  deleteVersionUpdate,
  getLatestPublishedVersion,
  getVersionUpdateById,
  hasAcknowledgedVersion,
  listVersionUpdates,
  updateVersionUpdate,
  type VersionUpdateInput,
} from "../../db/versionUpdates";

/** 普通用户：查询当前版本 + 是否需要弹一次提醒 + 标记已提醒 */
export const versionUpdateRouter = Router();

versionUpdateRouter.get("/current", requireAuth, async (req, res) => {
  try {
    const session = (req as any)._session as Session;
    const current = await getLatestPublishedVersion();
    res.setHeader("Cache-Control", "no-store");
    if (!current) {
      return res.json({ current: null, shouldRemind: false });
    }
    const acknowledged = await hasAcknowledgedVersion(session.userId, current.id);
    res.json({
      current,
      shouldRemind: !!current.remind_active && !acknowledged,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载版本更新失败" });
  }
});

versionUpdateRouter.post("/:id/ack", requireAuth, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的版本ID" });

  try {
    const session = (req as any)._session as Session;
    const row = await getVersionUpdateById(id);
    if (!row) return res.status(404).json({ error: "版本更新不存在" });
    await acknowledgeVersion(session.userId, id);
    res.json({ acknowledged: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "记录提醒状态失败" });
  }
});

/** 管理后台：版本更新信息维护 */
export const adminVersionUpdateRouter = Router();

adminVersionUpdateRouter.use(requireAdmin);

function pickPatch(body: unknown): VersionUpdateInput {
  const patch: VersionUpdateInput = {};
  if (!body || typeof body !== "object") return patch;
  const input = body as Record<string, unknown>;
  if ("version" in input) patch.version = String(input.version ?? "");
  if ("title" in input) patch.title = String(input.title ?? "");
  if ("content" in input) patch.content = String(input.content ?? "");
  if ("publishedAt" in input) {
    patch.publishedAt =
      input.publishedAt === null ? null : String(input.publishedAt ?? "");
  }
  if ("remindFrom" in input) {
    patch.remindFrom =
      input.remindFrom === null ? null : String(input.remindFrom ?? "");
  }
  if ("remindUntil" in input) {
    patch.remindUntil =
      input.remindUntil === null ? null : String(input.remindUntil ?? "");
  }
  if ("enabled" in input) patch.enabled = input.enabled === true;
  return patch;
}

adminVersionUpdateRouter.get("/", async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listVersionUpdates());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载版本更新列表失败" });
  }
});

adminVersionUpdateRouter.post("/", async (req, res) => {
  try {
    const item = await createVersionUpdate(pickPatch(req.body));
    res.status(201).json(item);
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "该版本号已存在" });
    }
    res.status(400).json({ error: err?.message || "保存版本更新失败" });
  }
});

adminVersionUpdateRouter.put("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的版本ID" });

  const patch = pickPatch(req.body);
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: "没有需要更新的内容" });
  }

  try {
    const existing = await getVersionUpdateById(id);
    if (!existing) return res.status(404).json({ error: "版本更新不存在" });
    await updateVersionUpdate(id, patch);
    res.json(await getVersionUpdateById(id));
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "该版本号已存在" });
    }
    res.status(400).json({ error: err?.message || "保存版本更新失败" });
  }
});

adminVersionUpdateRouter.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的版本ID" });
  try {
    const deleted = await deleteVersionUpdate(id);
    if (!deleted) return res.status(404).json({ error: "版本更新不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "删除版本更新失败" });
  }
});
