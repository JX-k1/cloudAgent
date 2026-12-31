import { defaultToyPngs, readToySubmission, ToyUploadError, uploadToyImages } from "../../../software/productjson/toyUpload";
import { maxDogFaces,dogFaceSlots,usesDogTemplate, toyText } from "../../../software/productjson/mechanicalDog";
import { addMessage, getConversation } from "../../../db";
import { invalidateMessages, invalidateConversationList } from "../../../redis";
import { resolveTargetChipFromBrief } from "../../services/targetChip";
import { resolveSoftwareBranch } from "../../services/softwareBranch";
import { getModuleCapability } from "../../../software/productjson/lib";
import { buildVoiceOptions } from "../../../software/productjson/voiceOptions";
import { requestedWakeReplacement, wakeReplacementDefaults } from "../../../software/productjson/platformVoice";
import { confirmedWakeEdit } from "../../../software/productjson/wakeRevision";
import { readProductJsonArtifact } from "../../../software/productjson/compile";
import { cancelRequirementBrief, getRequirementBrief } from "../../../db/requirementBriefs";
import { lastCompletedProductJson } from "../../../db/softwareArtifacts";
import { conversationInArchivedProduct, syncBriefMessage, type ChatContext } from "./shared";
import { isFirmwareRef } from "../../../software/firmwareTemplates/reference";
import { frozenVersion } from "../../../software/firmwareTemplates/registry";
import { firmwareVoiceOptions } from "../../../software/firmwareTemplates/generate";

/**
 * 生成前的语音配置选项，含唤醒词列表、灵敏度、唤醒回复、音色、音量、开机播报。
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
  const plan = record.brief.pinPlan;
  if (plan && isFirmwareRef(plan.template)) {
    const version = await frozenVersion(plan.template);
    return res.json({...firmwareVoiceOptions(version,plan,branch.module,capability),briefId});
  }
  const options = buildVoiceOptions(branch.module, capability, record.brief.softwareRequirement);
  const word = requestedWakeReplacement(record.brief.softwareRequirement) ??
    await confirmedWakeEdit(record.brief, session.userId, convId);
  if (word && options.defaultLanguage === "cn") {
    const completed = await lastCompletedProductJson(session.userId, convId);
    const previous = completed
      ? await readProductJsonArtifact(completed.task_id).then(JSON.parse).catch(() => undefined)
      : undefined;
    options.defaults = wakeReplacementDefaults(branch.module, capability, options.defaults, word, previous);
  }
  const text=toyText(record.brief);
  const toyFacesEnabled=branch.module.pSystem==="jl_ac791n" && usesDogTemplate(record.brief);
  const toySlots=toyFacesEnabled ? dogFaceSlots(text):undefined;
  const toyDefaults = toyFacesEnabled ? (await defaultToyPngs(toySlots)).map(png=>"data:image/png;base64,"+png.toString("base64")) : undefined;
  return res.json({...options,toyFacesEnabled,toySlots,toyDefaults,maxDogFaces,briefId});
}

export async function handleToyUpload({req,res,session}:ChatContext) {
  const {userId,conversationId}=session;
  const briefId=String(req.params.briefId||"");
  if(!conversationId || !briefId || !Buffer.isBuffer(req.body))
    return res.status(400).json({error:"请从当前简报提交表情图片"});
  const record=await getRequirementBrief(briefId,userId);
  if(!record || record.conversationId!==conversationId || !await getConversation(userId,conversationId))
    return res.status(404).json({error:"未找到当前会话的简报"});
  if(await conversationInArchivedProduct(userId,conversationId) || record.status==="cancelled" ||
     record.executionStatus==="running" || record.executionStatus==="completed")
    return res.status(409).json({error:"当前简报状态不允许上传"});
  const text=toyText(record.brief);
  const branch=await resolveSoftwareBranch({brief:record.brief,chipNames:[resolveTargetChipFromBrief(record.brief)?.name]});
  if(branch.branch!=="productjson" || branch.module?.pSystem!=="jl_ac791n" || !usesDogTemplate(record.brief))
    return res.status(400).json({error:"当前简报不使用机械小狗表情"});
  const controller=new AbortController();
  res.once("close",()=>controller.abort());
  try {
    const {slots,files}=await readToySubmission(req.headers["content-type"]||"",req.body,dogFaceSlots(text));
    const keys=await uploadToyImages({userId,briefId,slots},files,AbortSignal.any([controller.signal,AbortSignal.timeout(90000)]));
    return res.json({keys});
  } catch(err) {
    if(res.destroyed) return;
    return res.status(422).json({error:err instanceof ToyUploadError ? err.message : "表情上传失败，请稍后重试"});
  }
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
