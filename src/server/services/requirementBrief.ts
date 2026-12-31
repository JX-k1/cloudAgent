import { randomUUID } from "crypto";
import { applyBriefPinPlan, briefPinGuidance } from "./briefPins";
import { checkPinPlan, type ProductPinPlan } from "../../software/productjson/pinPlan";
import type { FirmwareVersionRow } from "../../software/firmwareTemplates/types";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { ChatOpenAI } from "@langchain/openai";
import type { BaseMessage } from "@langchain/core/messages";
import { getSoftwareGuidance } from "../../db/softwareKnowledge";
import { getSoftwareGuidanceFromDocs } from "../../mcp/softwareDocs";
import {
  stripHardwareDeliverables,
  stripSoftwareDeliverables,
} from "../../hardware/requirementScope";
import {
  DEFAULT_REQUIREMENT_MAX_CHARS,
  getHardwareSettingsSync,
  isConversationHardwareEnabled,
} from "../../db/hardwareSettings";
import { getEnabledSpecPartsSync } from "../../db/hardwareSpecParts";
import {
  renderModuleGuidance,
  resolveModuleProfile,
  type ModulePeripheralProfile,
} from "../../hardware/moduleProfiles";
import {
  findRequirementConflicts,
  type RequirementConflict,
} from "../../hardware/requirementFeasibility";
import type { TokenUsage } from "../../types";
import { ONLINE_VOICE_GUIDANCE, isOnlineVoiceRequirement, requestsVoiceController, isWebVoiceContext, mentionsOtherMcu } from "../../software/productjson/defaultModule";

export type RequirementBriefStatus =
  | "clarifying"
  | "awaiting_confirmation"
  | "confirmed"
  | "cancelled";

export interface RequirementBriefOption {
  label: string;
  value: string;
  description?: string;
  recommended?: boolean;
}

export interface RequirementBriefQuestion {
  id: string;
  question: string;
  why?: string;
  options: RequirementBriefOption[];
  recommended?: string;
}

export type RequirementFeasibilityLevel = "ok" | "caution" | "blocked";

export interface RequirementFeasibility {
  level: RequirementFeasibilityLevel;
  softwareOnly: boolean;
  /** 需求只包含硬件设计，没有软件/固件内容：确认时跳过软件任务 */
  hardwareOnly: boolean;
  reasons: string[];
  risks: string[];
  requiredCapabilities: string[];
}

export type BriefRecommendationKind =
  | "chip"
  | "module"
  | "cloud"
  | "template"
  | "component"
  | "other";

export interface BriefRecommendation {
  kind: BriefRecommendationKind;
  catalogId: string | null;
  name: string;
  source: "catalog" | "ai";
  reason?: string;
  required: boolean;
}

export type BriefGapSeverity = "blocking" | "degraded" | "nice_to_have";

export interface BriefCapabilityGap {
  capability: string;
  capabilityKey: string;
  why?: string;
  impact?: string;
  fallback?: string;
  severity: BriefGapSeverity;
}

/**
 * 语音需求的连接形态：软件生成分支的结构化依据（不再从需求正文猜在线/离线）。
 * not_voice 表示不涉及语音功能；旧简报没有该字段时才回退到旧的文本启发式判断。
 */
export type RequirementVoiceMode = "offline" | "online" | "hybrid" | "not_voice";

export interface RequirementBrief {
  pinPlan?: ProductPinPlan;
  hardwareConfirmedFirst?: boolean;
  id: string;
  status: RequirementBriefStatus;
  summary: string;
  /** 只含硬件范围的精简需求，供硬件设计卡片作为“需求输入” */
  hardwareRequirement?: string;
  /** 只含软件范围的精简需求，供对话里的软件任务作为输入 */
  softwareRequirement?: string;
  /** 模型在需求简报阶段判定的语音连接形态，用户确认后作为软件分支依据 */
  voiceMode?: RequirementVoiceMode;
  /** 是否必须由模组直接通过 PWM 恢复上次亮度。旧简报可能未填写。 */
  pwmBrightnessMemory?: "required" | "not_required";
  goals: string[];
  constraints: string[];
  assumptions: string[];
  questions: RequirementBriefQuestion[];
  plan: string[];
  deliverables: string[];
  acceptance: string[];
  taskName: string;
  taskDescription: string;
  userMessage: string;
  updatedAt: string;
  recommendations: BriefRecommendation[];
  gaps: BriefCapabilityGap[];
  feasibility?: RequirementFeasibility;
}

export interface BuildRequirementBriefInput {
  firmwareTemplate?: ProductPinPlan["template"];
  uploadedVersion?: FirmwareVersionRow;
  productBrief?: string;
  confirmedPins?: ProductPinPlan;
  signal?: AbortSignal;
  model: ChatOpenAI;
  input: string;
  history?: BaseMessage[];
  productContext?: string;
  chipName?: string;
  previous?: RequirementBrief | null;
  /** 由 capabilityCatalog 服务预格式化，避免需求简报服务直接依赖数据层 */
  capabilityContext?: string;
  /** 模型调用完成后回传 token 用量，供用量统计使用 */
  onUsage?: (usage: TokenUsage) => void;
}

