import { isDeepStrictEqual } from "node:util";
import { parseBlock } from "../docs/protocolDoc";
import { normalizedWakeupWords, validateVoicePreference, type VoicePreference } from "./voiceOptions";
import type { ProductJsonModule } from "./lib";

// 平台先加载动作，再加载音色和开机播报。旧模板的无条件触发也需要 condition 数组。
export function completeEditorActions(actions: any[], jl: boolean): boolean {
  let changed = false;
  for (const action of actions) {
    for (const trigger of Array.isArray(action?.trigger_items) ? action.trigger_items : []) {
      if (!trigger || trigger.triggerType === "condition") continue;
      if (jl && trigger.triggerType === "inter_call" &&
          (trigger.params == null || (Array.isArray(trigger.params) && !trigger.params.length))) {
        trigger.params = {};
      }
      const p = trigger.params;
      if (!p || typeof p !== "object" || Array.isArray(p)) continue;
      if (p.condition == null && !p.cond_value && !p.cond_right) {
        Object.assign(p, { condition: [[]], cond_value: {}, cond_right: [{}] });
        changed = true;
      }
      if (jl && trigger.triggerType !== "uart_in" &&
          (p.uart_in == null || (Array.isArray(p.uart_in) && !p.uart_in.length))) {
        p.uart_in = { portName: "", param: [], use_protocol: 0 };
        changed = true;
      }
    }
    if (!jl) continue;
    for (const c of Array.isArray(action?.ctrl_items) ? action.ctrl_items : []) {
      if (c?.params?.sys_opr === "goto_action" && c.params.goto_args == null) {
        c.params.goto_args = [];
        changed = true;
      }
    }
  }
  return changed;
}

export function checkEditorActions(version: any) {
  const actions = parseBlock(version?.action_config);
  if (!Array.isArray(actions)) throw Error("动作列表缺失");
  for (const action of actions) {
    if (!Array.isArray(action?.ctrl_items) || !Array.isArray(action.trigger_items ?? []))
      throw Error(`动作 ${action?.action} 的控制或触发列表缺失`);
    if (action.ctrl_items.some((item: any) => !item?.params))
      throw Error(`动作 ${action.action} 的控制参数缺失，平台无法加载后续语音配置`);
    for (const t of action.trigger_items ?? []) {
      const p = t?.params;
      if (!Array.isArray(p?.condition) || !p.condition.every(Array.isArray))
        throw Error(`动作 ${action.action} 的触发条件 params.condition 缺失或格式错误，平台无法加载后续语音配置`);
      if (t.triggerType === "uart_in" && !Array.isArray(p.uart_in?.param))
        throw Error(`动作 ${action.action} 的串口参数 uart_in.param 缺失，平台无法加载后续语音配置`);
    }
  }
}

const initial = "USER_AUDIO_VOL_DEF";
const minimum = "USER_AUDIO_VOL_MIN";
const maximum = "USER_AUDIO_VOL_MAX";

// JL 的播放器初始音量独立于合成音量。CI 直接读取 custom_voice.volume，但有最小音量限制。
// 固件脚本直接拼接字符串，数字 0 会被当成未设置。不要改动独立的合成增益 USER_AUDIO_VOL_TTS。
export function syncDeviceVolume(doc: any) {
  const jl = doc._p_system_ === "jl_ac791n";
  if (!jl && !/^qytl_ci/.test(doc._p_system_)) return;
  const v = doc._ver_list[0];
  const volume = parseBlock(v.custom_voice).volume;
  const options = parseBlock(v.optimize_config);
  if (!Number.isInteger(volume) || !Array.isArray(options)) throw Error("播报音量或系统配置格式错误");
  const setting = (key: string) => options.find(o => o?.[0] === "sys_set" && o[1] === key)?.[2];
  const min = Number(setting(minimum) ?? (jl ? 20 : 40));
  const max = Number(setting(maximum) ?? 100);
  if (volume > max || (volume < min && setting(minimum) != null))
    throw Error(`播报音量 ${volume}% 与系统音量限制冲突，请核对音量上下限`);
  const updated = options.filter(o => !(jl && o?.[0] === "sys_set" && o[1] === initial));
  if (jl) updated.push(["sys_set", initial, String(volume)]);
  if (volume < min) {
    // 尽量使用平台下拉框支持的档位，不改变用户指定的精确初始音量。
    const floor = (jl ? [10, 0] : [30, 20, 15, 10, 5, 0]).find(n => n <= volume);
    updated.push(["sys_set", minimum, String(floor)]);
  }
  v.optimize_config = JSON.stringify(updated);
}

