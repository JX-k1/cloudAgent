import { HARDWARE_PROMPT_LIMIT } from "../../hardware/requirementScope";
import fs from "node:fs/promises";
import { Router } from "express";

import type { AppConfig } from "../../types";
import type { Session } from "../middleware";
import { requireAuth } from "../middleware";
import { logger } from "../../logger";
import { getDevice } from "../../db/edaDevices";
import { isDeviceOnline, requestDevice } from "../../ws/connector";
import { readArtifactFile } from "../../hardware/storage/artifacts";
import { kicadPreviewAsset } from "../../hardware/kicadPreview";
import { normalizeDesignNote } from "../../hardware/designNote";
import {
  archiveHardwareProject,
  createHardwareProject,
  findHardwareProjectByBrief,
  getCurrentHardwareDesign,
  getHardwareDesignForUser,
  getHardwareProject,
  listHardwareDesignVersions,
  listHardwareProjects,
  restoreHardwareProject,
  updateHardwareDesignDescription,
  updateHardwareProject,
} from "../../db/hardware";
import {
  getHardwareArtifactForUser,
  listHardwareArtifacts,
} from "../../db/hardwareArtifacts";
import {
  getProduct,
  isProductArchived,
  markProductTemplateEventForDesign,
  touchProduct,
} from "../../db/products";
import {
  countHardwareGenerationsToday,
  sumHardwareTokensToday,
} from "../../db/hardwareUsage";
import {
  ensureModelConfigs,
  getEnabledModelConfigsSync,
  resolveModelConfigForUser,
} from "../../db/modelConfigs";
import { getHardwareSettingsSync } from "../../db/hardwareSettings";

