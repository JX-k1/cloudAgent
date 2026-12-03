import { listEnabledModuleChips, type ModuleChipRow } from "../../db/moduleChips";
import { listEnabledCloudServices, type CloudServiceRow } from "../../db/cloudServices";
import { listProductTemplates, type ProductTemplateRow } from "../../db/productTemplates";
import {
  listSpecPartsPage,
  type SpecPartSummaryRow,
} from "../../db/hardwareSpecParts";
import type {
  BriefRecommendation,
  BriefRecommendationKind,
  RequirementBrief,
} from "./requirementBrief";

export type CapabilityKind = "chip" | "module" | "cloud" | "template" | "component";

export interface CapabilityItem {
  id: string;
  kind: CapabilityKind;
  name: string;
  description: string | null;
  capabilities: string[];
  constraints: Record<string, unknown>;
  keywords: string[];
  priority: number;
}

export interface CapabilityCatalogContext {
  text: string;
  items: CapabilityItem[];
  byId: Map<string, CapabilityItem>;
}

export interface BuildCapabilityCatalogInput {
  message?: string;
  productContext?: string;
  chipName?: string;
  selectedModuleChipId?: number | null;
}

const PLATFORM_SCOPE_NOTE = [
  "当前平台默认支持：软件/固件、Web/后端、平台已配置的云服务。",
  "硬件默认支持 2 层板，板框不超过 100x100mm；外壳/结构仅做设计建议，不承诺量产。",
  "未配置的第三方云服务、4G/5G、市电/高压、医疗/汽车/认证类需求视为能力缺口。",
].join("\n");

function parseStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item).trim()).filter(Boolean);
      }
    } catch {
      return value
        .split(/[,，]/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function parseObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore
    }
  }
  return {};
}

function compact(value: unknown, max = 120): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function fromModuleChip(row: ModuleChipRow): CapabilityItem {
  return {
    id: `${row.type}:${row.id}`,
    kind: row.type,
    name: row.name,
    description: row.description,
    capabilities: parseStringArray(row.capabilities_json),
    constraints: parseObject(row.constraints_json),
    keywords: parseStringArray(row.keywords),
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : 100,
  };
}

function fromCloudService(row: CloudServiceRow): CapabilityItem {
  return {
    id: `cloud:${row.id}`,
    kind: "cloud",
    name: row.name,
    description: row.description,
    capabilities: parseStringArray(row.capabilities_json),
    constraints: parseObject(row.constraints_json),
    keywords: parseStringArray(row.keywords),
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : 100,
  };
}

function fromTemplate(row: ProductTemplateRow): CapabilityItem {
  return {
    id: `template:${row.id}`,
    kind: "template",
    name: row.name,
    description: row.description,
    capabilities: [],
    constraints: {
      moduleChipId: row.module_chip_id,
      moduleChipName: row.module_chip_name || null,
    },
    keywords: [row.tag || "", row.name, row.description || ""].filter(Boolean),
    priority: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 100,
  };
}

/** 器件目录的 keywords 是空格分隔的长串，按空白/标点拆开才能参与匹配 */
function splitKeywords(value: unknown): string[] {
  const chunks = parseStringArray(value);
  const words: string[] = [];
  for (const chunk of chunks) {
    for (const word of String(chunk).split(/[\s,，;；/、|]+/)) {
      const trimmed = word.trim();
      if (trimmed) words.push(trimmed);
    }
  }
  return [...new Set(words)];
}

/**
 * 后台「硬件 → 器件目录」里已启用、且已试跑通过的器件，视为平台已收录物料：
 * 需求简报可以直接把它们当 catalog 推荐（kind=component），不再报“平台暂未覆盖”。
 * 只收 verify_status=ok 的，避免把没验证过的器件写进方案。
 */
export function fromSpecPart(row: SpecPartSummaryRow): CapabilityItem {
  const pinCount = Number(row.pin_count ?? 0);
  return {
    id: `part:${row.lib_id}`,
    kind: "component",
    name: row.name,
    description: row.description,
    capabilities: [],
    constraints: {
      libId: row.lib_id,
      footprint: row.footprint || null,
      pins: Number.isFinite(pinCount) && pinCount > 0 ? pinCount : null,
      category: row.kind,
    },
    keywords: splitKeywords(row.keywords),
    priority: Number.isFinite(Number(row.priority)) ? Number(row.priority) : 100,
  };
}

function scoreItem(
  item: CapabilityItem,
  haystack: string,
  selectedModuleChipId: number | null,
): number {
  let score = Math.max(0, 1000 - item.priority) / 100;
  if (selectedModuleChipId && item.id === `chip:${selectedModuleChipId}`) score += 1000;
  if (selectedModuleChipId && item.id === `module:${selectedModuleChipId}`) score += 1000;
  for (const capability of item.capabilities) {
    if (capability && haystack.includes(capability.toLowerCase())) score += 50;
  }
  for (const keyword of item.keywords) {
    const normalized = keyword.toLowerCase().trim();
    if (normalized && haystack.includes(normalized)) score += 10;
  }
  if (item.name && haystack.includes(item.name.toLowerCase())) score += 30;
  if (item.description) {
    const words = item.description
      .toLowerCase()
      .split(/[\s,，、/]+/)
      .filter((word) => word.length >= 2);
    score += words.filter((word) => haystack.includes(word)).length * 2;
  }
  return score;
}

