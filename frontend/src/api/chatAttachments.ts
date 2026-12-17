import { http } from "./client";
import type { ChatAttachment } from "@/types";

/** 上传单个附件（原始字节 + 头里带文件名），返回可直接渲染/引用的附件快照 */
export async function uploadChatAttachment(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<ChatAttachment> {
  const { data } = await http.post<{ attachment: ChatAttachment }>(
    "/chat/attachments",
    file,
    {
      headers: {
        // 显式给 MIME：后端据此判定 image/file，并校验图片文件头
        "Content-Type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name || "未命名文件"),
      },
      // 文件最大 20MB，给足超时与体积上限
      timeout: 5 * 60 * 1000,
      maxBodyLength: 64 * 1024 * 1024,
      maxContentLength: 64 * 1024 * 1024,
      onUploadProgress: (event) => {
        if (!onProgress || !event.total) return;
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      },
    },
  );
  return data.attachment;
}
