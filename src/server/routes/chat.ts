import { Router } from "express";
import { HumanMessage, AIMessage } from "@langchain/core/messages";
import {
  createConversation,
  addMessage,
  updateMessage,
  getMessages,
  getLatestMessageId,
  getConversation,
  updateConversationTitle,
  updateConversationCategory,
  createTask,
  updateTaskStatus,
  updateTaskPhases,
  getTask,
  countRunningTasksByUser,
  updateConversationChip,
} from "../../db";
import { getModuleChipById } from "../../db/moduleChips";
import { addChatUsage } from "../../db/chatUsage";
import {
  findLatestHardwareProjectByConversation,
  getCurrentHardwareDesign,
} from "../../db/hardware";
import { isConversationHardwareEnabled } from "../../db/hardwareSettings";
import {
  enqueueHardwareRevise,
  hardwareDesignMessageContent,
} from "../../hardware/chatFlow";
import { detectHardwareEditIntent } from "../../hardware/intent";
import { describeHardwareDesignContext } from "../../hardware/specSummary";
import { getPlatformSettings } from "../../db/platformSettings";
import { recordBriefGaps } from "../../db/capabilityGaps";
import {
  buildCapabilityCatalog,
  validateBriefRecommendations,
  type CapabilityCatalogContext,
} from "../services/capabilityCatalog";
import { getProduct, isProductArchived } from "../../db/products";
import { listSites } from "../../db/sites";
import { getModelConfigForScopeSync } from "../../db/modelConfigs";
import { cacheMessages, invalidateMessages, invalidateConversationList } from "../../redis";
import { detectTaskCategory } from "../../taskDetector";
import { omnihilProxy } from "../services/omnihil";
import { streamChat } from "../services/chatService";
import { resolveTargetChipFromBrief } from "../services/targetChip";
import { composeSoftwareTaskContent, briefSoftwareRequirement } from "../services/taskContent";
import { resolveSoftwareBranch } from "../services/softwareBranch";
import { runProductJsonFirmwareFlow } from "../services/productJsonFlow";
import { addTaskPlaceholder, taskProgressContent } from "../services/taskPlaceholder";
import { stripHardwareDeliverables } from "../../hardware/requirementScope";
import {
  briefExplanation,
  briefMessageContent,
  buildRequirementBrief,
  type RequirementBrief,
} from "../services/requirementBrief";
import {
  cancelRequirementBrief,
  createRequirementBrief,
  getActiveRequirementBrief,
  getRequirementBrief,
  setRequirementBriefMessage,
  setRequirementBriefStatus,
  setRequirementBriefExecution,
  markRequirementBriefExecutionFailed,
  updateRequirementBrief,
  type RequirementBriefRecord,
} from "../../db/requirementBriefs";
import {
  createTaskStream,
  settleTaskStream,
  getTaskStreams,
} from "../../ws";
import { createChildLogger } from "../../logger";
import { saveSession } from "../middleware";
import type { Session } from "../middleware";
import type { ChatAgent } from "../../agent";
import type { AppConfig, CachedMessage, TaskPhaseEmit, TokenUsage } from "../../types";

const log = createChildLogger("chat");

/**
 * 记录对话场景的模型用量（对话回复 / 需求简报 / 分类 / 意图识别），
 * 供管理后台按用户、按模型统计 token 消耗。失败静默忽略。
 */
async function recordChatUsage(input: {
  userId: number;
  conversationId: number | null;
  model: string;
  kind: "reply" | "brief" | "classify" | "intent";
  usage?: TokenUsage | null;
  durationMs?: number | null;
}): Promise<void> {
  await addChatUsage({
    userId: input.userId,
    conversationId: input.conversationId,
    model: input.model,
    kind: input.kind,
    inputTokens: input.usage?.inputTokens ?? null,
    outputTokens: input.usage?.outputTokens ?? null,
    totalTokens: input.usage?.totalTokens ?? null,
    durationMs: input.durationMs ?? null,
  });
}

function usageFromRecord(
  raw: Record<string, any> | null | undefined,
): TokenUsage | null {
  if (!raw) return null;
  return {
    inputTokens: Number(raw.input_tokens ?? raw.inputTokens ?? 0) || 0,
    outputTokens: Number(raw.output_tokens ?? raw.outputTokens ?? 0) || 0,
    totalTokens: Number(raw.total_tokens ?? raw.totalTokens ?? 0) || 0,
  };
}

