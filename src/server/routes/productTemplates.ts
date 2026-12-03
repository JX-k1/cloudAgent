import { Router, json } from "express";
import { requireAdmin } from "../middleware";
import {
  buildProductTemplateSnapshot,
  createProductTemplate,
  deleteProductTemplate,
  getProductTemplateById,
  getProductTemplateTrend,
  getPublishedProductTemplate,
  listAllProductTemplates,
  listProductTemplates,
  listProductTemplateVersions,
  recordProductTemplateVersion,
  updateProductTemplate,
  type ProductTemplateInput,
} from "../../db/productTemplates";
import {
  addTemplateMedia,
  pruneOrphanTemplateMedia,
} from "../../db/productTemplateMedia";
import {
  parseProductImageDataUrl,
  ProductImageError,
} from "../services/productImageData";
import { getProductById, listProductFirmware } from "../../db/products";
import { listProductDesigns } from "../../db/productOverview";
import {
  assertTemplatePublishable,
  buildTemplateChecks,
  draftFromProduct,
  findDuplicateName,
  generateTemplateDraft,
} from "../services/templateDraft";

const router = Router();

// 模板图片以 data URL 上传（单图 ≤2MB，base64 约 2.7MB），单独放宽 JSON 请求体；
// app 级默认解析器已跳过 /api/product-templates 前缀（默认 100KB 会直接 413）。
router.use(json({ limit: "4mb" }));

function pickStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? "").trim()).filter(Boolean);
  }
  return String(value ?? "")
    .split(/\r?\n|,|，/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function pickInput(body: unknown): ProductTemplateInput {
  const input: ProductTemplateInput = {};
  if (!body || typeof body !== "object") return input;
  const raw = body as Record<string, unknown>;
  if ("name" in raw) input.name = String(raw.name ?? "");
  if ("icon" in raw) input.icon = String(raw.icon ?? "");
  if ("tag" in raw) input.tag = raw.tag == null ? null : String(raw.tag);
  if ("category" in raw) input.category = raw.category == null ? null : String(raw.category);
  if ("scope" in raw) input.scope = raw.scope as ProductTemplateInput["scope"];
  if ("productFamily" in raw) {
    input.productFamily = raw.productFamily == null ? null : String(raw.productFamily);
  }
  if ("capabilities" in raw) {
    input.capabilities = Array.isArray(raw.capabilities)
      ? raw.capabilities.map(String)
      : String(raw.capabilities ?? "")
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean);
  }
  if ("constraints" in raw) {
    input.constraints =
      raw.constraints && typeof raw.constraints === "object" && !Array.isArray(raw.constraints)
        ? (raw.constraints as Record<string, unknown>)
        : {};
  }
  if ("brief" in raw) {
    input.brief =
      raw.brief && typeof raw.brief === "object" && !Array.isArray(raw.brief)
        ? (raw.brief as Record<string, unknown>)
        : {};
  }
  if ("hardwareSpec" in raw) {
    input.hardwareSpec =
      raw.hardwareSpec && typeof raw.hardwareSpec === "object" && !Array.isArray(raw.hardwareSpec)
        ? (raw.hardwareSpec as Record<string, unknown>)
        : {};
  }
  if ("deliverables" in raw) {
    input.deliverables = Array.isArray(raw.deliverables)
      ? raw.deliverables
      : String(raw.deliverables ?? "")
          .split(/[,，]/)
          .map((item) => item.trim())
          .filter(Boolean);
  }
  if ("questions" in raw) {
    input.questions = Array.isArray(raw.questions)
      ? raw.questions
      : String(raw.questions ?? "")
          .split(/\n/)
          .map((item) => item.trim())
          .filter(Boolean);
  }
  if ("difficulty" in raw) {
    input.difficulty = raw.difficulty as ProductTemplateInput["difficulty"];
  }
  if ("estimatedMinutes" in raw) {
    input.estimatedMinutes =
      raw.estimatedMinutes == null || raw.estimatedMinutes === ""
        ? null
        : Number(raw.estimatedMinutes);
  }
  if ("version" in raw) input.version = Number(raw.version);
  if ("status" in raw) input.status = raw.status as ProductTemplateInput["status"];
  if ("referenceMode" in raw) {
    input.referenceMode = raw.referenceMode as ProductTemplateInput["referenceMode"];
  }
  if ("description" in raw) {
    input.description = raw.description == null ? null : String(raw.description);
  }
  if ("categoryLabel" in raw) {
    input.categoryLabel =
      raw.categoryLabel == null ? null : String(raw.categoryLabel);
  }
  if ("coverUrl" in raw) {
    input.coverUrl = raw.coverUrl == null ? null : String(raw.coverUrl);
  }
  if ("highlights" in raw) input.highlights = pickStringArray(raw.highlights);
  if ("acceptance" in raw) input.acceptance = pickStringArray(raw.acceptance);
  if ("tags" in raw) input.tags = pickStringArray(raw.tags);
  if ("gallery" in raw) {
    input.gallery = Array.isArray(raw.gallery)
      ? (raw.gallery as Array<{ url: string; caption?: string }>)
      : [];
  }
  if ("faq" in raw) {
    input.faq = Array.isArray(raw.faq)
      ? (raw.faq as Array<{ q: string; a: string }>)
      : [];
  }
  if ("author" in raw) {
    input.author = raw.author == null ? null : String(raw.author);
  }
  if ("demoProductId" in raw) {
    input.demoProductId =
      raw.demoProductId == null || raw.demoProductId === ""
        ? null
        : Number(raw.demoProductId);
  }
  if ("prompt" in raw) input.prompt = String(raw.prompt ?? "");
  if ("moduleChipId" in raw) {
    input.moduleChipId =
      raw.moduleChipId == null || raw.moduleChipId === ""
        ? null
        : Number(raw.moduleChipId);
  }
  if ("sortOrder" in raw) input.sortOrder = Number(raw.sortOrder);
  if ("enabled" in raw) input.enabled = raw.enabled === true;
  return input;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 模板详情页的示例产物：只暴露图片、指标与固件数量，不暴露用户隐私字段 */
async function buildDemoProduct(demoProductId: number | null) {
  if (!demoProductId) return null;
  const product = await getProductById(demoProductId).catch(() => null);
  if (!product) return null;
  const [designs, firmware] = await Promise.all([
    listProductDesigns(product.user_id, product.id).catch(() => []),
    listProductFirmware(product.user_id, product.id).catch(() => []),
  ]);
  const items = designs
    .filter((design) => design.files?.pcb || design.files?.schematic)
    .slice(0, 3)
    .map((design) => ({
      projectName: design.projectName,
      revision: design.revision,
      pcb: design.files?.pcb || null,
      schematic: design.files?.schematic || null,
      parts: design.componentCount ?? design.metrics?.parts ?? null,
      drcErrors: design.metrics?.drcErrors ?? null,
      board: design.board,
    }));
  return {
    productId: product.id,
    name: product.name,
    designs: items,
    firmwareCount: firmware.length,
  };
}

/**
 * 模板图片公开读取由 /api/product-templates/media 独立路由提供（见 productTemplateMedia.ts），
 * 这里只保留管理员上传入口。
 */

/** 管理员上传模板封面图 / 样例图：body = { dataUrl }，返回 { url } */
router.post("/media", requireAdmin, async (req, res) => {
  try {
    const parsed = parseProductImageDataUrl(req.body?.dataUrl);
    const asset = await addTemplateMedia(parsed.mime, parsed.buffer);
    // 顺手清理长期未被引用的旧图片（含之前上传后未保存的）
    void pruneOrphanTemplateMedia({ olderThanHours: 24 }).catch(() => {});
    res.status(201).json({ url: asset.url });
  } catch (err: any) {
    const status = err instanceof ProductImageError ? 400 : 500;
    res.status(status).json({ error: err?.message || "上传模板图片失败" });
  }
});

/** 首页产品模板：仅返回启用项，访客也可读取 */
router.get("/", async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listProductTemplates());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品模板失败" });
  }
});

router.get("/all", requireAdmin, async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listAllProductTemplates());
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品模板列表失败" });
  }
});

