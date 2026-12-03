import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import { getModelConfigForScopeSync } from "../../db/modelConfigs";
import { getProductById, listProductFirmware } from "../../db/products";
import { listProductBriefGroups } from "../../db/requirementBriefs";
import { listProductDesigns } from "../../db/productOverview";
import {
  listAllProductTemplates,
  type ProductTemplateInput,
} from "../../db/productTemplates";

export type TemplateCheckLevel = "blocking" | "warning";

export interface TemplateCheck {
  key: string;
  label: string;
  level: TemplateCheckLevel;
  passed: boolean;
  hint?: string;
}

export interface ProductTemplateEligibility {
  eligible: boolean;
  checks: Array<{ key: string; label: string; passed: boolean; detail?: string }>;
}

export interface GeneratedTemplateDraft {
  input: ProductTemplateInput;
  checks: TemplateCheck[];
  warnings: string[];
  model?: string;
  usage?: Record<string, unknown> | null;
  eligibility?: ProductTemplateEligibility;
}

const DELIVERABLE_PRESETS = [
  "固件",
  "原理图",
  "PCB",
  "BOM",
  "Gerber",
  "3D 模型",
  "结构件",
  "测试报告",
  "接线说明",
  "Web 控制端",
];

const CAPABILITY_PRESETS = [
  "wifi",
  "ble",
  "mqtt",
  "i2c",
  "spi",
  "uart",
  "display",
  "battery",
  "usb",
  "motor",
  "sensor",
  "ota",
  "camera",
  "audio",
  "语音",
];

const HARDWARE_DELIVERABLE_KEYS = ["原理图", "PCB", "Gerber", "BOM", "3D 模型", "结构件"];

function asStringArray(value: unknown, max = 10, maxLen = 200): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item ?? "").trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, max);
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function within<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  const text = String(value ?? "");
  return (allowed as readonly string[]).includes(text) ? (text as T) : fallback;
}

