import type { RequirementBrief } from "../../server/services/requirementBrief";

// 「用户没指定模组」时的默认语音模组规则。
//
// 产品口径：**离线语音需求默认首推 CI-03T**。
//   - 需求里明确点名了模组/芯片（CI-03T / SU-03T / ESP32-S3 …）→ 尊重用户，不套默认；
//   - 需求没点名，但明显是离线语音产品（语音识别、语音控制、唤醒词、命令词…）→ 默认 CI-03T；
//   - 非语音需求（网页、后端、数据分析等）→ 不套默认，保持远端执行器。
//
// 这里只放「判定」；真正选模组在 resolveSoftwareBranch()，需求简报的推荐项在
// requirementBrief 的提示词里（同一口径，别改一处漏一处）。

/** 默认首推的离线语音模组（必须在能力字典里存在，否则回退到字典第一个） */
export const DEFAULT_VOICE_MODULE = "CI-03T";

/**
 * 离线语音意图关键词。
 *
 * 刻意不收录单独的「语音」二字：网页朗读、ASR 转写、客服语音质检这类软件需求
 * 提到「语音」并不等于要做离线语音模组固件。
 */
const OFFLINE_VOICE_PATTERN =
  /(离线语音|语音识别|语音控制|语音指令|语音交互|语音模组|语音模块|语音芯片|唤醒词|唤醒语|命令词|声控|智能语音|语音开关|语音灯|语音面板|语音插座|语音风扇|语音窗帘|语音空调|语音取暖器)/;

export const ONLINE_VOICE_GUIDANCE =
  "实体产品需要中文语音和联网（含 Wi-Fi，或陪人聊天、读故事并连接手机）且未指定主控时，尤其面向零基础用户，主控首选平台支持直接生成固件的 JL-17T。澄清选项与问答保持一致，不把 ESP32-S3 作为新手默认推荐。已指定主控或需要非中文识别时不套用该默认值。" +
  "实体 AI 玩具或桌宠需要本地唤醒和云端大模型对话时，未指定主控可优先推荐 SmartPi JL-17T（kind=module）。平台 AI 玩具方案支持圆屏双眼、舵机和触摸联动，本地 JSON 生成器先交付语音与智能体配置，外设需另行适配和实机验证。保留用户已选主控。 " +
  "在线、联网、云端或网页场景（含浏览器、H5、B站、哔哩哔哩、直播间）优先于离线语音选型规则。即使用户说“语音模块”，也不要推荐 SU-63T、CI-03T 等离线语音模组或把它们列为选项。纯软件场景不问主控，hardwareRequirement 留空，按软件语音功能规划麦克风采集、浏览器语音识别或在线语音服务。运行方式不清楚时先确认运行环境。";

export function hasOnlineContext(text: string): boolean {
  // 否定短语可能带动词（"不实现联网"），且否定范围会覆盖后面用「、」并列的多项。
  // 例如「不实现联网、App/小程序、云端对话」整段都是否定，不能因为残留的「联网」「云端」判成在线需求。
  const positive = String(text ?? "").replace(
    /(?:无需|不需要|不支持|不要|不用|不|无|禁止)\s*(?:(?:接入|使用|依赖|实现|提供|具备|包含|带|做|支持|需要|允许|涉及|考虑|具有)\s*)?(?:联网|在线|网络|Wi[- ]?Fi|网页|云端|云语音|互联网)(?:\s*(?:、|以及|及|和|与|或)\s*(?![^。；;\n、，,]{0,16}(?:但|不过|然而|却|而是|需要|必须|支持|可以|能够|允许|具备|采用|使用))[^。；;\n、，,]{1,16})*/gi,
    " ",
  );
  return /在线|联网|Wi[- ]?Fi|云端|云语音|网页|浏览器|网站|直播间|弹幕|哔哩哔哩|b\s*站|bilibili|\b(?:web|webapp|browser|online|html5?|h5)\b/i.test(positive);
}

export function isOnlineVoiceRequirement(text: string): boolean {
  const companion = /陪.{0,5}聊天|读故事|讲故事|语音对话|语音交互/.test(text) &&
    /(?:连接?|联动|配对)手机|手机(?:连接|联动|控制)/.test(text) &&
    !/纯离线|完全离线|无需联网|不联网|不连手机/.test(text);
  return companion || hasOnlineContext(text) && /语音|声控|唤醒词|命令词|麦克风|\b(?:voice|speech|asr)\b/i.test(text);
}

/**
 * 判断「这次要做什么」的窄文本：任务名/描述/摘要/软件需求/用户原话。
 * 不含执行计划与交付物——它们可能残留上一轮固件任务的措辞，会干扰意图判断。
 */
export function softwareIntentText(brief: RequirementBrief): string {
  return [
    brief.taskName,
    brief.taskDescription,
    brief.summary,
    brief.softwareRequirement,
    brief.userMessage,
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 20_000);
}

export function isWebVoiceContext(text: string): boolean {
  return /网页|浏览器|直播间|弹幕|哔哩哔哩|b\s*站|bilibili|\b(?:web|webapp|browser|html5?|h5)\b/i.test(text);
}

