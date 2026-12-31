// 「产品版本 JSON → 固件」生成前的语音配置选项。
//
// 用户在确认需求后、开始生成固件前，可设置以下选项：
//   1. 多个唤醒词、灵敏度和唤醒回复（可不回复）；
//   2. 音色（只能从模组能力字典里该语言实际支持的发音人里选，可试听）；
//   3. 音量（默认取模组能力字典，0 表示静音）；
//   4. 开机播报 / 欢迎语（给 3 个默认选项，也可手填）。
//
// 音色试听文件来自平台官网的静态目录（与平台前端 CustomVoice*.vue 用的是同一批文件）：
//   yzs 族：/static/audios/<pinyin>[_lang].mp3
//   qytl 族：/static/audios_qytl/<pinyin>[_lang].wav
// 语言后缀：cn 不带，en=_en、jp=_jp、kr=_kr（平台前端只写了 _en，这里补全）。

import { PRODUCTJSON_PLATFORM_URL } from "./config";
import { englishPhrase } from "./englishVoice";
import type { ProductJsonModule } from "./lib";

export interface VoiceSpeakerOption {
  id: number;
  name: string;
  pinyin: string;
  /** 音色风格（平台字段 i_type，例如「可爱女生」） */
  type?: string;
  lang: string;
  previewUrl: string;
}

export interface VoiceLanguageOptions {
  language: string;
  wakeWords: string[];
  wakeReplies: string[];
  welcomes: string[];
  speakers: VoiceSpeakerOption[];
}

/** 用户最终选择的语音配置；`speaker` 用 name_pinyin（生成器 spec.voice.speaker 就是这个） */
export interface VoicePreference {
  templateCommands?: { action: string; words: string; reply: string }[];
  templateImages?: Record<string,string>;
  toyImages?: unknown[];
  toySlots?: Array<{key:string;label:string}>;
  language: string;
  /** 兼容旧客户端。新版以 wakeupWords 为准，wakeupWord 同步为首个词。 */
  wakeupWord: string;
  wakeupWords?: string[];
  wakeupSensitive?: "low" | "middle" | "high";
  /** 空数组明确关闭唤醒回复。省略则沿用原有配置。 */
  wakeReplies?: string[];
  speaker: string;
  /** 0–100 的整数。旧客户端未提交时保留原有 spec 或模组默认值。 */
  volume?: number;
  welcome: string;
  /** 只用于对话/任务里展示，后端按能力字典补 */
  speakerName?: string;
}

function isVoiceVolume(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
}

export const sensitivityLabels = { low: "低", middle: "中", high: "高" } as const;

export function maxWakeupWords(module: Pick<ProductJsonModule, "family">, freeCount = 0): number {
  return Math.max(0, (module.family === "qytl" ? 20 : 10) - freeCount);
}

export function normalizedWakeupWords(voice: VoicePreference, ci: boolean): string[] {
  const words = voice.wakeupWords === undefined ? [voice.wakeupWord] : voice.wakeupWords;
  if (!Array.isArray(words)) return [];
  return words.map(word => {
    if (typeof word !== "string") return "";
    return voice.language === "en" ? englishPhrase(word, ci) : word.trim();
  });
}

export function describeVoicePreference(voice: VoicePreference): string {
  const words = voice.wakeupWords ?? [voice.wakeupWord];
  return [
    `唤醒词「${words.join("」、「")}」`,
    voice.wakeupSensitive ? `唤醒灵敏度 ${sensitivityLabels[voice.wakeupSensitive]}` : "",
    voice.wakeReplies === undefined ? "" : voice.wakeReplies.length
      ? `唤醒回复「${voice.wakeReplies.join("」、「")}」` : "唤醒后不回复",
    `音色 ${voice.speakerName || voice.speaker}`,
    voice.volume !== undefined ? `音量 ${voice.volume}%` : "",
    voice.welcome ? `开机播报「${voice.welcome}」` : "开机播报已关闭",
  ].filter(Boolean).join(" · ");
}

