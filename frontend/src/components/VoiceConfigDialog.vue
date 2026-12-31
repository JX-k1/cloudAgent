<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  uploadToyImages,
  type FirmwareVoiceOptions as VoiceOptions,
  type FirmwareVoicePreference as VoicePreference,
  type TemplateCommand,
} from "@/api/software";
import { errMsg } from "@/api/client";
import { readFirmwareReplacement, templateVoiceChanges } from "@/composables/useVoicePreference";
import type { VoiceLanguageOptions, VoiceSpeakerOption } from "@/types";

const props = defineProps<{
  open: boolean;
  options: VoiceOptions | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  submit: [voice: VoicePreference];
  cancel: [];
}>();

const firmware = computed(() => props.options?.firmware);
const toyMode = computed(() => !firmware.value && props.options?.toyFacesEnabled);
const editable = (key: string) => !firmware.value || firmware.value.editable.includes(key);
const templateCommands = ref<TemplateCommand[]>([]);
const templateImages = ref(new Map<string, string>());
const imagePicker = ref<HTMLInputElement>();
let selectedTitle = "";

function pickReplacement(title: string) {
  if (locked.value || !imagePicker.value || !firmware.value || !editable("images")) return;
  selectedTitle = title;
  imagePicker.value.value = "";
  imagePicker.value.click();
}

async function replaceImage(file?: File) {
  const title = selectedTitle;
  if (!file || locked.value || !editable("images") || !firmware.value?.images.some((img) => img.title === title)) return;
  const current = generation;
  errors.value = [];
  reading.value = true;
  try {
    const image = await readFirmwareReplacement(file);
    if (generation === current) templateImages.value.set(title, image);
  } catch (err) {
    if (generation === current)
      errors.value = [err instanceof DOMException ? "无法读取 PNG 图片，请换一张图片" : errMsg(err)];
  } finally {
    if (generation === current) reading.value = false;
  }
}

function commandChanged(index: number) {
  const current = templateCommands.value[index];
  const original = firmware.value?.commands[index];
  return original && (current.words !== original.words || current.reply !== original.reply);
}

function restoreCommand(index: number) {
  const original = firmware.value?.commands[index];
  if (original) templateCommands.value[index] = { ...original };
  errors.value = [];
}

