import { Router, json } from "express";
import { requireAuth, type Session } from "../middleware";
import {
  archiveProduct,
  createProduct,
  deleteProductPermanently,
  getProduct,
  hasCompletedSfTasks,
  listProductFirmware,
  listProductPage,
  lastProductChat,
  listProducts,
  restoreProduct,
  setPrimaryBrief,
  updateProduct,
  type ProductStatus,
} from "../../db/products";
import {
  addProductImage,
  deleteProductImage,
  listProductImages,
  MAX_GALLERY_IMAGES,
  updateProductImageCaption,
} from "../../db/productImages";
import {
  normalizeImageCaption,
  parseProductImageDataUrl,
  ProductImageError,
} from "../services/productImageData";
import { listConversationsByProduct } from "../../db/conversations";
import { listHardwareProjects } from "../../db/hardware";
import { listEdaProjectsByProduct } from "../../db/edaProjects";
import { listProductDesigns } from "../../db/productOverview";
import {
  getLatestRequirementBriefByProduct,
  listProductBriefGroups,
  setRequirementBriefExecution,
} from "../../db/requirementBriefs";
import { getTask } from "../../db/tasks";
import { listProductSfArtifactsDetailed } from "../../executors/sf/artifacts";
import type { RequirementBriefRecord } from "../../db/requirementBriefs";

const router = Router();

/**
 * 异步终态（轮询器完成）不会经过 chat 的 SSE 分支，简报可能停在 running；
 * 产品页读取时按任务真实状态补一次，避免「任务已完成但页面显示执行中」。
 */
async function reconcileBriefExecution(
  brief: RequirementBriefRecord | null,
): Promise<RequirementBriefRecord | null> {
  if (!brief || brief.executionStatus !== "running" || !brief.taskId) return brief;
  const task = await getTask(brief.taskId).catch(() => null);
  if (!task || !["completed", "failed", "timeout"].includes(task.status)) return brief;
  const status = task.status as "completed" | "failed" | "timeout";
  await setRequirementBriefExecution(brief.id, brief.taskId, status).catch(() => {});
  return { ...brief, executionStatus: status };
}

// 产品图片以 data URL 提交（单图 ≤2MB，base64 约 2.7MB），
// 因此产品接口单独放宽 JSON 请求体上限；app 级默认解析器已跳过 /api/products。
router.use(json({ limit: "4mb" }));
router.use(requireAuth);

router.get("/", async (req, res) => {
  const session = (req as any)._session as Session;
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listProducts(session.userId));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品列表失败" });
  }
});

router.post("/", async (req, res) => {
  const session = (req as any)._session as Session;
  const name = String(req.body?.name ?? "").trim();
  const brief = String(req.body?.brief ?? "").trim();
  const templateId =
    req.body?.templateId == null || req.body.templateId === ""
      ? null
      : Number(req.body.templateId);
  if (!name && !brief && !templateId) {
    return res.status(400).json({ error: "产品名称或产品简报不能为空" });
  }
  try {
    // 创建时可选自带封面（data URL）；不传则由服务端从内置封面里随机取一张
    const cover = req.body?.coverDataUrl
      ? parseProductImageDataUrl(req.body.coverDataUrl)
      : null;
    const product = await createProduct(session.userId, {
      name,
      brief,
      templateId,
      cover,
    });
    res.status(201).json(product);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "创建产品失败" });
  }
});

router.get("/last-chat", async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await lastProductChat(((req as any)._session as Session).userId));
  } catch (err) {
    next(err);
  }
});

router.get("/page", async (req, res) => {
  const session = (req as any)._session as Session;
  const statusRaw = String(req.query.status ?? "active");
  const status: ProductStatus | "all" =
    statusRaw === "archived" || statusRaw === "all" ? statusRaw : "active";
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await listProductPage(session.userId, {
        page: Number(req.query.page) || 1,
        pageSize: Number(req.query.pageSize) || 9,
        keyword: String(req.query.keyword ?? ""),
        status,
      }),
    );
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品列表失败" });
  }
});

router.post("/:id/restore", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const restored = await restoreProduct(session.userId, id);
    if (!restored) return res.status(404).json({ error: "产品不存在" });
    res.json({ restored: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "恢复产品失败" });
  }
});

router.delete("/:id/permanent", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const deleted = await deleteProductPermanently(session.userId, id);
    if (!deleted) return res.status(404).json({ error: "产品不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "删除产品失败" });
  }
});

router.get("/:id/images", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    res.setHeader("Cache-Control", "no-store");
    res.json({ images: await listProductImages(id) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品图片失败" });
  }
});

