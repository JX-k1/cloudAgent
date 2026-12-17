import { Router } from "express";
import { getUserAvatarByKey } from "../../db/userAvatars";

/**
 * 用户头像只读访问（无需登录头）。
 * key 是随机 32 位字符串，不可枚举；头像内容不可变，可长期缓存。
 * 前端 <img src> 直接引用，避免把 base64 塞进 /auth/me。
 */
const router = Router();

router.get("/:key", async (req, res) => {
  try {
    const asset = await getUserAvatarByKey(String(req.params.key || ""));
    if (!asset) return res.status(404).json({ error: "头像不存在" });
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.type(asset.mime);
    res.sendFile(asset.filePath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: "头像不存在" });
      }
    });
  } catch {
    if (!res.headersSent) res.status(500).json({ error: "加载头像失败" });
  }
});

export default router;