const initialFaces = computed(
  () =>
    props.options?.toySlots ?? [
      { key: "happy", label: "开心" },
      { key: "normal", label: "日常" },
      { key: "sleep", label: "睡觉" },
    ],
);
const faces = ref<Array<{ key: string; label: string }>>([]);
// 支持增删和改名的后端会在语音选项中返回 maxDogFaces。
const editableFaces = computed(() => props.options?.maxDogFaces != null);
const maxFaces = computed(() => props.options?.maxDogFaces ?? initialFaces.value.length);
let nextId = 1;
function defaultImage(key: string) {
  const index = initialFaces.value.findIndex((slot) => slot.key === key);
  return props.options?.toyDefaults?.[index];
}
function removeFace(i: number) {
  if (locked.value || faces.value.length <= 1) return;
  restore(i);
  custom.value.splice(i, 1);
  faces.value.splice(i, 1);
}
function newLabel(filename: string) {
  const used = new Set(faces.value.map((x) => x.label));
  const stem = filename.replace(/\.[^.]+$/, "");
  if (/^[\u4e00-\u9fff]{1,6}$/.test(stem) && !used.has(stem)) return stem;
  const digit = "零一二三四五六七八九";
  let n = faces.value.length + 1;
  for (; ; n++) {
    const name =
      "表情" +
      (n < 10 ? digit[n] : (n >= 20 ? digit[Math.floor(n / 10)] : "") + "十" + (n % 10 ? digit[n % 10] : ""));
    if (!used.has(name)) return name;
  }
}
const custom = ref<Array<{ png: Blob; url: string } | null>>([]);
const picker = ref<HTMLInputElement>();
const reading = ref(false);
const uploading = ref(false);
const locked = computed(() => props.busy || reading.value || uploading.value);
const dragging = ref(false);
let target = 0;
let generation = 0;
let controller: AbortController | undefined;
function restore(index: number) {
  const previous = custom.value[index];
  if (previous) URL.revokeObjectURL(previous.url);
  custom.value[index] = null;
  errors.value = [];
}
function clearImages() {
  generation++;
  selectedTitle = "";
  templateImages.value.clear();
  controller?.abort();
  reading.value = uploading.value = dragging.value = false;
  custom.value.forEach((_, i) => restore(i));
  faces.value = initialFaces.value.map((x) => ({ ...x }));
  custom.value = faces.value.map(() => null);
  nextId = 1;
  errors.value = [];
}
function choose(index: number) {
  if (locked.value || !picker.value) return;
  target = index;
  picker.value.value = "";
  picker.value.click();
}
async function readImages(files: FileList | null, index: number) {
  dragging.value = false;
  if (locked.value || !files?.length) return;
  if (index + files.length > maxFaces.value) {
    errors.value = ["本次可保留最多 " + maxFaces.value + " 张表情图"];
    return;
  }
  const current = generation;
  reading.value = true;
  errors.value = [];
  try {
    const prepared: Blob[] = [];
    for (const file of Array.from(files)) {
      if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024)
        throw Error("请选择 10 MB 以内的 PNG、JPG 或 WebP 图片");
      const bitmap = await createImageBitmap(file);
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 240;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw Error("浏览器无法处理图片");
        const scale = Math.min(320 / bitmap.width, 240 / bitmap.height);
        const w = bitmap.width * scale,
          h = bitmap.height * scale;
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, 320, 240);
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, (320 - w) / 2, (240 - h) / 2, w, h);
        prepared.push(
          await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((png) => (png ? resolve(png) : reject(Error("图片转换失败"))), "image/png"),
          ),
        );
      } finally {
        bitmap.close();
      }
      if (current !== generation) return;
    }
    prepared.forEach((png, i) => {
      const slot = index + i;
      if (slot >= faces.value.length) {
        faces.value.push({ key: "face" + nextId++, label: newLabel(files[i].name) });
      }
      restore(slot);
      custom.value[slot] = { png, url: URL.createObjectURL(png) };
    });
  } catch (err) {
    if (current === generation)
      errors.value = [err instanceof DOMException ? "图片无法读取，请换一张试试" : errMsg(err)];
  } finally {
    if (current === generation) reading.value = false;
  }
}
const language = ref("cn");
const wakeWords = ref<string[]>([]);
const wakeReplies = ref<string[]>([]);
const sensitivityLabels = { low: "低", middle: "中", high: "高" };
const wakeupSensitive = ref<keyof typeof sensitivityLabels>("middle");
const wakeInputs = ref<HTMLElement>();
const replyInputs = ref<HTMLElement>();
const maxReplies = 5;
const isCi = computed(() => props.options?.module?.family === "qytl");
const maxWords = computed(() => props.options?.maxWakeupWords ?? (isCi.value ? 20 : 10));
function formatWake(word: string) {
  const text = word.trim();
  if (language.value !== "en") return text;
  const words = text.replace(/[ -]+/g, " ");
  return isCi.value ? words.toUpperCase().replace(/ /g, "-") : words;
}
const formattedWords = computed(() => wakeWords.value.map(formatWake));
const wakeKey = (word: string) => language.value === "en" ? word.toLowerCase() : word;
function wakeIndex(word: string) {
  const key = wakeKey(formatWake(word));
  return formattedWords.value.findIndex(value => wakeKey(value) === key);
}
const presetsFull = computed(() => maxWords.value !== 1 && wakeWords.value.length >= maxWords.value && !formattedWords.value.includes(""));
const defaultsWords = computed(() => {
  const defaults = props.options?.defaults;
  if (defaults?.wakeupWords) return defaults.wakeupWords;
  return defaults?.wakeupWord ? [defaults.wakeupWord] : [];
});
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i]);
const keepWords = computed(() => !!firmware.value && sameList(wakeWords.value, defaultsWords.value));
const keepReplies = computed(() => !!firmware.value && sameList(wakeReplies.value, props.options?.defaults?.wakeReplies ?? []));
const welcome = ref("");
const speaker = ref("");
const volume = ref(50);
const errors = ref<string[]>([]);
const playing = ref<string | null>(null);

const groups = computed(() => props.options?.groups ?? {});
const languages = computed(() => props.options?.module?.languages ?? ["cn"]);
const LANG_LABELS: Record<string, string> = {
  cn: "中文",
  en: "English",
  jp: "日本語",
  kr: "한국어",
};
function langLabel(lang: string): string {
  return LANG_LABELS[lang] || lang;
}
const group = computed<VoiceLanguageOptions | null>(() => groups.value[language.value] ?? null);
const speakers = computed(() => group.value?.speakers ?? []);
const selectedSpeaker = computed<VoiceSpeakerOption | null>(
  () => speakers.value.find((item) => item.pinyin === speaker.value) ?? null,
);

const fixedSettings = computed(() => [
  { label: "语言", value: langLabel(language.value) },
  { key: "wakeupWord", label: "唤醒词", value: wakeWords.value.join("、") || "未设置" },
  { key: "wakeupSensitive", label: "唤醒灵敏度", value: sensitivityLabels[wakeupSensitive.value] },
  { key: "wakeReplies", label: "唤醒回复", value: wakeReplies.value.join(" / ") || "不回复" },
  { key: "speaker", label: "音色", value: selectedSpeaker.value?.name || speaker.value || "模组默认" },
  { key: "volume", label: "播报音量", value: `${volume.value}%` },
  { key: "welcome", label: "开机播报", value: welcome.value || "未启用" },
].filter((field) => !field.key || !editable(field.key)));

function shouldValidate(field: "welcome" | "speaker", value: string) {
  return !firmware.value || (editable(field) && value !== props.options?.defaults?.[field]);
}

let audio: HTMLAudioElement | null = null;

function syncPreviewVolume() {
  if (audio) audio.volume = volume.value / 100;
}
watch(volume, syncPreviewVolume);

function stopAudio() {
  if (audio) {
    audio.pause();
    audio.currentTime = 0;
  }
  playing.value = null;
}