function extractJson(text: string): unknown {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

function buildModel(): ChatOpenAI | null {
  const config = getModelConfigForScopeSync("chat");
  if (!config || !config.apiKey) return null;
  return new ChatOpenAI(config.modelName, {
    apiKey: config.apiKey,
    temperature: Math.min(0.6, Math.max(0.2, config.temperature ?? 0.4)),
    timeout: 90_000,
    ...(config.baseURL ? { configuration: { baseURL: config.baseURL } } : {}),
  });
}

/**
 * 模板发布前的体检规则。
 * blocking 会阻止发布（接口层强制），warning 只提示。
 */
export function buildTemplateChecks(
  input: ProductTemplateInput,
  options: { duplicateName?: boolean } = {},
): TemplateCheck[] {
  const prompt = String(input.prompt ?? "").trim();
  const description = String(input.description ?? "").trim();
  const deliverables = Array.isArray(input.deliverables)
    ? input.deliverables.map(String)
    : [];
  const capabilities = Array.isArray(input.capabilities) ? input.capabilities : [];
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const scope = input.scope ?? "both";
  const hardwareDeliverable = deliverables.find((item) =>
    HARDWARE_DELIVERABLE_KEYS.some((key) => item.includes(key)),
  );

  return [
    {
      key: "name",
      label: "名称 2–40 字",
      level: "blocking",
      passed: String(input.name ?? "").trim().length >= 2,
      hint: String(input.name ?? "").trim().length >= 2 ? undefined : "名称太短",
    },
    {
      key: "duplicate",
      label: "名称不与现有模板重复",
      level: "blocking",
      passed: !options.duplicateName,
      hint: options.duplicateName ? "已存在同名模板" : undefined,
    },
    {
      key: "prompt",
      label: "需求描述 ≥ 60 字",
      level: "blocking",
      passed: prompt.length >= 60,
      hint: prompt.length >= 60 ? undefined : "需求描述过短，至少写清目标与交付",
    },
    {
      key: "prompt_detail",
      label: "需求描述 ≥ 200 字（含约束与验收）",
      level: "warning",
      passed: prompt.length >= 200,
      hint: prompt.length >= 200 ? undefined : "建议补充约束与验收标准",
    },
    {
      key: "description",
      label: "一句话描述 10–60 字",
      level: "warning",
      passed: description.length >= 10,
      hint: description.length >= 10 ? undefined : "卡片上会显示这句话",
    },
    {
      key: "deliverables",
      label: "至少 2 项交付物",
      level: "warning",
      passed: deliverables.length >= 2,
      hint: deliverables.length >= 2 ? undefined : "建议勾选交付物",
    },
    {
      key: "capabilities",
      label: "能力标签非空",
      level: "warning",
      passed: capabilities.length > 0,
      hint: capabilities.length ? undefined : "能力标签用于匹配与筛选",
    },
    {
      key: "questions",
      label: "至少 2 条引导问题",
      level: "warning",
      passed: questions.length >= 2,
      hint: questions.length >= 2 ? undefined : "引导问题能减少来回澄清",
    },
    {
      key: "chip",
      label: "推荐芯片（可留空让 AI 推荐）",
      level: "warning",
      passed: input.moduleChipId != null,
      hint: input.moduleChipId != null ? undefined : "未指定芯片",
    },
    {
      key: "cover",
      label: "封面图（缺失时用图标）",
      level: "warning",
      passed: Boolean(String(input.coverUrl ?? "").trim()),
      hint: String(input.coverUrl ?? "").trim() ? undefined : "没有封面也能发布",
    },
    {
      key: "scope_conflict",
      label: "范围与交付物一致",
      level: "blocking",
      passed: !(scope === "software" && hardwareDeliverable),
      hint:
        scope === "software" && hardwareDeliverable
          ? `仅软件模板不应包含硬件交付物：${hardwareDeliverable}`
          : undefined,
    },
  ];
}

export async function assertTemplatePublishable(
  input: ProductTemplateInput,
  existingId?: number,
): Promise<void> {
  const duplicateName = await findDuplicateName(input.name, existingId);
  const checks = buildTemplateChecks(input, { duplicateName });
  const blocking = checks.filter((item) => item.level === "blocking" && !item.passed);
  if (blocking.length) {
    throw new Error(blocking.map((item) => item.hint || item.label).join("；"));
  }
}

export async function findDuplicateName(
  name: unknown,
  excludeId?: number,
): Promise<boolean> {
  const normalized = String(name ?? "").trim();
  if (!normalized) return false;
  const all = await listAllProductTemplates();
  return all.some(
    (item) =>
      item.id !== excludeId &&
      String(item.name ?? "").trim().toLowerCase() === normalized.toLowerCase(),
  );
}

const SYSTEM_PROMPT = `你是硬件产品平台的模板策划。根据用户的一句话想法，产出一个可直接上架的产品模板 JSON。

只输出 JSON，不要 markdown 代码块，不要解释。字段：
{
  "name": "模板名称，4–20 字",
  "description": "一句话说明，20–60 字，会显示在首页卡片上",
  "tag": "短标签，如 固件 + 电路",
  "category": "英文分类，如 sensor / power / robot / ai_toy",
  "categoryLabel": "中文分类名",
  "scope": "software | hardware | both",
  "difficulty": "beginner | intermediate | advanced",
  "estimatedMinutes": 30-480 的整数,
  "prompt": "200–500 字的需求描述，包含目标、约束、交付物、验收标准",
  "highlights": ["3 条卖点，每条 ≤ 30 字"],
  "deliverables": ["从 固件/原理图/PCB/BOM/Gerber/3D 模型/结构件/测试报告/接线说明/Web 控制端 中选 2–5 项"],
  "capabilities": ["从 wifi/ble/mqtt/i2c/spi/uart/display/battery/usb/motor/sensor/ota/camera/audio/语音 中选"],
  "acceptance": ["2–4 条验收标准"],
  "questions": ["2–4 条创建前需要澄清的问题"],
  "faq": [{"q":"问题","a":"回答"}] 2–3 条,
  "constraints": {},
  "hardwareSpec": {}
}`;

export async function generateTemplateDraft(input: {
  idea: string;
}): Promise<GeneratedTemplateDraft> {
  const idea = String(input.idea ?? "").trim().slice(0, 1000);
  if (idea.length < 4) throw new Error("请先描述你想做的产品（至少 4 个字）");
  const model = buildModel();
  if (!model) {
    throw new Error("没有可用的模型，请先在管理后台配置模型 API Key");
  }

  const response = await model.invoke([
    new SystemMessage(SYSTEM_PROMPT),
    new HumanMessage(`产品想法：${idea}`),
  ]);
  const content =
    typeof response.content === "string"
      ? response.content
      : JSON.stringify(response.content);
  const parsed = extractJson(content);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("模型没有返回有效的模板 JSON，请重试");
  }
  const raw = parsed as Record<string, unknown>;

  const draft: ProductTemplateInput = {
    name: String(raw.name ?? idea).trim().slice(0, 40),
    description: String(raw.description ?? "").trim().slice(0, 200),
    tag: String(raw.tag ?? "").trim().slice(0, 60) || null,
    category: String(raw.category ?? "custom").trim().slice(0, 60) || "custom",
    categoryLabel: String(raw.categoryLabel ?? "").trim().slice(0, 60) || null,
    scope: within(raw.scope, ["software", "hardware", "both"] as const, "both"),
    difficulty: within(
      raw.difficulty,
      ["beginner", "intermediate", "advanced"] as const,
      "beginner",
    ),
    estimatedMinutes: Number.isFinite(Number(raw.estimatedMinutes))
      ? Math.min(480, Math.max(30, Math.trunc(Number(raw.estimatedMinutes))))
      : 120,
    prompt: String(raw.prompt ?? idea).trim().slice(0, 4000),
    highlights: asStringArray(raw.highlights, 3, 60),
    deliverables: asStringArray(raw.deliverables, 6, 40).filter((item) =>
      DELIVERABLE_PRESETS.some((preset) => item.includes(preset)),
    ),
    capabilities: asStringArray(raw.capabilities, 10, 30).filter((item) =>
      CAPABILITY_PRESETS.includes(item),
    ),
    acceptance: asStringArray(raw.acceptance, 6, 300),
    questions: asStringArray(raw.questions, 6, 200),
    faq: Array.isArray(raw.faq)
      ? raw.faq
          .map((item) => {
            const record = asObject(item);
            return {
              q: String(record.q ?? record.question ?? "").trim().slice(0, 200),
              a: String(record.a ?? record.answer ?? "").trim().slice(0, 1000),
            };
          })
          .filter((item) => item.q && item.a)
          .slice(0, 5)
      : [],
    constraints: asObject(raw.constraints),
    hardwareSpec: asObject(raw.hardwareSpec),
    referenceMode: "ai",
    status: "draft",
    enabled: false,
    icon: "🧩",
    author: "AI 生成",
    version: 1,
  };

  const warnings: string[] = [];
  if (!draft.deliverables?.length) warnings.push("模型没有给出有效交付物，请手动补充");
  if (!draft.capabilities?.length) warnings.push("未生成能力标签，可手动补充");

  return {
    input: draft,
    checks: buildTemplateChecks(draft),
    warnings,
    model: getModelConfigForScopeSync("chat")?.modelName,
    usage: (response.usage_metadata as Record<string, unknown>) || null,
  };
}