/** 上传封面图 / 产品图：body = { dataUrl, role: "cover"|"gallery", caption? } */
router.post("/:id/images", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    if (product.status === "archived") {
      return res.status(409).json({ error: "产品已归档，恢复后才能上传图片。" });
    }

    const roleRaw = String(req.body?.role ?? "gallery");
    if (roleRaw !== "cover" && roleRaw !== "gallery") {
      return res.status(400).json({ error: "图片用途只能是封面图或产品图" });
    }
    const role = roleRaw;
    const parsed = parseProductImageDataUrl(req.body?.dataUrl);
    if (role === "gallery") {
      const current = await listProductImages(id);
      const count = current.filter((image) => image.role === "gallery").length;
      if (count >= MAX_GALLERY_IMAGES) {
        return res
          .status(409)
          .json({ error: `产品图最多添加 ${MAX_GALLERY_IMAGES} 张，请先删除不需要的图片。` });
      }
    }

    const image = await addProductImage(session.userId, id, {
      role,
      mime: parsed.mime,
      buffer: parsed.buffer,
      caption: normalizeImageCaption(req.body?.caption),
    });
    res.status(201).json({
      image,
      images: await listProductImages(id),
    });
  } catch (err: any) {
    const status = err instanceof ProductImageError ? 400 : 500;
    res.status(status).json({
      error: err?.message || "上传图片失败",
    });
  }
});

/** 修改图片说明（封面图也可以有说明，但通常留空） */
router.patch("/:id/images/:imageId", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  const imageId = parseInt(req.params.imageId as string, 10);
  if (isNaN(id) || isNaN(imageId)) {
    return res.status(400).json({ error: "无效的产品图片ID" });
  }
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    if (product.status === "archived") {
      return res.status(409).json({ error: "产品已归档，恢复后才能修改图片。" });
    }
    const ok = await updateProductImageCaption(
      session.userId,
      id,
      imageId,
      normalizeImageCaption(req.body?.caption),
    );
    if (!ok) return res.status(404).json({ error: "图片不存在" });
    res.json({ images: await listProductImages(id) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "保存图片说明失败" });
  }
});

router.delete("/:id/images/:imageId", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  const imageId = parseInt(req.params.imageId as string, 10);
  if (isNaN(id) || isNaN(imageId)) {
    return res.status(400).json({ error: "无效的产品图片ID" });
  }
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    if (product.status === "archived") {
      return res.status(409).json({ error: "产品已归档，恢复后才能删除图片。" });
    }
    const deleted = await deleteProductImage(session.userId, id, imageId);
    if (!deleted) return res.status(404).json({ error: "图片不存在" });
    res.json({ images: await listProductImages(id) });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "删除图片失败" });
  }
});

/**
 * 产品详情：只返回本地数据（对话 / 硬件项目 / 本地固件与 JSON / 简报 / 图片）。
 * 平台 SF 产物要打外部接口，已拆到 GET /:id/sf-artifacts 按需拉取。
 */
router.get("/:id", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    const [
      conversations,
      activeDesigns,
      archivedDesigns,
      firmwareArtifacts,
      requirementBrief,
      briefs,
      images,
      sfFirmwareReady,
    ] = await Promise.all([
      listConversationsByProduct(session.userId, id),
      listHardwareProjects(session.userId, "active", id),
      listHardwareProjects(session.userId, "archived", id),
      listProductFirmware(session.userId, id),
      getLatestRequirementBriefByProduct(id, session.userId),
      listProductBriefGroups(id, session.userId, product.primary_brief_id),
      listProductImages(id),
      hasCompletedSfTasks(session.userId, id),
    ]);
    const hardwareProjects = [...activeDesigns, ...archivedDesigns].sort(
      (a, b) => b.updated_at.localeCompare(a.updated_at),
    );
    const currentBrief = await reconcileBriefExecution(requirementBrief);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      product,
      conversations,
      hardwareProjects,
      firmwareArtifacts,
      // 平台固件产物按需拉取，这里只给一个廉价的「是否存在」标记给阶段徽标用
      sfFirmwareReady,
      requirementBrief: currentBrief
        ? {
            id: currentBrief.id,
            taskName: currentBrief.brief.taskName,
            status: currentBrief.status,
            executionStatus: currentBrief.executionStatus,
            summary: currentBrief.brief.summary,
            updatedAt: currentBrief.updatedAt,
          }
        : null,
      briefs,
      images,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品失败" });
  }
});

/**
 * 产品页首屏聚合：产品 + 简报分组 + 硬件设计摘要 + 成果文件 + EDA 工程。
 * 子页（对话 / 固件 / 硬件 / 本地工程）仍使用 GET /:id，避免把重数据带进每个页面。
 */