const BRIEF_SYSTEM_PROMPT_BASE = `你是一个软硬件产品需求分析师。用户正在产品工作区里提出一个开发或设计任务。

你的职责不是立刻写代码，而是把需求整理成可执行的产品简报，并用“小白也能回答”的选择题澄清关键信息。

只输出一个 JSON 对象，不要输出 Markdown 代码块，不要输出解释文字。格式：
{
  "summary": "一句话说明要做什么",
  "hardwareRequirement": "只描述硬件范围的需求（电路功能、板框与层数、供电、对外接口、器件选型、工艺；按键/指示灯只有用户明确要求时才写）；没有硬件内容时给空字符串",
  "softwareRequirement": "只描述软件范围的需求（要实现的功能与流程、界面、数据与存储、对外接口与协议、固件行为、部署运行环境）；没有软件内容时给空字符串",
  "voiceMode": "offline | online | hybrid | not_voice",
  "pwmBrightnessMemory": "required | not_required",
  "goals": ["目标1", "目标2"],
  "constraints": ["约束1", "约束2"],
  "assumptions": ["已做出的假设1"],
  "questions": [
    {
      "id": "短英文标识",
      "question": "一个具体的选择题",
      "why": "为什么需要确认（一句话）",
      "options": [
        {
          "label": "给用户看的选项名称",
          "value": "选项对应的具体内容",
          "description": "这个选项意味着什么（可选）",
          "recommended": true
        }
      ],
      "recommended": "推荐选项的 value"
    }
  ],
  "plan": ["执行步骤1", "执行步骤2"],
  "deliverables": ["交付物1", "交付物2"],
  "acceptance": ["验收标准1", "验收标准2"],
  "recommendations": [
    {
      "kind": "component",
      "catalogId": "part:<libId>",
      "name": "平台已收录器件目录中的物料名称",
      "source": "catalog",
      "reason": "为什么推荐它",
      "required": true
    }
  ],
  "gaps": [
    {
      "capability": "平台暂未覆盖的能力",
      "capabilityKey": "standard_key",
      "why": "用户为什么需要",
      "impact": "对方案的影响",
      "fallback": "建议的替代方案",
      "severity": "degraded"
    }
  ],
  "taskName": "不超过20字的任务名",
  "taskDescription": "不超过300字的任务说明"
}

规则：
1. 先结合产品上下文、历史对话和用户最新输入理解意图。
2. questions 最多 3 个，只问不确认就会导致返工的关键问题；不要问能从上下文推断的信息。
3. 每个问题必须有 2～4 个具体选项，并且恰有一个推荐项（recommended: true）。
4. 推荐项要给出行业常见、风险低、适合新手的默认选择；不要让用户面对空白输入。
5. 如果用户不知道选什么，推荐项应当是一个可以直接执行的完整方案。
6. 如果 questions 非空，说明还在澄清阶段，plan 可以给初步方向；如果 questions 为空，plan 必须具体、可执行。
7. plan 3～6 步；acceptance 2～5 条；deliverables 必须是用户能拿到的东西。
8. 不要问“你还有什么要求”这类空泛问题。
9. 用户如果说“你决定/按推荐来”，可以给默认假设，questions 留空。
10. 不要承诺当前平台或执行器做不到的能力。
11. 软件任务和硬件设计由用户分别启动，顺序由用户决定。summary 只写“产品做什么”，不要把固件、网页、代码这类实现细节写成需求；如果需求涉及硬件（电路、PCB、结构、固件烧录等），questions 只澄清硬件范围（板框、供电、接口、器件选型等），不要询问“是否先做软件部分”；plan 与 deliverables 可以同时覆盖软件和硬件，硬件部分由硬件设计卡片负责实现。
12. 如果输入里提供了【平台已配置能力目录】，推荐云服务、器件时必须优先从目录中选择；source 写 "catalog"，catalogId 必须来自目录（器件用 kind "component"、catalogId "part:<libId>"）。目录无法覆盖时才用 AI 补充方案，source 写 "ai"，且不得编造料号、价格或库存。目录里的器件是已建库、已试跑通过的物料，用户点名它们时不要当成平台缺口。平台不在后台维护主控芯片/模组目录：主控按下面的选型规则推荐，source 用 "ai"。
13. 平台没有的能力必须写入 gaps，capabilityKey 用短英文/下划线，severity 只能是 blocking、degraded、nice_to_have；recommendations 最多 4 条，gaps 最多 5 条。**已收录在【平台已收录的 KiCad 器件】里的物料不属于缺口**，不要为它们生成 gaps；主控芯片/模组本身也不属于缺口。
14. 选择题的推荐项优先使用【平台已收录的 KiCad 器件】里的物料；没有对应器件时再推荐通用主流方案。
15. 主控选型规则：
   - ${ONLINE_VOICE_GUIDANCE}
   - 以下主控选择题和默认选型仅适用于确实需要硬件主控的产品，纯软件需求跳过。
   - 【目标芯片/模块】已给出，或用户本次输入/历史对话里明确点名了芯片、模组、开发板（例如 ESP32-S3、CI-03T、SU-03T、STM32F103）→ 直接用它，**不要**再问主控，也不要换成别的。
   - 没指定时，**不要默认 ESP32-S3**，也**不要**自己拍板：questions 的第一条必须是“主控用哪颗”的选择题，2–4 个选项优先来自【平台已收录的 KiCad 器件】，其余用行业通用主流型号，每个选项的 description 写清适用场景（要不要联网、是否离线语音、成本/体积/开发难度），并标一个 recommended。选项的 value 用具体型号名（例如 "ESP32-S3"、"CI-03T"）。
   - **离线语音类需求**（离线语音、语音识别、语音控制、语音指令、唤醒词、命令词、声控等）且用户没指定模组时：主控选择题的推荐项固定为 **CI-03T**（平台离线语音默认首推，可直接生成产品版本 JSON → 固件），description 写明“离线语音首选，平台已支持自动生成固件”，source 用 ai、不要因此记 gaps。
   - 主控还没确认时：recommendations 留空（或只放 1 条 required:false 的候选），assumptions 里只能写“主控待确认”，不能写成“已选定某颗芯片”；hardwareRequirement 用“主控待确认”描述，不要把未确认的型号写死。
   - 确认过之后再按第 12 条把主控写进 recommendations（source 用 ai；只有来自 KiCad 器件目录的才用 catalog）。
16. hardwareRequirement 只写能落到板子上的内容：电路功能、板框与层数、供电与电池、对外接口/端子、关键器件或模组、工艺与认证要求（按键、指示灯、喇叭、蜂鸣器、传感器这类外设**只有用户明确要求时才写**）。禁止写固件、软件、代码、算法、网页、App、小程序、云端、数据库、部署；产品没有硬件内容时给空字符串。如果【产品项目上下文】里的产品范围是「仅软件」，hardwareRequirement 必须为空；是「软硬件」时按本条收窄，摘要里的软件部分不要复制进来。这段文字会直接作为硬件设计卡片的“需求输入”，写进去的每个词都会影响器件选型。
   - 需要模拟咪头且未指定实现时，默认写成外接咪头 + 板上 2P 咪头座，不默认使用驻极体。尊重明确的板载、数字麦或模组自带方案，不重复添加。
   - 使用开发板底板时确认具体版本、排针图、排距和取电轨。屏幕需明确连接器、针序、背光供电，若有经核实的具体模块资料则直接沿用，缺关键参数时在 questions 中集中询问，禁止猜测。
17. softwareRequirement 只写交给软件执行器的内容：要实现的功能与业务流程、界面/页面与交互、数据与存储、对外接口与协议、固件行为（驱动什么外设、用什么引脚与通信协议）、部署与运行环境。禁止写电路设计、PCB、原理图、器件选型、BOM、板框、层数、供电/电源设计、封装、结构件、打样与制造文件；产品没有软件内容时给空字符串。如果产品范围是「仅软件」，softwareRequirement 就是完整需求，按上面的范围写全。这段文字会直接作为软件任务的输入，硬件内容写进来会让执行器跑偏。
   - 每次生成和更新都填写 pwmBrightnessMemory。仅当用户明确要求模组直接通过 PWM 恢复上次亮度时填 "required"。固定档位、普通调光、明确排除记忆、接受改用固定档位、由外部控制器记忆或无关需求均填 "not_required"。依据用户最新确认的意图判断，能力限制说明不代表用户要求该功能。
   - 按【当前产品接线】生成一致的软硬件需求。模组能力仅限定可选端口，平台编号和封装焊盘不同。产品模板只提供默认值，用户指定的可用接线优先。无关联时按模组能力自主分配，不能因产品名称相似或目录推荐而套用其他模板。JL-17T 自定义产品在 JSON 根字段 pinAssignments 返回使用的数字信号数组，每项包含 label、port、function，PWM 另加 frequency（整数 Hz）。只针对真实的端口占用、复用能力或电气冲突提问。禁止把配置支持说成平台已构建或真机已验证。
   - 大模型语音对话与屏幕显示独立。用户未明确要求流式语音对话界面时不要添加该界面或对话字幕。用户明确要求开启时在 softwareRequirement 写明“开启流式语音对话界面”。用户指定图片数量和名称时原样记入软件需求。
   - 离线语音模组使用产品版本 JSON 时，PWM 占空比只能设固定整数或按固定步长增减。用户仅要求开关和调光时，开灯用固定档位，关灯输出 0，未指定的档位和步长列入 assumptions。不要自行添加恢复上次亮度、掉电记忆等功能，更新旧简报时也要核对用户原话。用户明确要求记忆时保留原需求，说明直接 PWM 配置无法绑定变量，在 questions 中确认是否接受固定开灯档位，不得擅自替换或承诺支持。
18. hardwareRequirement 只能写用户**说过**的东西：用户没提按键/按钮/复位键，就不要写「按键」「轻触按键」「复位/强制关断按键」；没提指示灯，就不要写「电源指示灯/状态 LED」；没提喇叭、蜂鸣器、传感器、屏幕同理。允许的补全只有参数级细化（电压、电流、尺寸、板框、封装、工艺、器件等级），不能新增功能块或交互件。写完逐条自查：这句话在用户输入里有没有原话依据？没有就删掉。`;