/* ------------------------- 从成品产品提炼模板 ------------------------- */

function parseTime(value: string | null | undefined): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const normalized = text.includes("T") ? text : text.replace(" ", "T");
  const time = Date.parse(normalized);
  return Number.isFinite(time) ? time : null;
}

function uniqueStrings(list: string[]): string[] {
  return [...new Set(list.map((item) => item.trim()).filter(Boolean))];
}

export async function buildProductEligibility(
  productId: number,
): Promise<{
  product: NonNullable<Awaited<ReturnType<typeof getProductById>>>;
  groups: Awaited<ReturnType<typeof listProductBriefGroups>>;
  designs: Awaited<ReturnType<typeof listProductDesigns>>;
  firmware: Awaited<ReturnType<typeof listProductFirmware>>;
  eligibility: ProductTemplateEligibility;
} | null> {
  const product = await getProductById(productId);
  if (!product) return null;
  const [groups, designs, firmware] = await Promise.all([
    listProductBriefGroups(productId, product.user_id),
    listProductDesigns(product.user_id, productId).catch(() => []),
    listProductFirmware(product.user_id, productId).catch(() => []),
  ]);
  const drcPassed = designs.some(
    (item) => item.designStatus === "checked" || item.metrics?.drcErrors === 0,
  );
  const hasGerber = designs.some(
    (item) =>
      Boolean(item.files?.gerber) ||
      item.artifacts.some((artifact) => artifact.type === "kicad_gerber_zip"),
  );
  const needsSoftware = product.product_scope !== "hardware";
  const artifactCount = designs.reduce(
    (sum, item) => sum + item.artifacts.length,
    0,
  );

  const checks = [
    {
      key: "brief",
      label: "需求简报已确认",
      passed: Boolean(groups?.primary),
      detail: groups?.primary ? undefined : "还没有已确认的需求简报",
    },
    {
      key: "design",
      label: "硬件设计已生成并校验",
      passed: drcPassed,
      detail: drcPassed ? undefined : "没有 DRC 通过的设计版本",
    },
    {
      key: "gerber",
      label: "已导出 Gerber",
      passed: hasGerber,
      detail: hasGerber ? undefined : "还没有 Gerber 产物",
    },
    {
      key: "firmware",
      label: "固件已产出（软件范围需要）",
      passed: !needsSoftware || firmware.length > 0,
      detail:
        !needsSoftware || firmware.length
          ? undefined
          : "该产品包含软件范围，但还没有固件",
    },
    {
      key: "artifacts",
      label: "产物 ≥ 3 类",
      passed: artifactCount >= 3,
      detail: artifactCount >= 3 ? undefined : `当前 ${artifactCount} 类`,
    },
  ];
  return {
    product,
    groups,
    designs,
    firmware,
    eligibility: {
      eligible: checks.every((item) => item.passed),
      checks,
    },
  };
}

