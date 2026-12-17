import { computed, ref, type Ref } from "vue";
import type { ChatAttachment } from "@/types";
import { errMsg } from "@/api/client";
import { uploadChatAttachment } from "@/api/chatAttachments";

/** 与后端一致的体积上限：图片 4MB、普通文件 20MB、一条消息最多 6 个 */
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const FILE_MAX_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHMENTS = 6;
const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export interface DraftAttachment {
  key: string;
  name: string;
  size: number;
  kind: "image" | "file";
  status: "uploading" | "done" | "error";
  progress: number;
  attachment?: ChatAttachment;
  error?: string;
  /** 重试用的原始文件（不渲染） */
  file?: File;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function useChatAttachments(
  readOnly: Readonly<Ref<boolean>>,
  streaming: Readonly<Ref<boolean>>,
  showToast: (message: string) => void,
) {
  const drafts = ref<DraftAttachment[]>([]);
  const fileInputEl = ref<HTMLInputElement | null>(null);
  const dragActive = ref(false);
  let dragDepth = 0;

  const uploadingCount = computed(
    () => drafts.value.filter((draft) => draft.status === "uploading").length,
  );
  const readyAttachments = computed(() =>
    drafts.value
      .filter((draft) => draft.status === "done" && draft.attachment)
      .map((draft) => draft.attachment as ChatAttachment),
  );
  function newDraftKey(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function pickFiles() {
    if (readOnly.value || streaming.value) return;
    fileInputEl.value?.click();
  }

  function onFileInputChange(event: Event) {
    const target = event.target as HTMLInputElement;
    const files = target.files ? [...target.files] : [];
    // 允许再次选择同一个文件
    target.value = "";
    void addFiles(files);
  }

  /** 加入草稿并立即后台上传；失败留在附件栏里可重试 */
  async function addFiles(files: File[]) {
    if (readOnly.value || !files.length) return;
    if (drafts.value.length >= MAX_ATTACHMENTS) {
      showToast(`一条消息最多带 ${MAX_ATTACHMENTS} 个附件`);
      return;
    }

    const jobs: Array<{ key: string; file: File }> = [];
    for (const file of files) {
      if (drafts.value.length >= MAX_ATTACHMENTS) {
        showToast(`一条消息最多带 ${MAX_ATTACHMENTS} 个附件，多余的已跳过`);
        break;
      }
      const kind: "image" | "file" = IMAGE_MIME.includes(file.type) ? "image" : "file";
      const limit = kind === "image" ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
      if (!file.size) {
        showToast(`${file.name || "文件"} 是空文件，已跳过`);
        continue;
      }
      if (file.size > limit) {
        showToast(`${file.name || "文件"} 超过 ${formatBytes(limit)}，已跳过`);
        continue;
      }
      const key = newDraftKey();
      jobs.push({ key, file });
      drafts.value.push({
        key,
        name: file.name || (kind === "image" ? "image.png" : "未命名文件"),
        size: file.size,
        kind,
        status: "uploading",
        progress: 0,
        file,
      });
    }

    await Promise.all(jobs.map(({ key, file }) => uploadDraft(key, file)));
  }

  async function uploadDraft(key: string, file: File) {
    try {
      const attachment = await uploadChatAttachment(file, (percent) => {
        const target = drafts.value.find((item) => item.key === key);
        if (target) target.progress = percent;
      });
      const target = drafts.value.find((item) => item.key === key);
      if (!target) return;
      target.attachment = attachment;
      target.status = "done";
      target.file = undefined;
      target.progress = 100;
    } catch (err) {
      const target = drafts.value.find((item) => item.key === key);
      if (!target) return;
      target.status = "error";
      target.error = errMsg(err);
      showToast(`${target.name} 上传失败：${target.error}`);
    }
  }

  function retryDraft(key: string) {
    const draft = drafts.value.find((item) => item.key === key);
    if (!draft?.file || draft.status !== "error" || readOnly.value) return;
    draft.status = "uploading";
    draft.progress = 0;
    draft.error = undefined;
    void uploadDraft(key, draft.file);
  }

  function removeDraft(key: string) {
    drafts.value = drafts.value.filter((item) => item.key !== key);
  }

  function clearDrafts() {
    drafts.value = [];
  }

  function hasDraggedFiles(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes("Files"));
  }

  function onDragEnter(event: DragEvent) {
    if (!hasDraggedFiles(event) || readOnly.value) return;
    dragDepth += 1;
    dragActive.value = true;
  }

  function onDragOver(event: DragEvent) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }

  function onDragLeave() {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dragActive.value = false;
  }

  function onDrop(event: DragEvent) {
    dragDepth = 0;
    dragActive.value = false;
    const files = event.dataTransfer?.files ? [...event.dataTransfer.files] : [];
    void addFiles(files);
  }

  /** 粘贴图片/文件：和拖入走同一条校验与上传路径 */
  function onPaste(event: ClipboardEvent) {
    const files = event.clipboardData?.files ? [...event.clipboardData.files] : [];
    if (!files.length) return;
    event.preventDefault();
    void addFiles(files);
  }

  function restoreDrafts(attachments: ChatAttachment[]) {
    drafts.value = attachments.map((attachment) => ({
      key: newDraftKey(),
      name: attachment.name,
      size: attachment.size,
      kind: attachment.kind,
      status: "done" as const,
      progress: 100,
      attachment,
    }));
  }

  return {
    drafts, fileInputEl, dragActive, uploadingCount, readyAttachments,
    pickFiles, onFileInputChange, retryDraft, removeDraft, clearDrafts, restoreDrafts,
    onDragEnter, onDragOver, onDragLeave, onDrop, onPaste,
  };
}