export function isHybridVoiceToy(text: string): boolean {
  return /玩具|桌宠|陪伴机器人/.test(text) &&
    /(?:本地|离线)(?:语音|唤醒词)?(?:识别|唤醒)|离线语音/.test(text) &&
    /云端|联网|在线/.test(text) && /大模型|智能体|聊天|对话/.test(text) &&
    !isWebVoiceContext(text) && !/纯离线|完全离线|(?:无需|禁止|不要|不用|不需要|不接入)(?:使用|接入)?(?:联网|云端|大模型)/.test(text);
}

export function needsToyPeripheralSetup(text: string): boolean {
  return isHybridVoiceToy(text) && /双眼|左右眼|圆屏|GC9D01|舵机|触摸/i.test(text);
}

export const JL_TOY_SCOPE = "本次生成 JL-17T 语音基础版，云端对话需配置并绑定智能体。双眼屏幕、舵机和触摸联动需在 SmartPi 玩具方案中另行配置并实机验证，当前版本未完成整机量产验证。";

/** 需求文本是否属于「离线语音产品」范畴 */
export function looksLikeOfflineVoiceRequirement(text: string): boolean {
  return OFFLINE_VOICE_PATTERN.test(String(text ?? "")) && !hasOnlineContext(text);
}

/**
 * 是否点名了本平台不按「语音模组」处理的其它主控（ESP32 / STM32 / 树莓派…）。
 *
 * 用户说了 ESP32、STM32 这类主控时，不能再把语音需求改判成 CI-03T；
 * 这里只做兜底（ESP32-S3 等已知型号已由 hardware/moduleProfiles 覆盖）。
 */
const OTHER_MCU_PATTERN =
  /(esp32|esp8266|esp-?12|stm32|stm8|gd32|nrf5\d|nrf52|rp2040|arduino|树莓派|raspberry|全志|瑞芯微|rk3\d|rk35)/i;

export function mentionsOtherMcu(text: string): boolean {
  return OTHER_MCU_PATTERN.test(String(text ?? ""));
}

/**
 * 文档/协议说明类软件工作。
 *
 * 这类需求经常点名模组（"为已生成的 CI-03T 空调固件输出一份串口协议文档"），
 * 但交付物是文档，不该再走「产品版本 JSON → 固件」重新生成一遍固件。
 *
 * 只有出现「文档信号」、且没有「生成/烧录固件」这类动作时才算：
 * "生成固件并附使用说明" 仍然要生成固件；"已生成的固件" 只是名词，不算动作。
 */
export function requestsVoiceController(text: string): boolean {
  if (/已生成的|已构建的|现有固件|已有固件|仅(?:需|输出|生成)?文档|不(?:改动|修改|涉及)固件|existing firmware|documentation only/i.test(text)) return false;
  return /(?:离线语音|声控|语音控制).{0,12}(?:控制器|控制板|风扇|台灯|开关)|(?:唤醒词|命令词|语音指令).{0,20}(?:配置|控制|开关)/.test(text) ||
    /(?:offline\s+voice|voice[- ]controlled).{0,60}(?:controller|fan|lamp|switch|device)|(?:build|create|generate|develop).{0,60}(?:firmware|voice controller)|(?:做|开发|实现|制作).{0,25}(?:离线语音|语音控制|声控).{0,12}(?:灯|风扇|控制器|开关|设备)/i.test(text);
}

const DOC_WORK_PATTERN =
  /(\bprotocol\s+doc(?:umentation)?\b|协议文档|协议说明|接口文档|通信协议|串口协议|指令表|说明文档|使用说明|说明书|技术文档|设计文档|开发文档|需求文档|产品文档|项目文档|方案文档|交付文档|对接文档|对接说明|api\s*文档|markdown|readme|文档输出|输出.{0,10}(?:文档|报告|说明)|写.{0,8}(?:文档|说明|报告)|整理.{0,10}(?:文档|说明|指令表)|测试报告|验收报告|评审报告|代码审查)/i;

/** 把「已生成的固件 / 不改动固件」这类名词性/否定提到固件的地方去掉，避免误当成「生成固件」动作 */
function stripNominalFirmwareMentions(text: string): string {
  return text
    .replace(/已?生成的[^。；\n]{0,30}?固件/g, " ")
    .replace(/(?:不改动|不修改|无需|不必|不要)(?:[^。；\n]{0,8})?固件/g, " ")
    .replace(/(?:现有|已有|原)(?:的)?固件/g, " ");
}

/**
 * 明确的「生成/开发/烧录固件（或语音产品）」动作。
 * 前面带「已」的是名词（已构建固件 / 已生成固件）；「的/完成」后面接固件也不算动作。
 */
const FIRMWARE_ACTION_PATTERN =
  /(?<!已)(?:生成|构建|制作|开发|实现|做|搭建|烧录|下载|训练)(?:一块|一个|个|一份|套)?(?!的|完成)(?:新的)?[^。；\n]{0,12}?(?:固件|产品版本\s*json|语音配置|唤醒词|命令词|语音(?:台灯|灯|风扇|空调|窗帘|插座|面板|开关))/i;

export function looksLikeDocumentationWork(text: string): boolean {
  const source = String(text ?? "");
  if (!DOC_WORK_PATTERN.test(source)) return false;
  return !FIRMWARE_ACTION_PATTERN.test(stripNominalFirmwareMentions(source));
}
