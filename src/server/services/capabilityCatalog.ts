import { listProductTemplates, type ProductTemplateRow } from "../../db/productTemplates";
import {
  listSpecPartsPage,
  type SpecPartSummaryRow,
} from "../../db/hardwareSpecParts";
import { listProductJsonModules } from "../../software/productjson/lib";
import { ONLINE_VOICE_GUIDANCE } from "../../software/productjson/defaultModule";
import type {
  BriefRecommendation,
  BriefRecommendationKind,
  RequirementBrief,
} from "./requirementBrief";

export type CapabilityKind = "template" | "component";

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
  /** 软件固件（产品版本 JSON）已支持的模组名；用于「离线语音默认首推 CI-03T」与缺口过滤 */
  softwareModules?: string[];
}

export interface BuildCapabilityCatalogInput {
  message?: string;
  productContext?: string;
}

const PLATFORM_SCOPE_NOTE = [
  "当前平台默认支持：软件/固件、Web/后端；具体能力与第三方服务以文档站知识为准。",
  "硬件默认支持 2 层板，板框不超过 100x100mm；外壳/结构仅做设计建议，不承诺量产。",
  "文档站未覆盖的第三方云服务、4G/5G、市电/高压、医疗/汽车/认证类需求视为能力缺口。",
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

function compact(value: unknown, max = 120): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function fromTemplate(row: ProductTemplateRow): CapabilityItem {
  return {
    id: `template:${row.id}`,
    kind: "template",
    name: row.name,
    description: row.description,
    capabilities: [],
    constraints: {},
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

function scoreItem(item: CapabilityItem, haystack: string): number {
  let score = Math.max(0, 1000 - item.priority) / 100;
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
  const [templates, specParts, softwareModules] = await Promise.all([
    listProductTemplates(),
    listSpecPartsPage({ enabledOnly: true, page: 1, pageSize: 60 }).catch(() => null),
    listProductJsonModules().catch(() => []),
  ]);

  // 只把“已试跑通过”的器件当成平台已收录物料
  const verifiedParts = (specParts?.items ?? []).filter(
    (row) => row.verify_status === "ok",
  );

  const allItems: CapabilityItem[] = [
    ...templates.map(fromTemplate),
    ...verifiedParts.map(fromSpecPart),
  ];

  const haystack = [input.message || "", input.productContext || ""]
    .join("\n")
    .toLowerCase();

  const ranked = allItems
    .map((item) => ({
      item,
      score: scoreItem(item, haystack),
    }))
    .sort((a, b) => b.score - a.score || a.item.priority - b.item.priority);

  const pick = (kind: CapabilityKind, limit: number) =>
    ranked
      .filter(({ item }) => item.kind === kind)
      .slice(0, limit)
      .map(({ item }) => item);

  const parts = pick("component", 8);
  const templateItems = pick("template", 3);

  const selectedItems = [...parts, ...templateItems];
  const uniqueItems = selectedItems.filter(
    (item, index, list) => list.findIndex((entry) => entry.id === item.id) === index,
  );
  const byId = new Map(uniqueItems.map((item) => [item.id, item]));

  const partLines = parts.map(formatItem).join("\n");
  const templateLines = templateItems.map(formatItem).join("\n");

  const text = [
    "【软件固件已支持模组（产品版本 JSON → 固件，可直接生成）】",
    softwareModules.length
      ? softwareModules
          .map(
            (item) =>
              `- ${item.name}（module_id=${item.moduleId}，${item.pSystem}，${item.chipType || "—"}，` +
              `Flash ${item.flashLimitKb}KB，${item.languages.join("/") || "cn"}` +
              `${item.supports?.iot ? "，支持小程序" : ""}）`,
          )
          .join("\n")
      : "（暂无）",
    ONLINE_VOICE_GUIDANCE,
    "仅离线语音硬件产品默认首推 CI-03T；用户明确点名其它型号时才换。",
    "仅在已选定 SU-63T 蓝牙双模时，生成时默认开启小程序、控件取平台产品模板；用户明确说不要小程序时才关。",
    ...(softwareModules.some((item) => item.name === "JL-17T")
      ? [
          "JL-17T 是杰理 AC791N：中文单语言、8MB Flash、WiFi+BLE 小程序（版本 JSON 默认启用，" +
            "用户明确不要小程序时关闭）；云端对话需配置百度、京东 JoyInside 或京东体验版智能体，通过小程序扫码动态绑定。仅切换云端智能体时引导用户重新绑定，无需生成固件。内置智能体默认关闭，只有明确指定内置时开启。支持 MCP、普通话与英文在线翻译，OTA 需确认 16MB Flash。外接 4G 使用 PA05/PA06 UART0 921600。" +
            "四线 SPI 单屏需确认 SDA PC10、SCL PC09、CS PC08、DC PC07。ST7789 320×240 支持对话字幕，GC9D01 160×160 仅初始化和空白页。GST820 屏幕触控默认 PA07/PA08/PC05，需另绑控件。机身触摸贴片、双屏独立片选和舵机动作脚本需玩具专用适配，不能承诺通用 JSON 直接完成。",
        ]
      : []),
    "",
    "【平台已收录的 KiCad 器件（可直接选用；推荐时 kind 用 component、catalogId 用 part:<libId>）】",
    partLines || "（暂无已收录器件）",
    "",
    "【平台产品模板】",
    templateLines || "（暂无已配置项）",
    "",
    "【平台范围说明】",
    PLATFORM_SCOPE_NOTE,
  ].join("\n");

  return { text, items: uniqueItems, byId, softwareModules: softwareModules.map((item) => item.name) };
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
 * 能力/知识统一以文档站为准，后台不再维护云服务与芯片目录；
 * 只有「文档站已收录的 KiCad 器件」之外的自带器件才记一条缺口提示。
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
  const softwareNames = (catalog.softwareModules ?? []).map(normalizeCapabilityKey);
  const isSoftwareModule = (name: string): boolean => {
    const normalized = normalizeCapabilityKey(name);
    return softwareNames.some(
      (known) => known && (normalized === known || normalized.startsWith(known)),
    );
  };
  for (const item of recommendations) {
    if (item.source !== "ai") continue;
    // 主控芯片/模组与云服务都不再由平台后台配置（能力/知识来自文档站），
    // 因此它们不记为能力缺口；缺口只提示「器件不在 KiCad 器件目录里」。
    if (item.kind !== "component") continue;
    // 软件固件已支持的模组（CI-03T 等）不算缺口：固件链可直接生成。
    if (isSoftwareModule(item.name)) continue;
    const key = normalizeCapabilityKey(`ai_${item.kind}_${item.name}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    gaps.push({
      capability: item.name,
      capabilityKey: key,
      why: "平台器件目录未收录该推荐项",
      impact: "该方案可用，但器件未经过平台库验证",
      fallback: "可继续使用 AI 推荐的通用方案",
      severity: "degraded",
    });
    if (gaps.length >= 5) break;
  }

  return { ...brief, recommendations, gaps };
}
