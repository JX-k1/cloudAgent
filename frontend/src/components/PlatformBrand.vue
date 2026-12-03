<script setup lang="ts">
import { useBrandingStore } from "@/stores/branding";

withDefaults(
  defineProps<{
    subtitle?: string;
    compact?: boolean;
    large?: boolean;
    stacked?: boolean;
    logoOnly?: boolean;
  }>(),
  {
    subtitle: "",
    compact: false,
    large: false,
    stacked: false,
    logoOnly: false,
  },
);

const branding = useBrandingStore();
</script>

<template>
  <span
    class="platform-brand"
    :class="{
      'is-compact': compact,
      'is-large': large,
      'is-stacked': stacked,
    }"
  >
    <span class="platform-brand-logo">
      <img
        v-if="branding.logoUrl"
        :src="branding.logoUrl"
        alt=""
        draggable="false"
      />
      <template v-else>{{ branding.initials }}</template>
    </span>
    <span v-if="!logoOnly" class="platform-brand-copy">
      <span class="platform-brand-title">
        <strong>{{ branding.name }}</strong>
        <span v-if="branding.versionLabel" class="platform-beta">
          {{ branding.versionLabel }}
        </span>
      </span>
      <em v-if="subtitle">{{ subtitle }}</em>
    </span>
  </span>
</template>

<style scoped>
.platform-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
  color: inherit;
}

.platform-brand-logo {
  display: flex;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 9px;
  background: var(--accent, var(--c-primary, #4f46e5));
  color: #fff;
  font-size: 13px;
  font-weight: 800;
  line-height: 1;
}

.platform-brand-logo img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #fff;
}

.platform-brand-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  max-width: 100%;
}

.platform-brand-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.platform-brand-title strong {
  overflow: hidden;
  color: inherit;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-brand-copy em {
  overflow: hidden;
  color: color-mix(in srgb, currentColor 58%, transparent);
  font-size: 10.5px;
  font-style: normal;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-beta {
  flex-shrink: 0;
  padding: 1px 5px;
  border: 1px solid color-mix(in srgb, currentColor 32%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, currentColor 9%, transparent);
  color: inherit;
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.platform-brand.is-compact {
  gap: 8px;
}

.platform-brand.is-compact .platform-brand-logo {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  font-size: 11px;
}

.platform-brand.is-compact .platform-brand-title strong {
  font-size: 14px;
}

.platform-brand.is-large {
  gap: 12px;
}

.platform-brand.is-large .platform-brand-logo {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  font-size: 20px;
}

.platform-brand.is-large .platform-brand-title strong {
  font-size: 24px;
}

.platform-brand.is-large .platform-brand-copy em {
  font-size: 12px;
}

.platform-brand.is-stacked {
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}

.platform-brand.is-stacked .platform-brand-copy {
  align-items: center;
}
</style>
