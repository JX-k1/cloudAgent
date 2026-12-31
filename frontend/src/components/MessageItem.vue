<script setup lang="ts">
import { downloadFirmware, isPlatformFirmware } from "@/api/software";
import MessageAttachments from "./MessageAttachments.vue";
import SmartPiAgent from "./SmartPiAgent.vue";
import { computed, ref, watch } from "vue";
import { renderMarkdown } from "@/utils/markdown";
import { copyText } from "@/utils/clipboard";
import type { ChatAttachment, FeedbackEntry, ThinkingEntry } from "@/types";

const props = defineProps<{
  role: "user" | "assistant";
  content: string;
  /** 用户消息携带的附件（图片 / 文件） */
  attachments?: ChatAttachment[];
  messageId?: number;
  feedback?: FeedbackEntry;
  streaming?: boolean;
  firmwareLink?: string;
  firmwareTaskId?: string;
  showAgent?: boolean;
  /** 生成中阶段提示，例如“正在生成需求简报…” */
  pendingText?: string;
  /** 思考过程（工具调用等内部动作），执行中默认展开、结束后收起 */
  thinking?: ThinkingEntry[];
  thinkingActive?: boolean;
}>();

const emit = defineEmits<{ rate: [rating: number]; copied: [] }>();

const html = computed(() => renderMarkdown(props.content));
const liked = computed(() => props.feedback?.rating === 1);
const disliked = computed(() => props.feedback?.rating === -1);
const thinkingOpen = ref(false);
let thinkingWasActive = false;

// 执行中展开、结束后收起；用户手动展开/收起后不强行覆盖（直到状态再次变化）
watch(
  () => props.thinkingActive,
  (active) => {
    if (active) {
      thinkingOpen.value = true;
      thinkingWasActive = true;
    } else if (thinkingWasActive) {
      thinkingOpen.value = false;
      thinkingWasActive = false;
    }
  },
  { immediate: true },
);

const thinkingHeadline = computed(() => {
  const list = props.thinking || [];
  return list.length ? list[list.length - 1].detail : "";
});

const downloadStatus = ref("");
const directDownload = ref(false);
async function onFirmwareClick(event: MouseEvent) {
  if (directDownload.value || !props.firmwareTaskId || !isPlatformFirmware(props.firmwareLink || "")) return;
  event.preventDefault();
  if (downloadStatus.value) return;
  try {
    await downloadFirmware(props.firmwareTaskId, text => { downloadStatus.value = text; });
  } catch {
    directDownload.value = true;
  } finally {
    downloadStatus.value = "";
  }
}

const firmwareFile = computed(() => {
  const link = props.firmwareLink;
  if (!link) return "";
  if (isPlatformFirmware(link)) return "语音固件包";
  try {
    const url = new URL(link, window.location.origin);
    return decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "") || "firmware.bin";
  } catch {
    return "firmware.bin";
  }
});

async function onContentClick(e: MouseEvent) {
  const btn = (e.target as HTMLElement).closest("[data-copy-code]") as HTMLElement | null;
  if (!btn) return;
  const codeEl = btn.closest(".code-block")?.querySelector("code");
  if (!codeEl) return;
  const ok = await copyText(codeEl.textContent || "");
  if (ok) {
    btn.textContent = "已复制";
    btn.classList.add("copied");
    setTimeout(() => {
      btn.textContent = "复制";
      btn.classList.remove("copied");
    }, 1500);
  }
}

async function copyMessage() {
  const ok = await copyText(props.content);
  if (ok) emit("copied");
}
</script>

<template>
  <div class="message" :class="role">
    <!-- <div class="role">{{ label }}</div> -->
    <section
      v-if="role === 'assistant' && thinking && thinking.length"
      class="thinking-block assistant-thinking"
      :class="[thinkingActive ? 'running' : 'completed', { open: thinkingOpen }]"
    >
      <button
        class="thinking-head"
        type="button"
        :aria-expanded="thinkingOpen"
        @click="thinkingOpen = !thinkingOpen"
      >
        <svg
          class="thinking-chevron"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <polyline points="9 6 15 12 9 18"></polyline>
        </svg>
        <span v-if="thinkingActive" class="thinking-pulse" aria-hidden="true"></span>
        <span class="thinking-label">{{ thinkingActive ? "正在思考" : "已完成思考" }}</span>
        <span v-if="thinkingHeadline" class="thinking-headline">{{ thinkingHeadline }}</span>
        <span class="thinking-count">{{ thinking.length }} 步</span>
      </button>
      <div class="thinking-body">
        <div class="thinking-body-inner">
          <ol class="thinking-steps">
            <li v-for="(entry, i) in thinking" :key="i" class="thinking-step">
              <span class="thinking-dot" aria-hidden="true"></span>
              <span class="thinking-step-text">{{ entry.detail }}</span>
              <span v-if="entry.kind === 'tool'" class="thinking-step-name">工具</span>
            </li>
          </ol>
        </div>
      </div>
    </section>

    <!-- 用户消息的附件：图片点开看原图，其他文件点开下载 -->
    <MessageAttachments :attachments="attachments" :class="role" />

    <div
      v-if="content || !(thinking && thinking.length)"
      class="content"
      @click="onContentClick"
    >
      <div
        v-if="streaming && !content && !(thinking && thinking.length)"
        class="typing-wrap"
        role="status"
        aria-live="polite"
      >
        <div class="typing-indicator"><span></span><span></span><span></span></div>
        <span v-if="pendingText" class="typing-text">{{ pendingText }}</span>
      </div>
      <div v-else v-html="html"></div>
    </div>

    <a
      v-if="firmwareLink && role === 'assistant'"
      class="firmware-card"
      :href="firmwareLink"
      @click="onFirmwareClick"
      target="_blank"
      rel="noopener noreferrer"
      :aria-label="`下载固件 ${firmwareFile}`"
    >
      <span class="firmware-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
          <rect x="7.5" y="7.5" width="9" height="9" rx="2"></rect>
          <path d="M9.5 2.5v3M14.5 2.5v3M9.5 18.5v3M14.5 18.5v3M2.5 9.5h3M2.5 14.5h3M18.5 9.5h3M18.5 14.5h3"></path>
        </svg>
      </span>
      <span class="firmware-info">
        <span class="firmware-title">固件已生成</span>
        <span class="firmware-file">{{ firmwareFile }}</span>
      </span>
      <span class="firmware-action">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        {{ downloadStatus || (directDownload ? "改用平台链接下载" : "下载固件") }}
      </span>
    </a>

    <SmartPiAgent
      v-if="role === 'assistant' && firmwareTaskId && showAgent"
      :key="firmwareTaskId"
      :task-id="firmwareTaskId"
      chat
    />

    <div v-if="role === 'assistant' && messageId" class="msg-actions">
      <button title="复制" @click="copyMessage">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
        </svg>
        复制
      </button>
      <button title="点赞" :class="{ liked }" @click="emit('rate', liked ? 0 : 1)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path
            d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3H14z"
          ></path>
        </svg>
      </button>
      <button title="点踩" :class="{ disliked }" @click="emit('rate', disliked ? 0 : -1)">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path
            d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3H10z"
          ></path>
        </svg>
      </button>
    </div>
  </div>
</template>

<style scoped>
.typing-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.typing-text {
  font-size: 13px;
  color: var(--text-secondary);
}
</style>
