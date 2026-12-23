<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type {
  VoiceLanguageOptions,
  VoiceOptions,
  VoicePreference,
  VoiceSpeakerOption,
} from "@/types";

const props = defineProps<{
  open: boolean;
  options: VoiceOptions | null;
  busy?: boolean;
}>();

const emit = defineEmits<{
  submit: [voice: VoicePreference];
  cancel: [];
}>();

const language = ref("cn");
const wake = ref("");
const isCi = computed(() => props.options?.module?.family === "qytl");
const formattedWake = computed(() => {
  const text = wake.value.trim();
  if (language.value !== "en") return text;
  const words = text.replace(/[ -]+/g, " ");
  return isCi.value ? words.toUpperCase().replace(/ /g, "-") : words;
});
const welcome = ref("");
const speaker = ref("");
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
const group = computed<VoiceLanguageOptions | null>(
  () => groups.value[language.value] ?? null,
);
const speakers = computed(() => group.value?.speakers ?? []);
const selectedSpeaker = computed<VoiceSpeakerOption | null>(
  () => speakers.value.find((item) => item.pinyin === speaker.value) ?? null,
);

let audio: HTMLAudioElement | null = null;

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
  const defaults = props.options?.defaults;
  const defaultLanguage = props.options?.defaultLanguage || languages.value[0] || "cn";
  language.value = defaults?.language || defaultLanguage;
  const g = groups.value[language.value];
  wake.value = defaults?.wakeupWord || g?.wakeWords[0] || "";
  welcome.value = defaults?.welcome || g?.welcomes[0] || "";
  speaker.value = defaults?.speaker || g?.speakers[0]?.pinyin || "";
  errors.value = [];
  stopAudio();
}

watch(
  () => [props.open, props.options],
  (next: unknown[]) => {
    if (!next[0]) {
      stopAudio();
      return;
    }
    resetToDefaults();
  },
  { immediate: true },
);

function switchLanguage(value: string) {
  const g = groups.value[value];
  language.value = value;
  wake.value = g?.wakeWords[0] || "";
  welcome.value = g?.welcomes[0] || "";
  speaker.value = g?.speakers[0]?.pinyin || "";
  errors.value = [];
  stopAudio();
}

