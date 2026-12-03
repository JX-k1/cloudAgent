// 后台「产品封面」管理：内置/自定义封面的启停、排序、上传、删除，
// 以及给历史产品批量补随机封面。

import { Router, json } from "express";
import { requireAdmin } from "../middleware";
import {
  backfillProductCovers,
  createProductCoverPreset,
  deleteProductCoverPreset,
  listProductCoverPresets,
  updateProductCoverPreset,
} from "../../db/productCoverPresets";
import { parseProductImageDataUrl, ProductImageError } from "../services/productImageData";

const router = Router();

// 封面上传与产品图片一样以 data URL 提交（前端压到 2MB 以内）
router.use(json({ limit: "4mb" }));
router.use(requireAdmin);

router.get("/", async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json({ presets: await listProductCoverPresets() });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品封面失败" });
  }
});

/** 上传自定义封面：body = { dataUrl, label? } */
router.post("/", async (req, res) => {
  try {
    const parsed = parseProductImageDataUrl(req.body?.dataUrl);
    const preset = await createProductCoverPreset({
      label: req.body?.label == null ? null : String(req.body.label),
      mime: parsed.mime,
      buffer: parsed.buffer,
    });
    res.status(201).json({ preset });
  } catch (err: any) {
    const status = err instanceof ProductImageError ? 400 : 500;
    res.status(status).json({ error: err?.message || "上传封面失败" });
  }
});

/** 给还没有封面的产品批量补随机封面（老产品用） */
router.post("/backfill", async (_req, res) => {
  try {
    res.json(await backfillProductCovers());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "补封面失败" });
  }
});

router.patch("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "无效的封面 ID" });
  }
  try {
    const preset = await updateProductCoverPreset(id, {
      ...(req.body?.label !== undefined ? { label: String(req.body.label ?? "") } : {}),
      ...(req.body?.enabled !== undefined ? { enabled: Boolean(req.body.enabled) } : {}),
      ...(req.body?.sortOrder !== undefined ? { sortOrder: Number(req.body.sortOrder) } : {}),
    });
    if (!preset) return res.status(404).json({ error: "封面不存在" });
    res.json({ preset });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "保存封面失败" });
  }
});

router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "无效的封面 ID" });
  }
  try {
    const deleted = await deleteProductCoverPreset(id);
    if (!deleted) return res.status(404).json({ error: "封面不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "删除封面失败" });
  }
});

export default router;
