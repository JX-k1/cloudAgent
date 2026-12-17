<script setup lang="ts">
// 管理后台 → 平台运维 → 软件固件配置
//
// 页面骨架对齐「硬件工作台」：页头（标题 / 说明 / 刷新）→ 分段标签 → 面板。
// 「生成配置 / 生效状态 / 模组矩阵」三个标签只负责组织内容：
//   - 生成配置：分支开关、厂商平台账号、目录与等待预算（保存后立即生效）
//   - 生效状态：后台配置 + 内置默认值合并后的真实值
//   - 模组矩阵：哪些模组能自动生成产品版本 JSON
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminSoftwareSettings,
  type AdminSoftwareSettingsInput,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { getProductJsonStatus, type ProductJsonStatus } from "@/api/software";
import { SMART_PI_IMPORT_PATH, SMART_PI_PLATFORM_NAME, SMART_PI_PLATFORM_URL } from "@/config";

const TABS = [
  {
    id: "basics",
    label: "生成配置",
    icon: "M4 7h6M14 7h6M4 17h10M18 17h2M12 5a2 2 0 1 0 0 4 2 2 0 1 0 0-4ZM16 15a2 2 0 1 0 0 4 2 2 0 1 0 0-4Z",
  },
  {
    id: "status",
    label: "生效状态",
    icon: "M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18ZM8.5 12.2l2.4 2.4 4.6-4.8",
  },
  {
    id: "matrix",
    label: "模组矩阵",
    icon: "M4 5h6v6H4zM14 5h6v6h-6zM4 13h6v6H4zM14 13h6v6h-6z",
  },
] as const;

type SoftwareTab = (typeof TABS)[number]["id"];
const TAB_NAMES = TABS.map((item) => item.id) as readonly SoftwareTab[];

const route = useRoute();
const router = useRouter();

function normalizeTab(value: unknown): SoftwareTab {
  const tab = String(value || "");
  return TAB_NAMES.includes(tab as SoftwareTab) ? (tab as SoftwareTab) : "basics";
}

const tab = ref<SoftwareTab>(normalizeTab(route.query.tab));
const refreshing = ref(false);