function playPreview(item: VoiceSpeakerOption) {
  if (playing.value === item.pinyin) {
    stopAudio();
    return;
  }
  if (!audio) audio = new Audio();
  audio.pause();
  audio.src = item.previewUrl;
  syncPreviewVolume();
  audio.onended = () => {
    playing.value = null;
  };
  audio.onerror = () => {
    playing.value = null;
    errors.value = ["试听音频加载失败，请检查网络或平台地址"];
  };
  playing.value = item.pinyin;
  void audio.play().catch(() => {
    playing.value = null;
    errors.value = ["浏览器阻止了自动播放，请再点一次试听"];
  });
}

function resetToDefaults() {
  clearImages();
  templateCommands.value = firmware.value?.commands.map((command) => ({ ...command })) ?? [];
  const defaults = props.options?.defaults;
  const defaultLanguage = props.options?.defaultLanguage || languages.value[0] || "cn";
  language.value = defaults?.language || defaultLanguage;
  const g = groups.value[language.value];
  wakeWords.value = firmware.value || defaultsWords.value.length ? defaultsWords.value.slice() : [g?.wakeWords[0] ?? ""];
  wakeupSensitive.value = defaults?.wakeupSensitive ?? "middle";
  wakeReplies.value = (defaults?.wakeReplies ?? (firmware.value ? [] : g?.wakeReplies) ?? []).slice();
  welcome.value = defaults?.welcome || (firmware.value ? "" : g?.welcomes[0] || "");
  speaker.value = defaults?.speaker || (firmware.value ? "" : g?.speakers[0]?.pinyin || "");
  volume.value = defaults?.volume ?? 50;
  errors.value = [];
  stopAudio();
}

watch(
  () => [props.open, props.options],
  (next: unknown[]) => {
    if (!next[0]) {
      stopAudio();
      clearImages();
      return;
    }
    resetToDefaults();
  },
  { immediate: true },
);

function switchLanguage(value: string) {
  if (firmware.value || locked.value || value === language.value) return;
  const g = groups.value[value];
  language.value = value;
  wakeWords.value = [g?.wakeWords[0] ?? ""];
  wakeReplies.value = g?.wakeReplies?.slice() ?? [];
  welcome.value = g?.welcomes[0] || "";
  speaker.value = g?.speakers[0]?.pinyin || "";
  errors.value = [];
  stopAudio();
}

function chooseWake(word: string) {
  const index = wakeIndex(word);
  if (index >= 0) {
    if (wakeWords.value.length > 1) wakeWords.value.splice(index, 1);
  } else if (maxWords.value === 1) {
    wakeWords.value = [word];
  } else {
    const empty = formattedWords.value.indexOf("");
    if (empty >= 0) wakeWords.value[empty] = word;
    else if (wakeWords.value.length < maxWords.value) wakeWords.value.push(word);
  }
  errors.value = [];
}

async function addWakeField(kind: "word" | "reply") {
  const words = kind === "word";
  const values = words ? wakeWords.value : wakeReplies.value;
  if (locked.value || values.length >= (words ? maxWords.value : maxReplies)) return;
  errors.value = [];
  values.push("");
  await nextTick();
  const container = words ? wakeInputs.value : replyInputs.value;
  container?.querySelectorAll("input")[values.length - 1]?.focus();
}

function chooseWelcome(text: string) {
  welcome.value = text;
  errors.value = [];
}

function chooseSpeaker(pinyin: string) {
  speaker.value = pinyin;
  errors.value = [];
}

