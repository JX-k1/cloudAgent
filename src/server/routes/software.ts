// 软件产物及其关联的云端智能体，按当前用户和固件任务隔离。
import { fetchPlatformFirmware } from "../../software/productjson/verifyFirmware";
import rateLimit from "express-rate-limit";
import { AgentProblem, agentDraft, operateAgent } from "../../software/productjson/smartPiAgents";
import { readFile } from "node:fs/promises";

import { Router } from "express";

import { getTask } from "../../db";
import { getSoftwareArtifactByTask } from "../../db/softwareArtifacts";
import { requireAuth, type Session } from "../middleware";
import { getProductJsonSettings, isProductJsonLiveConfigured } from "../../software/productjson/config";
import { listProductJsonModules, tryLoadProductJsonLib } from "../../software/productjson/lib";
import { buildModuleSupportMatrix } from "../../software/productjson/supportMatrix";
import {
  ProductJsonCompileError,
  assertTaskId,
  compileProductJson,
  readProductJsonArtifact,
  productJsonArtifactPath,
  validateProductJsonDoc,
} from "../../software/productjson/compile";
import { resolveDocFile } from "../../software/docs/store";
import { verifyDocDownload, type DocDownloadKind } from "../../software/docs/downloadToken";
import { loadConfig } from "../../config";
import { logger } from "../../logger";

/**
 * 本地产物的下载类型：doc=协议文档、doc_csv=指令表、doc_manual=产品说明文档。
 * 路径参数直接当类型用，下载时按这里决定 Content-Type 与兜底文件名。
 */
const DOC_DOWNLOADS: Record<string, { contentType: string; fallbackName: string }> = {
  doc: { contentType: "text/markdown; charset=utf-8", fallbackName: "protocol.md" },
  doc_csv: { contentType: "text/csv; charset=utf-8", fallbackName: "commands.csv" },
  doc_manual: { contentType: "text/markdown; charset=utf-8", fallbackName: "manual.md" },
};

