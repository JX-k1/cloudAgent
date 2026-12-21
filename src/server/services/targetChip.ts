import type { BriefRecommendation, RequirementBrief } from "./requirementBrief";

export interface ResolvedTargetChip {
  name: string;
  type: "chip" | "module";
}

export function recommendedChip(item: BriefRecommendation): ResolvedTargetChip | null {
  // KiCad 的封装料号只在已知目录项上映射，不扩大固件库的自由文本别名。
  if (item.required && item.catalogId === "part:jl17t:JL-17T1") {
    return { name: "JL-17T", type: "module" };
  }
  if (item.kind !== "chip" && item.kind !== "module") return null;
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
  return null;
}
