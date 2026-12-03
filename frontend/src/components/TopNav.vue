<script setup lang="ts">
import type { RouteLocationRaw } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import UserMenu from "@/components/UserMenu.vue";

withDefaults(
  defineProps<{
    /** 返回目标；为空时只显示标题与右侧操作 */
    backTo?: RouteLocationRaw;
    backLabel?: string;
    /** 当前页面名称，显示在返回按钮右侧 */
    title?: string;
    showTheme?: boolean;
    showUser?: boolean;
  }>(),
  {
    backLabel: "返回",
    title: "",
    showTheme: true,
    showUser: true,
  },
);

const auth = useAuthStore();
const theme = useThemeStore();
</script>

<template>
  <header class="topnav">
    <div class="topnav-inner">
      <div class="topnav-main">
        <router-link v-if="backTo" class="topnav-back" :to="backTo">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M19 12H5"></path>
            <path d="m12 19-7-7 7-7"></path>
          </svg>
          <span class="topnav-back-label">{{ backLabel }}</span>
        </router-link>
        <span v-if="backTo && title" class="topnav-divider" aria-hidden="true"></span>
        <span v-if="title" class="topnav-title" :title="title">{{ title }}</span>
        <slot name="left" />
      </div>

      <div class="topnav-right">
        <slot name="actions" />
        <button
          v-if="showTheme"
          class="topnav-icon"
          type="button"
          :title="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
          :aria-label="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
          @click="theme.toggle()"
        >
          <svg
            v-if="theme.isDark"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="4"></circle>
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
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
            <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"></path>
          </svg>
        </button>
        <UserMenu v-if="showUser && auth.token" variant="compact" />
      </div>
    </div>
  </header>
</template>

<style scoped>
.topnav {
  position: sticky;
  top: 0;
  z-index: 40;
  width: 100%;
  min-width: 0;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}

@supports (backdrop-filter: blur(1px)) {
  .topnav {
    background: color-mix(in srgb, var(--bg) 82%, transparent);
    backdrop-filter: blur(16px) saturate(160%);
  }
}

.topnav-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  max-width: 1120px;
  min-height: 58px;
  margin: 0 auto;
  padding: 0 24px;
}

.topnav-main {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
}

.topnav-back {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 7px;
  padding: 7px 12px 7px 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: background 0.16s, color 0.16s, border-color 0.16s;
}

.topnav-back:hover {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

.topnav-back svg {
  width: 16px;
  height: 16px;
}

.topnav-divider {
  width: 1px;
  height: 18px;
  flex-shrink: 0;
  background: var(--border);
}

.topnav-title {
  overflow: hidden;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.topnav-right {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}

.topnav-icon {
  display: inline-flex;
  width: 34px;
  height: 34px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.16s, color 0.16s, border-color 0.16s;
}

.topnav-icon:hover {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

.topnav-icon svg {
  width: 17px;
  height: 17px;
}

/* 页面通过 actions 插槽放的链接统一成同一套样式 */
.topnav-right :slotted(.topnav-link) {
  display: inline-flex;
  align-items: center;
  padding: 7px 12px;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  transition: background 0.16s, color 0.16s, border-color 0.16s;
}

.topnav-right :slotted(.topnav-link:hover) {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

@media (max-width: 720px) {
  .topnav-inner {
    min-height: 54px;
    padding: 0 14px;
    gap: 10px;
  }

  .topnav-main {
    gap: 8px;
  }

  .topnav-back {
    padding: 7px;
  }

  .topnav-back-label {
    display: none;
  }

  .topnav-title {
    font-size: 14px;
  }
}

@media (max-width: 560px) {
  .topnav-right {
    gap: 4px;
  }

  .topnav-right :slotted(.topnav-link) {
    display: none;
  }
}
</style>
