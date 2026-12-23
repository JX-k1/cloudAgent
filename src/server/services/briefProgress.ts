type BriefStage = "analyzing" | "brief" | "brief_update";

// SSE 断开后生成仍会继续。仅在本次调用期间记录阶段，完成写库后即清除。
const pending = new Map<number, { stage: BriefStage }>();

export function trackBriefGeneration(conversationId: number) {
  const entry: { stage: BriefStage } = { stage: "analyzing" };
  pending.set(conversationId, entry);
  return {
    setStage(stage: BriefStage) {
      entry.stage = stage;
    },
    finish() {
      if (pending.get(conversationId) === entry) pending.delete(conversationId);
    },
  };
}

export function briefStage(conversationId: number) {
  return pending.get(conversationId)?.stage;
}
