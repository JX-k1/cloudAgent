<script setup lang="ts">
import { ref } from "vue";
import type { DesignRecord } from "@/api/hardware";

defineProps<{
  sections: { label: string; text: string }[];
  records?: DesignRecord[];
}>();
const collapsed = ref(false);
const selected = ref(0);
</script>

<template>
  <section class="context-panel" :class="{ collapsed }">
    <button type="button" class="context-toggle" :aria-expanded="!collapsed"
      :aria-label="collapsed ? '展开设计信息' : '收起设计信息'" @click="collapsed = !collapsed">
      <span v-if="collapsed">展开设计信息</span>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
    <div v-show="!collapsed">
      <div class="context-tabs">
        <button v-for="(item, i) in sections" :key="item.label" type="button"
          :aria-pressed="selected === i" @click="selected = i">{{ item.label }}</button>
        <button v-if="records" type="button" :aria-pressed="selected === -1"
          @click="selected = -1">设计记录</button>
      </div>
      <div :key="selected" class="context-scroll" tabindex="0">
        <template v-if="selected === -1">
          <p v-if="!records?.length">暂无设计记录</p>
          <article v-for="(item, index) in records" :key="index">
            <small>v{{ item.revision }} · {{ item.answer ? '问答' : '已保存' }} · {{ item.createdAt }}</small>
            <p>{{ item.title }}</p>
            <p v-if="item.answer">{{ item.answer }}</p>
          </article>
        </template>
        <p v-else>{{ sections[selected]?.text || "暂无需求描述" }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.context-panel {
  position: relative;
  margin: 26px auto 0;
  border-radius: 18px;
  background: var(--el-fill-color-light);
  filter: drop-shadow(0 4px 10px rgb(15 23 42 / 12%));
  padding: 10px 14px;
  text-align: left;
}
button {
  background: transparent;
  border: 0;
  color: var(--el-text-color-secondary);
  cursor: pointer;
  font: inherit;
  padding: 6px 10px;
  border-radius: 10px;
}
.context-toggle { display: flex; align-items: center; justify-content: center; gap: 6px; }
.context-panel:not(.collapsed) .context-toggle {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  width: 60px;
  height: 32px;
}
.context-panel:not(.collapsed) .context-toggle::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0 -10px -2px;
  background: var(--el-fill-color-light);
  clip-path: path("M0 32 C7 32 10 29 11 23 C13 7 22 0 40 0 C58 0 67 7 69 23 C70 29 73 32 80 32 V34 H0 Z");
}
.collapsed { width: fit-content; margin-top: 0; padding: 4px; border-radius: 24px; }
.collapsed svg { transform: rotate(180deg); }
.context-tabs { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 8px; }
button:hover, button[aria-pressed="true"] { color: var(--el-color-primary); }
button[aria-pressed="true"] { background: var(--el-bg-color); }
.context-scroll {
  max-height: min(28vh, 300px);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 10px;
  color: var(--el-text-color-primary);
  font-size: 13px;
  line-height: 1.65;
}
p { margin: 5px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
small { color: var(--el-text-color-secondary); }
article + article { margin-top: 14px; }
</style>