export interface VoiceOptionsPayload {
  required: true;
  maxWakeupWords: number;
  module: {
    name: string;
    moduleId: number;
    pSystem: string;
    chipType: string;
    family: string;
    languages: string[];
    defaultLanguage: string;
  };
  defaultLanguage: string;
  groups: Record<string, VoiceLanguageOptions>;
  defaults: VoicePreference;
}

const WAKE_PRESETS: Record<string, string[]> = {
  cn: ["你好小美", "你好小智", "你好小云"],
  en: ["smart assistant", "magic speaker", "silver planet"],
  jp: ["ねえサクラ", "ハローサクラ", "おいでサクラ"],
  kr: ["안녕하세요", "헤이", "자기야"],
};

const WAKE_REPLIES: Record<string, string[]> = {
  cn: ["我在"],
  en: ["I am here."],
  jp: ["はい"],
  kr: ["네"],
};

const WELCOME_PRESETS: Record<string, string[]> = {
  cn: [
    "设备已启动，很高兴为您服务",
    "你好，有什么可以帮您",
    "欢迎使用，请说出您的指令",
  ],
  en: [
    "Device ready. How can I help you?",
    "Hello, I am ready.",
    "Welcome. Please say a command.",
  ],
  jp: ["準備ができました", "こんにちは、ご用件をどうぞ", "ようこそ、ご指令ください"],
  kr: ["준비가 완료되었습니다", "안녕하세요, 무엇을 도와드릴까요?", "환영합니다, 명령을 말씀해 주세요"],
};

function presetsFor(table: Record<string, string[]>, language: string): string[] {
  return table[language] ?? table.cn ?? [];
}

function languageSuffix(language: string): string {
  return language === "cn" ? "" : `_${language}`;
}

/** 试听文件与平台前端保持一致；平台官网是静态站点，直接给前端 audio 播放 */
export function speakerPreviewUrl(family: string, pinyin: string, language: string): string {
  const suffix = languageSuffix(language);
  if (family === "qytl") {
    return `${PRODUCTJSON_PLATFORM_URL}static/audios_qytl/${pinyin}${suffix}.wav`;
  }
  return `${PRODUCTJSON_PLATFORM_URL}static/audios/${pinyin}${suffix}.mp3`;
}

/** 取某语言下的发音人（能力字典原样，不做任何补充/编造） */
function speakersFor(capability: any, language: string): VoiceSpeakerOption[] {
  const list = capability?.speakers?.[language];
  if (!Array.isArray(list)) return [];
  const family = String(capability?.family ?? "");
  return list
    .filter((item: any) => item?.name_pinyin)
    .map((item: any) => ({
      id: Number(item.id ?? 0),
      name: String(item.name ?? item.name_pinyin),
      pinyin: String(item.name_pinyin),
      type: item.i_type ? String(item.i_type) : undefined,
      lang: language,
      previewUrl: speakerPreviewUrl(family, String(item.name_pinyin), language),
    }));
}

// 只约束明确的单语识别需求，双语和翻译场景仍由用户选择。
export function requiredVoiceLanguage(text = ""): "cn" | "en" | undefined {
  if (/双语|多语|翻译|中英|英中/.test(text)) return;
  text = text.replace(/(?:不(?:需要?|支持|使用|采用|要求|用|要|做)|无需)\s*(?:中文|普通话|英文|英语)/g, "");
  const cn = /中文|普通话/.test(text);
  const en = /英文|英语/.test(text);
  if (cn === en) return;
  if (!/(?:中文|普通话|英文|英语)\s*(?:单语|语音(?:控制|识别|交互)|离线识别|命令词|唤醒词)|(?:仅支持|只支持|识别语言[为：:])\s*(?:中文|普通话|英文|英语)/.test(text)) return;
  return cn ? "cn" : "en";
}

