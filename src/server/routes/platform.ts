import { Router, json } from "express";
import { requireAdmin } from "../middleware";
import {
  getAdminPlatformSettings,
  getPublicPlatformSettings,
  updatePlatformIdentity,
  updatePlatformLogo,
  updatePlatformScope,
  updatePlatformStarterIdeas,
  updateProductInspirations,
} from "../../db/platformSettings";
import { isConversationHardwareEnabled } from "../../db/hardwareSettings";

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
    res.setHeader("Cache-Control", "no-store");
    res.json(await getAdminPlatformSettings());
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "加载平台配置失败",
    });
  }
});

platformAdminRouter.put("/scope", async (req, res) => {
  try {
    res.json(await updatePlatformScope(req.body?.scope));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存范围说明失败",
    });
  }
});

platformAdminRouter.put("/starter-ideas", async (req, res) => {
  try {
    res.json(await updatePlatformStarterIdeas(req.body?.ideas));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存首页「试试」失败",
    });
  }
});

platformAdminRouter.put("/product-inspirations", async (req, res) => {
  try {
    res.json(await updateProductInspirations(req.body?.items));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存产品灵感失败",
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