export async function draftFromProduct(
  productId: number,
): Promise<GeneratedTemplateDraft | null> {
  const context = await buildProductEligibility(productId);
  if (!context) return null;
  const { product, groups, designs, firmware } = context;

  const primary = groups.primary;
  const changes = groups.changes;
  const goals = uniqueStrings([
    ...(primary?.goals || []),
    ...changes.flatMap((item) => item.goals),
  ]).slice(0, 6);
  const constraints = uniqueStrings([
    ...(primary?.constraints || []),
    ...changes.flatMap((item) => item.constraints),
  ]).slice(0, 6);
  const acceptance = uniqueStrings([
    ...(primary?.acceptance || []),
    ...changes.flatMap((item) => item.acceptance),
  ]).slice(0, 5);

  const designWithFiles = designs.find((item) => item.files);
  const deliverables: string[] = [];
  if (designWithFiles?.files?.schematic) deliverables.push("原理图");
  if (designWithFiles?.files?.pcb) deliverables.push("PCB");
  if (designWithFiles?.files?.gerber) deliverables.push("Gerber");
  if (designWithFiles?.files?.netlist) deliverables.push("BOM");
  if (firmware.length) deliverables.push("固件");

  const gallery: Array<{ url: string; caption: string }> = [];
  if (designWithFiles?.files?.pcb) {
    gallery.push({ url: designWithFiles.files.pcb, caption: "PCB" });
  }
  if (designWithFiles?.files?.schematic) {
    gallery.push({ url: designWithFiles.files.schematic, caption: "原理图" });
  }

  const board = designWithFiles?.board;
  const hardwareSpec = board
    ? {
        board: {
          widthMm: board.widthMm,
          heightMm: board.heightMm,
          layers: board.layers,
        },
      }
    : {};

  const promptParts = [
    `做一个${product.name}：${primary?.summary || product.brief || ""}`.trim(),
    goals.length ? `目标：${goals.join("；")}` : "",
    constraints.length ? `约束：${constraints.join("；")}` : "",
    acceptance.length ? `验收标准：${acceptance.join("；")}` : "",
    deliverables.length ? `交付物：${deliverables.join("、")}` : "",
  ].filter(Boolean);

  const confirmedAt = parseTime(primary?.confirmedAt || primary?.createdAt);
  const designAt = parseTime(designWithFiles?.updatedAt);
  const estimatedMinutes =
    confirmedAt && designAt && designAt > confirmedAt
      ? Math.min(480, Math.max(30, Math.round((designAt - confirmedAt) / 60000)))
      : 120;

  const parts = designWithFiles?.componentCount ?? designWithFiles?.metrics?.parts ?? 0;
  const difficulty = parts >= 30 ? "advanced" : parts >= 15 ? "intermediate" : "beginner";

  const input: ProductTemplateInput = {
    name: product.name.replace(/\s*模板$/, "").slice(0, 40),
    description: (primary?.summary || product.brief || "").slice(0, 120),
    tag: "产品提炼",
    category: "from-product",
    categoryLabel: "产品提炼",
    scope: product.product_scope,
    productFamily: product.product_family,
    difficulty,
    estimatedMinutes,
    prompt: promptParts.join("\n\n").slice(0, 4000),
    highlights: acceptance.slice(0, 3),
    deliverables,
    capabilities: [],
    acceptance,
    questions: [],
    faq: [],
    constraints: {},
    hardwareSpec,
    gallery,
    coverUrl: designWithFiles?.files?.pcb || null,
    referenceMode:
      product.reference_mode === "kicad_project" ? "kicad_project" : "ai",
    status: "draft",
    enabled: false,
    icon: "📦",
    author: "产品提炼",
    version: 1,
    sourceProductId: product.id,
    sourceUserId: product.user_id,
  };

  const warnings: string[] = [];
  if (!context.eligibility.eligible) {
    warnings.push("产品还没有完全跑通，生成的模板可能缺少可复现的关键步骤");
  }
  if (!deliverables.length) warnings.push("没有从产物中识别到交付物");

  return {
    input,
    checks: buildTemplateChecks(input),
    warnings,
    eligibility: context.eligibility,
  };
}
