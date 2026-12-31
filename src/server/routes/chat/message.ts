import { HumanMessage, AIMessage } from "@langchain/core/messages";
import { trackBriefGeneration } from "../../services/briefProgress";
import {
  createConversation,
  addMessage,
  getMessages,
  getConversation,
  updateConversationTitle,
  updateConversationCategory,
} from "../../../db";
import { updateMessageAttachments } from "../../../db/conversations";
import {
  attachmentSnapshot,
  bindChatAttachments,
  MAX_ATTACHMENTS_PER_MESSAGE,
  type ChatAttachmentRow,
} from "../../../db/chatAttachments";
import { preparePromptAttachments } from "../../services/chatAttachments";
import { supportsVisionInput } from "../../services/modelCapabilities";
import { addChatUsage } from "../../../db/chatUsage";
import { findLatestHardwareProjectByConversation, getCurrentHardwareDesign } from "../../../db/hardware";
import { isConversationHardwareEnabled } from "../../../db/hardwareSettings";
import { enqueueHardwareRevise, hardwareDesignMessageContent } from "../../../hardware/chatFlow";
import { detectHardwareEditIntent } from "../../../hardware/intent";
import { describeHardwareDesignContext } from "../../../hardware/specSummary";
import {
  validateBriefRecommendations,
  type CapabilityCatalogContext,
} from "../../services/capabilityCatalog";
import { loadChatContext } from "../../services/chatContext";
import { continueHardware, hardwareFollowUpIntent, offeredHardware } from "../../services/hardwareContinuation";
import { resolveModelConfigForUser } from "../../../db/modelConfigs";
import { cacheMessages, invalidateMessages, invalidateConversationList } from "../../../redis";
import { detectTaskCategory } from "../../../taskDetector";
import { streamChat } from "../../services/chatService";
import { resolveTargetChipFromBrief } from "../../services/targetChip";
import { ONLINE_VOICE_GUIDANCE, isOnlineVoiceRequirement } from "../../../software/productjson/defaultModule";
import type { ChatRun } from "../../services/chatRuns";
import {
  isBriefQuestion,
  briefExplanation,
  briefMessageContent,
  buildRequirementBrief,
  type RequirementBrief,
} from "../../services/requirementBrief";
import {
  createRequirementBrief,
  getActiveRequirementBrief,
  updateRequirementBrief,
  type RequirementBriefRecord,
} from "../../../db/requirementBriefs";
import { createChildLogger } from "../../../logger";
import { saveSession } from "../../middleware";
import type { ChatAgent } from "../../../agent";
import type { AppConfig, CachedMessage, TokenUsage } from "../../../types";
import {
  conversationInArchivedProduct,
  syncBriefMessage,
  openChatStream,
  type ChatContext,
} from "./shared";

/** 只接受上传接口返回的附件 ID；非法值直接忽略，不阻断整轮对话 */
function normalizeAttachmentIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.filter(
    (item): item is string => typeof item === "string" && /^[a-f0-9]{32}$/.test(item),
  );
  return [...new Set(ids)];
}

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

function finalizeBriefCapabilities(
  brief: RequirementBrief,
  catalog: CapabilityCatalogContext | null,
): RequirementBrief {
  if (!catalog) {
    return { ...brief, recommendations: [], gaps: [] };
  }
  return validateBriefRecommendations(brief, catalog);
}