/** 语音选项仅使用模组能力字典中实际支持的音色。 */
export function buildVoiceOptions(
  module: ProductJsonModule,
  capability: any,
  requirement = "",
): VoiceOptionsPayload {
  const supported = module.languages.length ? module.languages : ["cn"];
  const required = requiredVoiceLanguage(requirement);
  const languages = required && supported.includes(required) ? [required] : supported;
  const defaultLanguage =
    String(capability?.language_default ?? "") && languages.includes(String(capability.language_default))
      ? String(capability.language_default)
      : languages[0];

  const groups: Record<string, VoiceLanguageOptions> = {};
  for (const language of languages) {
    groups[language] = {
      language,
      wakeWords: presetsFor(WAKE_PRESETS, language).map(word =>
        language === "en" ? englishPhrase(word, module.family === "qytl") : word),
      wakeReplies: [...presetsFor(WAKE_REPLIES, language)],
      welcomes: presetsFor(WELCOME_PRESETS, language),
      speakers: speakersFor(capability, language),
    };
  }

  const group = groups[defaultLanguage];
  const defaultSpeaker =
    group.speakers.find((s) => s.pinyin === String(capability?.default_voice?.speaker ?? "")) ??
    group.speakers[0];
  const defaultVolume = capability?.default_voice?.volume;
  return {
    required: true,
    maxWakeupWords: maxWakeupWords(module),
    module: {
      name: module.name,
      moduleId: module.moduleId,
      pSystem: module.pSystem,
      chipType: module.chipType,
      family: module.family,
      languages,
      defaultLanguage,
    },
    defaultLanguage,
    groups,
    defaults: {
      language: defaultLanguage,
      wakeupWord: group.wakeWords[0] ?? "",
      wakeupWords: group.wakeWords.slice(0, 1),
      wakeupSensitive: "middle",
      wakeReplies: [...group.wakeReplies],
      speaker: defaultSpeaker?.pinyin ?? "",
      volume: isVoiceVolume(defaultVolume) ? defaultVolume : 50,
      welcome: group.welcomes[0] ?? "",
      speakerName: defaultSpeaker?.name ?? "",
    },
  };
}

