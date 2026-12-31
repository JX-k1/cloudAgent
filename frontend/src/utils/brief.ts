import type {
  BriefCapabilityGap,
  BriefGapSeverity,
  BriefRecommendation,
  BriefRecommendationKind,
  RequirementBrief,
  RequirementBriefOption,
  RequirementBriefQuestion,
  RequirementFeasibility,
} from "@/types";

function text(value: unknown, max: number): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function list(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => text(item, 300))
    .filter(Boolean)
    .slice(0, 8);
}

const RECOMMENDATION_KINDS: BriefRecommendationKind[] = [
  "chip",
  "module",
  "cloud",
  "template",
  "component",
  "other",
];

function normalizeRecommendations(value: unknown): BriefRecommendation[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, 4)
    .map((raw): BriefRecommendation | null => {
      const name = text(raw?.name, 120);
      if (!name) return null;
      const kind = RECOMMENDATION_KINDS.includes(raw?.kind)
        ? (raw.kind as BriefRecommendationKind)
        : "other";
      const catalogId = text(raw?.catalogId ?? raw?.catalog_id, 80) || null;
      const source: "catalog" | "ai" =
        raw?.source === "catalog" && catalogId ? "catalog" : "ai";
      return {
        kind,
        catalogId,
        name,
        source,
        reason: text(raw?.reason, 300) || undefined,
        required: raw?.required !== false,
      };
    })
    .filter((item): item is BriefRecommendation => !!item);
}

function normalizeGapKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|,，.。;；:：()（）[\]{}]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 160);
}

/** 能力缺口只展示影响与替代方案，不向用户暴露“找管理员配置”这类内部动作 */
function withoutAdminHint(value: string): string {
  return value
    .replace(/[^。；;\n]*联系[^。；;\n]*管理员[^。；;\n]*[。；;]?/g, "")
    .replace(/[^。；;\n]*管理员[^。；;\n]*补充[^。；;\n]*[。；;]?/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeGaps(value: unknown): BriefCapabilityGap[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: BriefCapabilityGap[] = [];
  for (const raw of value.slice(0, 5)) {
    const capability = text(raw?.capability, 120);
    if (!capability) continue;
    const capabilityKey =
      normalizeGapKey(text(raw?.capabilityKey ?? raw?.capability_key, 120)) ||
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
      why: withoutAdminHint(text(raw?.why, 500)) || undefined,
      impact: withoutAdminHint(text(raw?.impact, 500)) || undefined,
      fallback: withoutAdminHint(text(raw?.fallback, 500)) || undefined,
      severity,
    });
  }
  return result;
}

/**
 * 兼容历史简报：旧数据里的“当前阶段只支持软件任务”改为分阶段说明，
 * 避免旧会话继续展示过时且容易误导的文案。
 */
function normalizeReason(reason: string): string {
  if (!reason.includes("当前阶段只支持软件任务")) return reason;
  const base = reason
    .replace(/[，,]?\s*当前阶段只支持软件任务。?/g, "")
    .replace(/[。；;，,]+$/, "")
    .trim();
  const suffix = "本轮先执行软件/固件部分，硬件设计可在软件完成后单独推进。";
  return base ? `${base}。${suffix}` : suffix;
}

/** 与后端保持一致的“明确排除硬件设计”判断，用于纠正历史简报的误判 */
const EXPLICIT_SOFTWARE_ONLY_PATTERN =
  /(不涉及|不含|无需|不需要|不做|没有|排除)[^。；;\n]{0,20}(电路|PCB|电路板|原理图|硬件设计|硬件)|(纯软件|仅软件|只做软件|软件方案)/i;

/** 与后端一致的软件/固件产物信号，用于纠正历史简报缺失的 hardwareOnly */
const SOFTWARE_SIGNAL_PATTERN =
  /(软件|固件|程序|代码|算法|前端|后端|服务端|网页|网站|页面|界面|UI|仪表盘|管理后台|Web|React|Vue|小程序|移动端|手机端|App|Android|iOS|API|数据库|MySQL|Redis|服务器|云端|部署|脚本|自动化|命令行|上位机|数据上报|协议解析|AI|大模型|LLM|RAG|Agent|智能体)/i;

function correctHistoricalFeasibility(
  feasibility: RequirementFeasibility | undefined,
  text: string,
  questionCount: number,
): RequirementFeasibility | undefined {
  if (!feasibility || feasibility.softwareOnly !== false) return feasibility;
  if (!EXPLICIT_SOFTWARE_ONLY_PATTERN.test(text)) return feasibility;
  return {
    ...feasibility,
    softwareOnly: true,
    level:
      questionCount || feasibility.risks.length ? "caution" : "ok",
    reasons: feasibility.reasons.filter(
      (reason) => !reason.includes("硬件设计范围"),
    ),
  };
}