function parseId(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function readProject(session: Session, rawId: string, includeArchived = false) {
  const id = parseId(rawId);
  if (!id) return null;
  const project = await getHardwareProject(session.userId, id, includeArchived);
  if (!project) return null;
  const design = await getCurrentHardwareDesign(project.id);
  return { project, design };
}

export function createHardwareRouter(_getConfig: () => AppConfig) {
  const router = Router();

  router.get("/projects", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const scope = req.query.scope === "archived" ? "archived" : "active";
    const productId = req.query.productId
      ? parseInt(String(req.query.productId), 10)
      : undefined;
    try {
      const projects = await listHardwareProjects(
        session.userId,
        scope,
        productId && !isNaN(productId) ? productId : undefined,
      );
      res.json(projects);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "加载项目失败" });
    }
  });

  router.post("/projects", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const name =
      String(req.body?.name || "").trim().slice(0, 200) || "未命名硬件项目";
    const description = String(req.body?.description || "").trim().slice(0, 2000);
    const briefIdRaw = String(req.body?.briefId ?? "").trim();
    const briefId = briefIdRaw ? briefIdRaw.slice(0, 64) : null;
    const sourcePrompt = String(req.body?.prompt ?? "").trim();
    if (sourcePrompt.length > HARDWARE_PROMPT_LIMIT) return res.status(400).json({ error: "硬件需求过长，最多 " + HARDWARE_PROMPT_LIMIT + " 字" });
    const conversationIdRaw = Number(req.body?.conversationId);
    const rawProductId = req.body?.productId;
    const productId =
      rawProductId == null || rawProductId === ""
        ? null
        : parseInt(String(rawProductId), 10);

    const respondExisting = async (
      project: NonNullable<Awaited<ReturnType<typeof findHardwareProjectByBrief>>>,
    ) => {
      const design = project.current_design_id
        ? await getCurrentHardwareDesign(project.id)
        : null;
      return res.status(200).json({ project, design, reused: true });
    };

    try {
      if (productId != null) {
        if (isNaN(productId)) return res.status(400).json({ error: "无效的产品ID" });
        const product = await getProduct(session.userId, productId);
        if (!product) return res.status(404).json({ error: "产品不存在" });
        if (product.status === "archived") {
          return res.status(409).json({
            error: "产品已归档，仅支持查看，不能新增硬件设计。请先恢复产品。",
          });
        }
        if (product.product_scope === "software") {
          return res.status(409).json({
            error: "该产品模板范围是仅软件，不能创建硬件设计。",
          });
        }
        if (product.reference_mode === "kicad_project") {
          return res.status(409).json({
            error: "该产品使用本地 KiCad 参考工程模式，请到「本地 KiCad 工程」中修改。",
          });
        }
      }

      if (briefId) {
        const existing = await findHardwareProjectByBrief(session.userId, briefId);
        if (existing) return respondExisting(existing);
      }

      let project;
      try {
        project = await createHardwareProject(
          session.userId,
          name,
          description,
          productId,
          {
            briefId,
            prompt: sourcePrompt || description || null,
            conversationId:
              Number.isInteger(conversationIdRaw) && conversationIdRaw > 0
                ? conversationIdRaw
                : null,
          },
        );
      } catch (err: any) {
        // 并发点击时由唯一索引兜底，返回已创建的项目
        if (briefId && err?.code === "ER_DUP_ENTRY") {
          const existing = await findHardwareProjectByBrief(session.userId, briefId);
          if (existing) return respondExisting(existing);
        }
        throw err;
      }

      const current = await getHardwareProject(session.userId, project.id);
      if (productId) await touchProduct(productId);
      res.status(201).json({ project: current, design: null, reused: false });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "创建项目失败" });
    }
  });

  router.get("/projects/by-brief/:briefId", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const briefId = String(req.params.briefId || "").trim().slice(0, 64);
    if (!briefId) return res.status(400).json({ error: "无效的需求简报ID" });
    try {
      const project = await findHardwareProjectByBrief(session.userId, briefId);
      if (!project) return res.status(404).json({ error: "该需求简报还没有硬件草稿" });
      const design = project.current_design_id
        ? await getCurrentHardwareDesign(project.id)
        : null;
      res.json({ project, design, reused: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "加载硬件草稿失败" });
    }
  });

  router.get("/projects/:id", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    try {
      const data = await readProject(session, String(req.params.id), true);
      if (!data) return res.status(404).json({ error: "项目不存在" });
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "加载项目失败" });
    }
  });

  router.patch("/projects/:id", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的项目 ID" });
    const name =
      req.body?.name !== undefined
        ? String(req.body.name).trim().slice(0, 200)
        : undefined;
    if (name !== undefined && !name) {
      return res.status(400).json({ error: "项目名称不能为空" });
    }
    try {
      const existing = await getHardwareProject(session.userId, id, true);
      if (!existing) return res.status(404).json({ error: "项目不存在" });
      if (existing.status === "archived") {
        return res.status(409).json({ error: "已归档的硬件设计为只读状态，不能修改名称" });
      }
      if (await isProductArchived(session.userId, existing.product_id)) {
        return res.status(409).json({
          error: "产品已归档，硬件设计为只读状态，不能修改。请先恢复产品。",
        });
      }
      const project = await updateHardwareProject(session.userId, id, {
        name,
        description:
          req.body?.description !== undefined
            ? String(req.body.description).trim().slice(0, 2000)
            : undefined,
      });
      if (!project) return res.status(404).json({ error: "项目不存在" });
      if (existing.product_id) await touchProduct(existing.product_id);
      res.json(project);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "更新项目失败" });
    }
  });

  router.delete("/projects/:id", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的项目 ID" });
    try {
      const existing = await getHardwareProject(session.userId, id);
      if (existing && (await isProductArchived(session.userId, existing.product_id))) {
        return res.status(409).json({
          error: "产品已归档，硬件设计为只读状态，不能归档。请先恢复产品。",
        });
      }
      const deleted = await archiveHardwareProject(session.userId, id);
      res.json({ deleted });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "删除项目失败" });
    }
  });

  router.post("/projects/:id/restore", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的项目 ID" });
    try {
      const existing = await getHardwareProject(session.userId, id);
      if (existing && (await isProductArchived(session.userId, existing.product_id))) {
        return res.status(409).json({
          error: "产品已归档，请先恢复产品，再恢复硬件设计。",
        });
      }
      const project = await restoreHardwareProject(session.userId, id);
      if (!project) return res.status(404).json({ error: "项目不存在或未归档" });
      res.json(project);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "恢复项目失败" });
    }
  });

  router.get("/projects/:id/designs", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const data = await readProject(session, String(req.params.id), true);
    if (!data) return res.status(404).json({ error: "项目不存在" });
    try {
      const designs = await listHardwareDesignVersions(data.project.id);
      res.json(designs);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "加载版本失败" });
    }
  });

  /** 修改某个版本的备注（手写备注会覆盖保存时自动生成的摘要）。 */
  router.patch("/designs/:id", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的版本 ID" });
    if (req.body?.description === undefined) {
      return res.status(400).json({ error: "缺少备注内容" });
    }
    const description = normalizeDesignNote(req.body.description);
    try {
      const design = await getHardwareDesignForUser(session.userId, id);
      if (!design) return res.status(404).json({ error: "设计版本不存在" });
      const project = await getHardwareProject(session.userId, design.project_id, true);
      if (!project) return res.status(404).json({ error: "硬件设计不存在" });
      if (project.status === "archived") {
        return res.status(409).json({ error: "已归档的硬件设计为只读状态，不能修改版本备注" });
      }
      if (await isProductArchived(session.userId, project.product_id)) {
        return res.status(409).json({
          error: "产品已归档，硬件设计为只读状态，不能修改版本备注。请先恢复产品。",
        });
      }
      const updated = await updateHardwareDesignDescription(id, description);
      if (!updated) return res.status(404).json({ error: "设计版本不存在" });
      res.json({ design: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "保存版本备注失败" });
    }
  });

  /** 把已保存的 KiCad 版本推到本机连接器（完整工程 zip） */
  router.post("/designs/:id/send-to-kicad", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的版本 ID" });

    const deviceId = String(req.body?.deviceId || "");
    if (!deviceId) return res.status(400).json({ error: "请选择在线设备" });

    try {
      const design = await getHardwareDesignForUser(session.userId, id);
      if (!design) return res.status(404).json({ error: "设计版本不存在" });
      if (design.design_kind !== "kicad" && !design.kicad_preview_id) {
        return res.status(400).json({ error: "只有 KiCad 版本可以发送到本地 KiCad" });
      }

      const project = await getHardwareProject(session.userId, design.project_id);
      if (!project) return res.status(404).json({ error: "项目不存在" });

      const device = await getDevice(session.userId, deviceId);
      if (!device || device.status !== "active") {
        return res.status(404).json({ error: "设备不存在或已吊销" });
      }
      if (!isDeviceOnline(device.id)) {
        return res.status(409).json({ error: "连接器不在线，请先运行 jxagent-kicad run" });
      }

      const artifacts = await listHardwareArtifacts(design.id);
      const artifact = artifacts.find((item) => item.type === "kicad_project_zip");
      let zipBuffer: Buffer;
      let fileName: string;
      if (artifact) {
        zipBuffer = await readArtifactFile(artifact.storage_key);
        fileName = artifact.filename;
      } else if (design.kicad_preview_id) {
        zipBuffer = await fs.readFile(
          kicadPreviewAsset(design.kicad_preview_id, "project.zip"),
        );
        fileName = `${project.name}-v${design.revision}-kicad-project.zip`;
      } else {
        return res
          .status(400)
          .json({ error: "该版本没有可发送的 KiCad 工程，请重新生成后再试" });
      }

      const imported = (await requestDevice(
        session.userId,
        device.id,
        "draft.import",
        {
          fileName,
          projectName: `${project.name}-v${design.revision}`,
          zipBase64: zipBuffer.toString("base64"),
        },
        120000,
      )) as any;

      try {
        await markProductTemplateEventForDesign(design.id, "kicad");
      } catch (err) {
        logger.warn({ err, designId: design.id }, "mark product template kicad failed");
      }
      res.json({
        path: imported?.path ?? null,
        files: Array.isArray(imported?.files) ? imported.files.length : 0,
        projectFile: imported?.projectFile ?? null,
        warnings: [] as string[],
        draft: false,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "发送到本地 KiCad 失败";
      logger.warn({ err }, "发送到本地 KiCad 失败");
      res.status(500).json({ error: message });
    }
  });

  router.get("/designs/:id/artifacts", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的版本 ID" });
    try {
      const design = await getHardwareDesignForUser(session.userId, id);
      if (!design) return res.status(404).json({ error: "设计版本不存在" });
      const artifacts = await listHardwareArtifacts(design.id);
      res.json(
        artifacts.map((artifact) => ({
          id: artifact.id,
          design_id: artifact.design_id,
          type: artifact.type,
          filename: artifact.filename,
          sha256: artifact.sha256,
          size: artifact.size,
          created_at: artifact.created_at,
          downloadUrl: `/api/hardware/artifacts/${artifact.id}/download`,
        })),
      );
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "加载产物失败" });
    }
  });

  router.get("/artifacts/:id/download", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: "无效的产物 ID" });
    try {
      const artifact = await getHardwareArtifactForUser(session.userId, id);
      if (!artifact) return res.status(404).json({ error: "产物不存在" });
      const content = await readArtifactFile(artifact.storage_key);
      const asciiName = artifact.filename
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\]/g, "_");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Length", String(content.length));
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
      );
      res.send(content);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : "下载失败" });
    }
  });

  router.get("/models", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    try {
      await ensureModelConfigs();
      const models = getEnabledModelConfigsSync();
      if (!models.length) {
        return res.status(503).json({
          error: "管理员尚未启用可用的模型，请联系管理员",
        });
      }
      // 用户选择优先，未选择时用硬件场景默认模型
      const selected = await resolveModelConfigForUser(session.userId, "hardware");
      res.json({
        models: models.map((model) => model.modelName),
        labels: Object.fromEntries(
          models.map((model) => [model.modelName, model.displayName]),
        ),
        defaultModel:
          selected?.modelName ||
          models.find((model) => model.isDefault)?.modelName ||
          models[0].modelName,
        selectedModelConfigId: selected?.id ?? null,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "加载模型配置失败",
      });
    }
  });

  router.get("/model", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    try {
      await ensureModelConfigs();
      const models = getEnabledModelConfigsSync();
      const selected = await resolveModelConfigForUser(session.userId, "hardware");
      res.json({ model: selected?.modelName || models[0]?.modelName || null });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "加载模型配置失败",
      });
    }
  });

  router.get("/usage", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    try {
      const { dailyGenerateLimit } = getHardwareSettingsSync();
      const [used, tokensToday] = await Promise.all([
        countHardwareGenerationsToday(session.userId),
        sumHardwareTokensToday(session.userId),
      ]);
      res.json({
        used,
        tokensToday,
        limit: dailyGenerateLimit,
        remaining:
          dailyGenerateLimit > 0
            ? Math.max(0, dailyGenerateLimit - used)
            : null,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "加载用量失败",
      });
    }
  });

  return router;
}
