<script setup lang="ts">
defineProps<{
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "danger";
}>();

const emit = defineEmits<{ confirm: []; cancel: [] }>();
</script>

<template>
  <div v-if="open" class="cd-mask" @click.self="emit('cancel')">
    <div class="cd-card" role="dialog" aria-modal="true" :aria-label="title">
      <h3>{{ title }}</h3>
      <p>{{ message }}</p>
      <div class="cd-actions">
        <button class="cd-btn" type="button" @click="emit('cancel')">
          {{ cancelLabel || "取消" }}
        </button>
        <button
          class="cd-btn primary"
          :class="{ danger: tone === 'danger' }"
          type="button"
          @click="emit('confirm')"
        >
          {{ confirmLabel || "确定" }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cd-mask {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 17, 23, 0.5);
}

.cd-card {
  width: 100%;
  max-width: 440px;
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow-lg);
}

.cd-card h3 {
  margin: 0 0 8px;
  font-size: 16px;
}

.cd-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.8;
  color: var(--text-secondary);
}

.cd-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

.cd-btn {
  padding: 8px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
  cursor: pointer;
}

.cd-btn.primary {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.cd-btn.primary.danger {
  border-color: var(--danger);
  background: var(--danger);
}
</style>
