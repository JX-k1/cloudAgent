<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import HardwareJobsView from "./HardwareJobsView.vue";
import HardwareProjectsView from "./HardwareProjectsView.vue";
import HardwareSettingsView from "./HardwareSettingsView.vue";
import HardwareTokenUsageView from "./HardwareTokenUsageView.vue";

const TABS = [
  {
    id: "projects",
    label: "硬件项目",
    icon: "M3 8a2.5 2.5 0 0 1 2.5-2.5h3.2c.5 0 1 .2 1.35.57l1.2 1.35h6.25A2.5 2.5 0 0 1 20 9.92v6.58A2.5 2.5 0 0 1 17.5 19h-12A2.5 2.5 0 0 1 3 16.5V8Z",
  },
  {
    id: "jobs",
    label: "生成任务",
    icon: "M4 6h16M4 12h10M4 18h7M16 16l2.5 2.5L23 14",
  },
  {
    id: "settings",
    label: "运行配置",
    icon: "M4 7h6M14 7h6M4 17h10M18 17h2M12 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM16 15a2 2 0 1 0 0 4 2 2 0 1 0 0-4Z",
  },
  {
    id: "tokens",
    label: "Token 用量",
    icon: "M4 19V13M9.5 19V7M15 19v-9M20.5 19V4",
  },
] as const;

type HardwareTab = (typeof TABS)[number]["id"];

const TAB_NAMES = TABS.map((item) => item.id) as readonly HardwareTab[];

const route = useRoute();
const router = useRouter();

function normalizeTab(value: unknown): HardwareTab {
  const tab = String(value || "");
  return TAB_NAMES.includes(tab as HardwareTab) ? (tab as HardwareTab) : "projects";
}

const tab = ref<HardwareTab>(normalizeTab(route.query.tab));
/** 访问过的标签保持挂载，切换时只隐藏，避免重复请求和丢失筛选/滚动位置 */
const visited = ref<Set<HardwareTab>>(new Set([tab.value]));

watch(tab, (next) => {
  visited.value.add(next);
  if (normalizeTab(route.query.tab) === next) return;
  void router.replace({
    name: "admin-hardware",
    query: { ...route.query, tab: next },
  });
});

watch(
  () => route.query.tab,
  (value) => {
    const next = normalizeTab(value);
    if (next !== tab.value) tab.value = next;
  },
);

interface Refreshable {
  refresh: () => Promise<void> | void;
}

const projectsRef = ref<Refreshable | null>(null);
const jobsRef = ref<Refreshable | null>(null);
const settingsRef = ref<Refreshable | null>(null);
const tokensRef = ref<Refreshable | null>(null);
const refreshing = ref(false);

async function refreshActive() {
  const target =
    tab.value === "projects"
      ? projectsRef.value
      : tab.value === "jobs"
        ? jobsRef.value
        : tab.value === "settings"
          ? settingsRef.value
          : tokensRef.value;
  if (!target) return;
  refreshing.value = true;
  try {
    await target.refresh();
  } finally {
    refreshing.value = false;
  }
}

function onTabKey(event: KeyboardEvent, index: number) {
  let next = -1;
  if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
  else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = TABS.length - 1;
  if (next < 0) return;
  event.preventDefault();
  tab.value = TABS[next].id;
  void nextTick(() => {
    document.getElementById(`hwadmin-tab-${tab.value}`)?.focus();
  });
}
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>硬件工作台</h1>
        <p>KiCad 项目、版本产物、运行配置与 Token 消耗的统一入口；模型与提示词在「平台配置 → 模型配置」维护。</p>
      </div>
      <div class="hwadmin-head-actions">
        <el-button :loading="refreshing" @click="refreshActive">
          <svg
            class="hwadmin-refresh-ico"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M23 4v6h-6" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          刷新
        </el-button>
      </div>
    </header>

    <nav class="hwadmin-tabs" role="tablist" aria-label="硬件工作台视图">
      <button
        v-for="(item, index) in TABS"
        :id="`hwadmin-tab-${item.id}`"
        :key="item.id"
        type="button"
        role="tab"
        class="hwadmin-tab"
        :aria-selected="tab === item.id"
        :aria-controls="`hwadmin-panel-${item.id}`"
        :tabindex="tab === item.id ? 0 : -1"
        @click="tab = item.id"
        @keydown="onTabKey($event, index)"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="item.icon" />
        </svg>
        {{ item.label }}
      </button>
    </nav>

    <div class="hwadmin-body">
      <div
        v-show="tab === 'projects'"
        id="hwadmin-panel-projects"
        role="tabpanel"
        aria-labelledby="hwadmin-tab-projects"
      >
        <HardwareProjectsView v-if="visited.has('projects')" ref="projectsRef" />
      </div>
      <div
        v-show="tab === 'jobs'"
        id="hwadmin-panel-jobs"
        role="tabpanel"
        aria-labelledby="hwadmin-tab-jobs"
      >
        <HardwareJobsView v-if="visited.has('jobs')" ref="jobsRef" />
      </div>
      <div
        v-show="tab === 'settings'"
        id="hwadmin-panel-settings"
        role="tabpanel"
        aria-labelledby="hwadmin-tab-settings"
      >
        <HardwareSettingsView v-if="visited.has('settings')" ref="settingsRef" />
      </div>
      <div
        v-show="tab === 'tokens'"
        id="hwadmin-panel-tokens"
        role="tabpanel"
        aria-labelledby="hwadmin-tab-tokens"
      >
        <HardwareTokenUsageView v-if="visited.has('tokens')" ref="tokensRef" />
      </div>
    </div>
  </section>
</template>
