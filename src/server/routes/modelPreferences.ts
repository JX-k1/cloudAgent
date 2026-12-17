// 用户自选模型：对话模型 / 硬件设计模型。
//
// 管理员在「平台配置 → 模型配置」里决定有哪些模型可用、每个场景的默认模型；
// 普通用户在这里切换自己实际使用的模型。选择按用户保存，刷新、换设备都生效；
// 未选择或所选模型被停用/删除时回退管理员默认。

import { Router } from "express";
import { requireAuth, type Session } from "../middleware";
import {
  listUserModelPreferences,
  setUserModelPreference,
} from "../../db/modelConfigs";

const router = Router();

router.use(requireAuth);

router.get("/", async (req, res) => {
  const session = (req as any)._session as Session;
  try {
    res.setHeader("Cache-Control", "no-store");
    res.json(await listUserModelPreferences(session.userId));
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "加载模型选项失败",
    });
  }
});

router.put("/", async (req, res) => {
  const session = (req as any)._session as Session;
  const scope = String(req.body?.scope || "").trim();
  const raw = req.body?.modelConfigId;
  const modelConfigId = raw == null || raw === "" ? null : Number(raw);
  if (
    modelConfigId !== null &&
    (!Number.isInteger(modelConfigId) || modelConfigId <= 0)
  ) {
    return res.status(400).json({ error: "无效的模型 ID" });
  }
  try {
    await setUserModelPreference(session.userId, scope, modelConfigId);
    res.json(await listUserModelPreferences(session.userId));
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : "保存模型选择失败",
    });
  }
});

export default router;
