import { Router } from "express";
import { getProductCoverAssetByKey } from "../../db/productCoverPresets";

/**
 * 产品封面预设图片的只读访问（无需登录头）。
 * media_key 是随机 32 位，不可枚举；内容不可变，可长期缓存。
 */
const router = Router();

router.get("/:key", async (req, res) => {
  try {
    const asset = await getProductCoverAssetByKey(String(req.params.key || ""));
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
