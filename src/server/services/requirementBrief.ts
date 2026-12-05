import { randomUUID } from "crypto";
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
import type { TokenUsage } from "../../types";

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

export interface RequirementBrief {
  id: string;
  status: RequirementBriefStatus;
  summary: string;
  /** 只含硬件范围的精简需求，供硬件设计卡片作为“需求输入” */
  hardwareRequirement?: string;
  /** 只含软件范围的精简需求，供对话里的软件任务作为输入 */
  softwareRequirement?: string;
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
  model: ChatOpenAI;
  input: string;
  history?: BaseMessage[];
  productContext?: string;
  chipName?: string;
  environmentId?: string;
  previous?: RequirementBrief | null;
  /** 由 capabilityCatalog 服务预格式化，避免需求简报服务直接依赖数据层 */
  capabilityContext?: string;
  /** 模型调用完成后回传 token 用量，供用量统计使用 */
  onUsage?: (usage: TokenUsage) => void;
}

export const BRIEF_SYSTEM_PROMPT = `你是一个软硬件产品需求分析师。用户正在产品工作区里提出一个开发或设计任务。

你的职责不是立刻写代码，而是把需求整理成可执行的产品简报，并用“小白也能回答”的选择题澄清关键信息。

只输出一个 JSON 对象，不要输出 Markdown 代码块，不要输出解释文字。格式：
{
  "summary": "一句话说明要做什么",
  "hardwareRequirement": "只描述硬件范围的需求（电路功能、板框与层数、供电、对外接口、按键与指示灯、关键器件、工艺）；没有硬件内容时给空字符串",
  "softwareRequirement": "只描述软件范围的需求（要实现的功能与流程、界面、数据与存储、对外接口与协议、固件行为、部署运行环境）；没有软件内容时给空字符串",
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
      "kind": "chip",
      "catalogId": "chip:1",
      "name": "平台目录中的芯片/模组名称",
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
11. 平台会在用户确认后同时开始软件任务和硬件设计，不存在“只做软件”的分支。summary 只写“产品做什么”，不要把固件、网页、代码这类实现细节写成需求；如果需求涉及硬件（电路、PCB、结构、固件烧录等），questions 只澄清硬件范围（板框、供电、接口、器件选型等），不要询问“是否先做软件部分”；plan 与 deliverables 可以同时覆盖软件和硬件，硬件部分由硬件设计卡片负责实现。
12. 如果输入里提供了【平台已配置能力目录】，推荐芯片、模组、云服务、器件时必须优先从目录中选择；source 写 "catalog"，catalogId 必须来自目录（器件用 kind "component"、catalogId "part:<libId>"）。目录无法覆盖时才用 AI 补充方案，source 写 "ai"，且不得编造料号、价格或库存。目录里的器件是已建库、已试跑通过的物料，用户点名它们时不要当成平台缺口。
13. 平台没有的能力必须写入 gaps，capabilityKey 用短英文/下划线，severity 只能是 blocking、degraded、nice_to_have；recommendations 最多 4 条，gaps 最多 5 条。**已收录在【平台已收录的 KiCad 器件】里的物料不属于缺口**，不要为它们生成 gaps。
14. 选择题的推荐项优先使用平台目录里的配置；没有目录时才推荐通用方案。
15. 主控选型规则：
   - 【目标芯片/模块】已给出，或用户本次输入/历史对话里明确点名了芯片、模组、开发板（例如 ESP32-S3、CI-03T、SU-03T、STM32F103）→ 直接用它，**不要**再问主控，也不要换成别的。
   - 没指定时，**不要默认 ESP32-S3**，也**不要**自己拍板：questions 的第一条必须是“主控用哪颗”的选择题，2–4 个选项全部来自【平台已配置芯片/模组】和【平台已收录的 KiCad 器件】，每个选项的 description 写清适用场景（要不要联网、是否离线语音、成本/体积/开发难度），并标一个 recommended。选项的 value 用具体型号名（例如 "ESP32-S3"、"CI-03T"）。如果能力目录里完全没有芯片/模组/器件候选，才用通用方案（ESP32-S3、STM32F103C8T6 等）当选项，并在 gaps 里记一条目录缺失。
   - 主控还没确认时：recommendations 留空（或只放 1 条 required:false 的候选），assumptions 里只能写“主控待确认”，不能写成“已选定某颗芯片”；hardwareRequirement 用“主控待确认”描述，不要把未确认的型号写死。
   - 确认过之后再按第 12 条把主控写进 recommendations（source 用 catalog）。
16. hardwareRequirement 只写能落到板子上的内容：电路功能、板框与层数、供电与电池、对外接口/端子、按键与指示灯、关键器件或模组、工艺与认证要求。禁止写固件、软件、代码、算法、网页、App、小程序、云端、数据库、部署；产品没有硬件内容时给空字符串。如果【产品项目上下文】里的产品范围是「仅软件」，hardwareRequirement 必须为空；是「软硬件」时按本条收窄，摘要里的软件部分不要复制进来。这段文字会直接作为硬件设计卡片的“需求输入”，写进去的每个词都会影响器件选型。
17. softwareRequirement 只写交给软件执行器的内容：要实现的功能与业务流程、界面/页面与交互、数据与存储、对外接口与协议、固件行为（驱动什么外设、用什么引脚与通信协议）、部署与运行环境。禁止写电路设计、PCB、原理图、器件选型、BOM、板框、层数、供电/电源设计、封装、结构件、打样与制造文件；产品没有软件内容时给空字符串。如果产品范围是「仅软件」，softwareRequirement 就是完整需求，按上面的范围写全。这段文字会直接作为软件任务的输入，硬件内容写进来会让执行器跑偏。`;

