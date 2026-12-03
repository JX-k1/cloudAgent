// 对话里「确认执行」时交给软件执行器的任务输入。
//
// 需求简报是软硬件一体的，但软件任务只需要软件部分：电路、PCB、器件选型、
// 结构件这些由硬件设计卡片负责。模型侧用 softwareRequirement 字段写软件范围，
// 老简报没有该字段时用确定性规则剥离硬件内容。

import type { RequirementBrief } from "./requirementBrief";
import {
  filterSoftwareItems,
  SOFTWARE_SCOPE_NOTE,
  stripHardwareDeliverables,
} from "../../hardware/requirementScope";

/** 简报里的软件范围需求：优先用模型写的字段，否则从摘要/原始需求里剥离硬件内容 */
export function briefSoftwareRequirement(brief: RequirementBrief): string {
  const explicit = String(brief.softwareRequirement || "").trim();
  if (explicit) return explicit;
  const fromSummary = stripHardwareDeliverables(brief.summary || "");
  if (fromSummary) return fromSummary;
  return stripHardwareDeliverables(brief.userMessage || "");
}

/** 平台推荐里只有云服务/模板属于软件范围，芯片与器件是硬件选型 */
function softwareRecommendations(brief: RequirementBrief): string[] {
  return (brief.recommendations || [])
    .filter((item) => item.kind === "cloud" || item.kind === "template")
    .map(
      (item) =>
        `${item.name}${item.source === "catalog" ? "（平台已配置）" : ""}`,
    );
}

/**
 * 组装软件任务的输入需求：只包含软件范围的目标、约束、计划与验收。
 * 交付物（deliverables）只留在需求简报里给用户看，不再写进任务输入——
 * 执行器拿到「交付物」容易按清单去凑产物（例如打包源码、生成文档），反而偏离需求。
 * 末尾统一附一条范围说明，避免执行器顺手去做硬件方案。
 */
export function composeSoftwareTaskContent(brief: RequirementBrief): string {
  const requirement = briefSoftwareRequirement(brief);
  const goals = filterSoftwareItems(brief.goals || []);
  const constraints = filterSoftwareItems(brief.constraints || []);
  const assumptions = filterSoftwareItems(brief.assumptions || []);
  const plan = filterSoftwareItems(brief.plan || []);
  const acceptance = filterSoftwareItems(brief.acceptance || []);
  const recommendations = softwareRecommendations(brief);
  const gaps = (brief.gaps || [])
    .filter((gap) => !isHardwareGapName(gap.capability))
    .map((gap) => gap.capability);

  const lines = [
    "【已确认的需求简报 · 仅软件范围】",
    brief.taskName ? `任务：${brief.taskName}` : "",
    requirement ? `软件需求：${requirement}` : "软件需求：本次没有需要软件实现的部分",
    goals.length ? `目标：${goals.join("；")}` : "",
    constraints.length ? `约束：${constraints.join("；")}` : "",
    assumptions.length ? `假设：${assumptions.join("；")}` : "",
    plan.length ? `计划：${plan.join("；")}` : "",
    acceptance.length ? `验收标准：${acceptance.join("；")}` : "",
    recommendations.length ? `平台推荐：${recommendations.join("；")}` : "",
    gaps.length ? `平台暂未覆盖（软件侧）：${gaps.join("；")}` : "",
  ].filter(Boolean);

  return [...lines, "", SOFTWARE_SCOPE_NOTE].join("\n").slice(0, 8000);
}

/** 能力缺口里有不少是硬件制造类（打样、贴片、结构件、电池认证），软件任务不需要它们 */
function isHardwareGapName(capability: string): boolean {
  return /(打样|贴片|焊接|PCB|电路板|结构件|外壳|模具|封装|量产|制造|Gerber|BOM|电池|电源|安规|认证|运输)/i.test(
    String(capability ?? ""),
  );
}