export function createSoftwareRouter(): Router {
  const router = Router();

  /**
   * 下载本地生成的协议文档 / 指令表 / 产品说明文档。
   * 聊天消息里的 Markdown 链接是浏览器直接 GET（带不上 x-auth-token），
   * 所以支持签名 token（24h）；没有 token 时按登录态 + 任务归属校验。
   */
  router.get(
    "/docs/:taskId/:kind",
    (req, res, next) => {
      if (String(req.query.token || "")) return next();
      return requireAuth(req, res, next);
    },
    async (req, res) => {
      let taskId: string;
      try {
        taskId = assertTaskId(String(req.params.taskId));
      } catch {
        return res.status(400).json({ error: "无效的任务 ID" });
      }
      const kindParam = String(req.params.kind || "");
      // 用 hasOwnProperty 判定：避免 "__proto__" 这类原型键被当成合法类型
      if (!Object.prototype.hasOwnProperty.call(DOC_DOWNLOADS, kindParam)) {
        return res.status(400).json({ error: "不支持的文档类型" });
      }
      const kindInfo = DOC_DOWNLOADS[kindParam];
      const kind = kindParam as DocDownloadKind;
      try {
        const token = String(req.query.token || "");
        const viaToken =
          Boolean(token) && verifyDocDownload(loadConfig().sf.keyEncSecret, token, taskId, kind);
        if (!viaToken) {
          const session = (req as any)._session as Session | undefined;
          if (!session) return res.status(401).json({ error: "未登录" });
          const task = await getTask(taskId);
          if (!task || task.user_id !== session.userId) {
            return res.status(404).json({ error: "任务不存在" });
          }
        }
        const artifact = await getSoftwareArtifactByTask(taskId, kind);
        if (!artifact) return res.status(404).json({ error: "文档不存在或已被清理" });
        const content = await readFile(resolveDocFile(artifact.storage_key));
        const filename = artifact.filename || `${taskId}-${kindInfo.fallbackName}`;
        res.setHeader("Content-Type", kindInfo.contentType);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${taskId}-${kindInfo.fallbackName}"; ` +
            `filename*=UTF-8''${encodeURIComponent(filename)}`,
        );
        res.send(content);
      } catch {
        res.status(404).json({ error: "文档不存在或已被清理" });
      }
    },
  );

  router.use(requireAuth);
  // 只使用已完成任务保存的平台地址，复用固件核验的域名、路径和大小限制。
  router.get("/firmware/:taskId", rateLimit({ windowMs: 60000, limit: 10 }), async (req, res) => {
    const { userId } = (req as any)._session as Session;
    try {
      const task = await getTask(String(req.params.taskId));
      if (task?.user_id !== userId || task.executor !== "productjson" ||
          task.status !== "completed" || !task.firmware_link) {
        return res.status(404).json({ error: "固件不存在" });
      }
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      const { bytes, extension } = await fetchPlatformFirmware(task.firmware_link, getProductJsonSettings().base, controller.signal);
      res.setHeader("Cache-Control", "private, no-store, no-transform");
      res.setHeader("Content-Length", String(bytes.length));
      res.attachment("firmware." + extension).send(bytes);
    } catch {
      if (!res.destroyed) res.status(502).json({ error: "固件下载失败，请稍后重试" });
    }
  });

  const agentPath = "/productjson/:taskId/agent";
  const agentLimit = rateLimit({
    windowMs: 60000,
    limit: 15,
    keyGenerator: (req) => String((req as any)._session.userId),
    message: { error: "操作频繁，请稍后再试" },
  });
  router.post(agentPath, agentLimit);
  router.all(agentPath, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const session = (req as any)._session as Session;
    if (req.method !== "GET" && req.method !== "POST") return res.sendStatus(405);
    try {
      const taskId = assertTaskId(String(req.params.taskId));
      const task = await getTask(taskId);
      if (!task || task.user_id !== session.userId) return res.status(404).json({ error: "任务不存在" });
      const doc = JSON.parse(await readProductJsonArtifact(taskId));
      const spec = JSON.parse(
        await readFile(productJsonArtifactPath(taskId, "spec.json"), "utf8").catch(() => "{}"),
      );
      const draft = agentDraft(doc, spec);
      const settings = getProductJsonSettings();
      if (req.method === "GET")
        return res.json({
          draft,
          demo: settings.base.includes("demoapi.aimachip.com"),
          trialAvailable: isProductJsonLiveConfigured(settings),
        });
      if (!draft?.enabled)
        return res.status(422).json({ error: "请先生成支持 WiFi 和小程序 AI 的 JL-17T 固件" });
      return res.json(await operateAgent(session.userId + ":" + taskId, req.body, settings));
    } catch (err) {
      if (err instanceof AgentProblem) return res.status(400).json({ error: err.message });
      return res.status(502).json({ error: "暂时无法读取固件或连接智能公元平台，请稍后重试" });
    }
  });

  /** 分支状态：开关、生成器目录/能否加载、支持的模组、平台账号是否齐全 */
  router.get("/productjson/status", async (_req, res) => {
    const settings = getProductJsonSettings();
    const loaded = await tryLoadProductJsonLib(settings);
    const modules = loaded.lib ? await listProductJsonModules(settings).catch(() => []) : [];
    res.json({
      enabled: settings.mode !== "off",
      mode: settings.mode,
      live: settings.live,
      dir: settings.dir,
      // 本地扩展模组字典（缺失时只支持 CI-03T）
      modulesFile: settings.modulesFile,
      lib: {
        ok: Boolean(loaded.lib),
        entry: loaded.lib?.entry ?? null,
        error: loaded.error,
      },
      modules: modules.map((item) => ({
        name: item.name,
        moduleId: item.moduleId,
        pSystem: item.pSystem,
        chipType: item.chipType,
        languages: item.languages,
        pinCount: item.pinCount,
      })),
      // 支持矩阵：能力字典里的模组 + 硬件侧已知但还没接入的模组，
      // 后台据此展示「哪些模组能自动生成固件 JSON」，也解释了为什么有些模组会降级。
      moduleMatrix: buildModuleSupportMatrix(modules),
      liveAccount: {
        configured: isProductJsonLiveConfigured(settings),
        base: settings.base,
      },
    });
  });

  /** 离线编译 + 校验一份 spec（不连平台、不落库，用于联调 spec 提示词） */
  router.post("/productjson/validate", async (req, res) => {
    const spec = req.body?.spec;
    const strict = Boolean(req.body?.strict);
    if (!spec || typeof spec !== "object") {
      return res.status(400).json({ error: "缺少 spec（JSON 对象）" });
    }
    try {
      const compiled = await compileProductJson(spec);
      // 非 strict 直接用 compile 的结果：它额外带了「播报音频体积」估算（M20），
      // 重新跑一遍 validateProductJsonDoc 会把这条报告丢掉。
      const report = strict
        ? await validateProductJsonDoc(compiled.doc, true)
        : { ok: compiled.ok, errors: compiled.errors, warnings: compiled.warnings, items: compiled.items };
      res.json({
        ok: report.ok,
        summary: compiled.summary,
        errors: report.errors,
        warnings: report.warnings,
        items: report.items,
        doc: req.body?.includeDoc ? compiled.doc : undefined,
      });
    } catch (err) {
      if (err instanceof ProductJsonCompileError) {
        return res.status(422).json({ error: err.message });
      }
      logger.warn({ err }, "产品版本 JSON 校验失败");
      res.status(500).json({
        error: err instanceof Error ? err.message : "产品版本 JSON 校验失败",
      });
    }
  });

  /** 下载任务生成的产品版本 JSON（按任务归属鉴权） */
  router.get("/productjson/:taskId/product.json", async (req, res) => {
    const session = (req as any)._session as Session;
    let taskId: string;
    try {
      taskId = assertTaskId(String(req.params.taskId));
    } catch {
      return res.status(400).json({ error: "无效的任务 ID" });
    }
    try {
      const task = await getTask(taskId);
      if (!task || task.user_id !== session.userId) {
        return res.status(404).json({ error: "任务不存在" });
      }
      const text = await readProductJsonArtifact(taskId);
      const artifact = await getSoftwareArtifactByTask(taskId).catch(() => null);
      const filename = artifact?.filename || `${taskId}-product.json`;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${taskId}-product.json"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      res.send(text);
    } catch {
      res.status(404).json({ error: "产物不存在或已被清理" });
    }
  });

  return router;
}
