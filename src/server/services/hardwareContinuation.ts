import { getConversationBriefState, getRequirementBrief } from "../../db/requirementBriefs";
import { findHardwareProjectByBrief } from "../../db/hardware";
import { getLatestHardwareJob } from "../../db/hardwareJobs";
import { isConversationHardwareEnabled } from "../../db/hardwareSettings";
import {
  assertProductAllowsHardware,
  HardwareChatError,
  startHardwareDesignFromBrief,
} from "../../hardware/chatFlow";
import { sharedToy } from "../../software/productjson/mechanicalDog";
import { createChildLogger } from "../../logger";
import type { RequirementBrief } from "./requirementBrief";

const log = createChildLogger("hardware-continuation");
const startHint = "回复「开始硬件设计」即可生成原理图和 PCB。";
const hardwareSubject = /^(?:硬件(?:部分|这边|设计|电路)?|原理图(?:和PCB)?|PCB|电路板)/i;
const statusQuestion = /^(?:呢|呐|在哪[里儿]?|怎么做|怎么办|怎么生成|(?:为什么|怎么)还?没(?:有)?生成|怎么样了|进度(?:如何|怎么样)?|开始了吗|(?:生成|做|设计)(?:好|完)?了?吗)?$/;

export function offeredHardware(reply?: string) {
  return reply?.trimEnd().endsWith(startHint) === true;
}

/** 仅拦截独立的接续指令。包含器件、引脚、尺寸等新要求的输入仍交给原有流程。 */
export function hardwareFollowUpIntent(input: string, previousReply?: string) {
  const text = input.trim().replace(/\s+/g, "").replace(/[。！!？?，,～~]+$/, "");
  const question = /[?？]/.test(input);
  if (offeredHardware(previousReply)) {
    if (/^(?:继续|开始|开始设计|直接出图|做|确认开始)(?:吧)?$/.test(text)) return question ? "status" : "start";
    if (/^(?:先|暂时)?(?:不用|不要|不做|不需要|不开始|跳过)(?:做|生成|开始)?(?:硬件(?:设计)?)?(?:了)?$/.test(text)) return "defer";
  }
  const subject = text.replace(/^(?:那么|那|请问|我的|下一步)/, "");
  const match = subject.match(hardwareSubject);
  if (match && statusQuestion.test(subject.slice(match[0].length))) return "status";
  const command = text.replace(/^(?:请|麻烦)?(?:帮我)?(?:接下来|下一步|现在|直接)?/, "");
  if (command === "按原简报开始硬件设计" && !question) return "start-original";
  const target = command.replace(/^(?:继续|开始|启动|进行|生成|做|设计|画){1,3}(?:一下)?/, "");
  const name = target.replace(/[吧了]$/, "");
  if (target !== command && name.match(hardwareSubject)?.[0] === name) return question ? "status" : "start";
  return null;
}

function supportsHardware(brief: RequirementBrief) {
  return brief.status === "confirmed" && !brief.questions.length &&
    brief.feasibility?.softwareOnly === false && !brief.feasibility.hardwareOnly;
}

function nextStep(brief: RequirementBrief) {
  return (sharedToy(brief) ? "下一步可以沿用本版固件的引脚表进行硬件设计。" : "下一步可以沿用已确认的需求进行硬件设计。") + startHint;
}

/** 只给实际完成且还没有硬件项目的软硬件简报追加引导，不能让附加查询影响软件收尾。 */
export async function hardwareCompletionHint(userId: number, productId: number | null, brief: RequirementBrief) {
  if (!isConversationHardwareEnabled() || !productId || !supportsHardware(brief)) return "";
  try {
    await assertProductAllowsHardware(userId, productId);
    if (await findHardwareProjectByBrief(userId, brief.id)) return "";
    return "\n\n" + nextStep(brief);
  } catch (err) {
    if (!(err instanceof HardwareChatError)) log.warn({ err, briefId: brief.id }, "读取硬件设计状态失败");
    return "";
  }
}

interface FollowUpReply {
  text: string;
  hardware?: { projectId: number; name: string; jobId?: number };
}

export async function continueHardware(input: {
  userId: number;
  conversationId: number;
  productId: number | null;
  intent: NonNullable<ReturnType<typeof hardwareFollowUpIntent>>;
  hasDraft: boolean;
  signal: AbortSignal;
}): Promise<FollowUpReply | null> {
  const { userId, conversationId, productId, intent, hasDraft, signal } = input;
  const { confirmed } = await getConversationBriefState(conversationId, userId);
  if (!confirmed) return null;
  if (intent === "defer") return { text: "好的，暂不启动硬件设计。已生成的软件版本会保留。" };
  if (!isConversationHardwareEnabled()) return { text: "管理后台已关闭对话中的硬件生成，当前无法在这里开始硬件设计。" };
  if (confirmed.productId !== productId) return { text: "这份简报所属的产品已变更，请回到原产品查看硬件设计。" };
  try {
    await assertProductAllowsHardware(userId, productId);
    const project = await findHardwareProjectByBrief(userId, confirmed.id);
    if (project) {
      if (project.status === "archived") return { text: "这份简报的硬件设计已归档，请先在「硬件设计」中恢复。" };
      const job = await getLatestHardwareJob(project.id, ["generate", "revise"]);
      if (job?.status === "queued" || job?.status === "running") {
        return { text: `「${project.name}」的硬件设计${job.status === "queued" ? "已排队" : "正在生成"}，可在硬件卡片查看进度。` };
      }
      if (project.current_design_id) return { text: `「${project.name}」已有硬件版本，可在「硬件设计」中查看原理图和 PCB。` };
      return { text: "这份简报已有硬件项目，尚未生成正式版本。请在硬件卡片中查看详情，补充需求或重试。" };
    }
    const record = await getRequirementBrief(confirmed.id, userId);
    if (!record || record.conversationId !== conversationId || record.status !== "confirmed") return null;
    if (record.executionStatus === "hardware_confirmed") return { text: "硬件需求已确认，请在原简报中点击「继续硬件设计」。" };
    if (!supportsHardware(record.brief) || record.taskId?.startsWith("pd")) {
      return { text: "当前已确认的简报没有可直接接续的硬件设计。请说明要设计的电路板和接口要求。" };
    }
    if (!record.taskId || record.executionStatus !== "completed") {
      return { text: ["failed", "timeout"].includes(record.executionStatus ?? "")
        ? "软件任务尚未成功，请在原简报中重试软件，完成后再继续硬件设计。"
        : "软件任务尚未完成，完成后可从原简报继续硬件设计。" };
    }
    if (hasDraft && intent !== "start-original") {
      return { text: `「${record.brief.taskName || "原简报"}」的软件已完成，硬件尚未生成。点击或回复「按原简报开始硬件设计」可沿用已完成的版本，后续草稿中的改动不会自动合并。` };
    }
    if (intent === "status") return { text: "硬件设计尚未开始。" + nextStep(record.brief) };
    signal.throwIfAborted();
    const result = await startHardwareDesignFromBrief({ userId, conversationId, briefId: record.id });
    return {
      text: result.reusedDesign ? "已有硬件版本，可在硬件卡片中查看。" : "已按原简报启动硬件设计，请在硬件卡片中查看进度。",
      hardware: { projectId: result.project.id, name: result.name, jobId: result.jobId ?? undefined },
    };
  } catch (err) {
    if (err instanceof HardwareChatError) return { text: err.message };
    throw err;
  }
}
