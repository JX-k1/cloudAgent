import { addMessage, getConversation } from "../../../db";
import { invalidateMessages, invalidateConversationList } from "../../../redis";
import { resolveTargetChipFromBrief } from "../../services/targetChip";
import { resolveSoftwareBranch } from "../../services/softwareBranch";
import { getModuleCapability } from "../../../software/productjson/lib";
import { buildVoiceOptions } from "../../../software/productjson/voiceOptions";
import { cancelRequirementBrief, getRequirementBrief } from "../../../db/requirementBriefs";
import { conversationInArchivedProduct, syncBriefMessage, type ChatContext } from "./shared";

/**
 * 生成前的语音配置选项：唤醒词候选、模组实际支持的音色（含试听地址）、开机播报候选。
 * 只在「产品版本 JSON」分支返回 required=true，其它分支前端不用弹窗。
 */
export async function handleVoiceOptions({ req, res, session }: ChatContext) {
  const briefId = String(req.body?.briefId || "").trim();
  const convId = session.conversationId;
  if (!briefId || !convId) {
    return res.status(400).json({ error: "缺少需求简报或会话" });
  }
  const conversation = await getConversation(session.userId, convId);
  if (!conversation) return res.status(404).json({ error: "会话不存在" });
  const record = await getRequirementBrief(briefId, session.userId);
  if (!record || record.conversationId !== convId) {
    return res.status(404).json({ error: "需求简报不存在" });
  }
  const targetChip = resolveTargetChipFromBrief(record.brief);
  const branch = await resolveSoftwareBranch({
    brief: record.brief,
    chipNames: [targetChip?.name],
  }).catch(() => null);
  if (branch?.branch !== "productjson" || !branch.module) {
    return res.json({ required: false });
  }
  const capability = await getModuleCapability(branch.module.name);
  return res.json(buildVoiceOptions(branch.module, capability, record.brief.softwareRequirement));
}

export async function handleCancelBrief({ req, res, session }: ChatContext) {
  const briefId = String(req.body?.briefId || "").trim();
  const convId = session.conversationId;
  if (!briefId || !convId) {
    return res.status(400).json({ error: "缺少需求简报或会话" });
  }
  if (await conversationInArchivedProduct(session.userId, convId)) {
    return res.status(409).json({
      error: "产品已归档，仅支持查看，不能修改需求简报。请先恢复产品。",
    });
  }
  try {
    const record = await getRequirementBrief(briefId, session.userId);
    if (!record || record.conversationId !== convId) {
      return res.status(404).json({ error: "需求简报不存在" });
    }
    if (record.status === "confirmed") {
      return res.status(409).json({ error: "需求已经确认执行，不能取消" });
    }
    const cancelled = await cancelRequirementBrief(briefId, session.userId);
    if (!cancelled) return res.status(404).json({ error: "需求简报不存在" });
    await syncBriefMessage(convId, session.userId, cancelled);
    const text = "需求简报已取消，你可以继续调整或重新发起需求。";
    await addMessage(convId, "ai", text).catch(() => {});
    try { invalidateMessages(session.userId, convId); } catch {}
    invalidateConversationList(session.userId);
    res.json({ brief: cancelled.brief, text });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "取消需求失败",
    });
  }
}
