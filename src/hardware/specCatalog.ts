// Spec 提示词的「扩展器件目录」渲染与预筛。
//
// 现状：kicadSpec.ts 里的 8 类器件是写死的字符串。后台启用的器件（从 KiCad 官方库
// 或 LCSC 通道 ingest 进来）以「第 9 组」追加在硬性规则之前，保证：
//   - DB 为空时，提示词与改动前逐字一致（由单测锁定）
//   - DB 有数据时，只在末尾追加，不改动原有 8 组的语义与编号
//
// 预筛（selectSpecParts）：启用器件多起来后不能全塞进提示词，否则 token 翻倍、
// 选型发散。按需求文本给器件打分，命中优先，再用预算（条数 + 字符数）截断；
// 一个都不命中时按 priority 兜底若干件，避免模型没有可选器件。

export interface SpecCatalogPart {
  name: string;
  libId: string;
  footprint: string;
  pins: Array<{ number: string; name: string }>;
  /** 后台维护的器件描述：会作为「说明」写进提示词（自建器件的参考信息） */
  description?: string;
  /** 后台维护的「内部已集成/应用说明」：写进提示词并明确禁止重复设计 */
  integration?: string;
  /** 以下字段只用于预筛 */
  keywords?: string;
  kind?: string;
  priority?: number;
}

const PART_DESCRIPTION_MAX = 200;
const PART_INTEGRATION_MAX = 300;

export interface SpecSelectOptions {
  /** 最多选多少件（默认 12） */
  maxParts?: number;
  /** 估算字符预算（默认 2600） */
  maxChars?: number;
  /** 一个都不命中时兜底保留多少件（默认 4） */
  fallbackParts?: number;
}

export const DEFAULT_SPEC_SELECT: Required<SpecSelectOptions> = {
  maxParts: 12,
  maxChars: 2600,
  fallbackParts: 4,
};

const MAX_PARTS = 30;
const MAX_PINS = 60;
const RULES_MARKER = "\n硬性规则：";

/** 渲染第 8 组；没有可用器件时返回空串 */
export function renderExtraCatalog(parts: SpecCatalogPart[]): string {
  const usable = parts
    .filter((part) => part.libId && part.footprint && part.pins.length)
    .slice(0, MAX_PARTS);
  if (!usable.length) return "";

  const lines = [
    "9) 后台补充器件（只能用这里的 symbol / footprint；未列出的引脚必须全部放进 nc）",
    "",
  ];
  for (const part of usable) {
    lines.push(`   ${part.name}`);
    lines.push(`   symbol: ${part.libId}`);
    lines.push(`   footprint: ${part.footprint}`);
    if (part.description?.trim()) {
      lines.push(
        `   说明: ${part.description.trim().replace(/\s+/g, " ").slice(0, PART_DESCRIPTION_MAX)}`,
      );
    }
    if (part.integration?.trim()) {
      lines.push(
        `   内部已集成: ${part.integration
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, PART_INTEGRATION_MAX)}（不要为这些功能重复设计外围电路）`,
      );
    }
    const pins = part.pins
      .slice(0, MAX_PINS)
      .map((pin) => `${pin.number}${pin.name ? ` ${pin.name}` : ""}`)
      .join(", ");
    lines.push(`   pins: ${pins}`);
    if (part.pins.length > MAX_PINS) {
      lines.push(`   其余 ${part.pins.length - MAX_PINS} 个引脚全部放进 nc。`);
    }
    lines.push("");
  }
  lines.push("   注意：补充器件同样受「最多 30 个器件」与板框规则约束。");
  return lines.join("\n");
}

/**
 * 把扩展器件插进基础提示词（硬性规则之前）。
 * parts 为空时原样返回，保证行为不变。
 */
export function buildSpecSystemPrompt(base: string, parts: SpecCatalogPart[]): string {
  const extra = renderExtraCatalog(parts);
  if (!extra) return base;
  const index = base.indexOf(RULES_MARKER);
  if (index < 0) return `${base}\n\n${extra}`;
  return `${base.slice(0, index)}\n\n${extra}${base.slice(index)}`;
}

/** 估算一件器件在提示词里占多少字符（含换行与缩进） */
export function estimatePartChars(part: SpecCatalogPart): number {
  const pins = part.pins
    .slice(0, MAX_PINS)
    .reduce((sum, pin) => sum + pin.number.length + (pin.name ? pin.name.length + 1 : 0) + 2, 0);
  const description = part.description ? Math.min(PART_DESCRIPTION_MAX, part.description.length) + 8 : 0;
  const integration = part.integration ? Math.min(PART_INTEGRATION_MAX, part.integration.length) + 18 : 0;
  return 40 + part.name.length + part.libId.length + part.footprint.length + pins + description + integration;
}

