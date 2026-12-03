<script setup lang="ts">
import { computed } from "vue";
import { evaluatePasswordStrength } from "@/utils/passwordStrength";

const props = defineProps<{ password: string }>();
const strength = computed(() => evaluatePasswordStrength(props.password));
</script>

<template>
  <div v-if="password" class="password-strength" :class="`level-${strength.level}`">
    <div class="password-strength-head">
      <span class="password-strength-label">密码强度</span>
      <span class="password-strength-value">{{ strength.label }}</span>
    </div>
    <div
      class="password-strength-track"
      role="meter"
      aria-label="密码强度"
      aria-valuemin="0"
      aria-valuemax="4"
      :aria-valuenow="strength.level"
      :aria-valuetext="strength.label"
    >
      <span
        v-for="segment in 4"
        :key="segment"
        class="password-strength-segment"
        :class="{ active: segment <= strength.segments }"
      />
    </div>
    <p v-if="strength.hint" class="password-strength-hint">{{ strength.hint }}</p>
  </div>
</template>

<style scoped>
.password-strength {
  margin-top: 8px;
}

.password-strength-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.password-strength-label {
  color: var(--text-muted);
  font-size: 12px;
}

.password-strength-value {
  font-size: 12px;
  font-weight: 700;
}

.password-strength-track {
  display: flex;
  gap: 5px;
  margin-top: 6px;
}

.password-strength-segment {
  flex: 1;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  transition: background 0.2s ease;
}

.password-strength-hint {
  margin-top: 6px;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.5;
}

.level-0 .password-strength-value,
.level-1 .password-strength-value {
  color: var(--danger);
}

.level-0 .password-strength-segment.active,
.level-1 .password-strength-segment.active {
  background: var(--danger);
}

.level-2 .password-strength-value {
  color: var(--warning);
}

.level-2 .password-strength-segment.active {
  background: var(--warning);
}

.level-3 .password-strength-value,
.level-4 .password-strength-value {
  color: var(--success);
}

.level-3 .password-strength-segment.active,
.level-4 .password-strength-segment.active {
  background: var(--success);
}
</style>