/**
 * 管理后台关闭「对话中的硬件生成」（硬件工作台 → 运行配置）时追加的运行模式说明。
 * 必须显式覆盖上面的第 11 条，否则模型仍会按「软件 + 硬件同时开始」来规划。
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

/** 【目标芯片/模块】上下文：未指定时要求模型让用户选择，而不是默认 ESP32-S3 */
export function chipContextLine(chipName?: string, environmentId?: string): string {
  const name = String(chipName ?? "").trim();
  if (name) {
    return `【目标芯片/模块】\n${name}${environmentId ? `（执行环境：${environmentId}）` : ""}`;
  }
  return "【目标芯片/模块】\n未指定：如果用户本次输入或历史对话里没有明确主控型号/模组，必须在 questions 里让用户选择主控（2–4 个候选，全部来自下面的平台能力目录，标一个推荐项），不要默认 ESP32-S3；用户已经指定过的不要再问。";
}

function cleanText(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** 硬件需求字段上限：管理后台「硬件工作台 → 运行配置」可调（100–4000，默认 600） */
function hardwareRequirementLimit(): number {
  try {
    return getHardwareSettingsSync().requirementMaxChars;
  } catch {
    return DEFAULT_REQUIREMENT_MAX_CHARS;
  }
}

/** 清洗 + 剥离软件产物 + 按配置截断，供简报生成与历史归一化共用 */
export function truncateHardwareRequirement(
  value: unknown,
  max: number = hardwareRequirementLimit(),
): string {
  return cleanText(stripSoftwareDeliverables(cleanText(value, max)), max);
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
    hardwareMatches.length > 0 && !SOFTWARE_SIGNAL_PATTERN.test(text);

  if (hardwareMatches.length) {
    reasons.push(
      hardwareOnly
        ? `检测到纯硬件设计范围（${hardwareMatches.slice(0, 4).join("、")}）。确认后将直接开始硬件设计，不创建软件任务。`
        : `检测到硬件设计范围（${hardwareMatches.slice(0, 4).join("、")}）。软件任务与硬件设计会同时开始。`,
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
  if (/(微信小程序|小程序|移动端|App|Android|iOS)/i.test(text)) {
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

export async function buildRequirementBrief(
  input: BuildRequirementBriefInput,
): Promise<RequirementBrief> {
  // 管理后台「对话中的硬件生成」开关：关闭时不写硬件需求，简报只规划软件/固件。
  const hardwareEnabled = isConversationHardwareEnabled();
  const guidanceQuery = [
    input.input,
    input.productContext || "",
    input.previous?.summary || "",
    ...(input.previous?.goals || []),
  ].join("\n");
  // 软件知识已迁移到文档站：优先读文档站，失败或无命中再回退本地缓存。
  const guidance =
    (await getSoftwareGuidanceFromDocs(guidanceQuery)) ||
    (await getSoftwareGuidance(guidanceQuery));
  const sections = [
    input.productContext
      ? `【产品上下文】\n${input.productContext.slice(0, 3000)}`
      : "【产品上下文】\n暂无",
    chipContextLine(input.chipName, input.environmentId),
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
      new SystemMessage(briefSystemPrompt(hardwareEnabled)),
      new HumanMessage(sections.join("\n\n")),
    ]);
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
        ? truncateHardwareRequirement(json.hardwareRequirement)
        : "",
      softwareRequirement: cleanText(
        stripHardwareDeliverables(cleanText(json.softwareRequirement, 800)),
        800,
      ),
      goals: cleanList(json.goals, 8, 200),
      constraints: cleanList(json.constraints, 8, 200),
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

    if (!brief.plan.length) {
      brief.plan = ["确认需求范围", "实现核心功能", "验证并交付"];
    }
    brief.feasibility = assessSoftwareFeasibility(brief, { hardwareEnabled });
    return brief;
  } catch {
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
    status,
    summary: cleanText(raw?.summary, 300),
    hardwareRequirement: truncateHardwareRequirement(raw?.hardwareRequirement),
    softwareRequirement: cleanText(
      stripHardwareDeliverables(cleanText(raw?.softwareRequirement, 800)),
      800,
    ),
    goals: cleanList(raw?.goals, 8, 200),
    constraints: cleanList(raw?.constraints, 8, 200),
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
  return { ...brief, feasibility: assessSoftwareFeasibility(brief) };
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
