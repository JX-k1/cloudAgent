import { getConversation, addMessage } from "../../db";
import { invalidateMessages } from "../../redis";
import { ChatRun } from "../services/chatRuns";
import { stopChat } from "../services/stopChat";
import { isStopIntent } from "../services/stopIntent";
import { openChatStream } from "./chat/shared";
import { Router, raw, json } from "express";
import type { ChatAgent } from "../../agent";
import type { AppConfig } from "../../types";
import type { Session } from "../middleware";
import { handleMessage } from "./chat/message";
import { handleToyUpload, handleVoiceOptions, handleCancelBrief } from "./chat/briefActions";
import { handleConfirmBrief } from "./chat/confirmBrief";

export function createChatRouter(
  getAgent: (userId: number) => Promise<ChatAgent>,
  getChatConfig: () => AppConfig
) {
  const router = Router();
  const parseImages = json({limit:"12mb",inflate:false});
  router.post("/", (req,res,next) => {
    if (req.headers["x-firmware-images"] !== "1") return next();
    parseImages(req,res,(err) => {
      if (err) return next(err);
      if (!["confirm","retry"].includes(req.body?.action) || !req.body?.voice?.templateImages)
        return res.status(400).json({error:"仅固件模板确认请求支持提交替换图片"});
      next();
    });
  });

  router.post("/toy-images/:briefId",raw({type:"multipart/form-data",limit:"6mb",inflate:false}),async(req,res)=>{
    const session=(req as typeof req & {_session?: Session})._session;
    if(!session) return res.status(401).json({error:"未登录"});
    return handleToyUpload({req,res,session});
  });

  router.post("/", async (req, res) => {
    const session = (req as typeof req & { _session?: Session })._session;
    if (!session) return res.status(401).json({ error: "未登录" });
    const context = { req, res, session };
    const action = req.body?.action;
    const typedStop = !action && session.conversationId && !req.body?.attachments?.length &&
      typeof req.body?.message === "string" && isStopIntent(req.body.message);
    if (action === "stop" || typedStop) {
      const id = typedStop ? session.conversationId : Number(req.body.conversationId);
      if (!id || !Number.isSafeInteger(id) || !await getConversation(session.userId, id)) {
        return res.status(404).json({ error: "会话不存在" });
      }
      const result = await stopChat(session.userId, id);
      if (!typedStop) return res.json(result);
      const text = result.ok ? "已停止当前对话执行。" : result.errors.join("；");
      await addMessage(id, "human", req.body.message);
      await addMessage(id, "ai", text);
      invalidateMessages(session.userId, id);
      const { safeWrite, safeEnd } = openChatStream(res);
      safeWrite(`data: ${JSON.stringify({ text })}\n\ndata: [DONE]\n\n`);
      return safeEnd();
    }
    if (action === "voice_options") return handleVoiceOptions(context);
    if (action === "cancel") return handleCancelBrief(context);
    const confirming = action === "confirm" || action === "retry";
    const run = new ChatRun(session.userId, session.conversationId ?? 0, confirming ? "software" : "message");
    try {
      if (confirming) {
        return await handleConfirmBrief(context, getChatConfig, action === "retry", run);
      }
      return await handleMessage(context, getAgent, getChatConfig, run);
    } finally {
      run.finish();
    }
  });

  return router;
}
