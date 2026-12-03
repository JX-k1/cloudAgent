import { http } from "./client";
import type { FeedbackEntry } from "@/types";

export async function putFeedback(messageId: number, rating: number, comment = ""): Promise<void> {
  await http.put(`/feedback/${messageId}`, { rating, comment });
}

export async function deleteFeedback(messageId: number): Promise<void> {
  await http.delete(`/feedback/${messageId}`);
}

export async function getFeedbackBatch(ids: number[]): Promise<Record<number, FeedbackEntry>> {
  if (!ids.length) return {};
  const { data } = await http.get<Record<number, FeedbackEntry>>("/feedback/batch", {
    params: { ids: ids.join(",") },
  });
  return data;
}