router.get("/:id/overview", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    res.setHeader("Cache-Control", "no-store");
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    const [
      conversations,
      activeDesigns,
      archivedDesigns,
      firmwareArtifacts,
      briefs,
      designs,
      edaRows,
      images,
      sfFirmwareReady,
    ] = await Promise.all([
      listConversationsByProduct(session.userId, id),
      listHardwareProjects(session.userId, "active", id),
      listHardwareProjects(session.userId, "archived", id),
      listProductFirmware(session.userId, id),
      listProductBriefGroups(id, session.userId, product.primary_brief_id),
      listProductDesigns(session.userId, id),
      listEdaProjectsByProduct(session.userId, id),
      listProductImages(id),
      hasCompletedSfTasks(session.userId, id),
    ]);
    const hardwareProjects = [...activeDesigns, ...archivedDesigns].sort(
      (a, b) => b.updated_at.localeCompare(a.updated_at),
    );
    const edaProjects = edaRows.map((row) => ({
      id: String(row.id),
      name: row.name,
      deviceId: row.device_id,
      productId: row.product_id,
      autoApply: Number(row.auto_apply) === 1,
      kicadVersion: row.kicad_version,
      counts: {
        sheets: Number(row.sheet_count || 0),
        components: Number(row.component_count || 0),
        nets: Number(row.net_count || 0),
      },
      lastOpenedAt: row.last_opened_at,
      createdAt: row.created_at,
    }));
    res.json({
      product,
      conversations,
      hardwareProjects,
      firmwareArtifacts,
      sfFirmwareReady,
      briefs,
      designs,
      edaProjects,
      images,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品概览失败" });
  }
});

/**
 * 「软件固件」页按需拉取平台的 SF 计划交付产物。
 * 与详情/概览接口分开：平台慢只影响这一块列表，不拖住产品页、对话、硬件页首屏。
 * 内部有 60s 缓存 + 3.5s 短超时 + 并发，?refresh=1 可强制刷新。
 */
router.get("/:id/sf-artifacts", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    const result = await listProductSfArtifactsDetailed(session.userId, id, {
      force: String(req.query.refresh ?? "") === "1",
    });
    res.setHeader("Cache-Control", "no-store");
    res.json({ artifacts: result.items, failed: result.failed });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载平台交付产物失败" });
  }
});

/** 多对话 → 多需求简报：返回分组结果，供产品页「主需求 / 变更 / 待确认 / 历史」展示 */
router.get("/:id/briefs", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const product = await getProduct(session.userId, id);
    if (!product) return res.status(404).json({ error: "产品不存在" });
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await listProductBriefGroups(id, session.userId, product.primary_brief_id),
    );
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载需求简报失败" });
  }
});

/** 指定主需求简报；briefId 传 null/空 表示恢复默认（最早确认的一份） */
router.post("/:id/primary-brief", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  const raw = req.body?.briefId;
  const briefId =
    raw === undefined || raw === null || raw === ""
      ? null
      : String(raw).trim().slice(0, 64);
  try {
    const existing = await getProduct(session.userId, id);
    if (!existing) return res.status(404).json({ error: "产品不存在" });
    if (existing.status === "archived") {
      return res
        .status(409)
        .json({ error: "产品已归档，仅支持查看，不能修改主需求。" });
    }
    const ok = await setPrimaryBrief(session.userId, id, briefId);
    if (!ok) return res.status(404).json({ error: "产品不存在" });
    res.json({ ok: true, primaryBriefId: briefId });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "设置主需求失败" });
  }
});

router.put("/:id", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const existing = await getProduct(session.userId, id);
    if (!existing) return res.status(404).json({ error: "产品不存在" });
    if (
      existing.status === "archived" &&
      (req.body?.name !== undefined || req.body?.brief !== undefined)
    ) {
      return res.status(409).json({
        error: "产品已归档，仅支持查看或恢复，不能修改产品内容。",
      });
    }
    const product = await updateProduct(session.userId, id, {
      name: req.body?.name !== undefined ? String(req.body.name) : undefined,
      brief:
        req.body?.brief !== undefined
          ? String(req.body.brief ?? "")
          : undefined,
      status: req.body?.status,
    });
    res.json(product);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "保存产品失败" });
  }
});

router.delete("/:id", async (req, res) => {
  const session = (req as any)._session as Session;
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const archived = await archiveProduct(session.userId, id);
    if (!archived) return res.status(404).json({ error: "产品不存在" });
    res.json({ archived: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "归档产品失败" });
  }
});

export default router;
