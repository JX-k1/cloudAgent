<script setup lang="ts">
import type { ChatAttachment } from "@/types";

defineProps<{ attachments?: ChatAttachment[] | null }>();

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
</script>

<template>
  <div v-if="Array.isArray(attachments) && attachments.length" class="msg-attachments">
    <template v-for="file in attachments" :key="file.id">
      <a
        v-if="file.kind === 'image'"
        class="msg-image"
        :href="file.url"
        target="_blank"
        rel="noopener noreferrer"
        :title="file.name"
      >
        <img :src="file.url" :alt="file.name" loading="lazy" />
      </a>
      <a
        v-else
        class="msg-file"
        :href="file.url"
        :download="file.name"
        target="_blank"
        rel="noopener noreferrer"
        :title="`下载 ${file.name}`"
      >
        <span class="msg-file-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 3 14 8 19 8"></polyline>
          </svg>
        </span>
        <span class="msg-file-info">
          <span class="msg-file-name">{{ file.name }}</span>
          <span class="msg-file-size">{{ formatSize(file.size) }}</span>
        </span>
      </a>
    </template>
  </div>
</template>
