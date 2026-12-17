// 模组支持矩阵：哪些模组能自动生成「产品版本 JSON」（进而生成固件），
// 以及硬件侧已知、但软件固件链还不支持的模组。
//
// 判定依据只有两份清单：
//   1. 生成器能力字典 `capability.json` 的 modules —— 决定「能不能自动生成」；
//   2. 硬件侧内置模组资料 `hardware/moduleProfiles.ts` —— 决定「用户可能点到哪些模组」。
// 两者互不同步：字典里没有的语音模组（内置语音模组接入后基本只剩 ESP32-S3 这类通用 MCU，
// 或用户点名的字典外型号），
// 软件确认后只能走远端执行器（Software Factory），提示词里也不会出现它的引脚与发音人。
//
// 这个模块同时服务两处：
//   * 管理后台「软件固件」页的模组支持矩阵（/api/software/productjson/status）；
//   * 对话确认时的显式降级提示（resolveSoftwareBranch → chat.ts）。

import { BUILTIN_MODULE_PROFILES, type ModulePeripheralProfile } from "../../hardware/moduleProfiles";
import { moduleTokens, normalizeModuleToken, type ProductJsonModule } from "./lib";

export interface ModuleSupportRow {
  /** 展示名（能力字典名或硬件资料名） */
  name: string;
  /** 能不能自动生成产品版本 JSON */
  supported: boolean;
  /** 识别用的归一化型号（大写、只留字母数字），用于后台展示与命中判断 */
  aliases: string[];
  moduleId: number | null;
  pSystem: string | null;
  chipType: string | null;
  pinCount: number | null;
  /** 支持的行来自能力字典，不支持的来自硬件资料 */
  source: "capability" | "hardware";
  /** 一句话说明（为什么能 / 为什么不能） */
  note: string;
}

/** 归一化后长度小于该值的别名太容易误命中（如数字型号片段），不参与匹配 */
const MIN_TOKEN_LENGTH = 4;

function normalizeList(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const value of values) {
    const token = normalizeModuleToken(value);
    if (token.length >= MIN_TOKEN_LENGTH && !out.includes(token)) out.push(token);
  }
  return out;
}

/** 能力字典里一个模组的识别 token（名称 / 别名 / p_system / 芯片型号 / module_id） */
function capabilityTokens(module: ProductJsonModule): string[] {
  return normalizeList([
    module.name,
    ...(module.aliases ?? []),
    module.pSystem,
    module.chipType,
    module.moduleId > 0 ? String(module.moduleId) : "",
  ]);
}

/** 硬件资料里的别名（展示名 + aliases） */
function profileTokens(profile: ModulePeripheralProfile): string[] {
  return normalizeList([profile.name, ...(profile.aliases ?? [])]);
}

/** 展示名去掉后半段说明：`SU-03T 离线语音模组` → `SU-03T` */
export function shortModuleName(name: string): string {
  return String(name ?? "").trim().split(/\s+/)[0] ?? "";
}

function overlaps(left: string[], right: string[]): boolean {
  return left.some((a) => right.some((b) => a === b || a.includes(b) || b.includes(a)));
}

/** 硬件资料里有、能力字典里没有的模组（被能力字典覆盖的不会进这个列表） */
function unsupportedProfiles(modules: ProductJsonModule[]): ModulePeripheralProfile[] {
  const supported = modules.flatMap(capabilityTokens);
  return BUILTIN_MODULE_PROFILES.filter(
    (profile) => !overlaps(profileTokens(profile), supported),
  );
}

function noteForUnsupported(profile: ModulePeripheralProfile, supportedNames: string[]): string {
  if (profile.mic === "none") {
    return "通用 MCU 模组：软件方案由远端执行器生成，不走产品版本 JSON";
  }
  if (!supportedNames.length) {
    return "生成器能力字典不可用，暂时无法自动生成产品版本 JSON";
  }
  return `未接入产品版本 JSON 生成器（当前支持：${supportedNames.join("、")}），软件任务走远端执行器`;
}

/**
 * 支持矩阵：能力字典里的模组排在前（支持的），硬件资料里剩余的排在后（不支持的）。
 * 生成器不可用时 modules 为空，矩阵会退化成「硬件侧全部不支持」，note 里说明原因。
 */
export function buildModuleSupportMatrix(modules: ProductJsonModule[]): ModuleSupportRow[] {
  const supportedNames = modules.map((module) => module.name);
  const rows: ModuleSupportRow[] = modules.map((module) => ({
    name: module.name,
    supported: true,
    aliases: normalizeList([
      module.name,
      ...(module.aliases ?? []),
      module.pSystem,
      module.chipType,
    ]),
    moduleId: module.moduleId || null,
    pSystem: module.pSystem || null,
    chipType: module.chipType || null,
    pinCount: module.pinCount || null,
    source: "capability",
    note: "已接入：可自动生成产品版本 JSON 并（配了平台账号时）联网构建固件",
  }));

  for (const profile of unsupportedProfiles(modules)) {
    rows.push({
      name: profile.name,
      supported: false,
      aliases: profileTokens(profile),
      moduleId: null,
      pSystem: null,
      chipType: null,
      pinCount: null,
      source: "hardware",
      note: noteForUnsupported(profile, supportedNames),
    });
  }
  return rows;
}

/** 这些别名是否只是通用 MCU（不是语音模组）——通用 MCU 不该弹「暂不支持自动生成固件」 */
function isVoiceProfile(profile: ModulePeripheralProfile): boolean {
  return profile.mic !== "none";
}

/**
 * 需求文本 / 目标芯片里是否点名了硬件侧已知的**任何**模组或芯片
 * （包括 ESP32-S3 这类通用 MCU）。
 *
 * 用途：判断“用户到底有没有指定主控”。没指定 + 离线语音需求时才套用
 * 「默认首推 CI-03T」；点名了 ESP32-S3 之类的就不能再改判成 CI-03T。
 */
export function mentionsKnownModule(input: {
  text: string;
  chipNames?: Array<string | null | undefined>;
}): boolean {
  const hay = normalizeModuleToken(
    [...(input.chipNames ?? []), String(input.text ?? "")].filter(Boolean).join("\n"),
  );
  if (!hay) return false;
  for (const profile of BUILTIN_MODULE_PROFILES) {
    if (profileTokens(profile).some((token) => hay.includes(token))) return true;
  }
  return false;
}

/**
 * 在需求文本 / 目标芯片名里找「用户点名了、但能力字典不支持」的语音模组。
 * 只返回语音模组：ESP32-S3 这类通用 MCU 本来就该走远端执行器，不属于降级。
 */
export function findUnsupportedModuleHits(input: {
  text: string;
  chipNames?: Array<string | null | undefined>;
  modules: ProductJsonModule[];
}): ModuleSupportRow[] {
  const hay = normalizeModuleToken(
    [...(input.chipNames ?? []), String(input.text ?? "")].filter(Boolean).join("\n"),
  );
  if (!hay) return [];

  const supportedNames = input.modules.map((module) => module.name);
  const hits: ModuleSupportRow[] = [];
  for (const profile of unsupportedProfiles(input.modules)) {
    if (!isVoiceProfile(profile)) continue;
    const tokens = profileTokens(profile);
    if (!tokens.some((token) => hay.includes(token))) continue;
    hits.push({
      name: profile.name,
      supported: false,
      aliases: tokens,
      moduleId: null,
      pSystem: null,
      chipType: null,
      pinCount: null,
      source: "hardware",
      note: noteForUnsupported(profile, supportedNames),
    });
  }
  return hits;
}