function readVoice(v: any) {
  const { wakeupWord: words, wakeupSensitive, wakeReply } = parseBlock(v.wakeup);
  const voice = parseBlock(v.custom_voice);
  const other = parseBlock(v.other_config);
  const options = parseBlock(v.optimize_config);
  const levels = Array.isArray(options) ? options.filter(row => row?.[0] === "sys_set" &&
    [initial, minimum, maximum].includes(row[1])).sort() : [];
  return {
    wake: Array.isArray(words) ? words.map(w => w?.word) : [],
    wakeupSensitive,
    wakeReplies: wakeReply,
    speaker: { type: voice.voiceType, id: String(voice.speaker?.id), name: voice.speaker?.name_pinyin },
    volume: voice.volume,
    welcome: { mode: other.welcome, text: other.welcome === "custom" ? other.text : "" },
    levels,
  };
}

// 澄清后的 userMessage 是选项回执。只识别定稿中明确指定一个新唤醒词的指令。
export function requestedWakeReplacement(requirement = ""): string | undefined {
  const clauses = requirement.trim().split(/[。；;：:\n]|[，,](?!\s*[「“"])/);
  const words: string[] = [];
  for (const clause of clauses) {
    const change = /^(?:请)?(?:仅|只)?(?:把|将)?(?:修改唤醒词为|唤醒词(?:修改为|改为|改成|换成|替换为))\s*(.+)$/.exec(clause.trim());
    if (!change) continue;
    const quoted = /^[「“"]([\u4e00-\u9fff]{2,10})[」”"](?:[（(]|$)/.exec(change[1]);
    if (quoted) words.push(quoted[1]);
    else if (clauses.length === 1 && /^[\u4e00-\u9fff]{2,10}$/.test(change[1])) words.push(change[1]);
    else return;
  }
  return words.length === 1 ? words[0] : undefined;
}

/** 仅复用同模组、同语言、仍通过当前校验的语音配置。最终值由用户在弹窗确认。 */
export function wakeReplacementDefaults(
  module: ProductJsonModule, capability: any, defaults: VoicePreference, word: string, previous?: any,
): VoicePreference {
  const next = { ...defaults, wakeupWord: word, wakeupWords: [word] };
  if (previous?._module_name_ !== module.name || previous.p_language !== defaults.language || !previous._ver_list?.[0]) return next;
  const saved = readVoice(previous._ver_list[0]);
  const speaker = capability?.speakers?.[defaults.language]?.find((s: any) => s.name_pinyin === saved.speaker.name);
  if (!speaker || saved.speaker.type !== "speaker") return next;
  const candidate: VoicePreference = {
    ...next, speaker: speaker.name_pinyin, speakerName: speaker.name, volume: saved.volume,
    wakeupSensitive: saved.wakeupSensitive ?? "middle", wakeReplies: saved.wakeReplies ?? [],
    welcome: saved.welcome.text,
  };
  return validateVoicePreference(module, capability, candidate).length ? next : candidate;
}

export function verifySelectedVoice(doc: any, voice: VoicePreference) {
  const actual = readVoice(doc._ver_list[0]);
  const words = normalizedWakeupWords(voice, /^qytl/.test(doc._p_system_));
  // 旧客户端只提交首条，模板中的其他词需保留。新版逐项比对，空回复列表也参与校验。
  const sameWords = voice.wakeupWords !== undefined
    ? isDeepStrictEqual(actual.wake, words) || isDeepStrictEqual(actual.wake, voice.wakeupWords)
    : (actual.wake[0] ?? "") === words[0];
  if (!sameWords)
    throw Error("生成的唤醒词与已确认的语音配置不一致");
  if (voice.wakeupSensitive !== undefined && (actual.wakeupSensitive ?? "middle") !== voice.wakeupSensitive)
    throw Error("生成的唤醒灵敏度与已确认的语音配置不一致");
  if (voice.wakeReplies !== undefined && !isDeepStrictEqual(actual.wakeReplies ?? [], voice.wakeReplies) &&
      !isDeepStrictEqual(actual.wakeReplies ?? [], voice.wakeReplies.map(r => r.trim())))
    throw Error("生成的唤醒回复与已确认的语音配置不一致");
  if (doc.p_language !== voice.language ||
      actual.speaker.type !== "speaker" || actual.speaker.name !== voice.speaker ||
      (voice.volume !== undefined && actual.volume !== voice.volume) ||
      actual.welcome.text !== voice.welcome || (voice.welcome && actual.welcome.mode !== "custom")) {
    throw Error("生成的语言、音色、音量或开机播报与已确认的语音配置不一致");
  }
}

// 比对目标 SDK 的有效值。平台回填的拼音、评分和头像不属于用户设置。
export function verifyVersionVoice(expected: any, version: any, source: string) {
  checkEditorActions(version);
  const wanted = readVoice(expected);
  const actual = readVoice(version);
  const labels = { wake: "唤醒词", wakeupSensitive: "唤醒灵敏度", wakeReplies: "唤醒回复",
    speaker: "音色", volume: "音量", welcome: "开机播报", levels: "系统音量" };
  const different = (Object.keys(wanted) as (keyof typeof wanted)[])
    .filter(key => !isDeepStrictEqual(wanted[key], actual[key])).map(key => labels[key]);
  if (different.length) throw Error(`${source}的${different.join("、")}与生成配置不一致`);
}
