<script setup lang="ts">
import { nextTick, ref } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    id?: string;
    placeholder?: string;
    autocomplete?: string;
    maxlength?: number | string;
    disabled?: boolean;
  }>(),
  {
    id: undefined,
    placeholder: "",
    autocomplete: "current-password",
    maxlength: undefined,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
  keydown: [event: KeyboardEvent];
}>();

const visible = ref(false);
const inputEl = ref<HTMLInputElement | null>(null);

function onInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLInputElement).value);
}

async function toggleVisibility() {
  visible.value = !visible.value;
  await nextTick();
  const input = inputEl.value;
  if (!input) return;
  input.focus({ preventScroll: true });
  const end = input.value.length;
  input.setSelectionRange(end, end);
}
</script>

<template>
  <div class="password-input">
    <input
      ref="inputEl"
      :id="props.id"
      :type="visible ? 'text' : 'password'"
      :value="props.modelValue"
      class="auth-input"
      :placeholder="props.placeholder"
      :autocomplete="props.autocomplete"
      :maxlength="props.maxlength"
      :disabled="props.disabled"
      @input="onInput"
      @keydown="emit('keydown', $event)"
    />
    <button
      class="password-toggle"
      type="button"
      :aria-label="visible ? '隐藏密码' : '显示密码'"
      :title="visible ? '隐藏密码' : '显示密码'"
      :aria-pressed="visible"
      @click="toggleVisibility"
    >
      <svg
        v-if="visible"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M3 3l18 18"></path>
        <path d="M10.6 10.6a3 3 0 0 0 4.24 4.24"></path>
        <path d="M9.9 5.2A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.1 4.2"></path>
        <path d="M6.6 6.6A17.9 17.9 0 0 0 2 12s3.5 7 10 7a10.6 10.6 0 0 0 4.1-.8"></path>
      </svg>
      <svg
        v-else
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.8"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"></path>
        <circle cx="12" cy="12" r="3"></circle>
      </svg>
    </button>
  </div>
</template>

<style scoped>
.password-input {
  position: relative;
  display: flex;
  width: 100%;
}

.password-input .auth-input {
  padding-right: 44px;
}

.password-toggle {
  position: absolute;
  top: 50%;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transform: translateY(-50%);
  transition: background 0.18s, color 0.18s;
}

.password-toggle svg {
  width: 17px;
  height: 17px;
}

.password-toggle:hover {
  background: var(--bg-tertiary);
  color: var(--text);
}

.password-toggle:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
</style>