watch(tab, (next) => {
  if (normalizeTab(route.query.tab) === next) return;
  void router.replace({
    name: "admin-software-settings",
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
    document.getElementById(`swadmin-tab-${tab.value}`)?.focus();
  });
}

/* ── 数据 ─────────────────────────────────────────────────────────────── */

const data = ref<AdminSoftwareSettings | null>(null);
const status = ref<ProductJsonStatus | null>(null);
const loading = ref(false);
const statusLoading = ref(false);
const saving = ref(false);

const mode = ref<"" | "off" | "auto" | "force">("");
const live = ref<"" | "off" | "auto" | "required">("");
const base = ref("");
const user = ref("");
const password = ref("");
const clearPassword = ref(false);
const generatorDir = ref("");
const artifactDir = ref("");
const trainTimeout = ref(0);
const firmwareTimeout = ref(0);
const pollInterval = ref(0);
const specAttempts = ref(0);

const resolved = computed(() => data.value?.resolved || null);
const defaults = computed(() => data.value?.defaults || null);
/** 支持矩阵：能力字典里的模组（支持）排在前面，硬件侧其余模组在后面 */
const matrixRows = computed(() => status.value?.moduleMatrix ?? []);
const supportedCount = computed(() => matrixRows.value.filter((row) => row.supported).length);
const unsupportedCount = computed(() => matrixRows.value.filter((row) => !row.supported).length);
/** 旧版后端不返回 moduleMatrix：提示重启，而不是显示一张空表 */
const matrixReady = computed(() => Array.isArray(status.value?.moduleMatrix));

const MODE_HINT: Record<string, string> = {
  off: "只走远端执行器",
  auto: "命中已支持模组才走本地生成",
  force: "命中已支持模组必须走，不可用直接报错",
};

const LIVE_HINT: Record<string, string> = {
  off: "只生成产品版本 JSON",
  auto: "配了平台账号才连云构建",
  required: "必须连云构建，缺账号直接报错",
};

const generatorPill = computed(() => {
  if (!status.value) return { text: "检查中", cls: "is-muted" };
  return status.value.lib.ok
    ? { text: "可用", cls: "is-ready" }
    : { text: "不可用", cls: "is-failed" };
});

/** 支持模组 KPI / 矩阵胶囊：数据没回来之前不要显示 0/0，避免误判 */
const supportText = computed(() => (status.value ? `${supportedCount.value}/${matrixRows.value.length}` : "—"));

const matrixPill = computed(() => {
  if (!status.value) return { text: "检查中", cls: "is-muted" };
  return {
    text: `${supportedCount.value} / ${matrixRows.value.length} 支持`,
    cls: unsupportedCount.value ? "is-warning" : "is-ready",
  };
});

function applySettings(next: AdminSoftwareSettings) {
  data.value = next;
  const s = next.settings;
  const d = next.defaults;
  // 数据库里没存过的项直接显示默认值，管理员一眼能看到当前实际参数
  mode.value = s.productJsonMode || d.productJsonMode;
  live.value = s.productJsonLive || d.productJsonLive;
  base.value = s.productJsonBase || d.productJsonBase;
  user.value = s.productJsonUser || d.productJsonUser;
  password.value = "";
  clearPassword.value = false;
  generatorDir.value = s.generatorDir || d.generatorDir;
  artifactDir.value = s.artifactDir || d.artifactDir;
  trainTimeout.value = s.trainTimeoutSeconds || d.trainTimeoutSeconds;
  firmwareTimeout.value = s.firmwareTimeoutSeconds || d.firmwareTimeoutSeconds;
  pollInterval.value = s.pollIntervalSeconds || d.pollIntervalSeconds;
  specAttempts.value = s.specAttempts || d.specAttempts;
}

async function load() {
  loading.value = true;
  try {
    applySettings(await adminApi.softwareSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadStatus() {
  statusLoading.value = true;
  try {
    status.value = await getProductJsonStatus();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    statusLoading.value = false;
  }
}

/** 页头刷新：配置与运行时状态一起重读，切不切换标签都拿到同一份最新数据 */
async function refreshActive() {
  refreshing.value = true;
  try {
    await Promise.all([load(), loadStatus()]);
  } finally {
    refreshing.value = false;
  }
}

async function save() {
  if (clearPassword.value && password.value.trim()) {
    ElMessage.warning("「清除密码」和「新密码」不能同时填");
    return;
  }
  const payload: AdminSoftwareSettingsInput = {
    productJsonMode: mode.value,
    productJsonLive: live.value,
    productJsonBase: base.value.trim(),
    productJsonUser: user.value.trim(),
    generatorDir: generatorDir.value.trim(),
    artifactDir: artifactDir.value.trim(),
    trainTimeoutSeconds: trainTimeout.value,
    firmwareTimeoutSeconds: firmwareTimeout.value,
    pollIntervalSeconds: pollInterval.value,
    specAttempts: specAttempts.value,
  };
  if (password.value) payload.productJsonPassword = password.value;
  if (clearPassword.value) payload.clearPassword = true;

  saving.value = true;
  try {
    applySettings(await adminApi.updateSoftwareSettings(payload));
    ElMessage.success("软件固件配置已保存，新任务立即生效");
    await loadStatus();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

function formatSeconds(value: number): string {
  if (!value) return "—";
  if (value < 60) return `${value} 秒`;
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
}

/** 把表单填回内置默认值（保存后生效） */
function resetToDefaults() {
  const d = data.value?.defaults;
  if (!d) return;
  mode.value = d.productJsonMode;
  live.value = d.productJsonLive;
  base.value = d.productJsonBase;
  user.value = d.productJsonUser;
  generatorDir.value = d.generatorDir;
  artifactDir.value = d.artifactDir;
  trainTimeout.value = d.trainTimeoutSeconds;
  firmwareTimeout.value = d.firmwareTimeoutSeconds;
  pollInterval.value = d.pollIntervalSeconds;
  specAttempts.value = d.specAttempts;
  password.value = "";
  clearPassword.value = false;
  ElMessage.info("已填入默认值，点击「保存配置」后生效");
}

onMounted(async () => {
  await load();
  await loadStatus();
});

defineExpose({ refresh: refreshActive });
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>软件固件配置</h1>
        <p>
          产品版本 JSON 生成分支、厂商平台账号、生成器目录与等待预算；
          保存后立即对新任务生效。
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

    <nav class="hwadmin-tabs" role="tablist" aria-label="软件固件配置视图">
      <button
        v-for="(item, index) in TABS"
        :id="`swadmin-tab-${item.id}`"
        :key="item.id"
        type="button"
        role="tab"
        class="hwadmin-tab"
        :aria-selected="tab === item.id"
        :aria-controls="`swadmin-panel-${item.id}`"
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
      <!-- 生成配置 -->
      <div
        v-show="tab === 'basics'"
        id="swadmin-panel-basics"
        role="tabpanel"
        aria-labelledby="swadmin-tab-basics"
        class="hwadmin-stack"
      >
        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>生成参数</h2>
              <span>产品版本 JSON 分支、厂商平台账号、生成器目录与等待预算</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-button @click="resetToDefaults">恢复默认值</el-button>
              <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
            </div>
          </header>

          <div v-loading="loading" class="hwadmin-form">
            <el-form label-position="top">
              <div class="hwadmin-grid-2">
                <el-form-item label="软件生成分支">
                  <el-select v-model="mode" style="width: 100%">
                    <el-option label="off · 关闭（只走远端执行器）" value="off" />
                    <el-option label="auto · 命中模组才走（不可用自动回退）" value="auto" />
                    <el-option label="force · 命中必须走（不可用直接报错）" value="force" />
                  </el-select>
                  <div class="hwadmin-help">
                    <b>auto</b> 是默认值：只有需求命中已支持模组（CI-03T 等）时才走新分支，
                    其余需求与以前完全一致；生成器目录缺失时自动回退远端执行器。<b>off</b> 可一键关掉新分支。
                  </div>
                </el-form-item>

                <el-form-item label="在线固件构建">
                  <el-select v-model="live" style="width: 100%">
                    <el-option label="off · 只生成产品版本 JSON" value="off" />
                    <el-option label="auto · 配了账号才连云构建" value="auto" />
                    <el-option label="required · 必须连云（缺账号报错）" value="required" />
                  </el-select>
                  <div class="hwadmin-help">
                    默认 <b>auto</b>；关掉后只做「spec → 产品版本 JSON → 校验」，JSON 仍会出现在产品 → 软件固件里供下载；
                    打开后还会提交厂商平台训练并构建固件（<b>会消耗平台的训练次数</b>）。
                  </div>
                </el-form-item>
              </div>

              <el-form-item label="厂商平台接口地址">
                <el-input
                  v-model="base"
                  maxlength="500"
                  :placeholder="`默认 ${defaults?.productJsonBase ?? ''}`"
                />
                <div class="hwadmin-help">
                  这里填的是<b>接口地址</b>（供本服务调导入/训练），不是用户打开的官网。
                  用户下载产品版本 JSON 后，要自己到
                  <a :href="SMART_PI_PLATFORM_URL" target="_blank" rel="noopener noreferrer">
                    {{ SMART_PI_PLATFORM_NAME }}（{{ SMART_PI_PLATFORM_URL }}）
                  </a>
                  的「{{ SMART_PI_IMPORT_PATH }}」导入，再生成 SDK / 固件。
                </div>
              </el-form-item>

              <div class="hwadmin-grid-2">
                <el-form-item label="平台账号">
                  <el-input
                    v-model="user"
                    maxlength="200"
                    autocomplete="off"
                    :placeholder="defaults?.productJsonUser ? `默认 ${defaults.productJsonUser}` : '平台登录账号（默认未配置）'"
                  />
                </el-form-item>
                <el-form-item label="平台密码">
                  <el-input
                    v-model="password"
                    type="password"
                    show-password
                    maxlength="500"
                    autocomplete="new-password"
                    :placeholder="data?.settings.hasPassword || defaults?.hasPassword ? '已配置，留空表示不修改' : '平台登录密码（默认未配置）'"
                  />
                  <el-checkbox v-model="clearPassword" :disabled="!data?.settings.hasPassword">
                    清除已保存的密码（改回默认）
                  </el-checkbox>
                  <div class="hwadmin-help">
                    账号密码仅保存在服务端数据库，接口不回传明文；留空提交不会覆盖已有密码。
                  </div>
                </el-form-item>
              </div>

              <div class="hwadmin-grid-2">
                <el-form-item label="生成器目录">
                  <el-input
                    v-model="generatorDir"
                    maxlength="500"
                    :placeholder="`默认 ${defaults?.generatorDir ?? 'vendor/productjson-ts'}`"
                  />
                  <div class="hwadmin-help">
                    产品版本 JSON 生成器所在目录（需包含 <code>src/</code> 与 <code>data/</code>），
                    默认仓库内 <code>{{ defaults?.generatorDir }}</code>；相对路径基于服务进程工作目录。
                  </div>
                </el-form-item>

                <el-form-item label="产物存储目录">
                  <el-input
                    v-model="artifactDir"
                    maxlength="500"
                    :placeholder="`默认 ${defaults?.artifactDir ?? 'data/software/productjson'}`"
                  />
                  <div class="hwadmin-help">
                    产品版本 JSON（以及 spec / 校验报告）的保存目录，默认
                    <code>{{ defaults?.artifactDir }}</code>；相对路径基于服务进程工作目录。
                    Docker 部署建议放在已挂载的卷内，否则重建容器会丢文件（数据库里的固件链接不受影响）。
                  </div>
                </el-form-item>
              </div>

              <div class="hwadmin-grid-2">
                <el-form-item label="云端训练最长等待（秒）">
                  <el-input-number v-model="trainTimeout" :min="60" :max="7200" :step="60" />
                  <div class="hwadmin-help">
                    默认 {{ defaults?.trainTimeoutSeconds ?? 1800 }} 秒（实测云端训练约 2–3 分钟）。
                  </div>
                </el-form-item>
                <el-form-item label="固件构建最长等待（秒）">
                  <el-input-number v-model="firmwareTimeout" :min="60" :max="7200" :step="60" />
                  <div class="hwadmin-help">
                    默认 {{ defaults?.firmwareTimeoutSeconds ?? 900 }} 秒（实测固件构建约 30 秒）。
                  </div>
                </el-form-item>
              </div>

              <div class="hwadmin-grid-2">
                <el-form-item label="状态轮询间隔（秒）">
                  <el-input-number v-model="pollInterval" :min="2" :max="300" :step="5" />
                  <div class="hwadmin-help">
                    默认 {{ defaults?.pollIntervalSeconds ?? 20 }} 秒；间隔太小会频繁打平台接口。
                  </div>
                </el-form-item>
                <el-form-item label="spec 生成尝试次数">
                  <el-input-number v-model="specAttempts" :min="1" :max="4" :step="1" step-strictly />
                  <div class="hwadmin-help">
                    默认 {{ defaults?.specAttempts ?? 2 }} 次：第一次生成，校验不过再带报告修一次。
                  </div>
                </el-form-item>
              </div>
            </el-form>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">
              最后更新：<b>{{ data?.settings.updatedAt || "—" }}</b>
            </span>
            <span class="hwadmin-panel-note">保存后立即对新任务生效</span>
          </footer>
        </section>
      </div>

      <!-- 生效状态 -->
      <div
        v-show="tab === 'status'"
        id="swadmin-panel-status"
        role="tabpanel"
        aria-labelledby="swadmin-tab-status"
        class="hwadmin-stack"
      >
        <div class="hwadmin-kpis">
          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">软件生成分支</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M6 3v18M6 8h5a4 4 0 0 1 4 4v3M18 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z" />
                </svg>
              </span>
            </div>
            <strong>{{ resolved?.mode ?? "—" }}</strong>
            <span class="hwadmin-kpi-hint">{{ MODE_HINT[resolved?.mode ?? ""] || "等待读取" }}</span>
          </div>

          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">在线固件构建</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M17.5 19a4.5 4.5 0 0 0 .4-8.98A6 6 0 0 0 6.2 9.2 4.5 4.5 0 0 0 6.5 19h11Z" />
                </svg>
              </span>
            </div>
            <strong>{{ resolved?.live ?? "—" }}</strong>
            <span class="hwadmin-kpi-hint">{{ LIVE_HINT[resolved?.live ?? ""] || "等待读取" }}</span>
          </div>

          <div class="hwadmin-kpi" :class="generatorPill.cls === 'is-ready' ? 'is-success' : generatorPill.cls === 'is-failed' ? 'is-danger' : 'is-muted'">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">生成器</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M8 9l-4 3 4 3M16 9l4 3-4 3M13 5l-2 14" />
                </svg>
              </span>
            </div>
            <strong>{{ generatorPill.text }}</strong>
            <span class="hwadmin-kpi-hint">
              {{ status ? (status.lib.ok ? "产品版本 JSON 生成器已加载" : "生成器加载失败，见下方错误") : "正在检查生成器…" }}
            </span>
          </div>

          <div class="hwadmin-kpi" :class="!status ? 'is-muted' : unsupportedCount ? 'is-warning' : 'is-success'">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">支持模组</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 5h6v6H4zM14 5h6v6h-6zM4 13h6v6H4zM14 13h6v6h-6z" />
                </svg>
              </span>
            </div>
            <strong>{{ supportText }}</strong>
            <span class="hwadmin-kpi-hint">可自动生成产品版本 JSON</span>
          </div>

          <div class="hwadmin-kpi" :class="resolved?.user ? 'is-success' : 'is-muted'">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">平台账号</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2" />
                </svg>
              </span>
            </div>
            <strong>{{ resolved?.user ? "已配置" : "未配置" }}</strong>
            <span class="hwadmin-kpi-hint">{{ resolved?.hasPassword ? "账号 + 密码" : "缺少平台密码" }}</span>
          </div>
        </div>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>合并后的实际配置</h2>
              <span>后台配置 + 内置默认值的真实生效值</span>
            </div>
          </header>

          <div v-loading="statusLoading" class="hwadmin-panel-body">
            <el-alert
              v-if="status && !status.lib.ok"
              type="error"
              show-icon
              :closable="false"
              title="生成器不可用：所有模组都无法自动生成产品版本 JSON"
              :description="status.lib.error || '请检查「生成配置 → 生成器目录」'"
              style="margin-bottom: 14px"
            />
            <dl v-if="resolved" class="hwadmin-detail-grid">
              <div class="hwadmin-detail-item">
                <dt>软件生成分支</dt>
                <dd>
                  <span class="hwadmin-status is-info">
                    <i></i>{{ resolved.mode }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>在线固件构建</dt>
                <dd>
                  <span class="hwadmin-status is-info">
                    <i></i>{{ resolved.live }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>平台账号</dt>
                <dd>{{ resolved.user || "未配置" }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>平台密码</dt>
                <dd>
                  <span class="hwadmin-status" :class="resolved.hasPassword ? 'is-ready' : 'is-failed'">
                    <i></i>{{ resolved.hasPassword ? "已配置" : "缺失" }}
                  </span>
                </dd>
              </div>
              <div class="hwadmin-detail-item sw-span-2">
                <dt>平台地址</dt>
                <dd class="hwadmin-mono sw-break">{{ resolved.base || "—" }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>生成器目录</dt>
                <dd class="hwadmin-mono sw-break">{{ resolved.dir }}</dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>产物目录</dt>
                <dd class="hwadmin-mono sw-break">{{ resolved.artifactDir }}</dd>
              </div>
              <div class="hwadmin-detail-item sw-span-2">
                <dt>生成器状态 / 加载入口</dt>
                <dd>
                  <span class="hwadmin-status" :class="generatorPill.cls">
                    <i></i>{{ generatorPill.text }}
                  </span>
                  <span v-if="status?.lib.entry" class="hwadmin-mono sw-break"> {{ status.lib.entry }}</span>
                  <span v-else-if="status && !status.lib.ok" class="sw-bad sw-break"> {{ status.lib.error }}</span>
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>训练等待 / 固件等待</dt>
                <dd>
                  {{ formatSeconds(resolved.trainTimeoutSec) }} / {{ formatSeconds(resolved.firmwareTimeoutSec) }}
                </dd>
              </div>
              <div class="hwadmin-detail-item">
                <dt>轮询间隔 / spec 尝试</dt>
                <dd>{{ resolved.pollIntervalSec }} 秒 / {{ resolved.specAttempts }} 次</dd>
              </div>
            </dl>
            <p v-else class="hwadmin-help">正在读取…</p>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">
              最后更新：<b>{{ data?.settings.updatedAt || "—" }}</b>
            </span>
            <span class="hwadmin-panel-note">改完「生成配置」后，来这里确认真实生效值</span>
          </footer>
        </section>
      </div>

      <!-- 模组矩阵 -->
      <div
        v-show="tab === 'matrix'"
        id="swadmin-panel-matrix"
        role="tabpanel"
        aria-labelledby="swadmin-tab-matrix"
        class="hwadmin-stack"
      >
        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>模组支持矩阵</h2>
              <span>哪些模组能自动生成产品版本 JSON（固件）；暂不支持的模组会显式提示并交回远端执行器</span>
            </div>
            <div class="hwadmin-panel-tools">
              <span class="hwadmin-status" :class="matrixPill.cls">
                <i></i>{{ matrixPill.text }}
              </span>
            </div>
          </header>

          <div v-loading="statusLoading" class="hwadmin-panel-body is-flush">
            <div v-if="status && (!matrixReady || !status.lib.ok)" class="sw-matrix-alerts">
              <el-alert
                v-if="!matrixReady"
                type="warning"
                show-icon
                :closable="false"
                title="当前后端没有返回模组矩阵"
                description="后端进程可能还是本次改动之前的版本（未以 watch 模式运行），重启后端后刷新即可。"
              />
              <el-alert
                v-if="!status.lib.ok"
                type="error"
                show-icon
                :closable="false"
                title="生成器不可用：所有模组都无法自动生成产品版本 JSON"
                :description="status.lib.error || '请检查「生成配置 → 生成器目录」'"
              />
            </div>

            <div v-if="status" class="sw-matrix-summary">
              共 <b>{{ matrixRows.length }}</b> 个模组：
              <b class="sw-good">{{ supportedCount }}</b> 个支持自动生成，
              <b :class="unsupportedCount ? 'sw-bad' : ''">{{ unsupportedCount }}</b> 个暂不支持
            </div>

            <el-table
              :data="matrixRows"
              class="hwadmin-table"
              empty-text="暂无模组数据"
            >
              <el-table-column label="模组" min-width="190">
                <template #default="{ row }">
                  <div class="hwadmin-cell">
                    <span class="hwadmin-name">{{ row.name }}</span>
                    <span class="hwadmin-cell-sub" :title="row.aliases.join(' / ')">
                      {{ row.aliases.join(" / ") || "—" }}
                    </span>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="自动生成 JSON" width="120">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="row.supported ? 'is-ready' : 'is-muted'">
                    <i></i>{{ row.supported ? "支持" : "暂不支持" }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="平台标识" min-width="230">
                <template #default="{ row }">
                  <span v-if="row.supported" class="hwadmin-mono sw-break">
                    module_id {{ row.moduleId }} · {{ row.pSystem }} · {{ row.chipType }}
                    <template v-if="row.pinCount"> · {{ row.pinCount }} 脚</template>
                  </span>
                  <span v-else class="hwadmin-muted">—</span>
                </template>
              </el-table-column>
              <el-table-column label="说明" min-width="300">
                <template #default="{ row }">
                  <span :class="row.supported ? '' : 'hwadmin-muted'">{{ row.note }}</span>
                </template>
              </el-table-column>
            </el-table>

            <div class="sw-matrix-foot hwadmin-help">
              新增一个模组要同时补三样：生成器里的编译实现（对应上游 <code>blockToJson/&lt;模组&gt;.php</code>）、
              <code>capability.json</code> 的能力字典条目、以及金标准样例回归。
              只往字典里加一行是不够的——编译出来的结构仍是 CI-03T 的形状，校验也会与编译器同源而放行。
            </div>
          </div>
        </section>
      </div>
    </div>
  </section>
</template>

<style scoped>
.sw-break {
  word-break: break-all;
}

.sw-good {
  color: var(--c-success, #22c55e);
}

.sw-bad {
  color: var(--c-danger, #ef4444);
}

.sw-span-2 {
  grid-column: span 2;
}

.sw-matrix-alerts {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px 14px 0;
}

.sw-matrix-summary {
  padding: 12px 14px 6px;
  color: var(--c-text3);
  font-size: 13px;
}

.sw-matrix-summary b {
  color: var(--c-text);
  font-weight: 600;
}

.sw-matrix-summary b.sw-good {
  color: var(--c-success);
}

.sw-matrix-summary b.sw-bad {
  color: var(--c-danger);
}

.sw-matrix-foot {
  padding: 10px 14px 14px;
}

@media (max-width: 1024px) {
  .sw-span-2 {
    grid-column: auto;
  }
}
</style>
