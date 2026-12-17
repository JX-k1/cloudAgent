import { addMessage, updateMessage, getLatestMessageId, getConversation } from "../../../db";
import { isProductArchived } from "../../../db/products";
import { invalidateMessages } from "../../../redis";
import { briefMessageContent } from "../../services/requirementBrief";
import { setRequirementBriefMessage, type RequirementBriefRecord } from "../../../db/requirementBriefs";
import type { Session } from "../../middleware";
import type { Request, Response } from "express";

export interface ChatContext {
  req: Request;
  res: Response;
  session: Session;
}

export function openChatStream(res: Response) {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");

  let closed = false;
  res.on("close", () => { closed = true; });
  const safeWrite = (chunk: string) => {
    if (closed || res.writableEnded) return;
    try { res.write(chunk); } catch {}
  };
  const safeEnd = () => {
    if (closed || res.writableEnded) return;
    try { res.end(); } catch {}
  };
  return { safeWrite, safeEnd };
}

export async function conversationInArchivedProduct(
  userId: number,
  conversationId: number | null | undefined,
): Promise<boolean> {
  if (!conversationId) return false;
  const conversation = await getConversation(userId, conversationId);
  return isProductArchived(userId, conversation?.product_id);
}

export async function syncBriefMessage(
  convId: number,
  userId: number,
  record: RequirementBriefRecord,
): Promise<number | null> {
  // 记录简报本版所对应的最新消息位置；前端据此把卡片放回“这次更新发生的那一轮”，
  // 而不是永远停在首次创建的位置，也不是无条件挪到会话末尾。
  const contextMessageId = await getLatestMessageId(convId).catch(() => null);
  const content = briefMessageContent(record.brief, contextMessageId);
  if (record.messageId) {
    await updateMessage(record.messageId, content).catch(() => {});
    try { invalidateMessages(userId, convId); } catch {}
    return record.messageId;
  }
  const row = await addMessage(convId, "system", content).catch(() => null);
  if (row?.id) {
    await setRequirementBriefMessage(record.id, row.id).catch(() => {});
    try { invalidateMessages(userId, convId); } catch {}
    return row.id;
  }
  return null;
}