export const HARDWARE_REQUIREMENT_REVIEW_RULES = `
19. 硬件可行性复核（优先级高于“照抄用户表述”）：
   - 写 hardwareRequirement 前，逐项对照 【硬件事实约束】和用户要求。典型冲突包括：给有最低输入电压要求的主控/模组供了低于下限的电压；给自带 LDO 的模组再加外部稳压器并声称由它供电；把模组的 3V3 输出脚当电源输入；要求与目标模组/执行器规格矛盾的电流或电平。
   - 发现冲突时，不要沉默改写，也不要把冲突照抄成可执行需求后直接进入 awaiting_confirmation。必须把冲突写进 questions：question 说清“哪个要求与哪个规格冲突”，提供 2～4 个选项，第一项（recommended）必须是“按器件规格修正”的具体方案，并给出一个替代器件/方案项。hardwareRequirement 中暂时保留用户意图，但在问题解决前只能作为待确认草稿；status 必须是 clarifying。
   - 只有用户确认了修正方案后，才可从 hardwareRequirement 删除冲突的供电/电压表述，改写为符合规格的方案。用户坚持不可行方案时，继续澄清或建议换器件，不要生成不可工作的电路。
20. 系统级硬件约束要原样落地，不能压缩成一句笼统的“供电正常”：
   - 用户说“两路独立供电 / 两路不互相取电 / 独立电源输入”时，hardwareRequirement 必须分别写清每路输入的电压/电流、来源端子类型、各自负载和隔离关系，不能合并成“5V 供电”，也不能擅自让一路给另一路取电。
   - 用户给出输入额定电流或峰值时，要连同该数值和负载对象保留，不能删掉或改成更小的值；用户要求“单点共地 / 星形接地”时，要保留分区回流和汇接点约束，不能改写成普通铺地。
   - 参数级补全只能来自用户原话或已核实的器件事实；不要为了满足功能而新增用户没提的指示灯、按键、保护芯片等器件。
   - 不要根据系统或模板里的示例词猜测需求；只有用户输入/已确认上下文明确提到外设时才写对应功能。`;

export const VOICE_MODE_PROMPT_RULES = `
21. voiceMode 是软件生成分支的结构化依据，必须从下面四个枚举值中选一个（小写）：
   - "offline"：离线语音/本地语音识别或本地语音控制（如 CI-03T、SU-03T、JL-17T 本地语音），功能不依赖联网、云端或网页在线服务；
   - "online"：功能必须依赖联网、云端、在线语音识别，或网页/小程序等在线服务；
   - "hybrid"：本地唤醒 + 云端/在线大模型对话等离在线混合；
   - "not_voice"：不涉及语音功能。
   要按整句语义判断，不要按是否出现关键词判断：用户说"不实现联网、App/小程序、云端对话"是在排除这些能力，若做的是离线语音固件，voiceMode 应为 "offline"；"支持在线固件升级"的"在线"修饰升级，不是在线语音需求。若从当前信息无法确定且会影响主控/软件选型，先列入 questions 澄清。更新简报时必须保留或更新 voiceMode，不要省略。`;

export const BRIEF_SYSTEM_PROMPT = `${BRIEF_SYSTEM_PROMPT_BASE}

${HARDWARE_REQUIREMENT_REVIEW_RULES}
${VOICE_MODE_PROMPT_RULES}`;

/**
 * 管理后台关闭「对话中的硬件生成」（硬件工作台 → 运行配置）时追加的运行模式说明。
 * 必须显式覆盖上面的第 11 条，否则模型仍会规划硬件设计。
 */
export const HARDWARE_GENERATION_OFF_NOTE = `【运行模式 · 优先于上面第 11 条】管理后台已关闭「对话中的硬件生成」，本次需求只做软件/固件：
- hardwareRequirement 必须为空字符串，不要写板框、供电、对外接口、器件选型、结构件等硬件内容；
- questions 不要问主控、板框、供电、封装、工艺这类硬件问题，只问软件功能、界面、数据与运行环境；
- summary、plan、deliverables、acceptance 只写软件/固件产物（程序、固件逻辑、界面、接口实现），不要承诺电路、PCB、原理图、BOM 或制造文件；
- 用户提出纯硬件需求时，按软件侧能实现的范围整理，并在 summary 里说明本次只做软件部分。`;

/** 对话硬件生成开启时用基础提示词，关闭时追加运行模式说明 */
export function briefSystemPrompt(hardwareEnabled = true): string {
  return hardwareEnabled
    ? BRIEF_SYSTEM_PROMPT
    : `${BRIEF_SYSTEM_PROMPT}\n\n${HARDWARE_GENERATION_OFF_NOTE}`;
}

/** 读取目标模组资料；没有数据库的纯单元测试环境仍使用内置资料。 */
function profileForBriefText(text: string): ModulePeripheralProfile | null {
  try {
    return resolveModuleProfile(text, getEnabledSpecPartsSync());
  } catch {
    return resolveModuleProfile(text);
  }
}