const WAKE_PUNCT_RE = /[\s,，。.!！?？、;；:："'“”‘’()（）【】\[\]<>《》|\\/]/;

function invalidWakeWord(text: string) {
  if (!text) return "不能为空";
  if (/[0-9０-９]/.test(text)) return "不能含数字";
  if (language.value === "cn") {
    if (WAKE_PUNCT_RE.test(text)) return "不能含标点或空格";
    if (!/^[\u4e00-\u9fff]+$/.test(text)) return "必须是纯汉字";
    if (text.length < 2 || text.length > 10) return "请填写 2–10 个汉字";
  } else {
    if (/[\u4e00-\u9fff]/.test(text)) return "不能含中文";
    if (language.value === "en" && !/^[A-Za-z]+(?:[ -]+[A-Za-z]+)*$/.test(text))
      return "只能用英文字母、空格和短横线";
    if (text.includes("|")) return "不能含竖线";
    if (formatWake(text).length > 20) return "不要超过 20 个字符";
  }
}

function validateWake(list: string[]) {
  if (!keepWords.value) {
    const words = formattedWords.value;
    if (!words.length) list.push("请至少填写一条唤醒词");
    else if (words.length > maxWords.value) list.push(`最多可填写 ${maxWords.value} 条唤醒词`);
    const seen = new Set<string>();
    for (const [i, word] of words.entries()) {
      const error = invalidWakeWord(wakeWords.value[i].trim());
      const key = wakeKey(word);
      if (error || seen.has(key)) {
        list.push(`第 ${i + 1} 条唤醒词${error || "与前面的重复"}`);
        break;
      }
      seen.add(key);
    }
  }
  if (keepReplies.value) return;
  if (wakeReplies.value.length > maxReplies) list.push(`唤醒回复最多 ${maxReplies} 条`);
  for (const [i, raw] of wakeReplies.value.entries()) {
    const text = raw.trim();
    const label = `第 ${i + 1} 条唤醒回复`;
    if (!text) list.push(`${label}不能为空，不需要时请删除`);
    else if (/[0-9０-９|\r\n]/.test(text)) list.push(`${label}不能含数字、竖线或换行`);
    else if (text.length > 500) list.push(`${label}最多 500 个字符`);
    else if (language.value === "en" && !/^[A-Za-z ,.?]+$/.test(text))
      list.push(`${label}仅支持英文字母、空格和英文逗号、句号、问号`);
    else continue;
    break;
  }
}

function validateWelcome(list: string[]) {
  if (!shouldValidate("welcome", welcome.value)) return;
  const welcomeText = welcome.value.trim();
  if (!welcomeText) list.push("请填写开机播报");
  else if (welcomeText.includes("|")) list.push("开机播报不能含竖线");
  else if (/[0-9０-９]/.test(welcomeText)) list.push("开机播报不能含数字");
  else if (welcomeText.length > 60) list.push("开机播报不要超过 60 个字符");
  else if (language.value === "en" && /[\u4e00-\u9fff]/.test(welcomeText)) {
    list.push("英文产品的开机播报不能含中文");
  } else if (language.value === "en" && !/^[A-Za-z ,.?]+$/.test(welcomeText)) {
    list.push("英文开机播报仅支持英文字母、空格和英文逗号、句号、问号");
  }
}

function validate(): boolean {
  const list: string[] = [];
  validateWake(list);
  if (shouldValidate("speaker", speaker.value)) {
    if (!speaker.value) list.push("请选择音色");
    else if (!speakers.value.some((item) => item.pinyin === speaker.value)) {
      list.push("请选择该模组支持的音色");
    }
  }
  validateWelcome(list);
  if (toyMode.value) {
    const labels = faces.value.map((x) => x.label.trim());
    if (
      !labels.length ||
      labels.some((x) => !/^[\u4e00-\u9fff]{1,6}$/.test(x)) ||
      new Set(labels).size !== labels.length
    )
      list.push("请为每张表情填写不同的名称，使用 1 至 6 个汉字");
  }
  errors.value = list;
  return list.length === 0;
}

async function submit() {
  if (locked.value || !validate()) return;
  stopAudio();
  const wakeupWords = (keepWords.value ? wakeWords.value : formattedWords.value).slice();
  const voice: VoicePreference = {
    language: language.value,
    wakeupWord: wakeupWords[0] ?? "",
    wakeupWords,
    wakeupSensitive: wakeupSensitive.value,
    wakeReplies: keepReplies.value ? wakeReplies.value.slice() : wakeReplies.value.map(text => text.trim()),
    speaker: speaker.value,
    volume: volume.value,
    welcome: shouldValidate("welcome", welcome.value) ? welcome.value.trim() : welcome.value,
    speakerName: selectedSpeaker.value?.name,
  };
  if (props.options?.firmware) {
    try {
      emit("submit", templateVoiceChanges(props.options, voice, templateCommands.value, templateImages.value));
    } catch (err) {
      errors.value = [errMsg(err)];
    }
    return;
  }
  let toyImages: string[] | undefined;
  const toySlots = editableFaces.value
    ? faces.value.map(({ key, label }) => ({ key, label: label.trim() }))
    : undefined;
  if (props.options?.toyFacesEnabled) {
    const current = generation;
    uploading.value = true;
    controller = new AbortController();
    try {
      if (!props.options.briefId) throw Error("请刷新后重新打开简报");
      toyImages = await uploadToyImages(
        props.options.briefId,
        faces.value.map(({ key }, i) => ({ key, png: custom.value[i]?.png ?? null })),
        controller.signal,
        toySlots,
      );
      if (current !== generation) return;
    } catch (err) {
      if (current === generation) errors.value = [errMsg(err)];
      return;
    } finally {
      if (current === generation) uploading.value = false;
    }
  }
  emit("submit", {
    ...voice,
    ...(toyImages ? { toyImages, toySlots } : {}),
  });
}

function cancel() {
  clearImages();
  stopAudio();
  emit("cancel");
}

onBeforeUnmount(stopAudio);
onBeforeUnmount(clearImages);
</script>

<template>
  <div v-if="open" class="vc-mask" @click.self="cancel">
    <div class="vc-card" role="dialog" aria-modal="true" :aria-label="firmware ? '确认固件模板设置' : '语音配置'">
      <header class="vc-head">
        <h3>{{ firmware ? "确认固件模板设置" : toyMode ? "确认表情和语音" : "生成固件前，先确定语音" }}</h3>
        <p v-if="options?.module">
          模组 <b>{{ options.module.name }}</b>
          <span class="vc-chip">{{ options.module.chipType }}</span>
        </p>
      </header>

      <div class="vc-body">
        <section v-if="firmware" class="vc-section template-info">
          <div class="face-head">
            <span>{{ firmware.name }} <small>第 {{ firmware.version }} 版</small></span>
            <div v-if="firmware.editable.some((key) => key !== 'pins')" class="face-actions">
              <button type="button" :disabled="locked" @click="resetToDefaults">恢复模板设置</button>
            </div>
          </div>
          <p class="vc-hint">以下设置由模板固定。{{ editable('pins') ? '如需改线，请先返回简报补充要求。' : '接线沿用模板。' }}</p>
          <dl class="template-fixed">
            <div v-for="field in fixedSettings" :key="field.label">
              <dt>{{ field.label }}</dt><dd>{{ field.value }}</dd>
            </div>
          </dl>
        </section>
        <section v-if="toyMode" class="vc-section">
          <div class="face-head">
            <span
              >小狗表情 <small>{{ faces.length }} 张</small></span
            >
            <div class="face-actions">
              <button type="button" :disabled="locked" @click="clearImages">重置</button>
              <button type="button" :disabled="locked" @click="choose(0)">批量换图</button>
              <button
                v-if="editableFaces"
                type="button"
                class="face-add"
                :disabled="locked || faces.length >= maxFaces"
                @click="choose(faces.length)"
              >
                ＋ 添加图片
              </button>
            </div>
          </div>
          <input
            ref="picker"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            hidden
            @change="readImages(($event.target as HTMLInputElement).files, target)"
          />
          <div
            class="faces"
            :class="{ dragging }"
            @dragover.prevent="dragging = true"
            @dragleave="dragging = false"
            @drop.prevent="readImages($event.dataTransfer?.files ?? null, editableFaces ? faces.length : 0)"
          >
            <div v-for="(face, i) in faces" :key="face.key" class="face">
              <button
                type="button"
                class="face-pick"
                :disabled="locked"
                :aria-label="'替换' + face.label + '表情'"
                @click="choose(i)"
                @drop.stop.prevent="readImages($event.dataTransfer?.files ?? null, i)"
              >
                <img :src="custom[i]?.url || defaultImage(face.key)" :alt="face.label" />
              </button>
              <div class="face-info">
                <input
                  v-if="editableFaces"
                  v-model="face.label"
                  :disabled="locked"
                  maxlength="6"
                  :aria-label="'表情名称 ' + (i + 1)"
                  placeholder="表情名称"
                />
                <strong v-else>{{ face.label }}</strong>
                <div class="face-actions">
                  <button type="button" :disabled="locked" @click="choose(i)">换图</button>
                  <button
                    v-if="custom[i] && defaultImage(face.key)"
                    type="button"
                    :disabled="locked"
                    @click="restore(i)"
                  >
                    恢复默认
                  </button>
                </div>
              </div>
              <button
                v-if="editableFaces"
                type="button"
                class="face-delete"
                :aria-label="'删除' + face.label + '表情'"
                :title="faces.length === 1 ? '至少保留一张' : '删除图片'"
                :disabled="locked || faces.length === 1"
                @click="removeFace(i)"
              >
                ×
              </button>
            </div>
          </div>
          <p class="face-help">
            {{ editableFaces ? "点击名称可改名，至少保留一张。" : "可直接使用默认表情，或替换对应图片。" }}
            支持 PNG、JPG、WebP，自动适配 320 × 240。开始生成时上传至智能公元。
          </p>
        </section>
        <section v-if="!firmware && languages.length > 1" class="vc-section">
          <label class="vc-label">语言</label>
          <div class="vc-tabs">
            <button
              v-for="lang in languages"
              :key="lang"
              type="button"
              class="vc-tab"
              :class="{ active: language === lang }"
              :disabled="locked"
              @click="switchLanguage(lang)"
            >
              {{ langLabel(lang) }}
            </button>
          </div>
        </section>

        <section v-if="editable('wakeupWord')" ref="wakeInputs" class="vc-section">
          <div class="face-head">
            <span>唤醒词 <small>{{ wakeWords.length }} / {{ maxWords }}</small></span>
            <div class="face-actions">
              <button type="button" class="face-add" :disabled="locked || wakeWords.length >= maxWords" @click="addWakeField('word')">
                ＋ 添加唤醒词
              </button>
            </div>
          </div>
          <div class="vc-options">
            <button
              v-for="word in group?.wakeWords || []"
              :key="word"
              type="button"
              class="vc-option"
              :class="{ active: wakeIndex(word) >= 0 }"
              :aria-pressed="wakeIndex(word) >= 0"
              :disabled="locked || (presetsFull && wakeIndex(word) < 0)"
              @click="chooseWake(word)"
            >
              {{ word }}
            </button>
          </div>
          <div v-for="(_, i) in wakeWords" :key="i" class="vc-wake-row">
            <input v-model="wakeWords[i]" class="vc-input" :disabled="locked" :aria-label="`唤醒词 ${i + 1}`"
              :placeholder="group?.wakeWords[i] || '请输入唤醒词'" @input="errors = []" />
            <button type="button" class="vc-remove" :aria-label="`删除唤醒词 ${i + 1}`"
              :disabled="locked || (wakeWords.length === 1 && (!firmware || defaultsWords.length > 0))"
              @click="wakeWords.splice(i, 1); errors = []">删除</button>
          </div>
          <p class="vc-hint" v-if="maxWords > 1">候选词可多选，也可以自行填写。说出任意一条即可唤醒设备。</p>
          <p class="vc-hint" v-else>免唤醒命令已占用其他名额，当前可设置 {{ maxWords }} 条唤醒词。</p>
          <p v-if="language === 'en'" class="vc-hint">
            建议用 2–4 个常见单词、4–6 个音节，避免拼音、问候语和叠词。
            {{ isCi ? "CI 系列自动转为全大写，用短横线连接。" : "SU 系列用空格分词。" }}
            <span v-if="!keepWords && !sameList(formattedWords, wakeWords)">将使用 {{ formattedWords.join('、') }}</span>
          </p>
          <p v-else class="vc-hint">
            {{
              language === "cn"
                ? "建议用 4–6 个汉字，不能含数字和标点。"
                : "请用所选语言填写，不能含中文和数字。"
            }}
          </p>
        </section>

        <section v-if="editable('wakeupSensitive')" class="vc-section">
          <div class="vc-label">唤醒灵敏度</div>
          <div class="vc-tabs" role="group" aria-label="唤醒灵敏度">
            <button v-for="(label, value) in sensitivityLabels" :key="value" type="button" class="vc-tab vc-sensitivity"
              :disabled="locked" :class="{ active: wakeupSensitive === value }" :aria-pressed="wakeupSensitive === value"
              @click="wakeupSensitive = value; errors = []">{{ label }}</button>
          </div>
          <p class="vc-hint">不易唤醒时可调高，频繁误唤醒时可调低。</p>
        </section>

        <section v-if="editable('wakeReplies')" ref="replyInputs" class="vc-section">
          <div class="face-head">
            <span>唤醒回复 <small>{{ wakeReplies.length }} / {{ maxReplies }}</small></span>
            <div class="face-actions">
              <button type="button" class="face-add" :disabled="locked || wakeReplies.length >= maxReplies" @click="addWakeField('reply')">
                ＋ 添加回复
              </button>
            </div>
          </div>
          <div v-for="(_, i) in wakeReplies" :key="i" class="vc-wake-row">
            <input v-model="wakeReplies[i]" class="vc-input" :disabled="locked" :aria-label="`唤醒回复 ${i + 1}`"
              maxlength="500" :placeholder="group?.wakeReplies?.[i] || '请输入设备唤醒后说的话'" @input="errors = []" />
            <button type="button" class="vc-remove" :disabled="locked" :aria-label="`删除唤醒回复 ${i + 1}`"
              @click="wakeReplies.splice(i, 1); errors = []">删除</button>
          </div>
          <p class="vc-hint">{{ wakeReplies.length ? '每行填写一句，不含数字或竖线。删除全部回复后，设备唤醒时不播报。' : '当前唤醒时不回复。' }}</p>
        </section>

        <section v-if="editable('speaker')" class="vc-section">
          <label class="vc-label">
            音色
            <span class="vc-count">（{{ speakers.length }} 个，来自模组发音人库）</span>
          </label>
          <div class="vc-speakers">
            <div
              v-for="item in speakers"
              :key="item.pinyin"
              class="vc-speaker"
              :class="{ active: speaker === item.pinyin }"
              @click="chooseSpeaker(item.pinyin)"
            >
              <div class="vc-speaker-main">
                <strong>{{ item.name }}</strong>
                <span v-if="item.type" class="vc-speaker-type">{{ item.type }}</span>
              </div>
              <button
                type="button"
                class="vc-play"
                :aria-pressed="playing === item.pinyin"
                :title="playing === item.pinyin ? '暂停试听' : '试听'"
                @click.stop="playPreview(item)"
              >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                  <path v-if="playing === item.pinyin" d="M2 1h3v10H2zM7 1h3v10H7z" />
                  <path v-else d="M3 1v10l8-5z" />
                </svg>
              </button>
            </div>
          </div>
        </section>

        <section v-if="editable('volume')" class="vc-section">
          <div class="vc-volume">
            <label for="vc-volume">播报音量</label>
            <input
              id="vc-volume"
              v-model.number="volume"
              type="range"
              min="0"
              max="100"
              step="1"
              :aria-valuetext="volume === 0 ? '静音' : `${volume}%`"
              :disabled="locked"
            />
            <output for="vc-volume">{{ volume }}%</output>
          </div>
          <p class="vc-hint">
            {{ volume === 0 ? "已静音，试听和固件播报都将无声。" : "此音量会写入固件，音色试听也会同步调整。" }}
          </p>
        </section>

        <section v-if="editable('welcome')" class="vc-section">
          <label class="vc-label">开机播报</label>
          <div class="vc-options">
            <button
              v-for="text in group?.welcomes || []"
              :key="text"
              type="button"
              class="vc-option"
              :class="{ active: welcome === text }"
              @click="chooseWelcome(text)"
            >
              {{ text }}
            </button>
          </div>
          <input v-model="welcome" class="vc-input" :placeholder="firmware && !options?.defaults?.welcome ? '未启用，可保留为空' : '设备开机时播报的话'" @input="errors = []" />
          <p class="vc-hint">最多 60 个字符，不能含竖线。</p>
        </section>

        <details v-if="firmware?.commands.length" class="vc-section template-details">
          <summary>语音命令 <span class="vc-count">{{ templateCommands.length }} 组 · {{ editable('commands') ? '可修改' : '固定' }}</span></summary>
          <p v-if="editable('commands')" class="face-help">同一动作的多个命令词用竖线 | 分隔。每组命令词和回复各限 200 个字符，回复可留空。</p>
          <div class="template-commands">
            <div v-for="(command, index) in templateCommands" :key="command.action" class="template-command">
              <div class="face-head">
                <strong>{{ command.action }}</strong>
                <div v-if="commandChanged(index)" class="face-actions">
                  <button type="button" :disabled="locked" @click="restoreCommand(index)">恢复原命令</button>
                </div>
              </div>
              <div class="template-inputs">
                <label>命令词
                  <input v-model="command.words" class="vc-input" maxlength="200" :disabled="locked || !editable('commands')" :aria-label="`${command.action} 命令词`" @input="errors = []" />
                </label>
                <label>回复
                  <input v-model="command.reply" class="vc-input" maxlength="200" placeholder="无回复" :disabled="locked || !editable('commands')" :aria-label="`${command.action} 回复`" @input="errors = []" />
                </label>
              </div>
            </div>
          </div>
        </details>
        <details v-if="firmware?.images.length" class="vc-section template-details">
          <summary>屏幕图片 <span class="vc-count">{{ firmware.images.length }} 张 · {{ editable('images') ? `已替换 ${templateImages.size} 张` : '固定' }}</span></summary>
          <p v-if="editable('images')" class="face-help">未替换的图片沿用模板。请选择 320 × 240 的 PNG 图片，每张不超过 400 KB。点击“开始生成”时提交替换图。</p>
          <input v-if="editable('images')" ref="imagePicker" type="file" accept="image/png" hidden @change="replaceImage(($event.target as HTMLInputElement).files?.[0])" />
          <div class="faces template-images">
            <div v-for="(image, index) in firmware.images" :key="image.title" class="face">
              <img v-if="templateImages.has(image.title)" :src="templateImages.get(image.title)" :alt="`${image.title} 替换预览`" />
              <div v-else class="template-original">原图 {{ index + 1 }}</div>
              <div class="face-info">
                <strong>{{ image.title }}</strong>
                <p class="vc-hint">{{ image.width }} × {{ image.height }}</p>
                <div v-if="editable('images')" class="face-actions">
                  <button type="button" :disabled="locked" :aria-label="`替换 ${image.title}`" @click="pickReplacement(image.title)">换图</button>
                  <button v-if="templateImages.has(image.title)" type="button" :disabled="locked" @click="templateImages.delete(image.title); errors = []">恢复原图</button>
                </div>
              </div>
            </div>
          </div>
        </details>
      </div>
      <p v-if="errors.length" role="alert" class="vc-error">{{ errors.join("；") }}</p>

      <footer class="vc-actions">
        <button type="button" class="vc-btn" :disabled="busy" @click="cancel">取消</button>
        <button type="button" class="vc-btn primary" :disabled="locked" @click="submit">
          {{ uploading ? "正在上传表情…" : reading ? "处理图片中…" : busy ? "提交中…" : "开始生成" }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.template-info,
.template-details {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.template-info {
  background: var(--accent-light);
}
.template-info .face-head {
  flex-wrap: wrap;
}
.template-info small,
.template-details .vc-count {
  margin-left: 6px;
}
.template-fixed {
  display: flex;
  flex-wrap: wrap;
  margin: 12px 0 0;
  gap: 10px 24px;
}
.template-fixed dt,
.template-inputs label {
  color: var(--text-secondary);
  font-size: 12px;
}
.template-fixed dd {
  margin: 4px 0 0;
}
.template-details summary {
  cursor: pointer;
  font-weight: 600;
}
.template-command {
  border-top: 1px solid var(--border);
  margin-top: 12px;
  padding-top: 12px;
}
.template-inputs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 10px;
}
.template-inputs .vc-input {
  box-sizing: border-box;
  margin-top: 4px;
}
.template-inputs .vc-input:disabled {
  color: var(--text-secondary);
}
.template-images {
  margin-top: 10px;
}
.template-images img,
.template-original {
  width: 76px;
  aspect-ratio: 4/3;
  object-fit: contain;
  border-radius: 6px;
}
.template-original {
  display: grid;
  place-items: center;
  color: var(--text-secondary);
  font-size: 12px;
  background: var(--accent-light);
}
.face-head,
.face-actions,
.face {
  display: flex;
  align-items: center;
  gap: 10px;
}
.face-head {
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
}
.face-actions button,
.face-delete {
  border: 0;
  background: none;
  color: var(--accent);
  cursor: pointer;
  padding: 3px 0;
  font-size: 12px;
}
.face-actions button.face-add {
  padding: 5px 10px;
  border: 1px solid var(--accent);
  border-radius: 7px;
}
.face-actions button.face-add:hover:not(:disabled) {
  background: var(--accent-light);
}
.face-actions button:not(.face-add):hover:not(:disabled) {
  text-decoration: underline;
}
.face-head small,
.face-help {
  font-weight: 400;
  color: var(--text-secondary);
  font-size: 12px;
}
.face-help {
  margin: 8px 0 0;
  line-height: 1.6;
}
.faces {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  border-radius: 10px;
}
.faces.dragging {
  outline: 2px dashed var(--accent);
}
.face {
  position: relative;
  padding: 7px;
  border: 1px solid var(--border);
  border-radius: 10px;
}
.face-pick {
  border: 0;
  padding: 0;
  background: none;
  cursor: pointer;
}
.face-pick img {
  display: block;
  width: 78px;
  aspect-ratio: 4/3;
  object-fit: contain;
  border-radius: 6px;
}
.face-info {
  min-width: 0;
  flex: 1;
  font-size: 13px;
}
.face-info input {
  width: calc(100% - 26px);
  background: transparent;
  color: var(--text);
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  padding: 3px;
  border-radius: 4px;
}
.face-info input:hover,
.face-info input:focus {
  border-color: var(--border);
}
.face-delete {
  position: absolute;
  top: 4px;
  right: 4px;
  color: var(--text-secondary);
  width: 26px;
  height: 26px;
  font-size: 18px;
  padding: 0;
}
.face-delete:hover:not(:disabled) {
  color: var(--danger);
}
.face-actions button:disabled,
.face-delete:disabled {
  opacity: 0.4;
  cursor: default;
}
@media (max-width: 580px) {
  .face {
    flex-direction: column;
    gap: 4px;
  }
  .face-info {
    width: 100%;
    text-align: center;
  }
  .face-info input {
    text-align: center;
    width: 100%;
    box-sizing: border-box;
  }
  .face-actions {
    gap: 6px;
    justify-content: center;
  }
  .face-pick img {
    width: 66px;
  }
  .face-head {
    flex-wrap: wrap;
    gap: 4px;
  }
}

.vc-mask {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 17, 23, 0.55);
}

.vc-card {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 720px;
  max-height: 88vh;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-lg);
}