/** 从需求文本里抽英文/数字词（中文需求里的型号、接口名通常是英文） */
function requirementTerms(requirement: string): string[] {
  const text = String(requirement ?? "").toLowerCase();
  const terms = new Set<string>();
  for (const token of text.split(/[^a-z0-9+._-]+/)) {
    if (token.length >= 2 && token.length <= 30) terms.add(token);
  }
  if (terms.size > 24) return [...terms].slice(0, 24);
  return [...terms];
}

function scorePart(
  part: SpecCatalogPart,
  terms: string[],
  requirementLower: string,
): { score: number; matched: boolean } {
  const name = part.name.toLowerCase();
  const libId = part.libId.toLowerCase();
  const keywords = (part.keywords ?? "").toLowerCase();
  const description = (part.description ?? "").toLowerCase();

  let score = 0;
  let matched = false;

  // 型号直接出现在需求里（例如 "SHT30"、"ESP32-S3"）权重最高
  if (name.length >= 3 && requirementLower.includes(name)) {
    score += 120;
    matched = true;
  }
  for (const term of terms) {
    if (name.includes(term)) {
      score += 60;
      matched = true;
    }
    if (keywords.includes(term)) {
      score += 30;
      matched = true;
    }
    if (description.includes(term)) {
      score += 12;
      matched = true;
    }
    if (libId.includes(term)) {
      score += 6;
      matched = true;
    }
  }
  return { score, matched };
}

/**
 * 按需求预筛器件：
 *   1. 打分（型号/名称 > 关键词 > 描述 > 库名）；
 *   2. 命中项按分数、再按 priority 排序，装进「条数 + 字符」预算；
 *   3. 命中不足 fallbackParts 时，用未命中的高优先级器件补齐。
 */
export function selectSpecParts(
  parts: SpecCatalogPart[],
  requirement: string,
  options: SpecSelectOptions = {},
): SpecCatalogPart[] {
  const { maxParts, maxChars, fallbackParts } = {
    ...DEFAULT_SPEC_SELECT,
    ...options,
  };
  if (!parts.length) return [];

  const requirementLower = String(requirement ?? "").toLowerCase();
  const terms = requirementTerms(requirementLower);

  const scored = parts.map((part) => ({
    part,
    ...scorePart(part, terms, requirementLower),
  }));

  const byPriority = (a: (typeof scored)[number], b: (typeof scored)[number]) =>
    (a.part.priority ?? 100) - (b.part.priority ?? 100) || a.part.name.localeCompare(b.part.name);

  const matched = scored
    .filter((item) => item.matched)
    .sort((a, b) => b.score - a.score || byPriority(a, b));
  const rest = scored.filter((item) => !item.matched).sort(byPriority);

  const picked: SpecCatalogPart[] = [];
  let chars = 0;
  const push = (part: SpecCatalogPart): boolean => {
    if (picked.length >= maxParts) return false;
    const cost = estimatePartChars(part);
    if (chars + cost > maxChars && picked.length >= fallbackParts) return false;
    picked.push(part);
    chars += cost;
    return true;
  };

  for (const item of matched) {
    if (!push(item.part)) break;
  }
  if (picked.length < fallbackParts) {
    for (const item of rest) {
      if (picked.length >= fallbackParts) break;
      push(item.part);
    }
  }

  return picked;
}

/** 数据库行 -> 渲染所需的最小结构（宽松类型，避免这里依赖 db 模块） */
export function toSpecCatalogParts(
  rows: Array<{
    name: string;
    lib_id: string;
    footprint: string | null;
    pins_json: unknown;
    keywords?: string | null;
    description?: string | null;
    integration?: string | null;
    kind?: string | null;
    priority?: number | null;
  }>,
): SpecCatalogPart[] {
  const result: SpecCatalogPart[] = [];
  for (const row of rows) {
    if (!row.name || !row.lib_id || !row.footprint) continue;
    let pins: unknown = row.pins_json;
    if (typeof pins === "string") {
      try {
        pins = JSON.parse(pins);
      } catch {
        pins = [];
      }
    }
    if (!Array.isArray(pins)) continue;
    const normalized = pins
      .map((pin) => {
        const item = pin as { number?: unknown; name?: unknown };
        const number = String(item?.number ?? "").trim();
        if (!number) return null;
        return { number, name: String(item?.name ?? "").trim() };
      })
      .filter((pin): pin is { number: string; name: string } => pin !== null);
    if (!normalized.length) continue;
    result.push({
      name: String(row.name).slice(0, 120),
      libId: String(row.lib_id).slice(0, 160),
      footprint: String(row.footprint).slice(0, 160),
      pins: normalized,
      keywords: row.keywords ? String(row.keywords).slice(0, 255) : undefined,
      description: row.description ? String(row.description).slice(0, 500) : undefined,
      integration: row.integration ? String(row.integration).slice(0, 1000) : undefined,
      kind: row.kind ?? undefined,
      priority: typeof row.priority === "number" ? row.priority : undefined,
    });
  }
  return result;
}