/**
 * 对话需求简报的最后一道可行性门禁。
 *
 * 模型已经被要求在写简报时对照模组资料；若它仍把明确的规格冲突写成可确认需求，
 * 这里用同一份已核实数据（不是针对某块板的提示词补丁）追加选择题并锁定为 clarifying。
 * 用户确认修正方案后，下一轮模型重写硬件需求；若仍不自洽，会继续被拦下。
 */
export function guardHardwareRequirementFeasibility(
  brief: RequirementBrief,
  profile?: ModulePeripheralProfile | null,
  options?: { hardwareEnabled?: boolean; sourceText?: string },
): RequirementBrief {
  const hardwareEnabled = options?.hardwareEnabled ?? true;
  if (!hardwareEnabled || brief.status === "confirmed" || brief.status === "cancelled") {
    return brief;
  }
  const limit = hardwareRequirementLimit();
  if ((brief.hardwareRequirement?.length ?? 0) > limit) {
    const id = "hardware-requirement-length";
    const recommended = "在保留所有硬件参数和限制的前提下，去重并整理到 " + limit + " 字以内。";
    const question = { id, recommended,
      question: "硬件需求超过 " + limit + " 字，已保留原文。如何整理后继续？",
      why: "直接截断可能遗漏供电路径、板框尺寸或接口要求。",
      options: [
        { label: "合并重复描述", value: recommended, description: "保留所有技术要求", recommended: true },
        { label: "手动修改", value: "我将重新提供精简的硬件需求", description: "等待补充需求", recommended: false },
      ],
    };
    return { ...brief, status: "clarifying", questions: [question, ...brief.questions.filter(q => q.id !== id)].slice(0, 3) };
  }
  if (!profile) return brief;
  // 同时检查模型写出的需求和用户原话：即使模型擅自把冲突要求改顺了，
  // 也要把“原要求为何不可行、推荐怎么改”告诉用户，不能把澄清变成静默改写。
  const conflicts = [...findRequirementConflicts(brief.hardwareRequirement || "", profile)];
  for (const item of findRequirementConflicts(options?.sourceText || "", profile)) {
    if (!conflicts.some((existing) => existing.code === item.code && existing.observed === item.observed)) {
      conflicts.push(item);
    }
  }
  if (!conflicts.length) return brief;
  const alreadyAsked = brief.questions.some(
    (question) =>
      /(?:供电|电压|电源).*(?:冲突|规格|不符合|不可行)|(?:LDO|稳压).*(?:冲突|规格)/.test(question.question) ||
      (question.question.includes(profile.name) && /(供电|电压|LDO|稳压|规格)/.test(question.question)),
  );
  let questions = brief.questions;
  if (!alreadyAsked) {
    const conflict = conflicts[0];
    const recommended = `按 ${profile.name} 规格修正：${conflict.recommendation}`;
    const feasibilityQuestion: RequirementBriefQuestion = {
      id: "hardware-supply-feasibility",
      question: `检测到硬件要求与器件规格冲突：${conflicts.map((item) => item.message).join(" ")} 请选择处理方式。`,
      why: "不先解决供电冲突，生成出的原理图会无法工作，或把稳压器接到错误负载上。",
      options: [
        {
          label: "按器件规格修正（推荐）",
          value: recommended,
          description: conflict.expected,
          recommended: true,
        },
        {
          label: "更换主控/模组",
          value: `更换主控或模组：选择满足“${conflict.observed}”要求且平台可用的型号，并重新核对供电方案。`,
          description: "保留当前外置电源方案，但更换为支持该供电电压的器件。",
        },
        {
          label: "先人工确认",
          value: `先由工程师人工确认 ${profile.name} 的供电设计与器件规格是否冲突；确认前不要生成硬件。`,
          description: "不自动改供电拓扑，暂停硬件生成。",
        },
      ],
      recommended,
    };
    questions = [feasibilityQuestion, ...brief.questions].slice(0, 3);
  }
  const next: RequirementBrief = { ...brief, questions, status: "clarifying" };
  return { ...next, feasibility: assessSoftwareFeasibility(next, { hardwareEnabled }) };
}

/** 【目标芯片/模块】上下文：未指定时要求模型让用户选择，而不是默认 ESP32-S3 */
export function chipContextLine(chipName?: string, requirement = ""): string {
  const name = String(chipName ?? "").trim();
  if (name) {
    return `【目标芯片/模块】\n${name}`;
  }
  if (isOnlineVoiceRequirement(requirement)) return `【目标芯片/模块】\n${ONLINE_VOICE_GUIDANCE}`;
  return "【目标芯片/模块】\n未指定：仅当需要硬件主控且用户没有明确主控型号/模组时，必须在 questions 里让用户选择主控（2–4 个候选，优先用平台已收录的 KiCad 器件，其余用行业通用主流型号，标一个推荐项），不要默认 ESP32-S3；用户已经指定过的不要再问。仅离线语音硬件需求默认首推 CI-03T。";
}

