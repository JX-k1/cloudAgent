// 对话附件上传 / 读取接口。
//
// 上传用「原始字节 + 头里带文件名」而不是 multipart：
// 少一个 multer 依赖，前端直接 fetch(file) 即可，体积上限也更好控。
// 读取是只读资源（<img src> 直连、文件卡片下载），和头像/产品图一致：
// 挂在限流器与登录中间件之前，靠随机 key 保证不可枚举。

import express, { Router } from "express";
import type { Request, Response } from "express";
import {
  attachmentKindForMime,
  attachmentSnapshot,
  CHAT_ATTACHMENT_MEDIA_PATH,
  MAX_FILE_BYTES,
  readChatAttachmentBytes,
  saveChatAttachment,
  validateChatAttachment,
} from "../../db/chatAttachments";
import type { Session } from "../middleware";
import { createChildLogger } from "../../logger";

const log = createChildLogger("chat-attachments");

/** 请求体上限比单个文件上限略大，避免边界文件被中间件直接拒掉 */
const JSON_LIMIT_BYTES = MAX_FILE_BYTES + 1024 * 1024;

function decodeFileName(header: unknown): string {
  const value = String(header || "").trim();
  if (!value) return "";
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** POST /api/chat/attachments：直接回传文件字节，返回附件快照 */
export function createChatAttachmentUploadRouter(): Router {
  const router = Router();

  router.post(
    "/",
    express.raw({ type: () => true, limit: JSON_LIMIT_BYTES }),
    async (req: Request, res: Response) => {
      const session = (req as any)._session as Session | undefined;
      if (!session) return res.status(401).json({ error: "未登录" });

      const buffer = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buffer || buffer.length === 0) {
        return res.status(400).json({ error: "文件内容为空" });
      }

      const fileName = decodeFileName(req.headers["x-file-name"]) || "未命名文件";
      const mime = String(req.headers["content-type"] || "application/octet-stream");
      const error = validateChatAttachment({ mime, size: buffer.length, fileName });
      if (error) return res.status(400).json({ error });

      try {
        const record = await saveChatAttachment({
          userId: session.userId,
          fileName,
          mime,
          buffer,
        });
        log.info(
          {
            userId: session.userId,
            attachmentId: record.id,
            kind: record.kind,
            mime: record.mime,
            bytes: record.sizeBytes,
          },
          "对话附件已上传",
        );
        res.json({
          attachment: attachmentSnapshot(record),
          kind: attachmentKindForMime(record.mime),
          maxFileBytes: MAX_FILE_BYTES,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "上传失败";
        log.warn({ userId: session.userId, err: message }, "对话附件上传失败");
        res.status(400).json({ error: message });
      }
    },
  );

  return router;
}

/** GET /api/chat-attachments/:id：读取附件内容（图片内联，其余以下载形式返回） */
export function createChatAttachmentMediaRouter(): Router {
  const router = Router();

  router.get("/:id", async (req: Request, res: Response) => {
    const id = String(req.params.id || "");
    const found = await readChatAttachmentBytes(id).catch(() => null);
    if (!found) return res.status(404).json({ error: "附件不存在" });

    const { record, bytes } = found;
    res.setHeader("Content-Type", record.mime);
    // 不允许浏览器按内容嗅探：上传的 HTML/SVG 不能被当页面执行
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Length", String(bytes.length));
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    const encoded = encodeURIComponent(record.fileName || "file");
    res.setHeader(
      "Content-Disposition",
      `${record.kind === "image" ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`,
    );
    res.end(bytes);
  });

  return router;
}

export { CHAT_ATTACHMENT_MEDIA_PATH };