/** 安全地把任意值序列化为可读字符串，用于日志 */
function summarize(value: unknown, max = 500): string {
  try {
    const s = typeof value === "string" ? value : JSON.stringify(value);
    return s.length > max ? `${s.slice(0, max)}…(${s.length})` : s;
  } catch {
    return String(value);
  }
}

async function syncBriefMessage(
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

async function persistBriefGaps(
  brief: RequirementBrief,
  input: {
    userId: number;
    conversationId: number | null;
    productId: number | null;
    requestedText: string;
  },
): Promise<void> {
  if (!brief.gaps.length || !brief.id) return;
  await recordBriefGaps({
    gaps: brief.gaps,
    userId: input.userId,
    conversationId: input.conversationId,
    productId: input.productId,
    briefId: brief.id,
    requestedText: input.requestedText,
    source: "brief",
  }).catch(() => {});
}

function finalizeBriefCapabilities(
  brief: RequirementBrief,
  catalog: CapabilityCatalogContext | null,
): RequirementBrief {
  if (!catalog) {
    return { ...brief, recommendations: [], gaps: [] };
  }
  return validateBriefRecommendations(brief, catalog);
}

export function createChatRouter(
  getAgent: (userId: number) => Promise<ChatAgent>,
  getChatConfig: () => AppConfig
) {
  const router = Router();

  async function conversationInArchivedProduct(
    userId: number,
    conversationId: number | null | undefined,
  ): Promise<boolean> {
    if (!conversationId) return false;
    const conversation = await getConversation(userId, conversationId);
    return isProductArchived(userId, conversation?.product_id);
  }

  router.post("/", async (req, res) => {
    const session = (req as any)._session as Session | undefined;
    if (!session) return res.status(401).json({ error: "未登录" });

    const { message, action, briefId } = req.body as {
      message?: string;
      action?: string;
      briefId?: string;
    };
    if (action === "confirm") {
      return handleConfirmBrief(req, res);
    }
    if (action === "retry") {
      return handleConfirmBrief(req, res, true);
    }
    if (action === "cancel") {
      return handleCancelBrief(req, res);
    }
    if (!message) return res.status(400).json({ error: "消息不能为空" });

    log.info(
      { userId: session.userId, convId: session.conversationId, messagePreview: message.slice(0, 100) },
      "收到聊天请求"
    );

    const config = getChatConfig();
    // 管理后台「硬件工作台 → 运行配置」可关闭「对话中的硬件生成」：
    // 关闭后对话不再识别硬件修改意图，也不会在确认简报时启动硬件设计。
    const hardwareEnabled = isConversationHardwareEnabled();
    const modelConfig = getModelConfigForScopeSync("chat");
    if (!modelConfig || !modelConfig.apiKey) {
      return res.status(503).json({
        error: "没有可用的默认模型，请在管理后台 → 平台配置 → 模型配置中配置 API Key",
      });
    }
    const agent = await getAgent(session.userId);
    agent.userId = session.userId;

    if (await conversationInArchivedProduct(session.userId, session.conversationId)) {
      return res.status(409).json({
        error: "产品已归档，仅支持查看，不能继续对话。请先恢复产品。",
      });
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    // 禁用 Nginx 缓冲，保证 SSE 实时下发
    res.setHeader("X-Accel-Buffering", "no");

    // 客户端断开后，任务仍在后台继续；此处的写入全部静默忽略，避免抛错
    let clientClosed = false;
    res.on("close", () => { clientClosed = true; });
    const rawWrite = res.write.bind(res);
    const rawEnd = res.end.bind(res);
    const safeWrite = (chunk: string) => {
      if (clientClosed || res.writableEnded) return;
      try { rawWrite(chunk); } catch {}
    };
    const safeEnd = () => {
      if (clientClosed || res.writableEnded) return;
      try { rawEnd(); } catch {}
    };

    try {
      let convId = session.conversationId;
      if (!convId) {
        const conv = await createConversation(session.userId);
        convId = conv.id;
        session.conversationId = convId;
        const token = req.headers["x-auth-token"] as string;
        saveSession(token, session);
      }

      const conversation = await getConversation(session.userId, convId);
      const moduleChipId = conversation?.module_chip_id || null;
      let moduleChipName: string | undefined;
      let moduleChipType: string | undefined;
      let environmentId: string | undefined;
      if (moduleChipId) {
        const mc = await getModuleChipById(moduleChipId);
        if (mc) {
          moduleChipName = mc.name;
          moduleChipType = mc.type;
          environmentId = mc.environment_id || undefined;
        }
      }

      // 未指定芯片时使用平台配置的默认执行环境；再没有则交给执行器默认处理
      if (!environmentId) {
        try {
          const settings = await getPlatformSettings();
          environmentId = settings.default_environment_id || undefined;
        } catch {
          // 平台配置读取失败不阻塞对话
        }
      }

      let productContext: string | undefined;
      if (conversation?.product_id) {
        const product = await getProduct(session.userId, conversation.product_id);
        if (product) {
          const brief = (product.brief || "").slice(0, 2000);
          // 带上产品范围：需求简报据此决定 hardwareRequirement 写不写、写多细，
          // 只软件的产品不该产出硬件需求，硬件产品也不该把固件/网页写进板级需求。
          const scopeLabel =
            product.product_scope === "software"
              ? "仅软件（不做电路/PCB）"
              : "软硬件（含电路/PCB，硬件部分单独写入 hardwareRequirement）";
          productContext = [
            "[产品项目上下文]",
            `产品名称：${product.name}`,
            `产品范围：${scopeLabel}`,
            product.reference_mode === "kicad_project"
              ? "参考模式：本地 KiCad 参考工程"
              : "",
            `产品简报：${brief || "暂无"}`,
          ]
            .filter(Boolean)
            .join("\n");
        }
      }

      let capabilityCatalog: CapabilityCatalogContext | null = null;
      try {
        const settings = await getPlatformSettings();
        if (settings.capability_catalog_enabled) {
          capabilityCatalog = await buildCapabilityCatalog({
            message,
            productContext,
            chipName: moduleChipName,
            selectedModuleChipId: moduleChipId,
          });
        }
      } catch {
        // 能力目录失败不阻塞对话
      }

      log.debug(
        { convId, moduleChipId, moduleChipName, moduleChipType, environmentId, productId: conversation?.product_id },
        "会话上下文解析完成"
      );

      // 先取历史（不含本次输入），再立即落库用户消息，
      // 保证任务执行期间切换会话/刷新后仍能看到用户提问。
      const rows = await getMessages(convId);
      const history = rows
        .filter((r) => r.role === "human" || r.role === "ai")
        .map((r) => {
          if (r.role === "human") return new HumanMessage(r.content);
          return new AIMessage(r.content);
        });

      try {
        await addMessage(convId, "human", message);
        try { invalidateMessages(session.userId, convId); } catch {}
        log.info({ convId, userId: session.userId }, "用户消息已落库");
      } catch (err) {
        log.error(
          { convId, err: err instanceof Error ? err.message : err, stack: err instanceof Error ? err.stack : undefined },
          "用户消息落库失败"
        );
      }

      // 正在澄清/等待确认的简报优先处理，避免用户补充信息时又被分类成新任务
      const activeBrief = await getActiveRequirementBrief(convId, session.userId);
      if (activeBrief) {
        // 简报更新同样是一次模型调用，先告诉前端处于“更新简报”阶段
        safeWrite(`data: ${JSON.stringify({ status: "brief_update" })}\n\n`);
        let briefUsage: TokenUsage | null = null;
        const revisedRaw = await buildRequirementBrief({
          model: agent.getModel(),
          input: message,
          history,
          productContext,
          chipName: moduleChipName,
          environmentId,
          previous: activeBrief.brief,
          capabilityContext: capabilityCatalog?.text,
          onUsage: (usage) => {
            briefUsage = usage;
          },
        });
        if (briefUsage) {
          await recordChatUsage({
            userId: session.userId,
            conversationId: convId,
            model: modelConfig.modelName,
            kind: "brief",
            usage: briefUsage,
          });
        }
        const revised = finalizeBriefCapabilities(revisedRaw, capabilityCatalog);
        const updated =
          (await updateRequirementBrief(activeBrief.id, session.userId, revised)) ||
          activeBrief;
        await persistBriefGaps(updated.brief, {
          userId: session.userId,
          conversationId: convId,
          productId: conversation?.product_id ?? null,
          requestedText: message,
        });
        // 先把本轮助手说明落库，再同步简报：简报的 contextMessageId 因而指向
        // 这条说明，刷新历史时卡片会排在说明之后，和实时聊天顺序一致。
        const explanation = briefExplanation(updated.brief);
        await addMessage(convId, "ai", explanation).catch(() => {});
        await syncBriefMessage(convId, session.userId, updated);
        try { invalidateMessages(session.userId, convId); } catch {}
        safeWrite(`data: ${JSON.stringify({ brief: updated.brief })}\n\n`);
        safeWrite(`data: ${JSON.stringify({ text: explanation })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      // 会话里已有硬件项目时，先识别“改电路”的意图，命中则排队修改而不是走普通问答。
      // 关闭对话硬件生成后跳过这一步：不再产生新的硬件生成任务，消息按普通问答处理。
      const hardwareProject = hardwareEnabled
        ? await findLatestHardwareProjectByConversation(session.userId, convId)
        : null;
      if (hardwareProject) {
        const design = await getCurrentHardwareDesign(hardwareProject.id);
        // KiCad 版本的 spec_json 只有 metrics，没有 board/components；
        // 统一由 specSummary 兼容旧结构、新 summary 与 kicad_yaml 三种来源。
        const projectContext = describeHardwareDesignContext({
          name: hardwareProject.name,
          design,
        });
        const recent = rows
          .filter((row) => row.role === "human" || row.role === "ai")
          .slice(-6)
          .map((row) => `${row.role === "human" ? "用户" : "助手"}：${row.content.slice(0, 300)}`)
          .join("\n");

        let intentUsage: TokenUsage | null = null;
        const intent = await detectHardwareEditIntent({
          model: agent.getModel(),
          message,
          projectContext,
          conversation: recent,
          onUsage: (usage) => {
            intentUsage = usage;
          },
        });
        if (intentUsage) {
          await recordChatUsage({
            userId: session.userId,
            conversationId: convId,
            model: modelConfig.modelName,
            kind: "intent",
            usage: intentUsage,
          });
        }

        if (intent.edit) {
          log.info(
            { convId, projectId: hardwareProject.id, instruction: intent.instruction },
            "识别为硬件修改意图",
          );
          const { jobId } = await enqueueHardwareRevise({
            userId: session.userId,
            project: hardwareProject,
            instruction: intent.instruction,
            conversationId: convId,
          });

          const hasCard = rows.some((row) => {
            if (row.role !== "system") return false;
            try {
              const data = JSON.parse(row.content);
              return (
                data?.type === "hardware_design" &&
                Number(data?.projectId) === hardwareProject.id
              );
            } catch {
              return false;
            }
          });
          if (!hasCard) {
            await addMessage(
              convId,
              "system",
              hardwareDesignMessageContent(hardwareProject.id, hardwareProject.name, jobId),
            ).catch(() => {});
          }

          const text = `收到，正在按你的要求调整「${hardwareProject.name}」的硬件设计，完成后会更新下方卡片。`;
          await addMessage(convId, "ai", text).catch(() => {});
          try { invalidateMessages(session.userId, convId); } catch {}
          safeWrite(
            `data: ${JSON.stringify({
              hardware: {
                projectId: hardwareProject.id,
                jobId,
                name: hardwareProject.name,
              },
            })}\n\n`,
          );
          safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
          safeWrite("data: [DONE]\n\n");
          safeEnd();
          return;
        }
      }

      let classifyUsage: TokenUsage | null = null;
      // 带上上一轮助手回复：用户回 "B"/"直接出图" 这类短指令时，
      // 只有结合上下文才能判断是不是要继续做设计（出需求简报）。
      const previousReply = rows
        .filter((row) => row.role === "ai" && !/^\s*\{/.test(row.content))
        .slice(-1)[0]?.content;
      const detection = await detectTaskCategory(message, {
        previousReply,
        onUsage: (usage) => {
          classifyUsage = usage;
        },
      });
      if (classifyUsage) {
        await recordChatUsage({
          userId: session.userId,
          conversationId: convId,
          model: modelConfig.modelName,
          kind: "classify",
          usage: classifyUsage,
        });
      }
      await updateConversationCategory(convId, detection?.category ?? "none").catch(() => {});
      log.info(
        { convId, category: detection?.category ?? "none", taskName: detection?.taskName },
        "任务分类完成"
      );

      if (detection?.category === "code") {
        // 需求简报是独立的一次模型调用，先发阶段帧，前端据此显示生成提示
        safeWrite(`data: ${JSON.stringify({ status: "brief" })}\n\n`);
        let briefUsage: TokenUsage | null = null;
        const briefRaw = await buildRequirementBrief({
          model: agent.getModel(),
          input: message,
          history,
          productContext,
          chipName: moduleChipName,
          environmentId,
          capabilityContext: capabilityCatalog?.text,
          onUsage: (usage) => {
            briefUsage = usage;
          },
        });
        if (briefUsage) {
          await recordChatUsage({
            userId: session.userId,
            conversationId: convId,
            model: modelConfig.modelName,
            kind: "brief",
            usage: briefUsage,
          });
        }
        const brief = finalizeBriefCapabilities(briefRaw, capabilityCatalog);
        const messageRow = await addMessage(convId, "system", briefMessageContent(brief));
        let record: RequirementBriefRecord | null = null;
        try {
          record = await createRequirementBrief({
            brief,
            conversationId: convId,
            userId: session.userId,
            productId: conversation?.product_id ?? null,
            messageId: messageRow.id,
          });
        } catch (err) {
          log.error(
            { convId, briefId: brief.id, err: err instanceof Error ? err.message : err },
            "需求简报写入正式表失败，保留消息快照等待回填",
          );
        }
        await persistBriefGaps(record?.brief || brief, {
          userId: session.userId,
          conversationId: convId,
          productId: conversation?.product_id ?? null,
          requestedText: message,
        });
        const explanation = briefExplanation(record?.brief || brief);
        await addMessage(convId, "ai", explanation);
        if (history.length === 0) {
          const title = message.slice(0, 30).replace(/\n/g, " ").trim() || "新对话";
          await updateConversationTitle(convId, title).catch(() => {});
          invalidateConversationList(session.userId);
        }
        try { invalidateMessages(session.userId, convId); } catch {}
        safeWrite(`data: ${JSON.stringify({ brief: record?.brief || brief })}\n\n`);
        safeWrite(`data: ${JSON.stringify({ text: explanation })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      if (detection?.category === "chat") {
        // 技术问答不再派发执行器任务，直接由对话模型回答
        log.info({ convId }, "chat 分类：直接回答，不创建任务");
      }

      const contextPrefix = productContext;
      const replyStartedAt = Date.now();

      const { fullContent, usage: combinedUsage } = await streamChat(
        {
          model: agent.getModel(),
          systemPrompt: modelConfig.systemPrompt,
          maxHistoryTokens: modelConfig.maxHistoryTokens,
          history,
          input: message,
          contextPrefix,
          userId: session.userId,
          conversationId: convId,
        },
        {
          onText: (text) => {
            safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
          },
          onToolCall: (names) => {
            safeWrite(`data: ${JSON.stringify({ text: `\n[调用工具: ${names.join(", ")}]\n` })}\n\n`);
          },
        }
      );

      await recordChatUsage({
        userId: session.userId,
        conversationId: convId,
        model: modelConfig.modelName,
        kind: "reply",
        usage: usageFromRecord(combinedUsage),
        durationMs: Date.now() - replyStartedAt,
      });

      if (combinedUsage) {
        safeWrite(`data: ${JSON.stringify({
          usage: {
            inputTokens: combinedUsage.input_tokens ?? 0,
            outputTokens: combinedUsage.output_tokens ?? 0,
            totalTokens: combinedUsage.total_tokens ?? 0,
          },
        })}\n\n`);
      }

      await addMessage(convId, "ai", fullContent);
      try { invalidateMessages(session.userId, convId); } catch {}

      const cached: CachedMessage[] = [
        ...history.map((m) => ({
          role: m.getType(),
          content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
        })),
        { role: "human", content: message },
      ];
      cached.push({ role: "ai", content: fullContent });
      await cacheMessages(session.userId, convId, cached).catch(() => {});
      invalidateConversationList(session.userId);

      if (history.length === 0 && fullContent) {
        const title = message.slice(0, 30).replace(/\n/g, " ").trim() || "新对话";
        await updateConversationTitle(convId, title);
        invalidateConversationList(session.userId);
      }

      safeWrite("data: [DONE]\n\n");
      safeEnd();
    } catch (err: any) {
      log.error(
        { err: err?.message, stack: err?.stack },
        "聊天请求处理失败"
      );
      safeWrite(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      safeEnd();
    }
  });

  async function handleConfirmBrief(req: any, res: any, retry = false) {
    const session = (req as any)._session as Session | undefined;
    if (!session) return res.status(401).json({ error: "未登录" });
    const briefId = String(req.body?.briefId || "").trim();
    const convId = session.conversationId;
    if (!briefId || !convId) {
      return res.status(400).json({ error: "缺少需求简报或会话" });
    }
    if (await conversationInArchivedProduct(session.userId, convId)) {
      return res.status(409).json({
        error: "产品已归档，仅支持查看，不能执行需求简报。请先恢复产品。",
      });
    }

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

    try {
      const config = getChatConfig();
      const conversation = await getConversation(session.userId, convId);
      if (!conversation) {
        safeWrite(`data: ${JSON.stringify({ error: "会话不存在" })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      const record = await getRequirementBrief(briefId, session.userId);
      if (!record || record.conversationId !== convId) {
        safeWrite(`data: ${JSON.stringify({ error: "需求简报不存在" })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      let brief = record.brief;
      if (retry) {
        const canRetry =
          record.status === "awaiting_confirmation" ||
          (record.status === "confirmed" &&
            (record.executionStatus === "failed" ||
              record.executionStatus === "timeout"));
        if (!canRetry) {
          safeWrite(`data: ${JSON.stringify({
            error: "当前需求没有可重试的软件执行记录，请重新发起需求。",
          })}\n\n`);
          safeWrite("data: [DONE]\n\n");
          safeEnd();
          return;
        }
        if (brief.questions.length) {
          safeWrite(`data: ${JSON.stringify({ error: "需求还没有澄清完成，请先补充关键信息" })}\n\n`);
          safeWrite("data: [DONE]\n\n");
          safeEnd();
          return;
        }
        if (brief.feasibility?.hardwareOnly === true) {
          safeWrite(`data: ${JSON.stringify({
            error: "这份需求只包含硬件设计，没有可重试的软件任务。",
          })}\n\n`);
          safeWrite("data: [DONE]\n\n");
          safeEnd();
          return;
        }
      } else if (brief.status !== "awaiting_confirmation" || brief.questions.length) {
        safeWrite(`data: ${JSON.stringify({ error: "需求还没有澄清完成，请先补充关键信息" })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      // 管理后台关闭「对话中的硬件生成」后，确认只跑软件；
      // 老前端仍可能带 mode=hardware，这里直接给出可读提示。
      const hardwareEnabled = isConversationHardwareEnabled();
      if (!hardwareEnabled && req.body?.mode === "hardware") {
        safeWrite(`data: ${JSON.stringify({
          error: "管理后台已关闭「对话中的硬件生成」，当前只能执行软件任务。",
        })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      // 重试只重跑软件部分；硬件项目已经存在时会被复用，不会重复创建
      const softwareMode = retry || req.body?.mode === "software" || !hardwareEnabled;
      const hardwareMode = hardwareEnabled && !retry && req.body?.mode === "hardware";
      if (
        !softwareMode &&
        !hardwareMode &&
        hardwareEnabled &&
        (brief.feasibility?.level === "blocked" ||
          brief.feasibility?.softwareOnly === false)
      ) {
        safeWrite(`data: ${JSON.stringify({
          error:
            "这个需求包含硬件范围，请在对话里点「确认并开始」——软件任务和硬件设计会同时开始。",
        })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      // 关闭对话硬件生成后，纯硬件需求没有可交给执行器的软件部分：
      // 不要提交一个空的软件任务，直接提示用户补充软件需求。
      if (!hardwareEnabled && !briefSoftwareRequirement(brief).trim()) {
        safeWrite(`data: ${JSON.stringify({
          error:
            "管理后台已关闭「对话中的硬件生成」，这份需求只包含硬件设计。请补充软件/固件需求后再确认，或在运行配置里重新开启硬件生成。",
        })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      // 目标芯片由模型在需求简报里自主判断：会话已指定则沿用，否则采用模型选定的芯片/模组
      const targetChip = await resolveTargetChipFromBrief(brief, {
        selectedModuleChipId: conversation.module_chip_id,
      });
      if (targetChip?.source === "model") {
        await updateConversationChip(session.userId, convId, targetChip.id).catch(() => {});
        invalidateConversationList(session.userId);
        log.info(
          { convId, moduleChipId: targetChip.id, moduleChipName: targetChip.name },
          "采用模型自主选定的目标芯片",
        );
      }

      // 纯硬件需求：只确认简报，不创建软件任务；硬件生成由 /hardware/chat/start 负责
      if (hardwareMode) {
        const confirmed =
          (await setRequirementBriefStatus(briefId, "confirmed", "system", "hardware")) ||
          record;
        await syncBriefMessage(convId, session.userId, confirmed);
        const text =
          "已确认硬件设计，正在对话中生成，请查看下方硬件卡片。";
        await addMessage(convId, "ai", text).catch(() => {});
        try { invalidateMessages(session.userId, convId); } catch {}
        safeWrite(`data: ${JSON.stringify({ brief: confirmed.brief })}\n\n`);
        safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      const runningCount = await countRunningTasksByUser(session.userId);
      if (runningCount > 0) {
        safeWrite(`data: ${JSON.stringify({ text: "你有一个编程任务正在执行中，请等待完成后再确认新任务。" })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      const moduleChipName = targetChip?.name;
      const moduleChipType = targetChip?.type;
      let environmentId = targetChip?.environmentId || undefined;
      if (!environmentId) {
        try {
          const settings = await getPlatformSettings();
          environmentId = settings.default_environment_id || undefined;
        } catch {}
      }

      // 软件任务只吃软件范围：电路/PCB/器件/结构由硬件设计卡片负责
      let taskContent = composeSoftwareTaskContent(brief);
      if (conversation.product_id) {
        const product = await getProduct(session.userId, conversation.product_id);
        if (product) {
          // 产品简报同样只保留软件相关内容，避免把硬件描述带进任务输入
          const productBrief = stripHardwareDeliverables(
            (product.brief || "").slice(0, 2000),
          );
          const header = [
            "[产品上下文]",
            `产品名称：${product.name}`,
            productBrief ? `产品简报：${productBrief}` : "",
          ]
            .filter(Boolean)
            .join("\n");
          taskContent = `${header}\n\n${taskContent}`;
        }
      }
      if (moduleChipName) {
        const chipLabel = moduleChipType === "module" ? "模组" : "芯片";
        taskContent = `[目标芯片] ${moduleChipName}（${chipLabel}）\n\n${taskContent}`;
      }

      const { list: siteList } = await listSites(1, 1);
      const defaultSite = siteList[0] || null;

      const confirmed =
        (await setRequirementBriefStatus(briefId, "confirmed", "system", "confirmed")) ||
        record;
      brief = confirmed.brief;
      await syncBriefMessage(convId, session.userId, confirmed);

      // 软件生成分支：需求涉及已支持的模组芯片（如 CI-03T）时，走本地
      // 「产品版本 JSON → 固件」；其余情况保持原链路（远端执行器）。
      // 生成器不可用时 auto 模式自动回退，force 模式直接报错。
      const softwareBranch = await resolveSoftwareBranch({
        brief,
        chipNames: [targetChip?.name, moduleChipName],
      }).catch((err) => {
        log.warn(
          { convId, err: err instanceof Error ? err.message : err },
          "软件生成分支判定失败，回退远端执行器",
        );
        return null;
      });
      if (softwareBranch?.branch === "productjson" && softwareBranch.module) {
        log.info(
          { convId, briefId, module: softwareBranch.module.name, reason: softwareBranch.reason },
          "软件生成走产品版本 JSON / 固件分支",
        );
        await runProductJsonFirmwareFlow({
          res,
          write: safeWrite,
          end: safeEnd,
          userId: session.userId,
          conversationId: convId,
          briefId,
          brief,
          taskContent,
          module: softwareBranch.module,
          config,
          timeoutMs: config.taskTimeoutMs,
        });
        return;
      }
      if (softwareBranch?.forced) {
        log.error({ convId, reason: softwareBranch.reason }, "产品版本固件生成器不可用（force）");
        const failed = await markRequirementBriefExecutionFailed(
          briefId,
          softwareBranch.reason.slice(0, 500),
        );
        if (failed) {
          await syncBriefMessage(convId, session.userId, failed);
          safeWrite(`data: ${JSON.stringify({ brief: failed.brief })}\n\n`);
        }
        safeWrite(
          `data: ${JSON.stringify({ text: `产品版本固件生成器不可用：${softwareBranch.reason}` })}\n\n`,
        );
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      if (softwareBranch?.libError) {
        log.warn({ convId, libError: softwareBranch.libError }, "产品版本 JSON 生成器不可用，回退远端执行器");
      }

      let remoteTaskId: string | null = null;
      try {
        const proxy = await omnihilProxy("POST", "chat", {
          content: taskContent,
          userId: String(session.userId),
          conversationId: `conv-${convId}`,
          type: "code",
          environmentId,
          moduleChipName,
          moduleChipType,
        }, undefined, defaultSite?.id, config.omnihilTimeoutMs);
        if (proxy.status === 201 && proxy.data?.taskId) {
          remoteTaskId = String(proxy.data.taskId);
        } else {
          log.warn(
            { convId, status: proxy.status, data: summarize(proxy.data) },
            "确认计划后创建远程代码任务失败",
          );
        }
      } catch (err) {
        log.error(
          { convId, err: err instanceof Error ? err.message : err },
          "确认计划后创建远程代码任务异常",
        );
      }

      if (!remoteTaskId) {
        const failed = await markRequirementBriefExecutionFailed(
          briefId,
          "无法创建执行任务",
        );
        if (failed) {
          await syncBriefMessage(convId, session.userId, failed);
          // 保持“已确认”，前端不再显示确认/取消按钮，只展示后续兜底操作
          safeWrite(`data: ${JSON.stringify({ brief: failed.brief })}\n\n`);
        }
        safeWrite(`data: ${JSON.stringify({ text: "软件任务未能启动，你可以先继续硬件设计，或稍后重试软件。" })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }

      const tid = remoteTaskId;
      const phasesEmitted: TaskPhaseEmit[] = [];
      await createTask({
        taskId: tid,
        conversationId: convId,
        userId: session.userId,
        taskName: brief.taskName,
        taskDescription: brief.taskDescription || brief.summary,
        userMessage: taskContent,
      }).catch(() => {});
      await setRequirementBriefExecution(briefId, tid, "running").catch(() => {});
      const placeholderId = await addTaskPlaceholder(
        convId,
        session.userId,
        tid,
        brief.taskName,
        brief.taskDescription || brief.summary,
      );
      createTaskStream(tid, {
        res,
        conversationId: convId,
        userId: session.userId,
        phasesEmitted,
        timeout: setTimeout(async () => {
          safeWrite(`data: ${JSON.stringify({ task_timeout: { taskId: tid } })}\n\n`);
          settleTaskStream(tid);
          await updateTaskStatus(tid, "timeout");
          await updateTaskPhases(tid, phasesEmitted);
        }, config.taskTimeoutMs),
      });
      safeWrite(`data: ${JSON.stringify({
        task: { taskId: tid, name: brief.taskName, description: brief.taskDescription || brief.summary },
      })}\n\n`);

      const stream = getTaskStreams().get(tid);
      if (stream?.donePromise) await stream.donePromise;
      const task = await getTask(tid);
      const finalExecutionStatus =
        task?.status === "completed"
          ? "completed"
          : task?.status === "timeout"
            ? "timeout"
            : task?.status === "failed"
              ? "failed"
              : "failed";
      await setRequirementBriefExecution(briefId, tid, finalExecutionStatus).catch(() => {});
      if (placeholderId) {
        await updateMessage(
          placeholderId,
          taskProgressContent({
            taskId: tid,
            name: brief.taskName,
            description: brief.taskDescription || brief.summary,
            status: task?.status || "completed",
            result: task?.result || "",
            firmwareLink: task?.firmware_link || "",
            phases: phasesEmitted,
          }),
        ).catch(() => {});
        try { invalidateMessages(session.userId, convId); } catch {}
      }

      const label =
        task?.status === "completed"
          ? "已完成"
          : task?.status === "failed"
            ? "执行失败"
            : task?.status === "timeout"
              ? "已超时"
              : "已结束";
      let text = `已按确认的计划执行，任务${label}。`;
      if (task?.result) text += `\n\n${task.result.slice(0, 1200)}`;
      safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
      await addMessage(convId, "ai", text).catch(() => {});
      try { invalidateMessages(session.userId, convId); } catch {}
      invalidateConversationList(session.userId);
      safeWrite("data: [DONE]\n\n");
      safeEnd();
    } catch (err) {
      log.error(
        { err: err instanceof Error ? err.message : err },
        "确认需求简报失败",
      );
      safeWrite(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : "确认执行失败" })}\n\n`);
      safeWrite("data: [DONE]\n\n");
      safeEnd();
    }
  }

  async function handleCancelBrief(req: any, res: any) {
    const session = (req as any)._session as Session | undefined;
    if (!session) return res.status(401).json({ error: "未登录" });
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

  return router;
}