const WAKE_PUNCT_RE = /[\s,，。.!！?？、;；:："'“”‘’()（）【】\[\]<>《》|\\/]/;

function hasDigit(text: string): boolean {
  return /[0-9０-９]/.test(text);
}

/** 校验用户填的语音配置；错误文案直接返回给对话。 */
export function validateVoicePreference(
  module: ProductJsonModule,
  capability: any,
  voice: VoicePreference,
  requirement = "",
  freeCount = 0,
): string[] {
  const errors: string[] = [];
  const languages = module.languages.length ? module.languages : ["cn"];
  const language = String(voice?.language ?? "").trim();
  const required = requiredVoiceLanguage(requirement);
  if (required && language !== required) {
    return ["需求指定" + (required === "cn" ? "中文" : "英文") + "语音，请重新选择匹配的语音配置或修改需求。"];
  }
  if (!languages.includes(language)) {
    errors.push(`语言 ${language || "(空)"} 不在 ${module.name} 的支持范围内（${languages.join("/")}）`);
    return errors;
  }

  const words = normalizedWakeupWords(voice, module.family === "qytl");
  const limit = maxWakeupWords(module, freeCount);
  if (!words.length) errors.push("请填写至少一个唤醒词");
  if (words.length > limit) errors.push(`当前最多可设置 ${limit} 个唤醒词，免唤醒命令已占用 ${freeCount} 个名额`);
  const seen = new Set<string>();
  for (const [i, wake] of words.slice(0, limit).entries()) {
    const error = (text: string) => errors.push(`第 ${i + 1} 个唤醒词${text}`);
    const key = language === "en" ? wake.toLowerCase() : wake;
    if (!wake) error("不能为空");
    else if (seen.has(key)) error("重复");
    else if (hasDigit(wake)) error("不能含数字");
    else if (language === "cn") {
      if (WAKE_PUNCT_RE.test(wake)) error("不能含标点或空格");
      else if (!/^[\u4e00-\u9fff]+$/.test(wake)) error("必须是纯汉字");
      else if (wake.length < 2 || wake.length > 10) error("长度请在 2-10 个字之间");
    } else if (/[\u4e00-\u9fff]/.test(wake)) error("不能含中文");
    else if (language === "en" && !/^[A-Za-z]+(?:[ -]+[A-Za-z]+)*$/.test(wake))
      error("只能用英文字母、空格和短横线");
    else if (wake.includes("|")) error("不能含竖线");
    else if (wake.length > 20) error("不要超过 20 个字符");
    seen.add(key);
  }
  if (voice.wakeupSensitive !== undefined && (typeof voice.wakeupSensitive !== "string" ||
      !Object.hasOwn(sensitivityLabels, voice.wakeupSensitive))) errors.push("唤醒灵敏度只能选择低、中或高");
  if (voice.wakeReplies !== undefined) {
    if (!Array.isArray(voice.wakeReplies) || voice.wakeReplies.length > 5) errors.push("唤醒回复应为最多 5 条的列表");
    else voice.wakeReplies.forEach((value, i) => {
      const reply = typeof value === "string" ? value.trim() : "";
      const label = `第 ${i + 1} 条唤醒回复`;
      if (!reply) errors.push(`${label}不能为空`);
      else if (reply.length > 500) errors.push(`${label}最多 500 个字符`);
      else if (hasDigit(reply) || /[|\r\n]/.test(reply)) errors.push(`${label}不能含数字、竖线或换行`);
      else if (language === "en" && !/^[A-Za-z ,.?]+$/.test(reply)) errors.push(`${label}仅支持英文字母、空格和英文逗号、句号、问号`);
    });
  }

  const speaker = String(voice?.speaker ?? "").trim();
  const speakerList: any[] = Array.isArray(capability?.speakers?.[language])
    ? capability.speakers[language]
    : [];
  if (!speaker) {
    errors.push("请选择音色");
  } else if (!speakerList.some((item) => String(item?.name_pinyin) === speaker)) {
    errors.push(`音色 ${speaker} 不在 ${module.name} 的 ${language} 发音人列表里`);
  }

  if (voice.volume !== undefined && !isVoiceVolume(voice.volume)) {
    errors.push("播报音量必须是 0–100 的整数");
  }

  const welcome = String(voice?.welcome ?? "").trim();
  if (!welcome) {
    errors.push("请填写开机播报");
  } else if (welcome.includes("|")) {
    errors.push("开机播报不能含竖线");
  } else if (hasDigit(welcome)) {
    // 平台校验器对开机播报也禁止阿拉伯数字（validate.ts other_config.text）
    errors.push("开机播报不能含数字");
  } else if (welcome.length > 60) {
    errors.push("开机播报不要超过 60 个字符");
  } else if (language === "en" && /[\u4e00-\u9fff]/.test(welcome)) {
    errors.push("英文产品的开机播报不能含中文");
  } else if (language === "en" && !/^[A-Za-z ,.?]+$/.test(welcome)) {
    errors.push("英文开机播报仅支持英文字母、空格和英文逗号、句号、问号");
  }

  return errors;
}

/** 把用户选择写回 spec（覆盖模型输出）；音色用 pinyin，开机播报固定开启 */
export function applyVoicePreference(spec: any, voice: VoicePreference): any {
  if (!voice) return spec;
  const product = spec?.product && typeof spec.product === "object" ? spec.product : {};
  const wakeup = spec?.wakeup && typeof spec.wakeup === "object" ? spec.wakeup : {};
  const voiceSpec = spec?.voice && typeof spec.voice === "object" ? spec.voice : {};
  return {
    ...spec,
    product: { ...product, language: voice.language },
    wakeup: {
      ...wakeup,
      words: normalizedWakeupWords(voice, /^CI-/i.test(product.module)),
      ...(voice.wakeupSensitive !== undefined ? { sensitive: voice.wakeupSensitive } : {}),
      ...(voice.wakeReplies !== undefined ? { replies: voice.wakeReplies.map(reply => reply.trim()) } : {}),
    },
    voice: {
      ...voiceSpec,
      speaker: voice.speaker,
      ...(voice.volume !== undefined ? { volume: voice.volume } : {}),
      welcome: { enable: true, text: voice.welcome },
    },
  };
}
