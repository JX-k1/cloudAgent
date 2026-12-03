import { Router } from "express";
import { getProductImageByKey } from "../../db/productImages";

/**
 * 产品图片只读访问（无需登录头）。
 * 图片名是随机 32 位 media_key，不可枚举；内容不可变，可长期缓存。
 * 前端 <img src> 直接引用，避免把 base64 塞进列表接口。
 */
const router = Router();

router.get("/:key", async (req, res) => {
  try {
    const asset = await getProductImageByKey(String(req.params.key || ""));
    if (!asset) return res.status(404).json({ error: "图片不存在" });
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.type(asset.mime);
    res.sendFile(asset.filePath, (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ error: "图片不存在" });
      }
    });
  } catch {
    if (!res.headersSent) res.status(500).json({ error: "加载图片失败" });
  }
});

export default router;
