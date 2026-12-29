<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useVersionStore } from "@/stores/version";

const props = withDefaults(
  defineProps<{
    /** 不同页面对齐与尺寸略有差异 */
    variant?: "default" | "sidebar" | "compact" | "admin";
    /** 管理后台内不再显示“管理后台”入口 */
    hideAdmin?: boolean;
    /** 退出后跳转的地址 */
    logoutTo?: RouteLocationRaw;
  }>(),
  {
    variant: "default",
    hideAdmin: false,
    logoutTo: () => ({ name: "login" }),
  },
);

const auth = useAuthStore();
const version = useVersionStore();
const router = useRouter();
const route = useRoute();

const open = ref(false);
const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);
const firstItemEl = ref<HTMLButtonElement | null>(null);

const displayName = computed(() => auth.username || "我的账号");
const avatarSrc = computed(() => auth.user?.avatarUrl || "");
const initial = computed(() => {
  const name = displayName.value.trim();
  return name ? name.slice(0, 1).toUpperCase() : "U";
});
const roleText = computed(() => (auth.isAdmin ? "管理员" : "普通用户"));
const phoneText = computed(() => auth.user?.phone || "未绑定手机号");

function close() {
  open.value = false;
}

function toggle() {
  open.value = !open.value;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (target && rootEl.value && !rootEl.value.contains(target)) close();
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !open.value) return;
  close();
  triggerEl.value?.focus();
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  open.value = true;
}

function onMenuKeydown(event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(
    rootEl.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
  );
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === "ArrowDown"
      ? (index + 1) % items.length
      : (index - 1 + items.length) % items.length;
  items[next]?.focus();
}

watch(open, async (value) => {
  if (!value) return;
  await nextTick();
  // 键盘打开或点击打开后都把焦点落到第一项，方便继续操作
  firstItemEl.value?.focus({ preventScroll: true });
});

watch(
  () => route.fullPath,
  () => close(),
);

onMounted(() => {
  if (auth.token) void version.load();
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  document.removeEventListener("keydown", onDocumentKeydown);
});

async function go(name: "profile" | "account" | "devices" | "my-products" | "admin-overview") {
  close();
  await router.push({ name });
}

async function openVersion() {
  close();
  await version.open();
}

async function logout() {
  close();
  await auth.logout();
  await router.push(props.logoutTo);
}
</script>

<template>
  <div ref="rootEl" class="user-menu" :class="`is-${variant}`" @keydown="onMenuKeydown">
    <button
      ref="triggerEl"
      class="user-menu-trigger"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="open"
      :title="displayName"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <span class="user-menu-avatar" :class="{ 'has-image': Boolean(avatarSrc) }" aria-hidden="true">
        <img v-if="avatarSrc" :src="avatarSrc" alt="" />
        <template v-else>{{ initial }}</template>
      </span>
      <span class="user-menu-copy">
        <span class="user-menu-name">{{ displayName }}</span>
        <span class="user-menu-role">{{ roleText }}</span>
      </span>
      <svg
        class="user-menu-chevron"
        :class="{ open }"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6"></path>
      </svg>
    </button>

    <transition name="user-menu-pop">
      <div v-if="open" class="user-menu-dropdown" role="menu" :aria-label="`${displayName} 的账号菜单`">
        <div class="user-menu-head">
          <span class="user-menu-head-avatar" :class="{ 'has-image': Boolean(avatarSrc) }" aria-hidden="true">
            <img v-if="avatarSrc" :src="avatarSrc" alt="" />
            <template v-else>{{ initial }}</template>
          </span>
          <span class="user-menu-head-copy">
            <strong class="user-menu-head-name">{{ displayName }}</strong>
            <span class="user-menu-head-phone">{{ phoneText }}</span>
          </span>
        </div>

        <div class="user-menu-list">
          <button
            ref="firstItemEl"
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="go('my-products')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"></path>
              <path d="m4.5 7.5 7.5 4.2 7.5-4.2"></path>
              <path d="M12 11.7V21"></path>
            </svg>
            <span>我的产品</span>
          </button>

          <button
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="go('profile')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="8" r="4"></circle>
              <path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"></path>
            </svg>
            <span>用户信息</span>
          </button>

          <button
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="go('account')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="4" y="10" width="16" height="11" rx="2"></rect>
              <path d="M8 10V7a4 4 0 0 1 8 0v3"></path>
              <path d="M12 14v3"></path>
            </svg>
            <span>修改密码</span>
          </button>

          <button
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="go('devices')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="12" rx="2"></rect>
              <path d="M8 20h8"></path>
              <path d="M12 16v4"></path>
            </svg>
            <span>我的设备</span>
          </button>

          <button
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="openVersion"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 9v6h4l5 4V5L8 9H4z"></path>
              <path d="M17 9.5a4 4 0 0 1 0 5"></path>
              <path d="M19.5 7a8 8 0 0 1 0 10"></path>
            </svg>
            <span>版本更新</span>
            <span v-if="version.versionLabel" class="user-menu-version">{{ version.versionLabel }}</span>
          </button>

          <button
            v-if="auth.isAdmin && !hideAdmin"
            class="user-menu-item"
            type="button"
            role="menuitem"
            @click="go('admin-overview')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1.5"></rect>
              <rect x="14" y="3" width="7" height="7" rx="1.5"></rect>
              <rect x="3" y="14" width="7" height="7" rx="1.5"></rect>
              <rect x="14" y="14" width="7" height="7" rx="1.5"></rect>
            </svg>
            <span>管理后台</span>
          </button>

          <div class="user-menu-divider" role="separator"></div>

          <button
            class="user-menu-item is-danger"
            type="button"
            role="menuitem"
            @click="logout"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
              <path d="m16 17 5-5-5-5"></path>
              <path d="M21 12H9"></path>
            </svg>
            <span>退出登录</span>
          </button>
        </div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.user-menu {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
}