function cleanText(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

const VOICE_MODES: RequirementVoiceMode[] = ["offline", "online", "hybrid", "not_voice"];

function cleanPwmMemory(value: unknown): RequirementBrief["pwmBrightnessMemory"] {
  return value === "required" || value === "not_required" ? value : undefined;
}

/** 只接受明确枚举；缺失/非法返回 undefined，让旧简报继续走兼容的文本启发式 */
function cleanVoiceMode(value: unknown): RequirementVoiceMode | undefined {
  const text = String(value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return VOICE_MODES.find((mode) => mode === text);
}

/** 硬件需求字段上限：管理后台「硬件工作台 → 运行配置」可调（100–4000，默认 4000） */
function hardwareRequirementLimit(): number {
  try {
    return getHardwareSettingsSync().requirementMaxChars;
  } catch {
    return DEFAULT_REQUIREMENT_MAX_CHARS;
  }
}

function cleanHardwareRequirement(value: unknown): string {
  return stripSoftwareDeliverables(String(value ?? "").replace(/\s+/g, " ").trim()).trim();
}

const HARDWARE_PATTERN =
  /(硬件设计|硬件方案|电路设计|电路|电路板|PCB|PCBA|原理图|布线|走线|板框|层板|打样|焊接|BOM|元器件|封装|结构设计|结构件|外壳|3D\s*打印|DRC|丝印|焊盘|过孔|贴片|插件|EMC|EMI|电源|开关电源|电源模块|电源设计|AC[-\s]?DC|DC[-\s]?DC|变压器|整流|反激|正激|LLC|拓扑|端子|安规|绝缘|爬电|3C|CCC|散热)/gi;
/** “做/设计一块开发板”这类才视为板级设计；单纯提到开发板、固件、烧录按嵌入式软件处理 */
const BOARD_DESIGN_PATTERN =
  /(设计|画|制作|打样|定制|做)\s*(一块|一个|一张|一版|个|块|张|版)?\s*(开发板|板子|主板)/i;
/** 需求明确排除电路/PCB 时，不再把固件、开发板等措辞误判为硬件设计 */
const EXPLICIT_SOFTWARE_ONLY_PATTERN =
  /(不涉及|不含|无需|不需要|不做|没有|排除)[^。；;\n]{0,20}(电路|PCB|电路板|原理图|硬件设计|硬件)|(纯软件|仅软件|只做软件|软件方案)/i;
const SENSITIVE_PATTERN =
  /(支付|金融|医疗|身份证|人脸|密码|隐私|个人数据|合规|等保|发票|实名|风控)/i;
const EXTERNAL_PATTERN =
  /(微信登录|微信支付|支付宝|短信|地图|第三方\s*API|Webhook|OAuth|SSO|单点登录)/i;

/** 明确的软件/固件产物信号；芯片型号本身不算（避免“纯 PCB 需求”被误判） */
const SOFTWARE_SIGNAL_PATTERN =
  /(软件|固件|程序|代码|算法|前端|后端|服务端|网页|网站|页面|界面|UI|仪表盘|管理后台|Web|React|Vue|小程序|移动端|手机端|App|Android|iOS|API|数据库|MySQL|Redis|服务器|云端|部署|脚本|自动化|命令行|上位机|数据上报|协议解析|AI|大模型|LLM|RAG|Agent|智能体)/i;

function uniqueMatches(text: string, pattern: RegExp): string[] {
  const result: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const value = match[0].trim();
    if (value && !result.some((item) => item.toLowerCase() === value.toLowerCase())) {
      result.push(value);
    }
  }
  return result;
}

/** 待确认期间只回答咨询，选项提交和带变更指令的混合输入仍要更新简报。 */
export function isBriefQuestion(input: string): boolean {
  const text = input.trim();
  if (/请根据下面的选择|更新需求简报|(?:请|帮我|我要|需要|同时|顺便|另外|并且|然后|^|[，,。；;]\s*)(?:把|将|改成|改为|换成|增加|添加|加上|去掉|删除|取消|选用|采用|设计|生成|制作|实现|做一个)|我选|按推荐|按方案|确认并开始/i.test(text)) return false;
  return /什么|怎么|如何|为什么|为何|哪[个里种些]|能否|可否|可以吗|有啥|区别|解释|科普|请教|[吗呢？?]\s*$|\b(?:what|why|how|where|when|could you explain)\b/i.test(text);
}

/**
 * 软件任务只放行软件范围；硬件设计走单独的硬件草稿流程。
 * 这是确定性的可行性门禁，不依赖模型判断，避免把硬件需求误派给代码执行器。
 *
 * 管理后台关闭「对话中的硬件生成」时（hardwareEnabled=false），硬件词不再参与判定：
 * 简报一律按软件范围处理，确认后只创建软件任务。
 */
export function assessSoftwareFeasibility(
  brief: RequirementBrief,
  options?: { hardwareEnabled?: boolean },
): RequirementFeasibility {
  const hardwareEnabled =
    options?.hardwareEnabled ?? isConversationHardwareEnabled();
  const text = [
    brief.summary,
    // 模型单独写的两段范围需求也参与判定：硬件需求写了电路/板框，就应当按硬件任务处理
    brief.hardwareRequirement || "",
    brief.softwareRequirement || "",
    ...brief.goals,
    ...brief.constraints,
    ...brief.assumptions,
    ...brief.questions.map((question) => question.question),
    ...brief.plan,
    ...brief.deliverables,
    ...brief.acceptance,
    brief.taskName,
    brief.taskDescription,
    brief.userMessage,
  ]
    .filter(Boolean)
    .join("\n");

  const explicitlySoftwareOnly = EXPLICIT_SOFTWARE_ONLY_PATTERN.test(text);
  const hardwareMatches =
    !hardwareEnabled || explicitlySoftwareOnly
      ? []
      : uniqueMatches(text, HARDWARE_PATTERN);
  if (
    hardwareEnabled &&
    !explicitlySoftwareOnly &&
    BOARD_DESIGN_PATTERN.test(text) &&
    !hardwareMatches.some((item) => item.includes("板"))
  ) {
    hardwareMatches.push("开发板设计");
  }
  const reasons: string[] = [];
  const risks: string[] = [];
  const capabilities: string[] = [];
  // 只有硬件、且没有任何软件/固件产物信号时，确认后跳过软件任务
  const hardwareOnly =
    hardwareMatches.length > 0 && !SOFTWARE_SIGNAL_PATTERN.test(text) && !requestsVoiceController(text);

  if (hardwareMatches.length) {
    reasons.push(
      hardwareOnly
        ? `检测到纯硬件设计范围（${hardwareMatches.slice(0, 4).join("、")}）。确认后将直接开始硬件设计，不创建软件任务。`
        : `检测到硬件设计范围（${hardwareMatches.slice(0, 4).join("、")}）。软件任务与硬件设计可以分别启动。`,
    );
  }
  if (brief.questions.length) {
    reasons.push(`还有 ${brief.questions.length} 个需求问题待确认。`);
  }
  if (SENSITIVE_PATTERN.test(text)) {
    risks.push("涉及敏感数据或高风险业务，需要额外的权限、合规与安全设计。");
  }
  if (EXTERNAL_PATTERN.test(text)) {
    risks.push("依赖第三方服务或外部接口，需要可用的凭据和联调环境。");
  }

  if (/(前端|Web|React|Vue|页面|仪表盘)/i.test(text)) {
    capabilities.push("前端 Web 应用");
  }
  if (/(固件|嵌入式|单片机|RTOS|FreeRTOS|ESP-IDF)/i.test(text)) {
    capabilities.push("嵌入式/固件开发");
  }
  if (/(后端|服务端|API|数据库|MySQL|Redis|Node|Python|Java|Go)/i.test(text)) {
    capabilities.push("后端服务与数据库");
  }
  const mobileScope = [brief.userMessage, brief.summary, brief.softwareRequirement, ...brief.goals, ...brief.deliverables]
    .join("\n")
    .replace(/(?:无需|不需要|不用|不要|不做|不含|不涉及|不支持|不依赖|不开发|排除|无|without|no\b)[^，。；\n]{0,16}?(?:小程序|移动端|手机端|\b(?:app|android|ios)\b)(?:[、/和或及 ]*(?:微信小程序|小程序|移动端|手机端|\b(?:app|android|ios)\b))*/gi, "");
  if (/(?:小程序|移动端|手机端|\b(?:app|android|ios)\b)/i.test(mobileScope)) {
    capabilities.push("移动端/小程序");
  }
  if (/(CLI|命令行|脚本|自动化)/i.test(text)) {
    capabilities.push("命令行或自动化脚本");
  }
  if (/(AI|大模型|LLM|RAG|Agent|智能体)/i.test(text)) {
    capabilities.push("AI/LLM 应用");
  }
  if (!capabilities.length) {
    capabilities.push(hardwareMatches.length ? "硬件设计" : "通用软件工程");
  }

  const level: RequirementFeasibilityLevel = hardwareMatches.length
    ? hardwareOnly
      ? "ok"
      : "blocked"
    : brief.questions.length || risks.length
      ? "caution"
      : "ok";

  return {
    level,
    softwareOnly: hardwareMatches.length === 0,
    hardwareOnly,
    reasons: reasons.slice(0, 4),
    risks: risks.slice(0, 4),
    requiredCapabilities: capabilities.slice(0, 4),
  };
}

function cleanList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const text = cleanText(item, maxLength);
    if (text && !result.includes(text)) result.push(text);
    if (result.length >= maxItems) break;
  }
  return result;
}

