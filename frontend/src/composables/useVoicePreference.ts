import { onBeforeUnmount, ref } from "vue";
import { errMsg } from "@/api/client";
import {
  getVoiceOptions,
  type FirmwareVoiceOptions as VoiceOptions,
  type FirmwareVoicePreference as VoicePreference,
  type TemplateCommand,
} from "@/api/software";
import type { RequirementBrief } from "@/types";

/** 仅提交模板允许且用户实际修改的动作及图片，固定字段原样保留。 */
export function templateVoiceChanges(
  options: VoiceOptions,
  voice: VoicePreference,
  commands: TemplateCommand[],
  replacements: ReadonlyMap<string, string>,
): VoicePreference {
  const { firmware, defaults } = options;
  if (!firmware) return voice;
  if (!defaults) throw Error("未获取到固件模板的初始配置，请重新打开简报");
  const allowed = new Set(firmware.editable);
  const wake = allowed.has("wakeupWord") ? voice : defaults;
  const replies = allowed.has("wakeReplies") ? voice.wakeReplies ?? defaults.wakeReplies : defaults.wakeReplies;
  const result: VoicePreference = {
    language: defaults.language,
    wakeupWord: wake.wakeupWords ? wake.wakeupWords[0] ?? "" : wake.wakeupWord,
    wakeupWords: wake.wakeupWords?.slice(),
    wakeupSensitive: allowed.has("wakeupSensitive") ? voice.wakeupSensitive ?? defaults.wakeupSensitive : defaults.wakeupSensitive,
    wakeReplies: replies?.slice(),
    speaker: allowed.has("speaker") ? voice.speaker : defaults.speaker,
    speakerName: allowed.has("speaker") ? voice.speakerName : defaults.speakerName,
    volume: allowed.has("volume") ? voice.volume : defaults.volume,
    welcome: allowed.has("welcome") ? voice.welcome : defaults.welcome,
  };
  if (allowed.has("commands")) {
    if (commands.length !== firmware.commands.length) throw Error("命令列表已变化，请重新打开简报");
    const changed: TemplateCommand[] = [];
    for (const [i, original] of firmware.commands.entries()) {
      const item = commands[i];
      if (item?.action !== original.action) throw Error("命令列表已变化，请重新打开简报");
      if (item.words === original.words && item.reply === original.reply) continue;
      const words = item.words.split("|").map((word) => word.trim());
      const reply = item.reply.trim();
      if (words.some((word) => !word)) throw Error(`动作 ${item.action} 的每个命令词都要填写`);
      if (item.words.length > 200 || reply.length > 200)
        throw Error(`动作 ${item.action} 的命令词和回复各自最多 200 个字符`);
      const normalized = words.join("|");
      if (normalized !== original.words || reply !== original.reply)
        changed.push({ action: original.action, words: normalized, reply });
    }
    if (changed.length) result.templateCommands = changed;
  }
  if (allowed.has("images") && replacements.size) {
    const titles = new Set(firmware.images.map((image) => image.title));
    if (replacements.size > 20 || [...replacements.keys()].some((title) => !titles.has(title)))
      throw Error("图片列表已变化，请重新打开简报");
    result.templateImages = Object.fromEntries(replacements);
  }
  return result;
}

/** 替换模板图片要保留原图尺寸。解码前检查 PNG 文件头，再重新编码为标准 RGBA PNG。 */
export async function readFirmwareReplacement(file: File): Promise<string> {
  if (file.type !== "image/png" || !file.size || file.size > 400000)
    throw Error("请选择不超过 400 KB 的 PNG 图片");
  const header = new DataView(await file.slice(0, 24).arrayBuffer());
  if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(12) !== 0x49484452 || header.getUint32(16) !== 320 || header.getUint32(20) !== 240)
    throw Error("请选择尺寸为 320 × 240 的 PNG 图片");
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width !== 320 || bitmap.height !== 240) throw Error("图片尺寸必须为 320 × 240");
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("浏览器无法处理图片");
    ctx.drawImage(bitmap, 0, 0);
    const image = canvas.toDataURL("image/png");
    if (!image.startsWith("data:image/png;base64,") || image.length > 22 + 4 * Math.ceil(400000 / 3))
      throw Error("图片转换失败或超过 400 KB，请换一张图片");
    return image;
  } finally {
    bitmap.close();
  }
}

export function useVoicePreference(showToast: (message: string) => void) {
  let disposed = false;
  /** 走「产品版本 JSON」分支时，生成前先让用户确认语音配置 */
  const voiceDialog = ref<{
    options: VoiceOptions;
    resolve: (voice: VoicePreference | null) => void;
  } | null>(null);

  type VoiceGate = { proceed: boolean; voice?: VoicePreference };

  async function collectVoicePreference(brief: RequirementBrief): Promise<VoiceGate> {
    let options: VoiceOptions;
    try {
      options = await getVoiceOptions(brief.id);
    } catch (err) {
      showToast(errMsg(err));
      return { proceed: false };
    }
    if (disposed || voiceDialog.value) return { proceed: false };
    if (!options.required) return { proceed: true };
    return new Promise<VoiceGate>((resolve) => {
      voiceDialog.value = {
        options,
        resolve: (voice) => {
          voiceDialog.value = null;
          resolve(voice ? { proceed: true, voice } : { proceed: false });
        },
      };
    });
  }

  function submitVoice(voice: VoicePreference) {
    voiceDialog.value?.resolve(voice);
  }

  function cancelVoice() {
    voiceDialog.value?.resolve(null);
  }

  onBeforeUnmount(() => {
    disposed = true;
    cancelVoice();
  });
  return { voiceDialog, collectVoicePreference, submitVoice, cancelVoice };
}
