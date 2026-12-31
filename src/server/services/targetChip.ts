import type { BriefRecommendation, RequirementBrief } from "./requirementBrief";
import { resolveModuleProfile } from "../../hardware/moduleProfiles";

export interface ResolvedTargetChip {
  name: string;
  type: "chip" | "module";
}

function normalizedModel(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
}

/**
 * 器件目录里的主控模组可能被模型按目录规则标成 kind:"component"
 * （catalogId 形如 part:<lib>:<symbol>）。只有能在已核实的模组画像里找到、
 * 且目录 symbol 正好是该模组的型号别名时才认作主控，避免把普通物料当芯片。
 */
function catalogComponentChip(item: BriefRecommendation): ResolvedTargetChip | null {
  if (item.kind !== "component" && item.kind !== "other") return null;
  const catalogId = String(item.catalogId ?? "").trim();
  if (!catalogId.startsWith("part:")) return null;
  const symbol = catalogId.split(":").slice(2).join(":").trim();
  if (!symbol) return null;
  const profile = resolveModuleProfile(`${item.name} ${symbol}`);
  if (!profile) return null;
  // JL-17T 目录件是 JL-17T1，而固件分支使用模组名 JL-17T：只沿用上面的显式映射。
  if (/^JL-17T/i.test(profile.name)) return null;
  const alias = (profile.aliases ?? []).find(
    (name) => normalizedModel(name) === normalizedModel(symbol),
  );
  return alias ? { name: alias, type: "module" } : null;
}

export function recommendedChip(item: BriefRecommendation): ResolvedTargetChip | null {
  // KiCad 的封装料号只在已知目录项上映射，不扩大固件库的自由文本别名。
  if (item.required && item.catalogId === "part:jl17t:JL-17T1") {
    return { name: "JL-17T", type: "module" };
  }
  if (item.kind !== "chip" && item.kind !== "module") {
    return catalogComponentChip(item);
  }
  const name = String(item.name ?? "").trim();
  return name ? { name, type: item.kind } : null;
}

/**
 * 目标芯片由模型在需求简报里自主判断，不向用户发起“选择芯片”的交互。
 *
 * 平台后台不再维护模块/芯片目录（推荐型号知识后续由文档站通过 MCP 提供），
 * 这里只从简报的 recommendations 里提取型号名：取 required 优先的第一条 chip/module，
 * 用于 `[目标芯片]` 前缀、软件分支判定与用量记录。
 */
export function resolveTargetChipFromBrief(
  brief: RequirementBrief,
): ResolvedTargetChip | null {
  const recommendations = (brief.recommendations || [])
    .slice()
    .sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));

  for (const item of recommendations) {
    const chip = recommendedChip(item);
    if (chip) return chip;
  }
  if (brief.pinPlan?.module) return { name: brief.pinPlan.module, type: "module" };
  return null;
}
