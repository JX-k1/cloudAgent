<script setup lang="ts">
import { formatBytes, type DraftAttachment } from "@/composables/useChatAttachments";

defineProps<{ drafts: DraftAttachment[] }>();
const emit = defineEmits<{ retry: [key: string]; remove: [key: string] }>();
</script>

<template>
  <div v-if="drafts.length" class="composer-attachments">
    <div
      v-for="draft in drafts"
      :key="draft.key"
      class="attachment-chip"
      :class="[draft.kind, draft.status]"
      :title="draft.error || draft.name"
    >
      <img
        v-if="draft.kind === 'image' && draft.attachment"
        class="attachment-thumb"
        :src="draft.attachment.url"
        :alt="draft.name"
      />
      <span v-else-if="draft.kind === 'image'" class="attachment-thumb is-empty">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2"></rect>
          <circle cx="8.5" cy="9.5" r="1.5"></circle>
          <path d="m5 17 4.5-4.5 3 3L16 12l3 3"></path>
        </svg>
      </span>
      <span v-else class="attachment-file">
        <span class="attachment-file-name">{{ draft.name }}</span>
        <span class="attachment-file-size">{{ formatBytes(draft.size) }}</span>
      </span>

      <span v-if="draft.status === 'uploading'" class="attachment-progress">
        {{ draft.progress > 0 ? `${draft.progress}%` : "上传中" }}
      </span>
      <button
        v-if="draft.status === 'error'"
        class="attachment-retry"
        type="button"
        @click.stop="emit('retry', draft.key)"
      >
        重试
      </button>
      <button
        class="attachment-remove"
        type="button"
        :aria-label="`移除 ${draft.name}`"
        @click.stop="emit('remove', draft.key)"
      >
        ×
      </button>
    </div>
  </div>
</template>
