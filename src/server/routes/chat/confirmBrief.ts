import { addMessage, getConversation, countRunningTasksByUser } from "../../../db";
import { isConversationHardwareEnabled } from "../../../db/hardwareSettings";
import { getProduct } from "../../../db/products";
import { invalidateMessages } from "../../../redis";
import { resolveTargetChipFromBrief } from "../../services/targetChip";
import { composeSoftwareTaskContent, briefSoftwareRequirement } from "../../services/taskContent";
import { resolveSoftwareBranch } from "../../services/softwareBranch";
import { runProductJsonFirmwareFlow } from "../../services/productJsonFlow";
import { runProductDocFlow } from "../../services/productDocFlow";
import { findLatestProductJsonArtifact } from "../../../db/softwareArtifacts";
import { getModuleCapability } from "../../../software/productjson/lib";
import { validateVoicePreference, type VoicePreference } from "../../../software/productjson/voiceOptions";
import { stripHardwareDeliverables } from "../../../hardware/requirementScope";
import {
  getRequirementBrief,
  setRequirementBriefStatus,
  markRequirementBriefExecutionFailed,
} from "../../../db/requirementBriefs";
import { createChildLogger } from "../../../logger";
import type { AppConfig } from "../../../types";
import {
  conversationInArchivedProduct,
  syncBriefMessage,
  openChatStream,
  type ChatContext,
} from "./shared";
import { STOP_REASON, type ChatRun } from "../../services/chatRuns";
import { runRemoteBrief } from "./remoteBrief";

const log = createChildLogger("chat");