/** 导出模板为可迁移 JSON（不含 id / 统计 / 来源信息） */
router.get("/:id/export", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    const item = await getProductTemplateById(id);
    if (!item) return res.status(404).json({ error: "产品模板不存在" });
    const payload = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      template: {
        name: item.name,
        icon: item.icon,
        tag: item.tag,
        category: item.category,
        categoryLabel: item.category_label,
        scope: item.scope,
        productFamily: item.product_family,
        capabilities: asArray(item.capabilities_json),
        constraints: asObject(item.constraints_json),
        brief: asObject(item.brief_json),
        hardwareSpec: asObject(item.hardware_spec_json),
        deliverables: asArray(item.deliverables_json),
        questions: asArray(item.questions_json),
        difficulty: item.difficulty,
        estimatedMinutes: item.estimated_minutes,
        referenceMode: item.reference_mode,
        description: item.description,
        coverUrl: item.cover_url,
        highlights: asArray(item.highlights_json),
        gallery: asArray(item.gallery_json),
        acceptance: asArray(item.acceptance_json),
        faq: asArray(item.faq_json),
        tags: asArray(item.tags_json),
        author: item.author,
        demoProductId: item.demo_product_id,
        prompt: item.prompt,
        moduleChipId: item.module_chip_id,
        status: "draft",
        enabled: false,
      },
    };
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="template-${item.id}.json"`,
    );
    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "导出产品模板失败" });
  }
});

/** 导入模板 JSON：一律落库为草稿，同名自动加后缀 */
router.post("/import", requireAdmin, async (req, res) => {
  try {
    const raw = req.body?.template ?? req.body;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return res.status(400).json({ error: "导入内容必须是模板 JSON 对象" });
    }
    const input = pickInput(raw);
    input.status = "draft";
    input.enabled = false;
    input.version = 1;
    let name = String(input.name ?? "").trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: "模板 JSON 缺少 name" });
    if (await findDuplicateName(name)) name = `${name} 导入`.slice(0, 60);
    let item;
    try {
      item = await createProductTemplate({ ...input, name });
    } catch (err: any) {
      // 跨环境导入时芯片 ID 可能不存在：去掉芯片后重试一次
      if (String(err?.message ?? "").includes("芯片")) {
        item = await createProductTemplate({ ...input, name, moduleChipId: null });
      } else {
        throw err;
      }
    }
    await recordProductTemplateVersion(item);
    res.status(201).json({ template: item });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "导入产品模板失败" });
  }
});

/** 前台模板详情：仅返回启用且已发布的模板，附带同分类/同产品族的相关模板 */
router.get("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    const template = await getPublishedProductTemplate(id);
    if (!template) return res.status(404).json({ error: "产品模板不存在或未发布" });
    const all = await listProductTemplates();
    const related = all
      .filter(
        (item) =>
          item.id !== id &&
          ((template.category && item.category === template.category) ||
            (template.product_family &&
              item.product_family === template.product_family)),
      )
      .slice(0, 3);
    const demo = await buildDemoProduct(template.demo_product_id);
    res.setHeader("Cache-Control", "no-store");
    res.json({ template, related, demo });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品模板失败" });
  }
});

/** AI 一句话生成模板草案（不落库，只返回给向导填充） */
router.post("/generate", requireAdmin, async (req, res) => {
  try {
    const idea = String(req.body?.idea ?? "");
    const draft = await generateTemplateDraft({ idea });
    const duplicateName = await findDuplicateName(draft.input.name);
    res.json({
      draft: draft.input,
      checks: buildTemplateChecks(draft.input, { duplicateName }),
      warnings: draft.warnings,
      model: draft.model,
      usage: draft.usage,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "生成模板失败" });
  }
});

/** 从产品提炼模板：先预览草案与门禁结果，不落库 */
router.post("/from-product/:id/preview", requireAdmin, async (req, res) => {
  const productId = parseInt(req.params.id as string, 10);
  if (isNaN(productId)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const draft = await draftFromProduct(productId);
    if (!draft) return res.status(404).json({ error: "产品不存在" });
    const duplicateName = await findDuplicateName(draft.input.name);
    const product = await getProductById(productId);
    let sourceTemplate = null;
    if (product?.template_id) {
      const source = await getProductTemplateById(product.template_id);
      if (source) {
        sourceTemplate = {
          id: source.id,
          name: source.name,
          version: source.version,
          status: source.status,
        };
      }
    }
    res.json({
      draft: draft.input,
      checks: buildTemplateChecks(draft.input, { duplicateName }),
      warnings: draft.warnings,
      eligibility: draft.eligibility,
      sourceTemplate,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "提炼模板失败" });
  }
});

router.post("/from-product/:id", requireAdmin, async (req, res) => {
  const productId = parseInt(req.params.id as string, 10);
  if (isNaN(productId)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const draft = await draftFromProduct(productId);
    if (!draft) return res.status(404).json({ error: "产品不存在" });
    const mode = String(req.body?.mode ?? "new");
    if (mode === "update") {
      const product = await getProductById(productId);
      if (!product?.template_id) {
        return res
          .status(400)
          .json({ error: "该产品不是由模板创建，无法回写原模板" });
      }
      const existing = await getProductTemplateById(product.template_id);
      if (!existing) {
        return res.status(404).json({ error: "原模板不存在，可能已被删除" });
      }
      await updateProductTemplate(existing.id, {
        ...draft.input,
        name: existing.name,
        status: existing.status,
        enabled: existing.enabled === 1,
        version: existing.version + 1,
        sortOrder: existing.sort_order,
      });
      const updated = await getProductTemplateById(existing.id);
      if (updated) await recordProductTemplateVersion(updated);
      return res.json({ mode: "updated", template: updated });
    }
    let name = String(draft.input.name ?? "").trim().slice(0, 60) || "产品提炼模板";
    if (await findDuplicateName(name)) {
      name = `${name} 模板`;
    }
    const item = await createProductTemplate({
      ...draft.input,
      name,
      status: "draft",
      enabled: false,
      description:
        draft.input.description ||
        `从产品「${name}」提炼，请审核后发布`,
    });
    await recordProductTemplateVersion(item);
    res.status(201).json(item);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "从产品生成模板失败" });
  }
});

router.get("/:id/versions", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    res.json(await listProductTemplateVersions(id));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载模板版本失败" });
  }
});

router.get("/:id/trend", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    res.json(await getProductTemplateTrend(id, Number(req.query.days) || 14));
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载模板趋势失败" });
  }
});

router.post("/:id/dry-run", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    const item = await getProductTemplateById(id);
    if (!item) return res.status(404).json({ error: "产品模板不存在" });
    const warnings: string[] = [];
    if (!Array.isArray(item.deliverables_json) || item.deliverables_json.length === 0) {
      warnings.push("未配置交付物");
    }
    res.json({
      template: item,
      snapshot: buildProductTemplateSnapshot(item),
      productPreview: {
        name: item.name,
        brief: item.prompt,
        productFamily: item.product_family,
        scope: item.scope,
      },
      warnings,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "测试运行失败" });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  try {
    const input = pickInput(req.body);
    if ((input.status ?? "published") === "published") {
      const duplicateName = await findDuplicateName(input.name);
      const checks = buildTemplateChecks(input, { duplicateName });
      const blocking = checks.filter(
        (item) => item.level === "blocking" && !item.passed,
      );
      if (blocking.length) {
        return res.status(400).json({
          error: blocking.map((item) => item.hint || item.label).join("；"),
          checks,
        });
      }
    }
    const item = await createProductTemplate(input);
    await recordProductTemplateVersion(item);
    res.status(201).json(item);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "创建产品模板失败" });
  }
});

router.put("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    const existing = await getProductTemplateById(id);
    if (!existing) return res.status(404).json({ error: "产品模板不存在" });
    const patch = pickInput(req.body);
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: "没有需要更新的内容" });
    }
    if (patch.status === "published") {
      const merged: ProductTemplateInput = {
        name: patch.name ?? existing.name,
        prompt: patch.prompt ?? existing.prompt,
        description: patch.description ?? existing.description,
        scope: patch.scope ?? existing.scope,
        deliverables:
          patch.deliverables ??
          (Array.isArray(existing.deliverables_json)
            ? (existing.deliverables_json as string[])
            : []),
        capabilities:
          patch.capabilities ??
          (Array.isArray(existing.capabilities_json)
            ? (existing.capabilities_json as string[])
            : []),
        moduleChipId: patch.moduleChipId ?? existing.module_chip_id,
        coverUrl: patch.coverUrl ?? existing.cover_url,
      };
      await assertTemplatePublishable(merged, id);
    }
    await updateProductTemplate(id, patch);
    const updated = await getProductTemplateById(id);
    if (
      updated &&
      Object.keys(patch).some((key) => key !== "sortOrder" && key !== "enabled")
    ) {
      await recordProductTemplateVersion(updated);
    }
    // 后台清理被替换/移除的模板图片（历史版本仍引用的会保留）
    void pruneOrphanTemplateMedia({ olderThanHours: 24 }).catch(() => {});
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ error: err?.message || "保存产品模板失败" });
  }
});

router.delete("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的模板ID" });
  try {
    const deleted = await deleteProductTemplate(id);
    if (!deleted) return res.status(404).json({ error: "产品模板不存在" });
    // 删除模板后清理不再被任何模板引用的图片文件
    void pruneOrphanTemplateMedia({ olderThanHours: 24 }).catch(() => {});
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "删除产品模板失败" });
  }
});

export default router;
