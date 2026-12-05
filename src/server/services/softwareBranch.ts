// 软件生成分支选择：远端执行器（Studio / OmniHIL）还是本地产品版本 JSON → 固件。
//
// 判定顺序（先精确、后文本，宁可漏走也不误走）：
//   1. 目标芯片名 / 需求简报推荐的芯片与模组名 → 与能力字典里的模组精确匹配；
//   2. 需求正文里出现模组名 / p_system / 芯片型号（CI-03T、ci03t、CI1302、qytl_ci1302）；
//   3. 都没命中 → 保持原链路（studio）。
//
// 生成器不可用时由 mode 决定：
//   auto  → 回退 studio（不影响现有业务）；
//   force → 仍选 productjson，由调用方报出可读错误。

import {
  getProductJsonSettings,
  isProductJsonEnabled,
} from "../../software/productjson/config";
import {
  findModuleByTokens,
  findModuleInText,
  listProductJsonModules,
  tryLoadProductJsonLib,
  type ProductJsonModule,
} from "../../software/productjson/lib";
import type { RequirementBrief } from "./requirementBrief";

export type SoftwareBranchKind = "studio" | "productjson";

export interface SoftwareBranchDecision {
  branch: SoftwareBranchKind;
  module: ProductJsonModule | null;
  /** 给日志/排查用的判定原因 */
  reason: string;
  /** 生成器加载失败时的错误（auto 模式下会回退 studio） */
  libError: string | null;
  /** SOFTWARE_PRODUCTJSON=force 时为 true */
  forced: boolean;
}

/** 参与模组匹配的需求文本（软件范围优先，硬件范围也带上——模组是同一颗） */
export function briefTextForModuleMatch(brief: RequirementBrief): string {
  return [
    brief.taskName,
    brief.taskDescription,
    brief.summary,
    brief.softwareRequirement || "",
    brief.hardwareRequirement || "",
    brief.userMessage,
    ...(brief.goals || []),
    ...(brief.constraints || []),
    ...(brief.assumptions || []),
    ...(brief.plan || []),
    ...(brief.deliverables || []),
    ...(brief.acceptance || []),
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 20_000);
}

/** 简报里模型选定的芯片/模组名 */
export function briefChipNames(brief: RequirementBrief): string[] {
  return (brief.recommendations || [])
    .filter((item) => item.kind === "chip" || item.kind === "module")
    .map((item) => String(item.name ?? "").trim())
    .filter(Boolean);
}

export async function resolveSoftwareBranch(input: {
  brief: RequirementBrief;
  /** 目标芯片名、会话模组名等（优先于文本匹配） */
  chipNames?: Array<string | null | undefined>;
}): Promise<SoftwareBranchDecision> {
  const settings = getProductJsonSettings();
  if (!isProductJsonEnabled(settings)) {
    return {
      branch: "studio",
      module: null,
      reason: "SOFTWARE_PRODUCTJSON=off，走远端执行器",
      libError: null,
      forced: false,
    };
  }

  const loaded = await tryLoadProductJsonLib(settings);
  if (!loaded.lib) {
    const reason = `产品版本 JSON 生成器不可用：${loaded.error ?? "未知原因"}`;
    if (settings.mode === "force") {
      return { branch: "productjson", module: null, reason, libError: loaded.error, forced: true };
    }
    return { branch: "studio", module: null, reason, libError: loaded.error, forced: false };
  }

  const modules = await listProductJsonModules(settings).catch(() => [] as ProductJsonModule[]);
  if (!modules.length) {
    return {
      branch: "studio",
      module: null,
      reason: "生成器没有可用的模组能力字典",
      libError: null,
      forced: false,
    };
  }

  const candidates = [...(input.chipNames ?? []), ...briefChipNames(input.brief)];
  const exact = findModuleByTokens(candidates, modules);
  if (exact) {
    return {
      branch: "productjson",
      module: exact,
      reason: `目标芯片/模组命中 ${exact.name}`,
      libError: null,
      forced: settings.mode === "force",
    };
  }

  const inText = findModuleInText(briefTextForModuleMatch(input.brief), modules);
  if (inText) {
    return {
      branch: "productjson",
      module: inText,
      reason: `需求涉及模组 ${inText.name}`,
      libError: null,
      forced: settings.mode === "force",
    };
  }

  return {
    branch: "studio",
    module: null,
    reason: `需求未涉及已支持的模组（${modules.map((item) => item.name).join("、")}）`,
    libError: null,
    forced: false,
  };
}
