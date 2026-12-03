import { http } from "./client";
import type { Conversation, MessageRow } from "@/types";

export async function listConversations(): Promise<Conversation[]> {
  const { data } = await http.get<Conversation[]>("/conversations");
  return data;
}

export async function getMessages(convId: number): Promise<MessageRow[]> {
  const { data } = await http.get<MessageRow[]>(`/conversations/${convId}/messages`);
  return data;
}

export async function selectConversation(convId: number): Promise<void> {
  await http.post(`/conversations/${convId}/select`);
}

export async function createConversation(
  moduleChipId?: number,
  productId?: number,
): Promise<Conversation> {
  const { data } = await http.post<Conversation>("/conversations", {
    moduleChipId,
    productId,
  });
  return data;
}

export async function updateConversationChip(
  convId: number,
  moduleChipId: number | null,
): Promise<Conversation> {
  const { data } = await http.put<Conversation>(`/conversations/${convId}/chip`, {
    moduleChipId,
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