export async function handleMessage(
  { req, res, session }: ChatContext,
  getAgent: (userId: number) => Promise<ChatAgent>,
  getChatConfig: () => AppConfig,
  run: ChatRun,
) {
  const { signal } = run;
  const body = (req.body ?? {}) as { message?: unknown; attachments?: unknown };
  const message = typeof body.message === "string" ? body.message : "";
  const attachmentIds = normalizeAttachmentIds(body.attachments);
  if (attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    return res.status(400).json({
      error: `一条消息最多带 ${MAX_ATTACHMENTS_PER_MESSAGE} 个附件`,
    });
  }
  // 允许“只发附件、不写字”
  if (!message.trim() && attachmentIds.length === 0) {
    return res.status(400).json({ error: "消息不能为空" });
  }

  log.info(
    { userId: session.userId, convId: session.conversationId, messagePreview: message.slice(0, 100) },
    "收到聊天请求"
  );

  const config = getChatConfig();
  // 管理后台「硬件工作台 → 运行配置」可关闭「对话中的硬件生成」：
  // 关闭后对话不再识别硬件修改意图，也不会在确认简报时启动硬件设计。
  const hardwareEnabled = isConversationHardwareEnabled();
  // 用户可在对话页切换对话模型；未选择/所选模型被停用时回退管理员默认
  const modelConfig = await resolveModelConfigForUser(session.userId, "chat");
  if (!modelConfig || !modelConfig.apiKey) {
    return res.status(503).json({
      error: "没有可用的默认模型，请在管理后台 → 平台配置 → 模型配置中配置 API Key",
    });
  }
  const agent = await getAgent(session.userId);
  agent.userId = session.userId;
  // 按本次选择的模型构建实例，不改变该用户名下的默认模型
  const chatModel = agent.getModelFor(modelConfig);

  if (await conversationInArchivedProduct(session.userId, session.conversationId)) {
    return res.status(409).json({
      error: "产品已归档，仅支持查看，不能继续对话。请先恢复产品。",
    });
  }

  const { safeWrite, safeEnd } = openChatStream(res);
  let partialReply = "";
  let progress: ReturnType<typeof trackBriefGeneration> | undefined;

  try {
    let convId = session.conversationId;
    if (!convId) {
      const conv = await createConversation(session.userId);
      convId = conv.id;
      run.conversationId = convId;
      session.conversationId = convId;
      const token = req.headers["x-auth-token"] as string;
      saveSession(token, session);
    }

    // 分类前返回对话页也要能接续等待，不能等模型判定为简报才登记。
    progress = trackBriefGeneration(convId);
    const conversation = await getConversation(session.userId, convId);

    // 先取历史（不含本次输入），再立即落库用户消息，
    // 保证任务执行期间切换会话/刷新后仍能看到用户提问。
    const rows = await getMessages(convId);
    const history = rows
      .filter((r) => r.role === "human" || r.role === "ai")
      .map((r) => {
        if (r.role === "human") return new HumanMessage(r.content);
        return new AIMessage(r.content);
      });

    // 附件先落到用户消息上：绑定失败就整轮失败并明确告知，避免“附件看起来发了但模型没收到”
    let attachmentRecords: ChatAttachmentRow[] = [];
    try {
      const humanMessage = await addMessage(convId, "human", message);
      if (attachmentIds.length) {
        attachmentRecords = await bindChatAttachments({
          ids: attachmentIds,
          userId: session.userId,
          conversationId: convId,
          messageId: humanMessage.id,
        });
        await updateMessageAttachments(
          humanMessage.id,
          attachmentRecords.map(attachmentSnapshot),
        );
      }
      try { invalidateMessages(session.userId, convId); } catch {}
      log.info(
        { convId, userId: session.userId, attachments: attachmentRecords.length },
        "用户消息已落库",
      );
    } catch (err) {
      const text = err instanceof Error ? err.message : "消息保存失败";
      log.error(
        { convId, err: text, stack: err instanceof Error ? err.stack : undefined },
        "用户消息或附件落库失败"
      );
      safeWrite(`data: ${JSON.stringify({ error: `发送失败：${text}` })}\n\n`);
      safeWrite("data: [DONE]\n\n");
      safeEnd();
      return;
    }

    signal.throwIfAborted();
    const activeBrief = await getActiveRequirementBrief(convId, session.userId);
    // 先定位本会话已确认的版本，避免“硬件呢？”被判成新开发需求，或误改后来的草稿。
    const last = rows.at(-1);
    const followUp = !attachmentRecords.length && hardwareFollowUpIntent(message, last?.role === "ai" ? last.content : undefined);
    if (followUp) {
      const reply = await continueHardware({
        userId: session.userId, conversationId: convId, productId: conversation?.product_id ?? null,
        intent: followUp, hasDraft: !!activeBrief, signal,
      });
      if (reply) {
        await addMessage(convId, "ai", reply.text);
        try {
          invalidateMessages(session.userId, convId);
          invalidateConversationList(session.userId);
        } catch { /* 已保存的硬件状态仍可返回 */ }
        safeWrite(`data: ${JSON.stringify(reply)}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
    }

    const { productContext, capabilityCatalog, firmwareTemplate, productBrief, confirmedPins, uploadedVersion } = await loadChatContext(
      session.userId, conversation?.product_id ?? null, message,
    );
    log.debug({ convId, productId: conversation?.product_id }, "会话上下文解析完成");
    // 正在澄清/等待确认的简报优先处理，避免用户补充信息时又被分类成新任务
    const answeringQuestion = !!activeBrief && isBriefQuestion(message);
    if (activeBrief && !answeringQuestion) {
      // 简报更新同样是一次模型调用，先告诉前端处于“更新简报”阶段
      progress.setStage("brief_update");
      safeWrite(`data: ${JSON.stringify({ status: "brief_update" })}\n\n`);
      let briefUsage: TokenUsage | null = null;
      // 上一轮简报里已经选定的主控继续沿用，避免重复追问
      const previousChip = resolveTargetChipFromBrief(activeBrief.brief);
      const revisedRaw = await buildRequirementBrief({
        model: chatModel, signal,
        input: message,
        history,
        productContext,
        firmwareTemplate, productBrief, confirmedPins, uploadedVersion,
        chipName: previousChip?.name,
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
      signal.throwIfAborted();
      const revised = finalizeBriefCapabilities(revisedRaw, capabilityCatalog);
      const updated =
        (await updateRequirementBrief(activeBrief.id, session.userId, revised)) ||
        activeBrief;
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
    const hardwareProject = hardwareEnabled && !answeringQuestion
      ? await findLatestHardwareProjectByConversation(session.userId, convId)
      : null;
    // 只发附件、没有文字时不猜“改电路”意图：没有可判断的自然语言输入，
    // 直接走普通问答（附件内容会在回复请求里补给模型）。
    if (hardwareProject && message.trim()) {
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
        model: chatModel, signal,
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
        // 修改沿用用户选择的硬件设计模型（未选择/已停用时回退默认）
        const hardwareModelConfig = await resolveModelConfigForUser(
          session.userId,
          "hardware",
        );
        signal.throwIfAborted();
        const { jobId } = await enqueueHardwareRevise({
          userId: session.userId,
          project: hardwareProject,
          instruction: intent.instruction,
          conversationId: convId,
          model: hardwareModelConfig?.modelName ?? null,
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
    // 只发附件、没有文字时不做任务分类：没有可分类的自然语言输入，
    // 直接按普通对话回答（附件内容会在下面的流式请求里补给模型）。
    const detection = !answeringQuestion && message.trim()
      ? await detectTaskCategory(message, {
          // 固件后的操作提示含有“原理图/PCB”，不能让旧方案追问规则把“好的”“暂时不要”等判为新任务。
          previousReply: offeredHardware(previousReply) ? undefined : previousReply,
          model: chatModel, signal,
          onUsage: (usage) => {
            classifyUsage = usage;
          },
        })
      : null;
    signal.throwIfAborted();
    if (classifyUsage) {
      await recordChatUsage({
        userId: session.userId,
        conversationId: convId,
        model: modelConfig.modelName,
        kind: "classify",
        usage: classifyUsage,
      });
    }
    if (!answeringQuestion) await updateConversationCategory(convId, detection?.category ?? "none").catch(() => {});
    log.info(
      { convId, category: detection?.category ?? "none", taskName: detection?.taskName },
      "任务分类完成"
    );

    if (detection?.category === "code") {
      // 需求简报是独立的一次模型调用，先发阶段帧，前端据此显示生成提示
      progress.setStage("brief");
      safeWrite(`data: ${JSON.stringify({ status: "brief" })}\n\n`);
      let briefUsage: TokenUsage | null = null;
      const briefRaw = await buildRequirementBrief({
        model: chatModel, signal,
        input: message,
        history,
        productContext,
        firmwareTemplate, productBrief, confirmedPins, uploadedVersion,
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
      signal.throwIfAborted();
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
      const explanation = briefExplanation(record?.brief || brief);
      await addMessage(convId, "ai", explanation);
      if (history.length === 0) {
        const title =
          message.slice(0, 30).replace(/\n/g, " ").trim() ||
          (attachmentRecords.length ? "附件对话" : "新对话");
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

    const contextPrefix = [
      productContext,
      answeringQuestion ? "待确认简报摘要：" + activeBrief?.brief.summary : "",
    ].filter(Boolean).join("\n");
    const systemPrompt = [
      modelConfig.systemPrompt,
      isOnlineVoiceRequirement(message + "\n" + contextPrefix) ? ONLINE_VOICE_GUIDANCE : "",
      answeringQuestion ? "本轮只逐项回答用户疑问，不修改简报或启动任务。" : "",
    ].filter(Boolean).join("\n");
    const replyStartedAt = Date.now();
    /** 本轮工具调用（思考过程）；结束后落一条 system 消息，刷新/切会话仍能展开 */
    const thinkingEntries: Array<{ kind: string; names: string[]; detail: string }> = [];

    // 附件 → 模型输入：视觉模型拿 image_url，其余文件抽正文/给说明。
    // 纯文本模型收到图片时只发一行说明，不会因为 image_url 直接把整轮请求打挂。
    const preparedAttachments = attachmentRecords.length
      ? await preparePromptAttachments({
          records: attachmentRecords,
          vision: supportsVisionInput(modelConfig.modelName),
        })
      : null;
    const composedInput = `${
      message.trim()
        ? message
        : "（用户没有输入文字，只上传了附件，请先阅读附件内容再回答）"
    }${preparedAttachments?.textSuffix ?? ""}`;

    signal.throwIfAborted();
    const { fullContent, usage: combinedUsage } = await streamChat(
      {
        model: chatModel, signal,
        systemPrompt,
        maxHistoryTokens: modelConfig.maxHistoryTokens,
        history,
        input: composedInput,
        imageParts: preparedAttachments?.imageParts,
        contextPrefix,
        ...(answeringQuestion ? { tools: [] } : {}),
        userId: session.userId,
        conversationId: convId,
      },
      {
        onText: (text) => {
          partialReply += text;
          safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
        },
        onToolCall: (names) => {
          // 工具调用属于「思考过程」，不进正文：前端收到 thinking 帧后放进
          // 可折叠的「正在思考」面板（执行中默认展开，结束自动收起）。
          const entry = {
            kind: "tool",
            names,
            detail: `调用工具：${names.join("、")}`,
          };
          thinkingEntries.push(entry);
          safeWrite(`data: ${JSON.stringify({ thinking: entry })}\n\n`);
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

    signal.throwIfAborted();
    // 思考过程先落 system 消息、再落助手回复：前端 loadMessages 会把它挂到
    // 紧随其后的助手消息上（历史过滤只取 human/ai，不会进模型上下文）。
    if (thinkingEntries.length) {
      await addMessage(
        convId,
        "system",
        JSON.stringify({ type: "thinking", entries: thinkingEntries }),
      ).catch((err) => {
        log.warn({ convId, err: err instanceof Error ? err.message : err }, "思考过程落库失败");
      });
      try { invalidateMessages(session.userId, convId); } catch {}
    }

    signal.throwIfAborted();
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
    if (signal.aborted) {
      if (partialReply && run.conversationId) {
        await addMessage(run.conversationId, "ai", partialReply + "\n\n（已停止生成）").catch(() => {});
        invalidateMessages(session.userId, run.conversationId);
      }
      safeWrite("data: [DONE]\n\n");
      return safeEnd();
    }
    log.error(
      { err: err?.message, stack: err?.stack },
      "聊天请求处理失败"
    );
    safeWrite(`data: ${JSON.stringify({ error: err.message })}\n\n`);
    safeEnd();
  } finally {
    progress?.finish();
  }
}
