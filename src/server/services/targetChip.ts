import type { BriefRecommendation, RequirementBrief } from "./requirementBrief";

export interface ResolvedTargetChip {
  name: string;
  type: "chip" | "module";
}

function isChipRecommendation(item: BriefRecommendation): boolean {
  return item.kind === "chip" || item.kind === "module";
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
    .filter(isChipRecommendation)
    .sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));

  for (const item of recommendations) {
    const name = String(item.name ?? "").trim();
    if (!name) continue;
    return { name, type: item.kind === "module" ? "module" : "chip" };
  }
  return null;
}
