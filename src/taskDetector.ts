import { ChatOpenAI } from "@langchain/openai";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import {
  getModelConfigForScopeSync,
  getModelConfigVersion,
} from "./db/modelConfigs";
import { createChildLogger } from "./logger";
import type { TokenUsage } from "./types";

const log = createChildLogger("taskDetector");

const TASK_EXTRACTION_SYSTEM = `你是一个AI消息分类器。分析用户的消息，判断其类别：

1. "code" — 用户明确要求**编写/修改代码、创建项目、开发功能、构建应用、编译部署**等实际操作任务；
   也包括**硬件设计类的实际操作**：电源/电路/原理图/PCB/器件选型/BOM/结构件/外壳等设计与改版。
2. "chat" — 用户**询问技术问题**（如技术选型、API用法、架构设计、最佳实践、调试思路、原理机制等），或只是讨论/比较方案，但**不要求实际产出**
3. "none" — 以上都不是，纯闲聊或非技术话题

如果输入包含【上一轮助手回复】和【用户最新消息】，请结合上一轮回复的上下文，重点判断【用户最新消息】的意图：
- 上一轮给了硬件方案/选项，用户回复"B"、"按方案B"、"直接出图"、"开始设计"等，属于 code（要实际产出）；
- 只有当用户在最新消息中明确要求实际编写/修改代码或实际做设计时，才归类为 code。

如果是code或chat，提取一个简洁的任务名称（不超过15字）和任务描述（不超过200字）。
如果是none，taskName和taskDescription填空字符串。

只返回JSON，不要其他内容：
{"category": "code"|"chat"|"none", "taskName": "任务名称", "taskDescription": "任务描述"}`;

/** 硬件设计领域名词：出现这些词说明话题属于硬件设计 */
const HARDWARE_DOMAIN =
  /(电源|开关电源|AC[-\s]?DC|DC[-\s]?DC|变压器|整流|反激|正激|LLC|拓扑|电路|电路板|硬件设计|硬件方案|原理图|PCB|PCBA|板框|层板|叠层|封装|器件选型|选型|BOM|贴片|插件|焊盘|走线|布线|散热|结构件|外壳|EMI|EMC|安规|绝缘|爬电|3C|CCC|端子|接口定义|连接器|驱动器|电机|传感器|电池|充电)/i;

/** 设计要求类动词：和上面的名词同时出现，说明用户要"实际做一个"，而不是只讨论 */
const DESIGN_ACTION =
  /(设计|做一|做块|做个|画|出图|出个|生成|选型|选一下|帮我选|实现|搭建|改版|优化|评审|评估|出方案|给方案|按方案|开始做)/i;

/** 上一轮像"硬件方案/规格"的标记（用于识别"B""直接做"这类继续指令） */
const HARDWARE_PROPOSAL =
  /(方案|原理图|PCB|BOM|板框|器件选型|规格书|设计草稿)/i;

/** 明确的硬件设计任务（不依赖模型，避免"设计一个电源"被当成技术问答） */
export function looksLikeHardwareDesignTask(text: string): boolean {
  const value = String(text ?? "");
  if (!HARDWARE_DOMAIN.test(value)) return false;
  return DESIGN_ACTION.test(value);
}

/**
 * 继续指令：上一轮助手给了硬件方案/选项，用户回 "B"、"按方案B"、"直接出图" 等。
 * 这些短回复单独看没有信息量，必须结合上一轮回复判断。
 */
export function isHardwareContinuation(
  input: string,
  previousReply?: string,
): boolean {
  const message = String(input ?? "").trim();
  if (!message || !previousReply) return false;
  if (!HARDWARE_DOMAIN.test(previousReply)) return false;
  if (!HARDWARE_PROPOSAL.test(previousReply)) return false;
  if (/^[A-Da-d]$/.test(message)) return true;
  if (message.length > 20) return false;
  return /(直接|按方案|就按|确认|开始|出图|做吧|可以|好的|行|要|上)/.test(message);
}

function hardwareTaskName(input: string): string {
  return String(input ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 15);
}

export interface TaskDetectionContext {
  previousReply?: string;
  /** 分类调用使用的模型；对话接口传用户当前选择的模型，不传则用后台默认模型 */
  model?: ChatOpenAI;
  signal?: AbortSignal;
  /** 分类调用的 token 用量，供用量统计使用 */
  onUsage?: (usage: TokenUsage) => void;
}

