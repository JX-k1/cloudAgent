import { Router, json } from "express";
import { requireAdmin } from "../middleware";
import {
  BUILTIN_EXECUTION_ENVIRONMENTS,
  getPublicPlatformSettings,
  getPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformExecution,
  updateCapabilityCatalogEnabled,
} from "../../db/platformSettings";
import { isConversationHardwareEnabled } from "../../db/hardwareSettings";
import { listModuleChips } from "../../db/moduleChips";

export const platformPublicRouter = Router();

platformPublicRouter.get("/", async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    // 对话页据此决定是否展示/触发硬件生成（管理后台 → 硬件工作台 → 运行配置 可切换）
    res.json({
      ...(await getPublicPlatformSettings()),
      conversationHardwareEnabled: isConversationHardwareEnabled(),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "加载平台配置失败",
    });
  }
});

export const platformAdminRouter = Router();

platformAdminRouter.use(requireAdmin);
platformAdminRouter.use(json({ limit: "2mb" }));

platformAdminRouter.get("/", async (_req, res) => {
  try {
    const settings = await getPlatformSettings();
    res.setHeader("Cache-Control", "no-store");
    res.json({
      name: settings.name,
      versionLabel: settings.version_label,
      defaultEnvironmentId: settings.default_environment_id || null,
      capabilityCatalogEnabled: Number(settings.capability_catalog_enabled ?? 1) !== 0,
      logoUrl: settings.logo_data,
      updatedAt: settings.updated_at,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "加载平台配置失败",
    });
  }
});

platformAdminRouter.put("/", async (req, res) => {
  try {
    const name = String(req.body?.name ?? "").trim();
    const versionLabel = String(req.body?.versionLabel ?? "").trim();
    if (!name) return res.status(400).json({ error: "平台名称不能为空" });
    if (name.length > 100) {
      return res.status(400).json({ error: "平台名称不能超过 100 个字符" });
    }
    if (versionLabel.length > 30) {
      return res.status(400).json({ error: "版本标识不能超过 30 个字符" });
    }
    res.json(
      await updatePlatformIdentity(
        name,
        versionLabel || "内测版",
      ),
    );
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存平台配置失败",
    });
  }
});

platformAdminRouter.get("/environments", async (_req, res) => {
  try {
    const map = new Map<
      string,
      { value: string; label: string; description: string; source: string }
    >();
    for (const environment of BUILTIN_EXECUTION_ENVIRONMENTS) {
      map.set(environment.value, {
        ...environment,
        source: "builtin",
      });
    }

    const chips = await listModuleChips();
    for (const chip of chips) {
      const environmentId = String(chip.environment_id || "").trim();
      if (!environmentId) continue;
      const existing = map.get(environmentId);
      if (existing) {
        existing.description = `${existing.description}；也用于 ${chip.name}`;
        continue;
      }
      map.set(environmentId, {
        value: environmentId,
        label: `${environmentId}（${chip.name}）`,
        description: "来自模块/芯片配置",
        source: "module_chip",
      });
    }

    res.json({ environments: Array.from(map.values()) });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "加载执行环境列表失败",
    });
  }
});

platformAdminRouter.put("/execution", async (req, res) => {
  try {
    const raw = req.body?.defaultEnvironmentId;
    const defaultEnvironmentId =
      raw === null || raw === undefined || raw === ""
        ? null
        : String(raw).trim().slice(0, 100);
    res.json(await updatePlatformExecution(defaultEnvironmentId));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存执行环境配置失败",
    });
  }
});

platformAdminRouter.put("/capability-catalog", async (req, res) => {
  try {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ error: "缺少 enabled 参数" });
    }
    res.json(await updateCapabilityCatalogEnabled(req.body.enabled));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存能力目录开关失败",
    });
  }
});

platformAdminRouter.post("/logo", async (req, res) => {
  try {
    const dataUrl = String(req.body?.dataUrl ?? "").trim();
    const match = dataUrl.match(
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i,
    );
    if (!match) {
      return res.status(400).json({
        error: "Logo 必须是 PNG / JPEG / WebP / GIF 图片",
      });
    }
    if (dataUrl.length > 2_500_000) {
      return res.status(400).json({ error: "Logo 文件过大，请控制在 1.5MB 以内" });
    }
    const mime = `image/${match[1].toLowerCase()}`;
    res.json(await updatePlatformLogo(dataUrl, mime));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "上传 Logo 失败",
    });
  }
});

platformAdminRouter.delete("/logo", async (_req, res) => {
  try {
    res.json(await updatePlatformLogo(null, null));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "移除 Logo 失败",
    });
  }
});