function chooseWake(word: string) {
  wake.value = word;
  errors.value = [];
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

function validate(): boolean {
  const list: string[] = [];
  const wakeText = wake.value.trim();
  if (!wakeText) list.push("请填写唤醒词");
  else if (/[0-9０-９]/.test(wakeText)) list.push("唤醒词不能含数字");
  else if (language.value === "cn") {
    if (WAKE_PUNCT_RE.test(wakeText)) list.push("唤醒词不能含标点或空格");
    else if (!/^[\u4e00-\u9fff]+$/.test(wakeText)) list.push("中文唤醒词必须是纯汉字");
    else if (wakeText.length < 2 || wakeText.length > 10) list.push("唤醒词长度请在 2-10 个字之间");
  } else if (/[\u4e00-\u9fff]/.test(wakeText)) {
    list.push(`${language.value} 唤醒词不能含中文`);
  } else if (language.value === "en" && !/^[A-Za-z]+(?:[ -]+[A-Za-z]+)*$/.test(wakeText)) {
    list.push("英文唤醒词只能用英文字母、空格和短横线");
  } else if (formattedWake.value.length > 20) {
    list.push("唤醒词不要超过 20 个字符");
  }

  if (!speaker.value) list.push("请选择音色");
  else if (!speakers.value.some((item) => item.pinyin === speaker.value)) {
    list.push("请选择该模组支持的音色");
  }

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

  errors.value = list;
  return list.length === 0;
}

function submit() {
  if (props.busy || !validate()) return;
  stopAudio();
  emit("submit", {
    language: language.value,
    wakeupWord: formattedWake.value,
    speaker: speaker.value,
    welcome: welcome.value.trim(),
    speakerName: selectedSpeaker.value?.name,
  });
}

function cancel() {
  stopAudio();
  emit("cancel");
}

onBeforeUnmount(stopAudio);
</script>

<template>
  <div v-if="open" class="vc-mask" @click.self="cancel">
    <div class="vc-card" role="dialog" aria-modal="true" aria-label="语音配置">
      <header class="vc-head">
        <h3>生成固件前，先确定语音</h3>
        <p v-if="options?.module">
          模组 <b>{{ options.module.name }}</b>
          <span class="vc-chip">{{ options.module.chipType }}</span>
        </p>
      </header>

      <div class="vc-body">
        <section v-if="languages.length > 1" class="vc-section">
          <label class="vc-label">语言</label>
          <div class="vc-tabs">
            <button
              v-for="lang in languages"
              :key="lang"
              type="button"
              class="vc-tab"
              :class="{ active: language === lang }"
              @click="switchLanguage(lang)"
            >
              {{ langLabel(lang) }}
            </button>
          </div>
        </section>

        <section class="vc-section">
          <label class="vc-label">唤醒词</label>
          <div class="vc-options">
            <button
              v-for="word in group?.wakeWords || []"
              :key="word"
              type="button"
              class="vc-option"
              :class="{ active: wake === word }"
              @click="chooseWake(word)"
            >
              {{ word }}
            </button>
          </div>
          <input
            v-model="wake"
            class="vc-input"
            :placeholder="group?.wakeWords[0] || '请输入唤醒词'"
            @input="errors = []"
          />
          <p v-if="language === 'en'" class="vc-hint">
            建议用 2–4 个常见单词、4–6 个音节，避免拼音、问候语和叠词。
            {{ isCi ? "CI 系列自动转为全大写，用短横线连接。" : "SU 系列用空格分词。" }}
            <span v-if="formattedWake !== wake.trim()">将使用 {{ formattedWake }}</span>
          </p>
          <p v-else class="vc-hint">
            {{ language === "cn"
              ? "建议用 4–6 个汉字，不能含数字和标点。"
              : "可直接手动填写；不能含中文和数字。" }}
          </p>
        </section>

        <section class="vc-section">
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
                :title="playing === item.pinyin ? '暂停试听' : '试听'"
                @click.stop="playPreview(item)"
              >
                {{ playing === item.pinyin ? "⏸" : "▶" }}
              </button>
            </div>
          </div>
        </section>

        <section class="vc-section">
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
          <input
            v-model="welcome"
            class="vc-input"
            placeholder="设备开机时播报的话"
            @input="errors = []"
          />
          <p class="vc-hint">最多 60 个字符，不能含竖线。</p>
        </section>

      </div>
      <p v-if="errors.length" role="alert" class="vc-error">{{ errors.join("；") }}</p>

      <footer class="vc-actions">
        <button type="button" class="vc-btn" :disabled="busy" @click="cancel">取消</button>
        <button type="button" class="vc-btn primary" :disabled="busy" @click="submit">
          {{ busy ? "提交中…" : "开始生成" }}
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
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
  background: transparent;
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
}

.vc-tab.active,
.vc-option.active {
  border-color: var(--primary, #4f7cff);
  color: var(--primary, #4f7cff);
  background: color-mix(in srgb, var(--primary, #4f7cff) 12%, transparent);
}

.vc-input {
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
  border-color: var(--primary, #4f7cff);
}

.vc-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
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

.vc-speaker.active {
  border-color: var(--primary, #4f7cff);
  background: color-mix(in srgb, var(--primary, #4f7cff) 10%, transparent);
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
  flex: none;
  width: 26px;
  height: 26px;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: transparent;
  color: var(--text);
  font-size: 11px;
  cursor: pointer;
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
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
}

.vc-btn.primary {
  border-color: var(--primary, #4f7cff);
  background: var(--primary, #4f7cff);
  color: #fff;
}

.vc-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
