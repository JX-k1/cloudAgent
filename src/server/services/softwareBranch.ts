// 软件生成分支选择：远端执行器（Software Factory）还是本地产品版本 JSON → 固件。
//
// 判定顺序（先精确、后文本，宁可漏走也不误走）：
//   1. 目标芯片名 / 需求简报推荐的芯片与模组名 → 与能力字典里的模组精确匹配；
//   2. 需求正文里出现模组名 / p_system / 芯片型号（CI-03T、ci03t、CI1302、qytl_ci1302）；
//   3. 都没命中 → 走远端链路（SF）。
//
// 生成器不可用时由 mode 决定：
//   auto  → 回退远端链路（不影响现有业务）；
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
import {
  DEFAULT_VOICE_MODULE,
  softwareIntentText,
  isHybridVoiceToy,
  isWebVoiceContext,
  needsToyPeripheralSetup,
  JL_TOY_SCOPE,
  isOnlineVoiceRequirement,
  requestsVoiceController,
  looksLikeDocumentationWork,
  looksLikeOfflineVoiceRequirement,
  mentionsOtherMcu,
} from "../../software/productjson/defaultModule";
import {
  findUnsupportedModuleHits,
  mentionsKnownModule,
  shortModuleName,
  type ModuleSupportRow,
} from "../../software/productjson/supportMatrix";
import type { RequirementBrief } from "./requirementBrief";
import { isFirmwareRef } from "../../software/firmwareTemplates/reference";
import { recommendedChip } from "./targetChip";

export type SoftwareBranchKind = "remote" | "productjson" | "doc";

export interface SoftwareBranchDecision {
  branch: SoftwareBranchKind;
  module: ProductJsonModule | null;
  /** 给日志/排查用的判定原因 */
  reason: string;
  /** 生成器加载失败时的错误（auto 模式下会回退远端链路） */
  libError: string | null;
  /** SOFTWARE_PRODUCTJSON=force 时为 true */
  forced: boolean;
  /** 需求点名了、但能力字典还不支持的语音模组（SU-03T 等），用于显式降级提示 */
  unsupportedModules: ModuleSupportRow[];
  /** 给用户看的降级说明；空串表示这次不需要提示（正常走分支、或功能本来就被关掉） */
  notice: string;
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
    .map((item) => recommendedChip(item)?.name ?? "")
    .filter(Boolean);
}

export { softwareIntentText } from "../../software/productjson/defaultModule";

