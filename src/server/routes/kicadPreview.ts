import { kicadPool } from "../../hardware/concurrency";
import { reserveHardwareSlot, withHardwareSlot } from "../../db/hardwareJobs";
import type { Request, Response, NextFunction } from "express";

import { Router } from "express";
import JSZip from "jszip";
import fsSync from "node:fs";
import { requireAuth, type Session } from "../middleware";
import {
  generateKicadPreview,
  getKicadPreview,
  kicadPreviewAsset,
} from "../../hardware/kicadPreview";
import { generateKicadSpec } from "../../hardware/kicadSpec";
import { isSpecValidationError } from "../../hardware/failedArtifact";
import { autoGenerateKicad } from "../../hardware/kicadAuto";
import { createTokenUsageMeter, usageModelName } from "../../hardware/modelUsage";
import {
  assertKicadQuota,
  kicadErrorStatus,
  kicadTokenUsage,
  logKicadGeneration,
  saveKicadPreviewAsDesign,
} from "../../hardware/kicadDesign";
import { inspectKicadEnv, probeKicadEnv } from "../../hardware/kicadEnv";
import type { AppConfig } from "../../types";
import { logger } from "../../logger";

function limited(handler: (req: Request, res: Response, signal: AbortSignal) => Promise<unknown>) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const slot = await reserveHardwareSlot(((req as any)._session as Session).userId);
      if (!slot) {
        res.set("Retry-After", "3").status(429).json({ error: "设计资源繁忙，请稍后重试" });
        return;
      }
      await withHardwareSlot(slot, signal => handler(req, res, signal));
    } catch (err) {
      if (!res.headersSent) next(err);
      else logger.warn({ err }, "释放硬件资源失败");
    }
  };
}

