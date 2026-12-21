<script setup lang="ts">
defineProps<{ sheets?: number }>();
</script>

<template>
  <div v-if="sheets && sheets > 1" class="schematic-hint" role="status">
    <strong>共 {{ sheets }} 张原理图</strong>
    <span>向下滚动查看全部 ↓</span>
  </div>
</template>

<style scoped>
.schematic-hint {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 12px;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--accent-light);
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
}

.schematic-hint strong {
  color: var(--accent);
}
</style>