export async function resolveSoftwareBranch(input: {
  brief: RequirementBrief;
  /** 目标芯片名、会话模组名等（优先于文本匹配） */
  chipNames?: Array<string | null | undefined>;
}): Promise<SoftwareBranchDecision> {
  const settings = getProductJsonSettings();
  if (!isProductJsonEnabled(settings)) {
    return {
      branch: "remote",
      module: null,
      reason: "SOFTWARE_PRODUCTJSON=off，走远端执行器",
      libError: null,
      forced: false,
      unsupportedModules: [],
      notice: "",
    };
  }

  const loaded = await tryLoadProductJsonLib(settings);
  if (!loaded.lib) {
    const reason = `产品版本 JSON 生成器不可用：${loaded.error ?? "未知原因"}`;
    if (settings.mode === "force") {
      return {
        branch: "productjson",
        module: null,
        reason,
        libError: loaded.error,
        forced: true,
        unsupportedModules: [],
        notice: "",
      };
    }
    return {
      branch: "remote",
      module: null,
      reason,
      libError: loaded.error,
      forced: false,
      unsupportedModules: [],
      notice: `${reason}，软件固件将按原链路交给远端执行器。`,
    };
  }

  const modules = await listProductJsonModules(settings).catch(() => [] as ProductJsonModule[]);
  if (!modules.length) {
    return {
      branch: "remote",
      module: null,
      reason: "生成器没有可用的模组能力字典",
      libError: null,
      forced: false,
      unsupportedModules: [],
      notice: "产品版本 JSON 生成器的能力字典为空，软件固件将按原链路交给远端执行器。",
    };
  }

  if (isFirmwareRef(input.brief.pinPlan?.template)) {
    const selected = modules.find(m => m.name === input.brief.pinPlan!.module);
    return {branch:"productjson",module:selected ?? null,reason:selected ? "已关联发布的固件模板" : "关联模组不在当前能力库中",
      forced:true,libError:null,unsupportedModules:[],notice:""};
  }
  const candidates = [...(input.chipNames ?? []), ...briefChipNames(input.brief)];
  const exact = findModuleByTokens(candidates, modules);
  const matchText = briefTextForModuleMatch(input.brief);
  const inText = exact ? null : findModuleInText(matchText, modules);
  const hit = exact ?? inText;

  // 文档/协议说明类工作：交付物是文档，即使点名了模组也不该重新生成固件。
  // 例如「为已生成的 CI-03T 空调固件输出串口协议文档」——之前会被当成固件需求再生成一遍。
  const intent = softwareIntentText(input.brief);
  // 新简报以需求阶段产出的结构化 voiceMode 为准；旧简报没有该字段时才回退到文本启发式。
  const voiceMode = input.brief.voiceMode;
  const onlineVoice =
    voiceMode === "online" ||
    voiceMode === "hybrid" ||
    (voiceMode === undefined && isOnlineVoiceRequirement(intent));
  const offlineVoice =
    voiceMode === "offline"
      ? true
      : voiceMode === undefined
        ? looksLikeOfflineVoiceRequirement(matchText)
        : false;
  const docWork = looksLikeDocumentationWork(intent);
  // 完成澄清后 userMessage 只有选项答案，需同时核对简报中的控制器需求。
  const controller = hit && requestsVoiceController(intent);
  if (docWork && !controller) {
    // 文档/协议说明类工作：交付物是文档，交给本地「协议文档」分支（基于本服务生成的产品版本 JSON）。
    // 没有本地 JSON 时由调用方回退远端，并说明原因。
    return {
      branch: "doc",
      module: hit ?? null,
      reason: hit
        ? `需求是文档/协议说明类工作（命中 ${hit.name}，不重新生成固件）`
        : "需求是文档/协议说明类工作，不生成固件",
      libError: null,
      forced: false,
      unsupportedModules: [],
      notice: hit
        ? `本次需求是输出文档/协议说明，将由本地基于已生成的 ${hit.name} 产品版本 JSON 输出文档（不重新生成固件）。`
        : "本次需求是输出文档/协议说明，不涉及固件生成。",
    };
  }
  const toy = isHybridVoiceToy(intent);
  const jl = modules.find(item => item.name === "JL-17T");
  const explicit = findModuleInText(input.brief.userMessage || "", modules);
  // 用户转做网页时，旧简报里的目标模组不能把网页任务派给固件生成器。
  const web = isWebVoiceContext(input.brief.userMessage || "");
  if (web && !explicit && (onlineVoice || /本地唤醒|大模型/.test(intent))) {
    return {
      branch: "remote", module: null, reason: "网页语音需求，交给软件执行器",
      libError: null, forced: false, unsupportedModules: [], notice: "",
    };
  }
  if (toy && jl && (hit === jl || (!hit && !candidates.some(Boolean) &&
      !mentionsOtherMcu(matchText) && !mentionsKnownModule({ text: matchText, chipNames: input.chipNames })))) {
    return {
      branch: "productjson", module: jl,
      reason: hit ? "离在线语音玩具命中 JL-17T" : "离在线语音玩具未指定主控，推荐 JL-17T",
      libError: null, forced: settings.mode === "force", unsupportedModules: [],
      notice: needsToyPeripheralSetup(intent) ? JL_TOY_SCOPE : "本次使用 JL-17T 生成离在线语音固件。",
    };
  }
  if (onlineVoice &&
      !input.chipNames?.some(Boolean) && !explicit && !(exact && exact === jl)) {
    return {
      branch: "remote",
      module: null,
      reason:
        voiceMode === "online" || voiceMode === "hybrid"
          ? `语音模式为 ${voiceMode}，交给软件执行器`
          : "在线或网页语音需求，交给软件执行器",
      libError: null, forced: false, unsupportedModules: [], notice: "",
    };
  }

  if (hit) {
    return {
      branch: "productjson",
      module: hit,
      reason: exact ? `目标芯片/模组命中 ${hit.name}` : `需求涉及模组 ${hit.name}`,
      libError: null,
      forced: settings.mode === "force",
      unsupportedModules: [],
      notice: "",
    };
  }

  // 没命中：如果用户点名的是硬件侧已知、但能力字典还不支持的语音模组
  // （字典缺失的部署、或用户点名字典外型号），把「为什么没走本地固件链」说清楚，
  // 避免任务被静默改派到远端执行器。
  const unsupported = findUnsupportedModuleHits({
    text: matchText,
    chipNames: input.chipNames,
    modules,
  });

  // 产品口径：离线语音需求默认首推 CI-03T。
  // 仅在「用户完全没点名模组/芯片」且「需求属于离线语音」时生效：
  //   * 点名了 ESP32-S3 这类通用 MCU → 尊重用户，不套默认；
  //   * 点名了不支持的语音模组 → 走上面的显式降级，不改判成 CI-03T；
  //   * 文档/协议类需求 → 交付物是文档，不套默认固件。
  if (
    !unsupported.length &&
    !mentionsKnownModule({ text: matchText, chipNames: input.chipNames }) &&
    !mentionsOtherMcu(matchText) &&
    offlineVoice
  ) {
    const fallback = modules.find((item) => item.name === DEFAULT_VOICE_MODULE) ?? modules[0];
    return {
      branch: "productjson",
      module: fallback,
      reason: `需求涉及离线语音但未指定模组，按默认首推 ${fallback.name}`,
      libError: null,
      forced: settings.mode === "force",
      unsupportedModules: [],
      notice:
        `本次需求未指定语音模组，已按默认首推 ${fallback.name} 生成产品版本 JSON / 固件` +
        `（如需其它型号请在需求里注明）。`,
    };
  }

  const notice = unsupported.length
    ? `本次需求涉及 ${unsupported.map((item) => shortModuleName(item.name)).join("、")}，` +
      `该模组暂未接入产品版本 JSON 自动生成（当前支持：${modules.map((item) => item.name).join("、")}），` +
      `软件固件将按原链路交给远端执行器。`
    : "";
  const unsupportedText = unsupported.length
    ? `；点名了暂不支持的 ${unsupported.map((item) => shortModuleName(item.name)).join("、")}`
    : "";

  return {
    branch: "remote",
    module: null,
    reason: `需求未涉及已支持的模组（${modules.map((item) => item.name).join("、")}）${unsupportedText}`,
    libError: null,
    forced: false,
    unsupportedModules: unsupported,
    notice,
  };
}