export async function handleConfirmBrief(
  { req, res, session }: ChatContext,
  getChatConfig: () => AppConfig,
  retry: boolean,
  run: ChatRun,
) {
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

  const { safeWrite, safeEnd } = openChatStream(res);
  let softwareConfirmed = false;

  try {
    run.signal.throwIfAborted();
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
    const softwareAfterHardware =
      record.status === "confirmed" &&
      record.executionStatus === "hardware_confirmed" &&
      req.body?.mode === "software" &&
      !brief.feasibility?.hardwareOnly;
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
    } else if ((!softwareAfterHardware && brief.status !== "awaiting_confirmation") || brief.questions.length) {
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
          "请在需求简报中选择启动软件任务或硬件设计。",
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

    // 目标芯片由模型在需求简报里自主判断（平台不再维护芯片目录）
    const targetChip = resolveTargetChipFromBrief(brief);

    // 选择硬件时只确认简报，不创建软件任务；硬件生成由 /hardware/chat/start 负责
    run.signal.throwIfAborted();
    if (hardwareMode) {
      const confirmed = await setRequirementBriefStatus(briefId, "confirmed", "system", "hardware", record.version);
      if (!confirmed) throw new Error("简报已更新，请刷新后重试");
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
    if (targetChip) {
      const chipLabel = targetChip.type === "module" ? "模组" : "芯片";
      taskContent = `[目标芯片] ${targetChip.name}（${chipLabel}）\n\n${taskContent}`;
    }

    run.signal.throwIfAborted();
    const confirmed = await setRequirementBriefStatus(briefId, "confirmed", "system", "confirmed", record.version);
    if (!confirmed) throw new Error("简报已更新，请刷新后重试");
    softwareConfirmed = true;
    brief = confirmed.brief;
    await syncBriefMessage(convId, session.userId, confirmed);

    // 软件生成分支：需求涉及已支持的模组芯片（如 CI-03T）时，走本地
    // 「产品版本 JSON → 固件」；其余情况保持原链路（远端执行器）。
    // 生成器不可用时 auto 模式自动回退，force 模式直接报错。
    const softwareBranch = await resolveSoftwareBranch({
      brief,
      chipNames: [targetChip?.name],
    }).catch((err) => {
      log.warn(
        { convId, err: err instanceof Error ? err.message : err },
        "软件生成分支判定失败，回退远端执行器",
      );
      return null;
    });
    // 在确定实际执行器后才检查并发。
    const softwareBusy = async (executor: "sf" | "productjson") => {
      safeWrite('data: ' + JSON.stringify({ brief }) + '\n\n');
      if (!(await countRunningTasksByUser(session.userId, executor))) return false;
      const name = executor === "sf" ? "云端开发" : "本地固件或文档";
      const text = '已有' + name + '任务正在执行，本次软件任务未启动。请在该任务结束后点击「重试软件」。';
      await markRequirementBriefExecutionFailed(briefId, text);
      await addMessage(convId, "ai", text);
      invalidateMessages(session.userId, convId);
      safeWrite('data: ' + JSON.stringify({ text }) + '\n\n');
      safeWrite("data: [DONE]\n\n");
      safeEnd();
      return true;
    };

    let branchNotice = softwareBranch?.notice ?? "";
    // 文档/协议类需求：本地基于已生成的产品版本 JSON 出文档（远端执行器拿不到这份 JSON）
    if (softwareBranch?.branch === "doc" && softwareBranch.module) {
      const productArtifact = await findLatestProductJsonArtifact({
        userId: session.userId,
        conversationId: convId,
        productId: conversation?.product_id ?? null,
      }).catch((err) => {
        log.warn(
          { convId, err: err instanceof Error ? err.message : err },
          "查找产品版本 JSON 失败",
        );
        return null;
      });
      if (!productArtifact) {
        branchNotice =
          "本次需求是输出文档，但还没有找到本服务生成的产品版本 JSON（命令/引脚/播报数据），" +
          "已改由远端执行器根据需求编写；如需严格对齐固件，请先生成一次产品版本 JSON。";
      } else {
        log.info(
          { convId, briefId, sourceTaskId: productArtifact.task_id, reason: softwareBranch.reason },
          "文档需求走本地协议文档分支",
        );
        if (branchNotice) {
          safeWrite(`data: ${JSON.stringify({ text: branchNotice })}\n\n`);
        }
        if (await softwareBusy("productjson")) return;
        run.signal.throwIfAborted();
        await runProductDocFlow({
          run,
          res,
          write: safeWrite,
          end: safeEnd,
          userId: session.userId,
          conversationId: convId,
          briefId,
          brief,
          taskContent,
          productArtifact: {
            task_id: productArtifact.task_id,
            filename: productArtifact.filename,
            storage_key: productArtifact.storage_key,
          },
          config,
          timeoutMs: config.taskTimeoutMs,
        });
        return;
      }
    }
    if (softwareBranch?.branch === "productjson" && softwareBranch.module) {
      // 语音配置缺失/不合法时把简报退回「待确认」，用户改完还能再点确认
      const revertBrief = async () => {
        const reverted = await setRequirementBriefStatus(
          briefId,
          "awaiting_confirmation",
          "system",
          "voice_config_required",
        ).catch(() => null);
        if (!reverted) return;
        await syncBriefMessage(convId, session.userId, reverted).catch(() => {});
        safeWrite(`data: ${JSON.stringify({ brief: reverted.brief })}\n\n`);
      };

      const rawVoice = req.body?.voice as Partial<VoicePreference> | undefined;
      if (!rawVoice || typeof rawVoice !== "object") {
        await revertBrief();
        safeWrite(`data: ${JSON.stringify({
          error: "开始生成固件前，请先选择唤醒词、音色和开机播报。",
        })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      const candidate: VoicePreference = {
        language: String(rawVoice.language ?? ""),
        wakeupWord: String(rawVoice.wakeupWord ?? ""),
        speaker: String(rawVoice.speaker ?? ""),
        welcome: String(rawVoice.welcome ?? ""),
      };
      const capability = await getModuleCapability(softwareBranch.module.name);
      const voiceErrors = validateVoicePreference(softwareBranch.module, capability, candidate, brief.softwareRequirement);
      if (voiceErrors.length) {
        await revertBrief();
        safeWrite(`data: ${JSON.stringify({ error: `语音配置有误：${voiceErrors.join("；")}` })}\n\n`);
        safeWrite("data: [DONE]\n\n");
        safeEnd();
        return;
      }
      const speaker = (capability?.speakers?.[candidate.language] ?? []).find(
        (item: any) => String(item?.name_pinyin) === candidate.speaker,
      );
      if (speaker?.name) candidate.speakerName = String(speaker.name);

      log.info(
        { convId, briefId, module: softwareBranch.module.name, reason: softwareBranch.reason },
        "软件生成走产品版本 JSON / 固件分支",
      );
      // 默认首推（未指定模组）等提示必须先写进对话，再开始生成。
      if (branchNotice) {
        log.info(
          { convId, module: softwareBranch.module.name, reason: softwareBranch.reason },
          "软件生成分支提示已写入对话",
        );
        safeWrite(`data: ${JSON.stringify({ text: branchNotice })}\n\n`);
      }
      if (await softwareBusy("productjson")) return;
      run.signal.throwIfAborted();
      await runProductJsonFirmwareFlow({
        run,
        res,
        write: safeWrite,
        end: safeEnd,
        userId: session.userId,
        conversationId: convId,
        briefId,
        brief,
        taskContent,
        module: softwareBranch.module,
        voice: candidate,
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

    // 显式降级：需求点名了能力字典里没有的语音模组（SU-03T / SU-23T / CI-95C 等），
    // 或生成器不可用。先在对话里说清楚这次为什么没走本地固件链，再按原链路派发，
    // 不静默把任务换成另一个执行后端。
    if (branchNotice) {
      log.info(
        {
          convId,
          unsupported: softwareBranch?.unsupportedModules.map((item) => item.name) ?? [],
          branch: softwareBranch?.branch ?? "remote",
          module: softwareBranch?.module?.name ?? null,
          reason: softwareBranch?.reason ?? "",
        },
        "软件生成分支提示已写入对话",
      );
      safeWrite(`data: ${JSON.stringify({ text: branchNotice })}\n\n`);
    }


    if (await softwareBusy("sf")) return;
    run.signal.throwIfAborted();
    await runRemoteBrief({
      run,
      res, session, brief, briefId, convId, taskContent, config,
      productId: conversation?.product_id ?? null, safeWrite, safeEnd,
    });
  } catch (err) {
    if (run.signal.aborted) {
      if (softwareConfirmed) await markRequirementBriefExecutionFailed(briefId, STOP_REASON).catch(() => {});
      safeWrite("data: [DONE]\n\n");
      return safeEnd();
    }
    log.error(
      { err: err instanceof Error ? err.message : err },
      "确认需求简报失败",
    );
    safeWrite(`data: ${JSON.stringify({ error: err instanceof Error ? err.message : "确认执行失败" })}\n\n`);
    safeWrite("data: [DONE]\n\n");
    safeEnd();
  }
}
