<script setup lang="ts">
// 管理后台 → 平台运维 → SF 执行后端
//
// 页面骨架对齐「硬件工作台」：页头（标题 / 说明 / 刷新）→ 分段标签 → 面板。
// 「执行后端 / 收件箱 / 用户绑定」三个标签只负责组织内容。
// 所有接口都不会返回密钥明文或密文，只看得到前缀；轮换、停用会立即影响远端。
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  sfAdminApi,
  type SfBackendSummary,
  type SfBinding,
  type SfHealth,
  type SfInboxRecent,
  type SfInboxStatus,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const TABS = [
  {
    id: "backend",
    label: "执行后端",
    icon: "M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01M11 7.5h5M11 16.5h5",
  },
  {
    id: "inbox",
    label: "收件箱",
    icon: "M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  },
  {
    id: "bindings",
    label: "用户绑定",
    icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  },
] as const;

type SfTab = (typeof TABS)[number]["id"];
const TAB_NAMES = TABS.map((item) => item.id) as readonly SfTab[];

const route = useRoute();
const router = useRouter();

function normalizeTab(value: unknown): SfTab {
  const tab = String(value || "");
  return TAB_NAMES.includes(tab as SfTab) ? (tab as SfTab) : "backend";
}

const tab = ref<SfTab>(normalizeTab(route.query.tab));
const refreshing = ref(false);

watch(tab, (next) => {
  // 收件箱是整个页面的实时状态：切回概览标签时补一次，避免 KPI 停在旧值
  if (next === "backend" || next === "inbox") void loadInbox();
  if (normalizeTab(route.query.tab) === next) return;
  void router.replace({
    name: "admin-sf-bindings",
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
    document.getElementById(`sfadmin-tab-${tab.value}`)?.focus();
  });
}

/* ── 数据 ─────────────────────────────────────────────────────────────── */

const list = ref<SfBinding[]>([]);
const total = ref(0);
/** 不受搜索影响的绑定总数（KPI 用，避免搜索时数字跳变） */
const totalAll = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const loading = ref(false);

const backend = ref<SfBackendSummary | null>(null);
const health = ref<SfHealth | null>(null);
const healthError = ref("");
const checking = ref(false);
const reloading = ref(false);

const inbox = ref<{ status: SfInboxStatus; recent: SfInboxRecent[] } | null>(null);
const inboxLoading = ref(false);
const inboxError = ref("");
let inboxTimer: ReturnType<typeof setInterval> | null = null;

const probeCustomer = ref("");
const busyUser = ref<number | null>(null);

const dialogVisible = ref(false);
const dialogTitle = ref("");
const dialogBody = ref("");

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const keyCount = computed(
  () => (backend.value?.hasProvisionKey ? 1 : 0) + (backend.value?.hasIngressToken ? 1 : 0),
);

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await sfAdminApi.bindings(p, pageSize, keyword.value);
    list.value = data.list;
    total.value = data.total;
    if (!keyword.value.trim()) totalAll.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadBackend() {
  try {
    const data = await sfAdminApi.overview();
    backend.value = data.backend;
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function runHealth() {
  checking.value = true;
  healthError.value = "";
  try {
    health.value = await sfAdminApi.health(probeCustomer.value.trim() || undefined);
    backend.value = health.value.backend;
  } catch (e) {
    health.value = null;
    healthError.value = errMsg(e);
  } finally {
    checking.value = false;
  }
}

async function reloadBackend() {
  reloading.value = true;
  try {
    const data = await sfAdminApi.reloadBackend();
    backend.value = data.backend;
    ElMessage.success("已从环境变量重新加载密钥");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    reloading.value = false;
  }
}

async function loadInbox() {
  if (inboxLoading.value) return;
  inboxLoading.value = true;
  try {
    inbox.value = await sfAdminApi.inbox();
    inboxError.value = "";
  } catch (e) {
    inboxError.value = errMsg(e);
  } finally {
    inboxLoading.value = false;
  }
}

/** 页头刷新只刷新当前标签用到的数据 */
async function refreshActive() {
  refreshing.value = true;
  try {
    if (tab.value === "backend") await Promise.all([loadBackend(), loadInbox()]);
    else if (tab.value === "inbox") await loadInbox();
    else await load(page.value);
  } finally {
    refreshing.value = false;
  }
}

/* ── 状态 → 胶囊 / KPI 配色 ───────────────────────────────────────────── */

type PillClass = "is-ready" | "is-warning" | "is-failed" | "is-info" | "is-muted";

function kpiTone(cls: PillClass): string {
  if (cls === "is-ready") return "is-success";
  if (cls === "is-warning") return "is-warning";
  if (cls === "is-failed") return "is-danger";
  if (cls === "is-info") return "is-info";
  return "is-muted";
}

function backendPill(): { text: string; cls: PillClass } {
  if (!backend.value) return { text: "未配置", cls: "is-muted" };
  if (backend.value.status === "connected") return { text: "已连接", cls: "is-ready" };
  if (backend.value.status === "error") return { text: "异常", cls: "is-failed" };
  return { text: "待检查", cls: "is-info" };
}

/** 收件箱状态标签：未启用 / 已连接 / 连接中 / 已停止 */
function inboxPill(): { text: string; cls: PillClass } {
  const s = inbox.value?.status;
  if (!s) return { text: "未获取", cls: "is-muted" };
  if (!s.enabled) return { text: "未启用", cls: "is-muted" };
  if (s.connected) return { text: "已连接", cls: "is-ready" };
  if (s.running) return { text: "连接中/重连中", cls: "is-warning" };
  return { text: "已停止", cls: "is-failed" };
}

function healthPill(): { text: string; cls: PillClass } {
  if (healthError.value) return { text: "失败", cls: "is-failed" };
  if (!health.value) return { text: "未检查", cls: "is-muted" };
  return health.value.ok ? { text: "正常", cls: "is-ready" } : { text: "需检查", cls: "is-failed" };
}

function statePill(state: string): { text: string; cls: PillClass } {
  if (state === "active") return { text: "启用", cls: "is-ready" };
  if (state === "disabled") return { text: "停用", cls: "is-muted" };
  if (state === "error") return { text: "异常", cls: "is-failed" };
  return { text: state || "—", cls: "is-info" };
}

/* ── 展示辅助 ─────────────────────────────────────────────────────────── */

function fmtNum(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : String(value);
}

function fmtTime(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString("zh-CN") : "—";
}

/** 后台时间戳 "2026-12-09 15:38:41" 拆成日期 + 时间两行，列表里更易扫读 */
function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["—", ""];
  const [date, time] = value.split(" ");
  return [date || value, (time || "").slice(0, 8)];
}

function stripProtocol(url: string | null | undefined): string {
  return url ? url.replace(/^https?:\/\//, "") : "—";
}

/* ── 工作区操作 ───────────────────────────────────────────────────────── */

function resetSearch() {
  keyword.value = "";
  void load(1);
}

async function provision(userId: number) {
  busyUser.value = userId;
  try {
    await sfAdminApi.provision(userId);
    ElMessage.success(`用户 ${userId} 的 SF 工作区已就绪`);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    busyUser.value = null;
  }
}

async function rotate(row: SfBinding) {
  try {
    await ElMessageBox.confirm(
      `轮换后旧密钥立即失效，用户下一次派发会自动使用新密钥。确认轮换用户 ${row.userId} 的工作区密钥？`,
      "轮换密钥",
      { type: "warning" },
    );
  } catch {
    return;
  }
  busyUser.value = row.userId;
  try {
    await sfAdminApi.rotate(row.userId);
    ElMessage.success("密钥已轮换");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    busyUser.value = null;
  }
}

async function toggle(row: SfBinding) {
  const disabling = row.state !== "disabled";
  try {
    await ElMessageBox.confirm(
      disabling
        ? `停用会同时吊销该用户的全部 SF 工作区密钥，正在执行的任务会失去跟踪。确认停用用户 ${row.userId}？`
        : `启用用户 ${row.userId} 的 SF 工作区？启用后会自动补发一把新密钥。`,
      disabling ? "停用工作区" : "启用工作区",
      { type: "warning" },
    );
  } catch {
    return;
  }
  busyUser.value = row.userId;
  try {
    if (disabling) await sfAdminApi.disable(row.userId);
    else await sfAdminApi.enable(row.userId);
    ElMessage.success(disabling ? "已停用" : "已启用");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    busyUser.value = null;
  }
}

async function showJson(kind: "readiness" | "quota", row: SfBinding) {
  busyUser.value = row.userId;
  try {
    const data = kind === "readiness" ? await sfAdminApi.readiness(row.userId) : await sfAdminApi.quota(row.userId);
    dialogTitle.value = `${kind === "readiness" ? "就绪诊断" : "配额与用量"} · 用户 ${row.userId}`;
    dialogBody.value = JSON.stringify(data, null, 2);
    dialogVisible.value = true;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    busyUser.value = null;
  }
}

onMounted(async () => {
  await Promise.all([loadBackend(), load(1), loadInbox()]);
  // 只在收件箱标签可见时轮询，避免后台标签也每 10 秒打一次库
  inboxTimer = setInterval(() => {
    if (tab.value === "inbox") void loadInbox();
  }, 10_000);
});

onUnmounted(() => {
  if (inboxTimer) clearInterval(inboxTimer);
  inboxTimer = null;
});
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>SF 执行后端</h1>
        <p>
          Software Factory 后端状态、收件箱通知流与「用户 ↔ 工作区」绑定；
          密钥只显示前缀。
        </p>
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

    <nav class="hwadmin-tabs" role="tablist" aria-label="SF 执行后端视图">
      <button
        v-for="(item, index) in TABS"
        :id="`sfadmin-tab-${item.id}`"
        :key="item.id"
        type="button"
        role="tab"
        class="hwadmin-tab"
        :aria-selected="tab === item.id"
        :aria-controls="`sfadmin-panel-${item.id}`"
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
      <!-- 执行后端 -->
      <div
        v-show="tab === 'backend'"
        id="sfadmin-panel-backend"
        role="tabpanel"
        aria-labelledby="sfadmin-tab-backend"
        class="hwadmin-stack"
      >
        <div class="hwadmin-kpis">
          <div class="hwadmin-kpi" :class="kpiTone(backendPill().cls)">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">执行后端</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01M11 7.5h5M11 16.5h5" />
                </svg>
              </span>
            </div>
            <strong>{{ backendPill().text }}</strong>
            <span class="hwadmin-kpi-hint">{{ backend ? stripProtocol(backend.baseUrl) : "SF_ENABLED / SF_BASE 未配置" }}</span>
          </div>

          <div class="hwadmin-kpi" :class="kpiTone(keyCount === 2 ? 'is-ready' : keyCount === 0 ? 'is-failed' : 'is-warning')">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">密钥配置</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M6 10h12v10H6zM9 10V7a3 3 0 0 1 6 0v3" />
                </svg>
              </span>
            </div>
            <strong>{{ keyCount }}/2</strong>
            <span class="hwadmin-kpi-hint">开通密钥 + 入口令牌</span>
          </div>

          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">绑定用户</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
                </svg>
              </span>
            </div>
            <strong>{{ totalAll }}</strong>
            <span class="hwadmin-kpi-hint">已开通 SF 工作区</span>
          </div>

          <div class="hwadmin-kpi" :class="kpiTone(inboxPill().cls)">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">收件箱</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
                </svg>
              </span>
            </div>
            <strong>{{ inboxPill().text }}</strong>
            <span class="hwadmin-kpi-hint">
              收到 {{ fmtNum(inbox?.status.received) }} 条 · 去重 {{ fmtNum(inbox?.status.duplicates) }}
            </span>
          </div>

          <div class="hwadmin-kpi" :class="kpiTone(healthPill().cls)">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">健康检查</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 12h4l2.5-6 4 12L16 12h5" />
                </svg>
              </span>
            </div>
            <strong>{{ healthPill().text }}</strong>
            <span class="hwadmin-kpi-hint">
              {{ health?.releaseVersion ? `release ${health.releaseVersion}` : "点击面板里的「健康检查」" }}
            </span>
          </div>
        </div>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>执行后端</h2>
              <span>Software Factory · 环境变量是唯一事实源</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-input
                v-model="probeCustomer"
                placeholder="管理面探测用外部客户 ID（可选，如 ca-user-1）"
                clearable
                style="width: 300px"
                @keyup.enter="runHealth"
              />
              <el-button :loading="checking" @click="runHealth">健康检查</el-button>
              <el-button :loading="reloading" @click="reloadBackend">重载密钥</el-button>
            </div>
          </header>

          <div class="hwadmin-panel-body">
            <dl v-if="backend" class="hwadmin-detail-grid">
              <div class="hwadmin-detail-item">
                <dt>基址</dt>
                <dd class="hwadmin-mono sf-wrap">{{ backend.baseUrl }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>默认后端</dt>
                <dd>
                  <span class="hwadmin-status" :class="backend.isDefault ? 'is-ready' : 'is-muted'">
                    <i></i>{{ backend.isDefault ? "是" : "否" }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>连接状态</dt>
                <dd>
                  <span class="hwadmin-status" :class="backendPill().cls">
                    <i></i>{{ backendPill().text }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>最近检查</dt>
                <dd>{{ fmtTime(backend.lastCheckAt) }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>开通密钥</dt>
                <dd>
                  <span class="hwadmin-status" :class="backend.hasProvisionKey ? 'is-ready' : 'is-failed'">
                    <i></i>{{ backend.hasProvisionKey ? "已配置（密文）" : "未配置" }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>入口令牌</dt>
                <dd>
                  <span class="hwadmin-status" :class="backend.hasIngressToken ? 'is-ready' : 'is-failed'">
                    <i></i>{{ backend.hasIngressToken ? "已配置（密文）" : "未配置" }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>默认模板</dt>
                <dd>{{ (backend.options?.template as string) || "—" }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>模型档位</dt>
                <dd>{{ (backend.options?.modelTier as string) || "balanced" }}</dd>
              </div>
              <div class="hwadmin-detail-item sf-span-2">
                <dt>执行定义</dt>
                <dd>
                  {{ (backend.options?.definitionId as string) || "未配置（code 交付需要平台管理员登记仓库与交付 profile）" }}
                </dd>
              </div>
            </dl>

            <div v-else class="hwadmin-empty">
              <span class="hwadmin-empty-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 5h16v5H4zM4 14h16v5H4zM7.5 7.5h.01M7.5 16.5h.01" />
                </svg>
              </span>
              <strong>尚未配置 SF 后端</strong>
              <span>配好 SF_ENABLED / SF_BASE / 密钥后重启服务，这里会自动显示后端摘要</span>
            </div>

            <div class="sf-block">
              <h3 class="sf-block-title">健康检查</h3>
              <el-alert
                v-if="healthError"
                type="error"
                :closable="false"
                show-icon
                :title="healthError"
              />
              <dl v-else-if="health" class="hwadmin-detail-grid sf-flush">
                <div class="hwadmin-detail-item">
                  <dt>releaseVersion</dt>
                  <dd>{{ health.releaseVersion || "—" }}</dd>
                </div>
                <div class="hwadmin-detail-item">
                  <dt>管理面探测</dt>
                  <dd>
                    <span class="hwadmin-status" :class="health.admin.ok ? 'is-ready' : 'is-failed'">
                      <i></i>{{ health.admin.ok ? "通过" : health.admin.detail || "失败" }}
                    </span>
                  </dd>
                </div>
                <div class="hwadmin-detail-item">
                  <dt>整体</dt>
                  <dd>
                    <span class="hwadmin-status" :class="health.ok ? 'is-ready' : 'is-warning'">
                      <i></i>{{ health.ok ? "正常" : "需检查" }}
                    </span>
                  </dd>
                </div>
              </dl>
              <p v-else class="hwadmin-help">
                还没有发起过健康检查。检查只调用后端 <code>/health</code>；填写外部客户 ID
                会额外只读探测管理面开通接口，不会创建任何客户。
              </p>
            </div>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">环境变量是唯一事实源：重载密钥只让缓存失效并重新投影，不改写环境变量</span>
            <span class="hwadmin-panel-note">密钥只展示前缀，不返回明文或密文</span>
          </footer>
        </section>
      </div>

      <!-- 收件箱 -->
      <div
        v-show="tab === 'inbox'"
        id="sfadmin-panel-inbox"
        role="tabpanel"
        aria-labelledby="sfadmin-tab-inbox"
        class="hwadmin-stack"
      >
        <div class="hwadmin-kpis">
          <div class="hwadmin-kpi" :class="kpiTone(inboxPill().cls)">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">连接状态</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
                </svg>
              </span>
            </div>
            <strong>{{ inboxPill().text }}</strong>
            <span class="hwadmin-kpi-hint">{{ inbox?.status.integrationId ? `integration ${inbox.status.integrationId.slice(0, 8)}…` : "尚未取到集成 ID" }}</span>
          </div>

          <div class="hwadmin-kpi is-success">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">收到通知</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 5h16v14H4zM4 13h4l2 3h4l2-3h4" />
                </svg>
              </span>
            </div>
            <strong>{{ fmtNum(inbox?.status.received) }}</strong>
            <span class="hwadmin-kpi-hint">去重 {{ fmtNum(inbox?.status.duplicates) }} 条</span>
          </div>

          <div class="hwadmin-kpi is-warning">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">重要级（高/中/低）</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 3v18M5 8v10M19 8v10" />
                </svg>
              </span>
            </div>
            <strong>{{ fmtNum(inbox?.status.high) }} / {{ fmtNum(inbox?.status.normal) }} / {{ fmtNum(inbox?.status.low) }}</strong>
            <span class="hwadmin-kpi-hint">低重要级静默 {{ fmtNum(inbox?.status.skippedLow) }} 条</span>
          </div>

          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">定向唤醒 · 用户</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2" />
                </svg>
              </span>
            </div>
            <strong>{{ fmtNum(inbox?.status.userWakeups) }}</strong>
            <span class="hwadmin-kpi-hint">按用户归位后唤醒</span>
          </div>

          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">定向唤醒 · 任务</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 6h16M4 12h10M4 18h7M16 16l2.5 2.5L23 14" />
                </svg>
              </span>
            </div>
            <strong>{{ fmtNum(inbox?.status.issueWakeups) }}</strong>
            <span class="hwadmin-kpi-hint">按 issueId 定向唤醒 · 计划 {{ fmtNum(inbox?.status.planWakeups) }} 次</span>
          </div>

          <div class="hwadmin-kpi is-warning">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">整轮兜底</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5" />
                </svg>
              </span>
            </div>
            <strong>{{ fmtNum(inbox?.status.fallbackWakeups) }}</strong>
            <span class="hwadmin-kpi-hint">未归位 {{ fmtNum(inbox?.status.unmapped) }} 条</span>
          </div>
        </div>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>收件箱通知流</h2>
              <span>wss · 只作唤醒，不承载业务数据</span>
            </div>
            <div class="hwadmin-panel-tools">
              <span class="hwadmin-status" :class="inboxPill().cls">
                <i></i>{{ inboxPill().text }}
              </span>
            </div>
          </header>

          <div v-loading="inboxLoading && !inbox" class="hwadmin-panel-body">
            <el-alert
              v-if="inboxError"
              type="error"
              :closable="false"
              show-icon
              :title="inboxError"
              style="margin-bottom: 14px"
            />

            <dl v-if="inbox" class="hwadmin-detail-grid">
              <div class="hwadmin-detail-item sf-span-2">
                <dt>通道地址</dt>
                <dd class="hwadmin-mono sf-wrap">{{ inbox.status.url || "—" }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>集成 ID</dt>
                <dd class="hwadmin-mono">{{ inbox.status.integrationId || "—" }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>resumeFromSeq</dt>
                <dd>{{ fmtNum(inbox.status.resumeFromSeq) }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>最近握手</dt>
                <dd>{{ fmtTime(inbox.status.lastConnectedAt) }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>最近通知</dt>
                <dd>
                  {{ fmtTime(inbox.status.lastNotificationAt) }}
                  <span v-if="inbox.status.lastKind" class="sf-muted">
                    （{{ inbox.status.lastKind }} · seq {{ fmtNum(inbox.status.lastSeq) }}）
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>最近帧</dt>
                <dd>{{ fmtTime(inbox.status.lastFrameAt) }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>重连次数</dt>
                <dd>{{ fmtNum(inbox.status.reconnects) }}</dd>
              </div>
              <div class="hwadmin-detail-item sf-span-2">
                <dt>最近错误</dt>
                <dd>
                  <span v-if="inbox.status.lastError" class="sf-err">
                    {{ inbox.status.lastError }}（{{ fmtTime(inbox.status.lastErrorAt) }}）
                  </span>
                  <span v-else class="hwadmin-muted">—</span>
                </dd>
              </div>
            </dl>

            <div v-else class="hwadmin-empty">
              <span class="hwadmin-empty-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 5h16v14H4zM4 13h4l2 3h4l2-3h4" />
                </svg>
              </span>
              <strong>尚未取到收件箱状态</strong>
              <span>点击右上角「刷新」重新读取；面板每 10 秒自动更新一次</span>
            </div>

            <div class="sf-block">
              <h3 class="sf-block-title">最近通知（{{ inbox?.recent.length ?? 0 }}）</h3>
              <el-table
                :data="inbox?.recent ?? []"
                class="hwadmin-table"
                size="small"
                empty-text="还没有收到通知"
              >
                <el-table-column label="时间" width="160">
                  <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
                </el-table-column>
                <el-table-column label="kind" width="100">
                  <template #default="{ row }">
                    <span class="hwadmin-status" :class="row.kind === 'delivery' ? 'is-ready' : 'is-info'">
                      <i></i>{{ row.kind }}
                    </span>
                  </template>
                </el-table-column>
                <el-table-column label="seq" width="70">
                  <template #default="{ row }">
                    <span class="hwadmin-mono">{{ fmtNum(row.seq) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="issueId" width="240" show-overflow-tooltip>
                  <template #default="{ row }">
                    <span class="hwadmin-mono">{{ row.issueId || "—" }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="planId" width="240" show-overflow-tooltip>
                  <template #default="{ row }">
                    <span class="hwadmin-mono">{{ row.planId || "—" }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="摘要" min-width="240" show-overflow-tooltip>
                  <template #default="{ row }">
                    <span v-if="row.body">{{ row.actorName ? `${row.actorName}：` : "" }}{{ row.body }}</span>
                    <span v-else class="hwadmin-muted">—</span>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">
              通知只作「去拉最新状态」的闹钟：无法定向到本地任务时，后端会限频（≤1 次 / 5s）触发整轮轮询
            </span>
          </footer>
        </section>
      </div>

      <!-- 用户绑定 -->
      <div
        v-show="tab === 'bindings'"
        id="sfadmin-panel-bindings"
        role="tabpanel"
        aria-labelledby="sfadmin-tab-bindings"
        class="hwadmin-stack"
      >
        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>用户 ↔ SF 工作区绑定</h2>
              <span>共 {{ total }} 个</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-input
                v-model="keyword"
                placeholder="按用户 ID / 密钥前缀搜索"
                clearable
                style="width: 250px"
                @keyup.enter="load(1)"
                @clear="load(1)"
              />
              <el-button @click="load(1)">搜索</el-button>
            </div>
          </header>

          <div v-loading="loading" class="hwadmin-panel-body is-flush">
            <el-table :data="list" class="hwadmin-table" row-key="userId">
              <el-table-column label="用户" width="96">
                <template #default="{ row }">
                  <span class="hwadmin-mono">#{{ row.userId }}</span>
                </template>
              </el-table-column>
              <el-table-column label="SF 用户" min-width="150" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="hwadmin-mono">{{ row.sfUserId }}</span>
                </template>
              </el-table-column>
              <el-table-column label="默认项目" min-width="150" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="hwadmin-mono">{{ row.defaultProjectId }}</span>
                </template>
              </el-table-column>
              <el-table-column label="密钥前缀" width="130">
                <template #default="{ row }">
                  <span class="hwadmin-mono">{{ row.keyPrefix || "—" }}</span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="96">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="statePill(row.state).cls">
                    <i></i>{{ statePill(row.state).text }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="开通时间" width="140">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.provisionedAt)[0] }}</span>
                    <em>{{ splitTime(row.provisionedAt)[1] }}</em>
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="最近轮换" width="140">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.rotatedAt)[0] }}</span>
                    <em>{{ splitTime(row.rotatedAt)[1] }}</em>
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="250" fixed="right">
                <template #default="{ row }">
                  <div class="hwadmin-actions">
                    <el-button
                      link
                      type="primary"
                      :loading="busyUser === row.userId"
                      @click="provision(row.userId)"
                    >
                      {{ row.hasKey ? "重新开通" : "开通" }}
                    </el-button>
                    <el-button
                      link
                      type="primary"
                      :loading="busyUser === row.userId"
                      @click="rotate(row)"
                    >
                      轮换
                    </el-button>
                    <el-button
                      link
                      :type="row.state === 'disabled' ? 'success' : 'warning'"
                      :loading="busyUser === row.userId"
                      @click="toggle(row)"
                    >
                      {{ row.state === "disabled" ? "启用" : "停用" }}
                    </el-button>
                    <el-dropdown trigger="click">
                      <el-button link type="primary">诊断</el-button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item @click="showJson('readiness', row)">就绪诊断</el-dropdown-item>
                          <el-dropdown-item @click="showJson('quota', row)">配额与用量</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </template>
              </el-table-column>

              <template #empty>
                <div class="hwadmin-empty">
                  <span class="hwadmin-empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
                    </svg>
                  </span>
                  <strong>{{ keyword ? "没有匹配的用户绑定" : "还没有用户开通 SF 工作区" }}</strong>
                  <span>
                    {{
                      keyword
                        ? "换个用户 ID 或密钥前缀再试试"
                        : "用户在对话里首次派发任务时会自动开通，也可以在这里对已有绑定重新开通或轮换密钥"
                    }}
                  </span>
                  <el-button v-if="keyword" size="small" @click="resetSearch">清空搜索</el-button>
                </div>
              </template>
            </el-table>
          </div>

          <footer class="hwadmin-list-foot">
            <span class="hwadmin-panel-note">
              共 <b>{{ total }}</b> 个绑定 · 第 <b>{{ page }}</b> / {{ totalPages }} 页
            </span>
            <el-pagination
              background
              layout="prev, pager, next"
              :total="total"
              :page-size="pageSize"
              :current-page="page"
              @current-change="load"
            />
          </footer>
        </section>
      </div>
    </div>

    <el-dialog v-model="dialogVisible" :title="dialogTitle" width="min(760px, 92vw)">
      <pre class="sf-json">{{ dialogBody }}</pre>
    </el-dialog>
  </section>
</template>

<style scoped>
.sf-wrap {
  word-break: break-all;
}

.sf-span-2 {
  grid-column: span 2;
}

.sf-flush {
  margin-bottom: 0;
}

.sf-block {
  margin-top: 20px;
}

.sf-block-title {
  margin: 0 0 10px;
  color: var(--c-text2);
  font-size: 13px;
  font-weight: 700;
}

.sf-muted {
  color: var(--c-text3);
}

.sf-err {
  color: var(--c-danger);
  word-break: break-all;
}

.sf-json {
  max-height: 480px;
  overflow: auto;
  padding: 12px;
  border-radius: 6px;
  background: var(--c-surface2);
  color: var(--c-text2);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}

@media (max-width: 1024px) {
  .sf-span-2 {
    grid-column: auto;
  }
}
</style>
