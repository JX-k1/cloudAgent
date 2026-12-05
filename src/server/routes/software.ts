// 产品版本 JSON 分支的只读接口：分支状态、离线校验、产物下载。
//
// 这些接口不参与生成流程（生成在对话确认里），只用于后台排查与产物取用；
// 全部要求登录，产物按任务归属校验，不能跨用户下载。

import { Router } from "express";

import { getTask } from "../../db";
import { getSoftwareArtifactByTask } from "../../db/softwareArtifacts";
import { requireAuth, type Session } from "../middleware";
import {
  getProductJsonSettings,
  isProductJsonLiveConfigured,
} from "../../software/productjson/config";
import { listProductJsonModules, tryLoadProductJsonLib } from "../../software/productjson/lib";
import {
  ProductJsonCompileError,
  assertTaskId,
  compileProductJson,
  readProductJsonArtifact,
  validateProductJsonDoc,
} from "../../software/productjson/compile";
import { logger } from "../../logger";

export function createSoftwareRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  /** 分支状态：开关、生成器目录/能否加载、支持的模组、平台账号是否齐全 */
  router.get("/productjson/status", async (_req, res) => {
    const settings = getProductJsonSettings();
    const loaded = await tryLoadProductJsonLib(settings);
    const modules = loaded.lib
      ? await listProductJsonModules(settings).catch(() => [])
      : [];
    res.json({
      enabled: settings.mode !== "off",
      mode: settings.mode,
      live: settings.live,
      dir: settings.dir,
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
      const report = await validateProductJsonDoc(compiled.doc, strict);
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
