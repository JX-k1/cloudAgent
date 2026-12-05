<script setup lang="ts">
import { computed, getCurrentInstance, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useAdminStore } from "@/stores/admin";
import { useThemeStore } from "@/stores/theme";
import PlatformBrand from "@/components/PlatformBrand.vue";
import UserMenu from "@/components/UserMenu.vue";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import "element-plus/theme-chalk/dark/css-vars.css";
import "@/styles/element-dark-overrides.css";

// 仅在进入管理后台时按需注册 Element Plus（含指令与样式），保持聊天页轻量
const instance = getCurrentInstance();
if (instance) {
  const app = instance.appContext.app as unknown as { __epInstalled?: boolean; use: (p: unknown, o?: unknown) => void };
  if (!app.__epInstalled) {
    app.use(ElementPlus, { locale: zhCn });
    app.__epInstalled = true;
  }
}

const auth = useAuthStore();
const admin = useAdminStore();
const theme = useThemeStore();
const router = useRouter();
const route = useRoute();

const ready = ref(false);
const sidebarOpen = ref(false);

interface AdminNavChild {
  id: string;
  label: string;
  icon: string;
}

interface AdminNavItem extends AdminNavChild {
  children?: AdminNavChild[];
}

/**
 * 后台导航分三层使用：首页入口（概览）、
 * 业务分组（用户/对话/硬件/能力/运维）。分组 id 统一加 `grp-` 前缀，
 * 避免与路由 id 重名。
 */
const navItems: AdminNavItem[] = [
  { id: "overview", label: "概览", icon: "📊" },
  {
    id: "grp-user-product",
    label: "用户与产品",
    icon: "👥",
    children: [
      { id: "users", label: "用户管理", icon: "👤" },
      { id: "products", label: "产品管理", icon: "📦" },
      { id: "product-covers", label: "产品封面", icon: "🖼" },
      { id: "requirement-briefs", label: "需求简报", icon: "📝" },
      { id: "product-templates", label: "产品模板", icon: "🧩" },
    ],
  },
  {
    id: "grp-conversation",
    label: "对话与任务",
    icon: "💬",
    children: [
      { id: "conversations", label: "会话管理", icon: "🗂" },
      { id: "recommended-questions", label: "推荐问题", icon: "💡" },
      { id: "feedback", label: "反馈管理", icon: "👍" },
      { id: "coding-tasks", label: "AI 编程任务", icon: "⚙" },
      { id: "interactions", label: "交互记录", icon: "📡" },
    ],
  },
  {
    id: "grp-hardware",
    label: "硬件与 EDA",
    icon: "🧰",
    children: [
      { id: "hardware", label: "硬件工作台", icon: "📐" },
      { id: "hardware-spec-parts", label: "器件目录", icon: "🔩" },
      { id: "eda-chats", label: "工程问答", icon: "🔌" },
    ],
  },
  {
    id: "grp-capability",
    label: "能力与知识",
    icon: "🧠",
    children: [
      { id: "module-chips", label: "模块/芯片", icon: "💾" },
      { id: "cloud-services", label: "云服务", icon: "☁" },
      { id: "capability-gaps", label: "能力缺口", icon: "⚠" },
      { id: "capability-settings", label: "目录设置", icon: "⚙" },
      { id: "knowledge-tools", label: "知识与工具", icon: "📖" },
    ],
  },
  {
    id: "grp-platform",
    label: "平台运维",
    icon: "🛠",
    children: [
      { id: "sites", label: "站点管理", icon: "🌐" },
      { id: "nodes", label: "节点管理", icon: "🖧" },
      { id: "model-settings", label: "模型配置", icon: "🤖" },
      { id: "model-usage", label: "模型用量", icon: "📊" },
      { id: "software-settings", label: "软件固件配置", icon: "🔊" },
      { id: "sms-settings", label: "短信配置", icon: "✉" },
      { id: "platform-settings", label: "平台设置", icon: "🏷" },
      { id: "version-updates", label: "版本更新", icon: "🚀" },
    ],
  },
];

const openGroups = ref<string[]>([]);

const currentTab = computed(() => route.name?.toString().replace("admin-", "") || "overview");

