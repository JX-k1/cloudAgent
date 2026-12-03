import { http } from "./client";
import type { RequirementBrief } from "@/types";

export interface CancelRequirementBriefResult {
  brief: RequirementBrief;
  text: string;
}

export async function cancelRequirementBrief(
  briefId: string,
): Promise<CancelRequirementBriefResult> {
  const { data } = await http.post<CancelRequirementBriefResult>("/chat", {
    action: "cancel",
    briefId,
  });
  return data;
}