function defaultQuestionOptions(): RequirementBriefOption[] {
  return [
    {
      label: "使用推荐方案",
      value: "按你的推荐方案处理",
      description: "由 AI 选择一个稳妥的默认方案",
      recommended: true,
    },
    {
      label: "我来补充",
      value: "",
      description: "在输入框中说明你的选择",
    },
  ];
}

function cleanQuestions(value: unknown): RequirementBriefQuestion[] {
  if (!Array.isArray(value)) return [];
  const result: RequirementBriefQuestion[] = [];

  for (const [index, raw] of value.entries()) {
    const text =
      typeof raw === "string"
        ? cleanText(raw, 200)
        : cleanText(raw?.question, 200);
    if (!text) continue;

    const rawOptions = Array.isArray(raw?.options) ? raw.options : [];
    const options: RequirementBriefOption[] = [];
    for (const option of rawOptions.slice(0, 4)) {
      const label = cleanText(option?.label ?? option?.value, 80);
      const optionValue = cleanText(option?.value ?? option?.label, 200);
      if (!label || !optionValue) continue;
      if (options.some((item) => item.label === label)) continue;
      options.push({
        label,
        value: optionValue,
        description: cleanText(option?.description, 160) || undefined,
        recommended: option?.recommended === true,
      });
    }

    if (!options.length) {
      options.push(...defaultQuestionOptions());
    }

    const requestedRecommendation = cleanText(
      typeof raw === "object" ? raw?.recommended : "",
      200,
    );
    const recommendedOption =
      options.find((option) => option.value === requestedRecommendation) ||
      options.find((option) => option.recommended) ||
      options[0];
    for (const option of options) {
      option.recommended = option === recommendedOption;
    }

    result.push({
      id: cleanText(typeof raw === "object" ? raw?.id : "", 60) || `q-${index + 1}`,
      question: text,
      why: cleanText(typeof raw === "object" ? raw?.why : "", 160) || undefined,
      options,
      recommended: recommendedOption.value,
    });
    if (result.length >= 3) break;
  }

  return result;
}

const RECOMMENDATION_KINDS: BriefRecommendationKind[] = [
  "chip",
  "module",
  "cloud",
  "template",
  "component",
  "other",
];

function cleanRecommendations(value: unknown): BriefRecommendation[] {
  if (!Array.isArray(value)) return [];
  const result: BriefRecommendation[] = [];
  for (const raw of value.slice(0, 4)) {
    const name = cleanText(raw?.name, 120);
    if (!name) continue;
    const kind = RECOMMENDATION_KINDS.includes(raw?.kind)
      ? (raw.kind as BriefRecommendationKind)
      : "other";
    const catalogId = cleanText(raw?.catalogId ?? raw?.catalog_id, 80) || null;
    const source: "catalog" | "ai" =
      raw?.source === "catalog" && catalogId ? "catalog" : "ai";
    result.push({
      kind,
      catalogId,
      name,
      source,
      reason: cleanText(raw?.reason, 300) || undefined,
      required: raw?.required !== false,
    });
  }
  return result;
}

function normalizeGapKey(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|,，.。;；:：()（）[\]{}]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 160);
}

/** 能力缺口只面向用户描述影响与替代方案，不暴露“找管理员配置”这类内部动作 */
function withoutAdminHint(text: string): string {
  if (!text) return "";
  return text
    .replace(/[^。；;\n]*联系[^。；;\n]*管理员[^。；;\n]*[。；;]?/g, "")
    .replace(/[^。；;\n]*管理员[^。；;\n]*补充[^。；;\n]*[。；;]?/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function cleanGaps(value: unknown): BriefCapabilityGap[] {
  if (!Array.isArray(value)) return [];
  const result: BriefCapabilityGap[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, 5)) {
    const capability = cleanText(raw?.capability, 120);
    if (!capability) continue;
    const capabilityKey =
      normalizeGapKey(cleanText(raw?.capabilityKey ?? raw?.capability_key, 120)) ||
      normalizeGapKey(capability);
    if (!capabilityKey || seen.has(capabilityKey)) continue;
    seen.add(capabilityKey);
    const severity: BriefGapSeverity =
      raw?.severity === "blocking" || raw?.severity === "nice_to_have"
        ? raw.severity
        : "degraded";
    result.push({
      capability,
      capabilityKey,
      why: withoutAdminHint(cleanText(raw?.why, 500)) || undefined,
      impact: withoutAdminHint(cleanText(raw?.impact, 500)) || undefined,
      fallback: withoutAdminHint(cleanText(raw?.fallback, 500)) || undefined,
      severity,
    });
  }
  return result;
}

function parseJsonContent(raw: string): Record<string, any> | null {  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }
}

function historyText(history: BaseMessage[] = []): string {
  return history
    .slice(-8)
    .map((message) => {
      const role = message.getType() === "human" ? "用户" : "助手";
      const content =
        typeof message.content === "string"
          ? message.content
          : JSON.stringify(message.content);
      return `${role}：${content.slice(0, 1200)}`;
    })
    .join("\n");
}

function previousBriefText(previous: RequirementBrief): string {
  return JSON.stringify({
    summary: previous.summary,
    hardwareRequirement: previous.hardwareRequirement ?? "",
    softwareRequirement: previous.softwareRequirement ?? "",
    voiceMode: previous.voiceMode,
    pwmBrightnessMemory: previous.pwmBrightnessMemory,
    goals: previous.goals,
    constraints: previous.constraints,
    assumptions: previous.assumptions,
    questions: previous.questions,
    plan: previous.plan,
    deliverables: previous.deliverables,
    acceptance: previous.acceptance,
    recommendations: previous.recommendations,
    gaps: previous.gaps,
    taskName: previous.taskName,
    taskDescription: previous.taskDescription,
  });
}