function formatItem(item: CapabilityItem): string {
  const parts = [
    `id=${item.id}`,
    `名称=${compact(item.name, 80)}`,
    item.description ? `说明=${compact(item.description, 120)}` : "",
    item.capabilities.length ? `能力=${item.capabilities.join(",")}` : "",
    Object.keys(item.constraints).length
      ? `约束=${JSON.stringify(item.constraints).slice(0, 200)}`
      : "",
    item.keywords.length ? `关键词=${item.keywords.slice(0, 6).join(",")}` : "",
    `优先级=${item.priority}`,
  ].filter(Boolean);
  return `- ${parts.join(" | ")}`;
}

export async function buildCapabilityCatalog(
  input: BuildCapabilityCatalogInput = {},
): Promise<CapabilityCatalogContext> {
  const [moduleChips, cloudServices, templates, specParts] = await Promise.all([
    listEnabledModuleChips(),
    listEnabledCloudServices(),
    listProductTemplates(),
    listSpecPartsPage({ enabledOnly: true, page: 1, pageSize: 60 }).catch(() => null),
  ]);

  // 只把“已试跑通过”的器件当成平台已收录物料
  const verifiedParts = (specParts?.items ?? []).filter(
    (row) => row.verify_status === "ok",
  );

  const allItems: CapabilityItem[] = [
    ...moduleChips.map(fromModuleChip),
    ...cloudServices.map(fromCloudService),
    ...templates.map(fromTemplate),
    ...verifiedParts.map(fromSpecPart),
  ];

  const haystack = [
    input.message || "",
    input.productContext || "",
    input.chipName || "",
  ]
    .join("\n")
    .toLowerCase();

  const ranked = allItems
    .map((item) => ({
      item,
      score: scoreItem(item, haystack, input.selectedModuleChipId ?? null),
    }))
    .sort((a, b) => b.score - a.score || a.item.priority - b.item.priority);

  const selectedChip = input.selectedModuleChipId
    ? allItems.find(
        (item) =>
          item.kind === "chip" && item.id === `chip:${input.selectedModuleChipId}`,
      ) ||
      allItems.find(
        (item) =>
          item.kind === "module" &&
          item.id === `module:${input.selectedModuleChipId}`,
      )
    : null;

  const pick = (kind: CapabilityKind, limit: number) =>
    ranked
      .filter(({ item }) => item.kind === kind)
      .slice(0, limit)
      .map(({ item }) => item);

  const chips = pick("chip", 6);
  const modules = pick("module", 4);
  const parts = pick("component", 8);
  const clouds = pick("cloud", 5);
  const templateItems = pick("template", 3);

  const ensureSelected = (list: CapabilityItem[]) => {
    if (selectedChip && !list.some((item) => item.id === selectedChip.id)) {
      return [selectedChip, ...list].slice(0, 8);
    }
    return list;
  };

  const selectedItems = [
    ...ensureSelected([...chips, ...modules]),
    ...parts,
    ...clouds,
    ...templateItems,
  ];
  const uniqueItems = selectedItems.filter(
    (item, index, list) => list.findIndex((entry) => entry.id === item.id) === index,
  );
  const byId = new Map(uniqueItems.map((item) => [item.id, item]));

  const chipLines = ensureSelected([...chips, ...modules])
    .map(formatItem)
    .join("\n");
  const partLines = parts.map(formatItem).join("\n");
  const cloudLines = clouds.map(formatItem).join("\n");
  const templateLines = templateItems.map(formatItem).join("\n");

  const text = [
    "【平台已配置芯片/模组（可作为主控候选）】",
    chipLines || "（暂无已配置项）",
    "",
    "【平台已收录的 KiCad 器件（可直接选用；推荐时 kind 用 component、catalogId 用 part:<libId>）】",
    partLines || "（暂无已收录器件）",
    "",
    "【平台已配置云服务】",
    cloudLines || "（暂无已配置项）",
    "",
    "【平台产品模板】",
    templateLines || "（暂无已配置项）",
    "",
    "【平台范围说明】",
    PLATFORM_SCOPE_NOTE,
  ].join("\n");

  return { text, items: uniqueItems, byId };
}

function normalizeCapabilityKey(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|,，.。;；:：()（）[\]{}]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 160);
}

/**
 * 校验模型输出的推荐：catalogId 必须存在于本次注入目录中；
 * 非法 catalog 推荐降级为 AI 补充，避免前端展示不存在的平台配置。
 * AI 补充项同时生成能力缺口，交给后台补齐目录。
 */
export function validateBriefRecommendations(
  brief: RequirementBrief,
  catalog: CapabilityCatalogContext,
): RequirementBrief {
  const recommendations = (brief.recommendations || []).map((item: BriefRecommendation) => {
    if (item.source !== "catalog" || !item.catalogId) {
      return { ...item, source: "ai" as const, catalogId: null };
    }
    const found =
      catalog.byId.get(item.catalogId) ||
      catalog.byId.get(`${item.kind}:${item.catalogId}`) ||
      // 器件目录的 id 是 part:<libId>；模型可能只回 libId
      catalog.byId.get(`part:${item.catalogId}`);
    if (!found) return { ...item, source: "ai" as const, catalogId: null };
    return {
      ...item,
      kind: found.kind as BriefRecommendationKind,
      name: found.name,
      source: "catalog" as const,
    };
  });

  const gaps = [...(brief.gaps || [])];
  const seen = new Set(gaps.map((gap) => gap.capabilityKey));
  for (const item of recommendations) {
    if (item.source !== "ai") continue;
    const key = normalizeCapabilityKey(`ai_${item.kind}_${item.name}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    gaps.push({
      capability: item.name,
      capabilityKey: key,
      why: "平台能力目录未配置该推荐项",
      impact: "该方案可用，但未经过平台目录验证",
      fallback: "可继续使用 AI 推荐的通用方案",
      severity: "degraded",
    });
    if (gaps.length >= 5) break;
  }

  return { ...brief, recommendations, gaps };
}