const pageTitle = computed(() => {
  for (const item of navItems) {
    const child = item.children?.find((c) => c.id === currentTab.value);
    if (child) return child.label;
    if (!item.children && item.id === currentTab.value) return item.label;
  }
  return "管理后台";
});

const currentGroup = computed(() => {
  const item = navItems.find((entry) =>
    entry.children?.some((child) => child.id === currentTab.value),
  );
  return item?.id ?? null;
});

function isGroupOpen(id: string): boolean {
  return openGroups.value.includes(id);
}

function toggleGroup(id: string) {
  openGroups.value = isGroupOpen(id)
    ? openGroups.value.filter((groupId) => groupId !== id)
    : [...openGroups.value, id];
}

watch(
  currentGroup,
  (groupId) => {
    if (groupId && !openGroups.value.includes(groupId)) {
      openGroups.value = [...openGroups.value, groupId];
    }
  },
  { immediate: true },
);

function switchTab(id: string) {
  sidebarOpen.value = false;
  router.push({ name: `admin-${id}` });
}

function onSiteChange() {
  /* reactive through store */
}

onMounted(async () => {
  if (!auth.token) {
    router.replace({ name: "admin-login" });
    return;
  }
  try {
    await auth.loadMe();
    if (!auth.isAdmin) {
      auth.clear();
      router.replace({ name: "admin-login" });
      return;
    }
    await admin.loadSites();
  } catch {
    auth.clear();
    router.replace({ name: "admin-login" });
    return;
  }
  ready.value = true;
});
</script>

<template>
  <div class="admin-shell">
    <!-- Main -->
    <div v-if="ready" class="app-shell">
      <aside class="app-sidebar" :class="{ open: sidebarOpen }">
        <div class="sidebar-brand">
          <PlatformBrand compact subtitle="管理后台" />
        </div>
        <nav class="sidebar-nav">
          <template v-for="item in navItems" :key="item.id">
            <button
              v-if="!item.children"
              class="tab"
              :class="{ active: currentTab === item.id }"
              @click="switchTab(item.id)"
            >
              <span class="ico">{{ item.icon }}</span>{{ item.label }}
            </button>

            <div v-else class="nav-group">
              <button
                class="tab nav-group-toggle"
                :class="{ active: currentGroup === item.id }"
                :aria-expanded="isGroupOpen(item.id)"
                @click="toggleGroup(item.id)"
              >
                <span class="ico">{{ item.icon }}</span>
                <span class="nav-label">{{ item.label }}</span>
                <span
                  class="nav-caret"
                  :class="{ open: isGroupOpen(item.id) }"
                  aria-hidden="true"
                  >▾</span
                >
              </button>

              <div v-show="isGroupOpen(item.id)" class="nav-children">
                <button
                  v-for="child in item.children"
                  :key="child.id"
                  class="tab nav-child"
                  :class="{ active: currentTab === child.id }"
                  @click="switchTab(child.id)"
                >
                  <span class="ico">{{ child.icon }}</span>{{ child.label }}
                </button>
              </div>
            </div>
          </template>
        </nav>
        <div class="sidebar-footer">
          <div class="actions">
            <button class="sidebar-home-btn" @click="router.push({ name: 'home' })">← 返回首页</button>
          </div>
          <div class="site-row">
            <span>站点</span>
            <select v-model="admin.selectedSiteId" @change="onSiteChange">
              <option :value="null">默认</option>
              <option v-for="s in admin.sites" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <UserMenu variant="admin" hide-admin :logout-to="{ name: 'admin-login' }" />
        </div>
      </aside>
      <div class="sidebar-backdrop" :class="{ show: sidebarOpen }" @click="sidebarOpen = false"></div>

      <div class="app-content">
        <header class="app-topbar">
          <button class="sidebar-toggle" title="菜单" @click="sidebarOpen = !sidebarOpen">☰</button>
          <div class="topbar-right">
            <div class="page-title">{{ pageTitle }}</div>
            <button
              class="topbar-theme"
              type="button"
              :title="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
              :aria-label="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
              @click="theme.toggle()"
            >
              <svg v-if="theme.isDark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4"></circle>
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
              </svg>
              <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"></path>
              </svg>
            </button>
          </div>
        </header>
        <main class="app-main">
          <router-view />
        </main>
      </div>
    </div>
  </div>
</template>