function fallbackBrief(input: string): RequirementBrief {
  const brief: RequirementBrief = {
    id: randomUUID(),
    status: "clarifying",
    summary: cleanText(input, 200) || "待梳理的产品需求",
    hardwareRequirement: "",
    softwareRequirement: "",
    goals: [],
    constraints: [],
    assumptions: [],
    questions: [
      {
        id: "product-goal",
        question: "这个产品主要给谁使用、解决什么问题？",
        why: "目标用户决定了功能取舍和成本范围",
        options: [
          {
            label: "个人/爱好者使用",
            value: "面向个人或爱好者，优先简单、低成本",
            description: "适合快速验证和小批量制作",
            recommended: true,
          },
          {
            label: "教学/创客项目",
            value: "面向教学或创客项目，优先可玩性和扩展性",
          },
          {
            label: "商业产品",
            value: "面向商业产品，优先稳定性和可制造性",
          },
        ],
        recommended: "面向个人或爱好者，优先简单、低成本",
      },
      {
        id: "core-feature",
        question: "这个产品最核心的功能和交互方式是什么？",
        why: "核心功能决定软件范围和实现方式",
        options: [
          {
            label: "联网采集并上报数据",
            value: "设备采集传感器数据并通过 Wi-Fi 上报到云端",
            description: "平台常用组合，适合大多数联网硬件",
            recommended: true,
          },
          {
            label: "本地显示与按键控制",
            value: "设备本地显示数据，通过按键完成设置和操作",
          },
          {
            label: "手机远程控制",
            value: "通过手机端远程查看和控制设备",
          },
        ],
        recommended: "设备采集传感器数据并通过 Wi-Fi 上报到云端",
      },
    ],
    plan: ["梳理产品目标与约束", "确认软硬件方案", "拆解执行计划"],
    deliverables: [],
    acceptance: [],
    recommendations: [],
    gaps: [],
    taskName: "需求梳理",
    taskDescription: cleanText(input, 300) || "梳理用户的产品需求",
    userMessage: input,
    updatedAt: new Date().toISOString(),
  };
  return { ...brief, feasibility: assessSoftwareFeasibility(brief) };
}

// 模型仍可能照搬目录中的离线模组，整题移除以免留下失效的 recommended 值。
export function guardOnlineVoiceRecommendations(brief: RequirementBrief, requirement: string): void {
  const onlineVoice =
    brief.voiceMode !== undefined
      ? brief.voiceMode === "online" || brief.voiceMode === "hybrid"
      : isOnlineVoiceRequirement(requirement);
  if (!onlineVoice) return;
  // 明确选定模组时保留它，即使外围设备另有联网需求。
  if (!isWebVoiceContext(requirement) && /(?:SU|CI)[- ]?\d{2}[TC]/i.test(requirement)) return;
  const offline = /离线语音(?:模组|模块|芯片)|(?:SU|CI)[-\s]?(?:03T|23T|63T|73T|95C)/i;
  brief.recommendations = brief.recommendations.filter(item =>
    !offline.test(`${item.name} ${item.catalogId || ""}`));
  if (!isWebVoiceContext(requirement) && !mentionsOtherMcu(requirement) &&
      !/英文识别|英语识别|多语言|仅软件|纯软件/i.test(requirement)) {
    for (const q of brief.questions) {
      if (!/主控|语音芯片|语音模[块组]|核心模[块组]/.test(q.question) &&
          !q.options.some(o => /JL[- ]?17T/i.test(o.value + " " + o.label))) continue;
      if (!/选|哪|型号|用|方案/.test(q.question) && !q.options.some(o => /ESP32|JL[- ]?17T/i.test(o.value))) continue;
      const jl = q.options.find(o => /JL[- ]?17T/i.test(o.value + " " + o.label)) ?? {
        label: "JL-17T", value: "JL-17T", description: "中文语音与联网，平台可直接生成固件",
      };
      q.options = [jl, ...q.options.filter(o => o !== jl && !offline.test(o.label + " " + o.value))].slice(0, 4);
      q.recommended = jl.value;
      // 避免旧推荐理由和首选项相矛盾，确认前不把备选 ESP32 锁成目标主控。
      if (/ESP32/i.test(q.why || "")) q.why = "JL-17T 支持中文语音和联网，可由平台直接生成固件。";
      brief.recommendations = brief.recommendations.filter(item =>
        !/ESP32/i.test(item.name) || !["chip", "module", "component"].includes(item.kind));
      for (const option of q.options) {
        if (/ESP32/i.test(option.value + option.label)) option.description = "适合有嵌入式开发经验、需要自行调试的场景。";
      }
      for (const option of q.options) option.recommended = option === jl;
    }
  }
  brief.questions = brief.questions.filter(item =>
    !offline.test([item.question, item.recommended, ...item.options.flatMap(o => [o.value, o.label])].join(" ")));
  if (brief.status === "clarifying" && !brief.questions.length) brief.status = "awaiting_confirmation";
}

