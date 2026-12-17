<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useModelStore } from "@/stores/models";
import type { UserModelScope } from "@/api/models";

const props = withDefaults(
  defineProps<{
    /** 模型用途：chat=对话，hardware=硬件设计，eda=工程问答 */
    scope: UserModelScope;
    /** 覆盖默认标题（默认取后台配置的场景名，如「对话」「硬件设计」） */
    label?: string;
    disabled?: boolean;
    /** 紧凑模式：对话输入区、硬件面板等空间有限的位置 */
    compact?: boolean;
  }>(),
  { label: "", disabled: false, compact: false },
);

const store = useModelStore();
const selectEl = ref<HTMLSelectElement | null>(null);

const options = computed(() => store.optionsFor(props.scope));
const saving = computed(() => store.saving === props.scope);
const locked = computed(
  () => props.disabled || store.loading || saving.value || !options.value,
);
const title = computed(() => {
  const label = props.label || options.value?.label || "模型";
  const active = store.activeFor(props.scope);
  return active.followsDefault
    ? `${label}：${active.label}（场景默认）`
    : `${label}：${active.label}`;
});

/**
 * 下拉里不再提供「跟随默认」这一项：没有个人选择时直接把场景默认模型显示为当前值，
 * 用户看到的永远是一个真实模型；选中它等于保持现状，不会写入个人偏好。
 */
function currentValue(): string {
  const current = options.value;
  const selected = current?.selectedModelConfigId ?? null;
  if (selected) return String(selected);
  const fallback = current?.defaultModelConfigId ?? null;
  return fallback ? String(fallback) : "";
}

async function onChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  const raw = target.value;
  const modelConfigId = raw === "" ? null : Number(raw);
  if (
    modelConfigId !== null &&
    (!Number.isInteger(modelConfigId) || modelConfigId <= 0)
  ) {
    target.value = currentValue();
    return;
  }
  // 与当前显示值相同（例如本来就跟随场景默认，又点了那个默认模型）就不必落库
  if (modelConfigId !== null && String(modelConfigId) === currentValue()) return;
  const ok = await store.select(props.scope, modelConfigId);
  // 保存失败时把下拉框拨回服务端的真实值，避免界面上显示一个没生效的模型
  if (!ok) target.value = currentValue();
}

onMounted(() => {
  void store.load();
});
</script>

<template>
  <label
    v-if="options"
    class="model-switcher"
    :class="{ 'is-compact': compact, 'is-busy': saving }"
    :title="title"
  >
    <span class="model-switcher-label">{{ label || options.label }}</span>
    <select
      ref="selectEl"
      class="model-switcher-select"
      :value="currentValue()"
      :disabled="locked"
      :aria-label="label || options.label"
      @change="onChange"
    >
      <option v-for="model in options.models" :key="model.id" :value="model.id">
        {{ model.displayName }}{{ model.isDefault ? " · 默认" : "" }}
      </option>
    </select>
    <span v-if="saving" class="model-switcher-status">保存中…</span>
  </label>
  <span v-else-if="!store.loading" class="model-switcher-empty">
    管理员尚未启用模型
  </span>
</template>

<style scoped>
.model-switcher {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.model-switcher-label {
  flex: none;
  white-space: nowrap;
}

.model-switcher-select {
  min-width: 0;
  max-width: 280px;
  height: 28px;
  padding: 0 24px 0 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 11.5px;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: border-color 0.2s, color 0.2s;
}

.model-switcher-select:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.model-switcher-select:focus-visible {
  outline: none;
  border-color: var(--accent);
}

.model-switcher-select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.model-switcher-status {
  flex: none;
  font-size: 11px;
  color: var(--text-muted);
}

.model-switcher.is-compact .model-switcher-select {
  max-width: 250px;
  height: 26px;
  font-size: 11px;
}

.model-switcher-empty {
  color: var(--text-muted);
  font-size: 11.5px;
}
</style>