function defaultOptions(): RequirementBriefOption[] {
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

function normalizeQuestions(value: unknown): RequirementBriefQuestion[] {
  if (!Array.isArray(value)) return [];
  const result: RequirementBriefQuestion[] = [];

  for (const [index, raw] of value.entries()) {
    const questionText =
      typeof raw === "string" ? text(raw, 300) : text(raw?.question, 300);
    if (!questionText) continue;

    const options: RequirementBriefOption[] = [];
    const rawOptions = Array.isArray(raw?.options) ? raw.options : [];
    for (const option of rawOptions.slice(0, 4)) {
      const label = text(option?.label ?? option?.value, 100);
      const optionValue = text(option?.value ?? option?.label, 300);
      if (!label || !optionValue) continue;
      if (options.some((existing) => existing.label === label)) continue;
      options.push({
        label,
        value: optionValue,
        description: text(option?.description, 200) || undefined,
        recommended: option?.recommended === true,
      });
    }

    if (!options.length) options.push(...defaultOptions());

    const requested = text(typeof raw === "object" ? raw?.recommended : "", 300);
    const recommended =
      options.find((option) => option.value === requested) ||
      options.find((option) => option.recommended) ||
      options[0];
    for (const option of options) {
      option.recommended = option === recommended;
    }

    result.push({
      id: text(typeof raw === "object" ? raw?.id : "", 60) || `q-${index + 1}`,
      question: questionText,
      why: text(typeof raw === "object" ? raw?.why : "", 200) || undefined,
      options,
      recommended: recommended.value,
    });
    if (result.length >= 3) break;
  }

  return result;
}

/** 只隐藏同一份简报之前重复的系统过渡语，不删历史消息。 */
export function previousBriefIntros(items: readonly import("@/stores/chat").ChatItem[]) {
  const hidden = new Set<number>();
  let previous: number | undefined;
  items.forEach((item, index) => {
    if (item.kind === "brief") previous = undefined;
    if (item.kind !== "message" || item.role !== "assistant" || item.thinking?.length) return;
    if (!/^(?:我先确认几个会影响方案的关键点，避免方向跑偏。补充后我会更新计划。|需求已经整理成下面的执行计划。确认后我再开始执行。|需求已更新。)$/.test(item.content.trim())) return;
    if (previous !== undefined) hidden.add(previous);
    previous = index;
  });
  return hidden;
}

export function normalizeBrief(raw: any): RequirementBrief {
  const status =
    raw?.status === "awaiting_confirmation" ||
    raw?.status === "confirmed" ||
    raw?.status === "cancelled"
      ? raw.status
      : "clarifying";

  const questions = normalizeQuestions(raw?.questions);
  const feasibilityRaw = raw?.feasibility;
  let feasibility: RequirementFeasibility | undefined =
    feasibilityRaw &&
    (feasibilityRaw.level === "ok" ||
      feasibilityRaw.level === "caution" ||
      feasibilityRaw.level === "blocked")
      ? {
          level: feasibilityRaw.level,
          softwareOnly: feasibilityRaw.softwareOnly !== false,
          hardwareOnly:
            feasibilityRaw.hardwareOnly === true ||
            (feasibilityRaw.hardwareOnly == null && feasibilityRaw.softwareOnly === false &&
              !SOFTWARE_SIGNAL_PATTERN.test(
                [
                  raw?.summary,
                  raw?.softwareRequirement,
                  ...list(raw?.goals),
                  ...list(raw?.constraints),
                  ...list(raw?.assumptions),
                  ...list(raw?.plan),
                  ...list(raw?.deliverables),
                  ...list(raw?.acceptance),
                  raw?.taskDescription,
                  raw?.userMessage,
                ]
                  .filter(Boolean)
                  .join("\n"),
              )),
          reasons: list(feasibilityRaw.reasons).map(normalizeReason),
          risks: list(feasibilityRaw.risks),
          requiredCapabilities: list(feasibilityRaw.requiredCapabilities),
        }
      : undefined;

  if (feasibility) {
    const text = [
      raw?.summary,
      ...list(raw?.goals),
      ...list(raw?.constraints),
      ...list(raw?.assumptions),
      ...questions.map((question) => question.question),
      ...list(raw?.plan),
      ...list(raw?.deliverables),
      ...list(raw?.acceptance),
      raw?.taskName,
      raw?.taskDescription,
      raw?.userMessage,
    ]
      .filter(Boolean)
      .join("\n");
    feasibility = correctHistoricalFeasibility(
      feasibility,
      text,
      questions.length,
    );
  }

  return {
    id: String(raw?.id || ""),
    ...(Array.isArray(raw?.pinPlan?.pins) ? { pinPlan: raw.pinPlan } : {}),
    softwareRequirement: raw?.softwareRequirement,
    hardwareRequirement: raw?.hardwareRequirement,
    voiceMode: raw?.voiceMode,
    hardwareConfirmedFirst: raw?.hardwareConfirmedFirst === true,
    status,
    summary: text(raw?.summary, 300),
    goals: list(raw?.goals),
    constraints: list(raw?.constraints),
    assumptions: list(raw?.assumptions),
    questions,
    plan: list(raw?.plan),
    deliverables: list(raw?.deliverables),
    acceptance: list(raw?.acceptance),
    recommendations: normalizeRecommendations(raw?.recommendations),
    gaps: normalizeGaps(raw?.gaps),
    taskName: text(raw?.taskName, 80),
    taskDescription: text(raw?.taskDescription, 600),
    userMessage: String(raw?.userMessage || ""),
    updatedAt: String(raw?.updatedAt || ""),
    feasibility,
  };
}