export async function buildRequirementBrief(
  input: BuildRequirementBriefInput,
): Promise<RequirementBrief> {
  // 管理后台「对话中的硬件生成」开关：关闭时不写硬件需求，简报只规划软件/固件。
  const hardwareEnabled = isConversationHardwareEnabled();
  const guidanceQuery = [
    input.input,
    input.productContext || "",
    input.previous?.summary || "",
    input.previous?.hardwareRequirement || "",
    input.chipName || "",
    ...(input.previous?.goals || []),
  ].join("\n");
  // 对话阶段就对照已核实的模组工作范围，不能等 PCB 生成后才发现供电方案不可行。
  // 模组资料是共享数据：以后补一个新的 powerInputs 条目，所有对话自动获得这条核对。
  const hardwareProfile = hardwareEnabled ? profileForBriefText(guidanceQuery) : null;
  // 软件知识已迁移到文档站：优先读文档站，失败或无命中再回退本地缓存。
  const guidance =
    (await getSoftwareGuidanceFromDocs(guidanceQuery)) ||
    (await getSoftwareGuidance(guidanceQuery));
  const sections = [
    input.productContext
      ? `【产品上下文】\n${input.productContext.slice(0, 3000)}`
      : "【产品上下文】\n暂无",
    chipContextLine(input.chipName, guidanceQuery),
    briefPinGuidance(input),
    hardwareProfile
      ? `【硬件事实约束（已核实，必须服从；与用户要求冲突时必须先提问，不要照抄进可执行需求）】\n${renderModuleGuidance(hardwareProfile).join("\n")}`
      : "",
    input.capabilityContext
      ? `【平台能力目录与范围说明】\n${input.capabilityContext.slice(0, 6000)}`
      : "",
    guidance ? `【软件知识库与 Skill 参考】\n${guidance}` : "",
    historyText(input.history) ? `【历史对话】\n${historyText(input.history)}` : "",
    input.previous
      ? `【上一版需求简报】\n${previousBriefText(input.previous)}\n\n请根据用户最新输入更新这份简报；已经明确的信息不要重复问。`
      : "",
    `【用户最新输入】\n${input.input.slice(0, 6000)}`,
  ].filter(Boolean);

  try {
    const response = await input.model.invoke([
      new SystemMessage(briefSystemPrompt(hardwareEnabled) + (hardwareEnabled
        ? "\n硬件需求字段最多 " + hardwareRequirementLimit() + " 字。合并重复内容，完整保留尺寸、接口及供电关系，禁止截断。" : "")),
      new HumanMessage(sections.join("\n\n")),
    ], { signal: input.signal });
    input.signal?.throwIfAborted();
    const usageMeta = (response as { usage_metadata?: Record<string, unknown> })
      .usage_metadata;
    if (usageMeta) {
      input.onUsage?.({
        inputTokens: Number(usageMeta.input_tokens ?? 0) || 0,
        outputTokens: Number(usageMeta.output_tokens ?? 0) || 0,
        totalTokens: Number(usageMeta.total_tokens ?? 0) || 0,
      });
    }
    const raw =
      typeof response.content === "string"
        ? response.content
        : JSON.stringify(response.content);
    const json = parseJsonContent(raw);
    if (!json) return fallbackBrief(input.input);

    const questions = cleanQuestions(json.questions);
    const brief: RequirementBrief = {
      id: input.previous?.id || randomUUID(),
      status: questions.length ? "clarifying" : "awaiting_confirmation",
      summary: cleanText(json.summary, 300) || cleanText(input.input, 200),
      hardwareRequirement: hardwareEnabled
        ? cleanHardwareRequirement(json.hardwareRequirement)
        : "",
      softwareRequirement: cleanText(
        stripHardwareDeliverables(cleanText(json.softwareRequirement, 800)),
        800,
      ),
      voiceMode: cleanVoiceMode(json.voiceMode),
      pwmBrightnessMemory: cleanPwmMemory(json.pwmBrightnessMemory) ?? input.previous?.pwmBrightnessMemory,
      goals: cleanList(json.goals, 8, 200),
      constraints: cleanList(json.constraints, 8, 4000),
      assumptions: cleanList(json.assumptions, 8, 200),
      questions,
      plan: cleanList(json.plan, 8, 300),
      deliverables: cleanList(json.deliverables, 8, 200),
      acceptance: cleanList(json.acceptance, 8, 200),
      recommendations: cleanRecommendations(json.recommendations),
      gaps: cleanGaps(json.gaps),
      taskName: cleanText(json.taskName, 40) || "产品开发任务",
      taskDescription:
        cleanText(json.taskDescription, 500) || cleanText(json.summary, 300),
      userMessage: input.input,
      updatedAt: new Date().toISOString(),
    };

    guardOnlineVoiceRecommendations(brief, guidanceQuery);
    applyBriefPinPlan(brief, input, json.pinAssignments, json.firmwareCommands);
    if (!brief.plan.length) {
      brief.plan = ["确认需求范围", "实现核心功能", "验证并交付"];
    }
    brief.feasibility = assessSoftwareFeasibility(brief, { hardwareEnabled });
    return guardHardwareRequirementFeasibility(brief, hardwareProfile, {
      hardwareEnabled,
      sourceText: input.input,
    });
  } catch {
    input.signal?.throwIfAborted();
    return fallbackBrief(input.input);
  }
}

export function normalizeBrief(raw: any): RequirementBrief {
  const status: RequirementBriefStatus =
    raw?.status === "awaiting_confirmation" ||
    raw?.status === "confirmed" ||
    raw?.status === "cancelled"
      ? raw.status
      : "clarifying";
  const brief: RequirementBrief = {
    id: String(raw?.id || ""),
    ...(raw?.pinPlan ? { pinPlan: checkPinPlan(raw.pinPlan) } : {}),
    hardwareConfirmedFirst: raw?.hardwareConfirmedFirst === true,
    status,
    summary: cleanText(raw?.summary, 300),
    hardwareRequirement: cleanHardwareRequirement(raw?.hardwareRequirement),
    softwareRequirement: cleanText(
      stripHardwareDeliverables(cleanText(raw?.softwareRequirement, 800)),
      800,
    ),
    voiceMode: cleanVoiceMode(raw?.voiceMode ?? raw?.voice_mode),
    pwmBrightnessMemory: cleanPwmMemory(raw?.pwmBrightnessMemory ?? raw?.pwm_brightness_memory),
    goals: cleanList(raw?.goals, 8, 200),
    constraints: cleanList(raw?.constraints, 8, 4000),
    assumptions: cleanList(raw?.assumptions, 8, 200),
    questions: cleanQuestions(raw?.questions),
    plan: cleanList(raw?.plan, 8, 300),
    deliverables: cleanList(raw?.deliverables, 8, 200),
    acceptance: cleanList(raw?.acceptance, 8, 200),
    recommendations: cleanRecommendations(raw?.recommendations),
    gaps: cleanGaps(raw?.gaps),
    taskName: cleanText(raw?.taskName, 40),
    taskDescription: cleanText(raw?.taskDescription, 500),
    userMessage: String(raw?.userMessage || ""),
    updatedAt: String(raw?.updatedAt || ""),
  };
  const hardwareEnabled = isConversationHardwareEnabled();
  const withFeasibility = { ...brief, feasibility: assessSoftwareFeasibility(brief, { hardwareEnabled }) };
  // 旧版本已落库、尚未确认的需求简报在重新读取时同样经过供电可行性核对；
  // 已确认/已取消记录保持不变，不做追溯改写。
  const profile = hardwareEnabled
    ? profileForBriefText([brief.hardwareRequirement || "", brief.summary, brief.userMessage, ...brief.recommendations.map((item) => item.name)].join("\n"))
    : null;
  return guardHardwareRequirementFeasibility(withFeasibility, profile, {
    hardwareEnabled,
    sourceText: brief.userMessage,
  });
}

export function briefMessageContent(
  brief: RequirementBrief,
  contextMessageId?: number | null,
): string {
  return JSON.stringify({
    type: "requirement_brief",
    brief,
    ...(contextMessageId ? { contextMessageId } : {}),
  });
}

export function parseBriefMessage(
  content: string,
): { messageId?: number; brief: RequirementBrief } | null {
  try {
    const data = JSON.parse(content);
    if (data?.type !== "requirement_brief" || !data?.brief?.id) return null;
    return { brief: normalizeBrief(data.brief) };
  } catch {
    return null;
  }
}

export function briefExplanation(brief: RequirementBrief): string {
  if (brief.status === "clarifying") {
    return "我先确认几个会影响方案的关键点，避免方向跑偏。补充后我会更新计划。";
  }
  if (brief.status === "awaiting_confirmation") {
    return "需求已经整理成下面的执行计划。确认后我再开始执行。";
  }
  return "需求已更新。";
}
