import { Router } from "express";
import type { ChatAgent } from "../../agent";
import type { AppConfig } from "../../types";
import type { Session } from "../middleware";
import { handleMessage } from "./chat/message";
import { handleVoiceOptions, handleCancelBrief } from "./chat/briefActions";
import { handleConfirmBrief } from "./chat/confirmBrief";

export function createChatRouter(
  getAgent: (userId: number) => Promise<ChatAgent>,
  getChatConfig: () => AppConfig
) {
  const router = Router();

  router.post("/", async (req, res) => {
    const session = (req as typeof req & { _session?: Session })._session;
    if (!session) return res.status(401).json({ error: "未登录" });
    const context = { req, res, session };
    switch (req.body?.action) {
      case "confirm":
      case "retry":
        return handleConfirmBrief(context, getChatConfig, req.body.action === "retry");
      case "voice_options":
        return handleVoiceOptions(context);
      case "cancel":
        return handleCancelBrief(context);
      default:
        return handleMessage(context, getAgent, getChatConfig);
    }
  });

  return router;
}