export interface TaskDetection {
  category: "code" | "chat";
  taskName: string;
  taskDescription: string;
}

let detectorModel: ChatOpenAI | null = null;
let detectorModelVersion = -1;

function getDetectorModel(): ChatOpenAI {
  const version = getModelConfigVersion();
  if (!detectorModel || detectorModelVersion !== version) {
    const modelConfig = getModelConfigForScopeSync("chat");
    if (!modelConfig) {
      throw new Error("没有可用的模型配置");
    }
    detectorModel = new ChatOpenAI(modelConfig.modelName, {
      apiKey: modelConfig.apiKey || "not-configured",
      temperature: 0,
      timeout: 20_000,
      maxRetries: 0,
      ...(modelConfig.baseURL
        ? { configuration: { baseURL: modelConfig.baseURL } }
        : {}),
    });
    detectorModelVersion = version;
  }
  return detectorModel;
}

export async function detectTaskCategory(
  input: string,
  context?: TaskDetectionContext
): Promise<TaskDetection | null> {
  const trimmed = String(input ?? "").trim();
  // 硬件设计请求不能只靠模型分类：模型很容易把"设计一个电源"当成技术问答，
  // 结果只有一段回答、永远不出需求简报。这里先按领域规则兜底。
  if (looksLikeHardwareDesignTask(trimmed)) {
    const result: TaskDetection = {
      category: "code",
      taskName: hardwareTaskName(trimmed),
      taskDescription: trimmed.slice(0, 200),
    };
    log.info(
      { category: result.category, taskName: result.taskName, reason: "hardware-design" },
      "任务分类（规则命中硬件设计，直接生成需求简报）"
    );
    return result;
  }
  if (isHardwareContinuation(trimmed, context?.previousReply)) {
    const result: TaskDetection = {
      category: "code",
      taskName: "按上一轮硬件方案继续",
      taskDescription: `${trimmed}（延续上一轮硬件方案）`.slice(0, 200),
    };
    log.info(
      { category: result.category, reason: "hardware-continuation" },
      "任务分类（规则命中硬件方案确认/继续，直接生成需求简报）"
    );
    return result;
  }

  log.debug(
    { input: input.slice(0, 100), hasPreviousReply: !!context?.previousReply },
    "进入 LLM 任务分类"
  );

  try {
    const model = context?.model ?? getDetectorModel();
    const userContent = context?.previousReply
      ? `【上一轮助手回复】\n${context.previousReply.slice(0, 1500)}\n\n【用户最新消息】\n${input}`
      : input;
    const messages = [
      new SystemMessage(TASK_EXTRACTION_SYSTEM),
      new HumanMessage(userContent),
    ];
    const response = await model.invoke(messages, { signal: context?.signal });
    const usageMeta = (response as { usage_metadata?: Record<string, unknown> })
      .usage_metadata;
    if (usageMeta) {
      context?.onUsage?.({
        inputTokens: Number(usageMeta.input_tokens ?? 0) || 0,
        outputTokens: Number(usageMeta.output_tokens ?? 0) || 0,
        totalTokens: Number(usageMeta.total_tokens ?? 0) || 0,
      });
    }
    const raw = typeof response.content === "string" ? response.content.trim() : "";

    let json: any;
    try {
      json = JSON.parse(raw);
    } catch (parseErr) {
      log.warn(
        { raw: raw.slice(0, 300), err: parseErr instanceof Error ? parseErr.message : parseErr },
        "任务分类 LLM 返回非 JSON，判定不创建任务"
      );
      return null;
    }

    if (json.category === "code" || json.category === "chat") {
      const result: TaskDetection = {
        category: json.category,
        taskName: String(json.taskName || "").slice(0, 50),
        taskDescription: String(json.taskDescription || "").slice(0, 200),
      };
      log.info(
        { category: result.category, taskName: result.taskName },
        "任务分类结果"
      );
      return result;
    }

    log.info(
      { category: json.category, raw: raw.slice(0, 200) },
      "任务分类为 none/未知，判定不创建任务"
    );
  } catch (err) {
    context?.signal?.throwIfAborted();
    log.error(
      { err: err instanceof Error ? err.message : err },
      "任务分类 LLM 调用失败，判定不创建任务"
    );
  }

  return null;
}
