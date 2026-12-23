import { http } from "./client";
import type { Conversation, MessageRow } from "@/types";

export async function listConversations(): Promise<Conversation[]> {
  const { data } = await http.get<Conversation[]>("/conversations");
  return data;
}

export async function getMessages(convId: number, checkBrief = false) {
  const { data, headers } = await http.get<MessageRow[]>(`/conversations/${convId}/messages`, {
    params: checkBrief ? { checkBrief: 1 } : undefined,
  });
  const stage = headers?.["x-brief-stage"];
  return {
    messages: data,
    briefStage: stage === "analyzing" || stage === "brief" || stage === "brief_update" ? stage : null,
  };
}

export async function stopConversation(conversationId: number) {
  const { data } = await http.post<{ ok: boolean; errors: string[] }>("/chat", {
    action: "stop", conversationId,
  });
  return data;
}

export async function selectConversation(convId: number): Promise<void> {
  await http.post(`/conversations/${convId}/select`);
}

export async function createConversation(productId?: number): Promise<Conversation> {
  const { data } = await http.post<Conversation>("/conversations", {
    productId,
  });
  return data;
}

export async function updateConversationProduct(
  convId: number,
  productId: number | null,
): Promise<Conversation> {
  const { data } = await http.put<Conversation>(`/conversations/${convId}/product`, {
    productId,
  });
  return data;
}

export async function deleteConversation(convId: number): Promise<boolean> {
  const { data } = await http.delete<{ deleted: boolean }>(`/conversations/${convId}`);
  return data.deleted;
}