.vc-card button {
  font-family: inherit;
}

.vc-card button:focus-visible,
.vc-volume input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.vc-head {
  padding: 18px 22px 8px;
}

.vc-head h3 {
  margin: 0 0 6px;
  font-size: 17px;
}

.vc-head p {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.vc-chip {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  font-size: 12px;
}

.vc-body {
  overflow-y: auto;
  padding: 4px 22px 8px;
}

.vc-section {
  margin: 14px 0;
}

.vc-label {
  display: block;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
}

.vc-count {
  font-weight: 400;
  color: var(--text-secondary);
}

.vc-tabs,
.vc-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.vc-tab,
.vc-option {
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
}

.vc-tab:hover,
.vc-option:hover,
.vc-speaker:hover {
  border-color: var(--accent);
}

.vc-tab.active,
.vc-option.active,
.vc-speaker.active {
  border-color: var(--accent);
  background: var(--accent-light);
  color: var(--accent);
}

.vc-input {
  box-sizing: border-box;
  width: 100%;
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
  outline: none;
}

.vc-input:focus {
  border-color: var(--accent);
}

.vc-wake-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.vc-wake-row .vc-input {
  min-width: 0;
  margin-top: 0;
}
.vc-remove {
  flex: none;
  padding: 8px 4px;
  font-size: 13px;
  border: none;
  color: var(--text-secondary);
  background: none;
  cursor: pointer;
}
.vc-remove:hover:not(:disabled) {
  color: var(--danger);
}
.vc-remove:disabled,
.vc-option:disabled,
.vc-tab:disabled {
  opacity: 0.45;
  cursor: default;
}
.vc-sensitivity {
  min-width: 58px;
}

.vc-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.vc-volume {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  font-weight: 600;
}

.vc-volume input {
  flex: 1;
  min-width: 0;
  margin: 0;
  accent-color: var(--accent);
}

.vc-volume output {
  min-width: 5ch;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.vc-speakers {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 8px;
}

.vc-speaker {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  cursor: pointer;
}

.vc-speaker-main {
  min-width: 0;
}

.vc-speaker-main strong {
  font-size: 13px;
}

.vc-speaker-type {
  display: block;
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-secondary);
}

.vc-play {
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: var(--bg);
  color: inherit;
  cursor: pointer;
}

.vc-play:hover,
.vc-play[aria-pressed="true"] {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--bg);
}

.vc-error {
  flex-shrink: 0;
  margin: 8px 20px;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(220, 38, 38, 0.1);
  color: var(--danger, #dc2626);
  font-size: 13px;
}

.vc-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 14px 22px 18px;
  border-top: 1px solid var(--border);
}

.vc-btn {
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, opacity 0.15s;
}

.vc-btn:not(.primary):hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.vc-btn.primary {
  border-color: var(--text);
  background: var(--text);
  color: var(--bg);
}

.vc-btn.primary:hover:not(:disabled) {
  opacity: 0.86;
}

.vc-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