.user-menu-trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  max-width: 220px;
  padding: 0 9px 0 5px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  cursor: pointer;
  transition: background 0.18s, border-color 0.18s, color 0.18s;
}

.user-menu-trigger:hover,
.user-menu-trigger[aria-expanded="true"] {
  border-color: var(--border);
  background: var(--bg-secondary);
  color: var(--text);
}

.user-menu-trigger:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.user-menu-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--accent), #818cf8);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 3px 8px rgba(79, 70, 229, 0.22);
  overflow: hidden;
}

.user-menu-avatar.has-image {
  border: 1px solid var(--border);
  background: var(--bg-tertiary);
  box-shadow: none;
}

.user-menu-avatar img,
.user-menu-head-avatar img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.user-menu-copy {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  line-height: 1.2;
}

.user-menu-name {
  max-width: 132px;
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-menu-role {
  color: var(--text-muted);
  font-size: 10.5px;
  letter-spacing: 0.02em;
}

.user-menu-chevron {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--text-muted);
  transition: transform 0.18s ease;
}

.user-menu-chevron.open {
  transform: rotate(180deg);
}

.user-menu-dropdown {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 80;
  width: 248px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg-secondary);
  box-shadow: var(--shadow-lg);
}

.user-menu-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 10px 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 5px;
}

.user-menu-head-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--accent), #818cf8);
  color: #fff;
  font-size: 15px;
  font-weight: 700;
  overflow: hidden;
}

.user-menu-head-avatar.has-image {
  border: 1px solid var(--border);
  background: var(--bg-tertiary);
}

.user-menu-head-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.user-menu-head-name {
  overflow: hidden;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-menu-head-phone {
  color: var(--text-muted);
  font-size: 12px;
}

.user-menu-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.user-menu-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}

.user-menu-item svg {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--text-muted);
}

.user-menu-item:hover,
.user-menu-item:focus-visible {
  background: var(--accent-light);
  color: var(--accent);
  outline: none;
}

.user-menu-item:hover svg,
.user-menu-item:focus-visible svg {
  color: var(--accent);
}

.user-menu-version {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-muted);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
  transition: background 0.15s, color 0.15s;
}

.user-menu-item:hover .user-menu-version,
.user-menu-item:focus-visible .user-menu-version {
  background: var(--accent);
  color: #fff;
}

.user-menu-item.is-danger {
  color: var(--danger);
}

.user-menu-item.is-danger svg {
  color: var(--danger);
}

.user-menu-item.is-danger:hover,
.user-menu-item.is-danger:focus-visible {
  background: var(--danger-light);
  color: var(--danger);
}

.user-menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}

/* 侧边栏：整行按钮，下拉菜单与按钮同宽 */
.user-menu.is-sidebar {
  display: flex;
  width: 100%;
  padding: 0 16px 14px;
}

.user-menu.is-sidebar .user-menu-trigger {
  width: 100%;
  max-width: none;
  height: 46px;
  padding: 0 10px;
  border-color: var(--border);
  background: var(--bg-tertiary);
}

.user-menu.is-sidebar .user-menu-trigger:hover,
.user-menu.is-sidebar .user-menu-trigger[aria-expanded="true"] {
  border-color: var(--accent);
  background: var(--accent-light);
}

.user-menu.is-sidebar .user-menu-name {
  max-width: 140px;
}

.user-menu.is-sidebar .user-menu-dropdown {
  left: 0;
  right: 0;
  width: auto;
}

.user-menu.is-compact .user-menu-trigger {
  height: 36px;
}

.user-menu.is-admin .user-menu-trigger {
  width: 100%;
  max-width: none;
  height: 42px;
  padding: 0 10px;
  border-color: var(--c-border, var(--border));
  background: var(--c-surface, var(--bg-secondary));
  color: var(--c-text2, var(--text-secondary));
}

.user-menu.is-admin .user-menu-trigger:hover,
.user-menu.is-admin .user-menu-trigger[aria-expanded="true"] {
  border-color: var(--c-primary, var(--accent));
  background: var(--c-primary-l, var(--accent-light));
}

.user-menu.is-admin .user-menu-dropdown {
  top: auto;
  bottom: calc(100% + 8px);
  left: 0;
  right: 0;
  width: auto;
}

.user-menu-pop-enter-active,
.user-menu-pop-leave-active {
  transition: opacity 0.14s ease, transform 0.14s ease;
}

.user-menu-pop-enter-from,
.user-menu-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.98);
}

.user-menu.is-admin .user-menu-pop-enter-from,
.user-menu.is-admin .user-menu-pop-leave-to {
  transform: translateY(4px) scale(0.98);
}

@media (max-width: 680px) {
  .user-menu:not(.is-sidebar):not(.is-admin) .user-menu-copy,
  .user-menu:not(.is-sidebar):not(.is-admin) .user-menu-chevron {
    display: none;
  }

  .user-menu:not(.is-sidebar):not(.is-admin) .user-menu-trigger {
    padding: 0 5px;
  }

  .user-menu-dropdown {
    width: 236px;
  }
}
</style>