export function createKicadPreviewRouter(getConfig: () => AppConfig): Router {
  const router = Router();

  /** 生成环境自检：路径检查；带 ?deep=1 时真的跑一遍 python/kicad-cli */
  router.get("/env", requireAuth, async (req, res) => {
    const env = inspectKicadEnv();
    const deep = String(req.query.deep || "") === "1" || req.query.deep === "true";
    try {
      res.json({
        env,
        probe: deep ? await kicadPool.run(() => probeKicadEnv()) : null,
      });
    } catch (err) {
      res.status(500).json({
        env,
        error: err instanceof Error ? err.message : "环境自检失败",
      });
    }
  });

  router.post("/auto", requireAuth, limited(async (req, res, signal) => {
    const session = (req as any)._session as Session;
    const prompt = req.body?.prompt;
    const yaml = req.body?.yaml;
    if (
      (typeof prompt !== "string" || !prompt.trim()) &&
      (typeof yaml !== "string" || !yaml.trim())
    ) {
      return res.status(400).json({ error: "缺少需求描述或 design.yaml" });
    }
    // 失败也要计次数和 token：每次模型调用一结束就记一笔，异常路径也能拿到已消耗量
    const meter = createTokenUsageMeter();
    let startedAt: number | null = null;
    try {
      // 每日额度与旧链共用同一份计数（hardware_generation_logs）
      await assertKicadQuota(session.userId);
      startedAt = Date.now();
      const result = await autoGenerateKicad(
        getConfig(),
        typeof prompt === "string" ? prompt : "",
        typeof yaml === "string" ? yaml : undefined,
        { signal, onTokenUsage: (call) => meter.add(call) },
      );
      const usage = meter.snapshot() ?? kicadTokenUsage(result.usage, result.model);
      const passed = Boolean(result.ok && result.preview?.ok);
      await logKicadGeneration({
        userId: session.userId,
        model: result.model,
        usage,
        kind: result.attempts.length > 1 ? "repair" : "generate",
        durationMs: Date.now() - startedAt,
        status: passed ? "success" : "failed",
        error: passed ? null : (result.error ?? "KiCad 生成未通过工程检查"),
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "AI 自动设计失败";
      const status = kicadErrorStatus(err);
      if (startedAt !== null) {
        // 生成已经开始就按失败落一条：占用当日次数，并把已经烧掉的 token 记下来
        const usage = meter.snapshot();
        await logKicadGeneration({
          userId: session.userId,
          model: usageModelName(usage),
          usage,
          kind: "repair",
          durationMs: Date.now() - startedAt,
          status: "failed",
          error: message,
        });
      }
      if (status >= 500) {
        logger.warn({ err }, "kicad auto generation failed");
      }
      res.status(status).json({ error: message });
    }
  }));

  router.post("/spec", requireAuth, limited(async (req, res, signal) => {
    const prompt = req.body?.prompt;
    if (typeof prompt !== "string" || !prompt.trim()) {
      return res.status(400).json({ error: "缺少需求描述" });
    }
    try {
      res.json(await generateKicadSpec(getConfig(), prompt, { signal }));
    } catch (err) {
      const message = err instanceof Error ? err.message : "AI 生成 Spec 失败";
      logger.warn({ err }, "kicad spec generation failed");
      // 同步接口没有任务号，落不了附件：把失败前的草稿和未解决清单直接回给调用方
      if (isSpecValidationError(err)) {
        return res.status(502).json({
          error: message,
          designYaml: err.designYaml || null,
          problems: err.problems,
        });
      }
      res.status(502).json({ error: message });
    }
  }));

  router.post("/previews", requireAuth, limited(async (req, res, signal) => {
    const yaml = req.body?.yaml;
    if (typeof yaml !== "string" || !yaml.trim()) {
      return res.status(400).json({ error: "缺少 design.yaml" });
    }
    try {
      const preview = await generateKicadPreview(yaml, { signal });
      res.json({ preview });
    } catch (err) {
      const message = err instanceof Error ? err.message : "KiCad 预览生成失败";
      logger.warn({ err }, "kicad preview generation failed");
      res.status(502).json({ error: message });
    }
  }));

  router.get("/previews/:id", requireAuth, async (req, res) => {
    try {
      res.json({ preview: await getKicadPreview(String(req.params.id)) });
    } catch {
      res.status(404).json({ error: "预览不存在或已过期" });
    }
  });

  router.post("/previews/:id/save", requireAuth, async (req, res) => {
    const session = (req as any)._session as Session;
    const projectId = Number(req.body?.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ error: "缺少 projectId" });
    }
    try {
      const preview = await getKicadPreview(String(req.params.id));
      const design = await saveKicadPreviewAsDesign({
        userId: session.userId,
        projectId,
        preview,
        model: String(req.body?.model || "kicad"),
        usage: req.body?.usage ?? null,
        description: String(req.body?.description || ""),
      });
      res.json({ design });
    } catch (err) {
      const message = err instanceof Error ? err.message : "保存 KiCad 版本失败";
      const status = kicadErrorStatus(err);
      if (status >= 500) {
        logger.warn({ err }, "kicad preview save failed");
      }
      res.status(status).json({ error: message });
    }
  });

  // UUID-based assets are intentionally public so <img> and download links work
  // without an Authorization header; the ID is unguessable and short-lived.
  router.get("/previews/:id/:asset", async (req, res) => {
    try {
      const asset = req.params.asset;
      if (asset === "gerber.zip" || asset === "bom.csv" || asset === "positions.csv") {
        const preview = await getKicadPreview(String(req.params.id));
        if (!preview.ok || !preview.quality || preview.quality.issues.length) {
          return res.status(409).json({ error: "未通过当前工程检查，禁止下载制造文件" });
        }
        // 直接读取通过检查时归档的同一份 CSV，兼容已有压缩包。
        if (asset !== "gerber.zip") {
          const archive = kicadPreviewAsset(String(req.params.id), "gerber.zip");
          const entry = (await JSZip.loadAsync(await fsSync.promises.readFile(archive))).file(asset);
          if (!entry) return res.status(404).json({ error: "该历史工程未包含此文件" });
          return res.attachment(asset).send(await entry.async("nodebuffer"));
        }
      }
      const file = kicadPreviewAsset(String(req.params.id), String(req.params.asset));
      if (!fsSync.existsSync(file)) return res.status(404).json({ error: "文件不存在" });
      res.sendFile(file);
    } catch {
      res.status(404).json({ error: "文件不存在" });
    }
  });

  return router;
}
