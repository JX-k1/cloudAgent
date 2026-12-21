import type { ChatAttachment } from "@/types";

export interface PendingProductDraft {
  prompt: string;
  productId?: number | null;
  conversationId?: number | null;
  name?: string;
  brief?: string;
  autoSend?: boolean;
  templateId?: string;
  /** 首页输入框里已上传的附件：随首条消息一起带到对话页 */
  attachments?: ChatAttachment[];
}

const DRAFT_KEY = "cloudAgent:pendingProductDraft";

export function saveProductDraft(draft: PendingProductDraft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // sessionStorage 不可用时静默忽略
  }
}

export function takeProductDraft(): PendingProductDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(DRAFT_KEY);
    const parsed = JSON.parse(raw) as PendingProductDraft;
    if (!parsed || typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
      return null;
    }
    return parsed;
  } catch {
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // ignore
    }
    return null;
  }
}

export function hasProductDraft(): boolean {
  try {
    return !!sessionStorage.getItem(DRAFT_KEY);
  } catch {
    return false;
  }
}

export function clearProductDraft(): void {
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // ignore
  }
}

/** 从用户描述中提取一个简短的产品名称 */
export function deriveProductName(prompt: string): string {
  const firstLine = prompt
    .trim()
    .split(/\n/)[0]
    .replace(/^[#>*\-\s]+/, "")
    .trim();
  const title = firstLine || "未命名产品";
  if (title.length <= 200) return title;
  const prefix = title.slice(0, 199).replace(/[\uD800-\uDBFF]$/, "");
  const words = prefix.replace(/\s+\S*$/, "");
  return (words.length >= 160 ? words : prefix).trimEnd() + "…";
}
