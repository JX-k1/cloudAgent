<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import {
  adminApi,
  type AdminEdaChatMessage,
  type AdminEdaChatProject,
  type AdminEdaChatSettings,
  type AdminEdaChatStats,
  type AdminEdaChatTokenReport,
  type AdminEdaPlugin,
  type AdminEdaTool,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const activeTab = ref("records");

const list = ref<AdminEdaChatProject[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const loading = ref(false);
const error = ref("");

const stats = ref<AdminEdaChatStats | null>(null);
const settings = ref<AdminEdaChatSettings | null>(null);
const limitInput = ref(30);
const savingSettings = ref(false);
const settingsMessage = ref("");

const selected = ref<AdminEdaChatProject | null>(null);
const messages = ref<AdminEdaChatMessage[]>([]);
const messagesLoading = ref(false);

const tokenReport = ref<AdminEdaChatTokenReport | null>(null);
const tokenLoading = ref(false);
const tokenDays = ref(7);
const tools = ref<AdminEdaTool[]>([]);
const plugins = ref<AdminEdaPlugin[]>([]);
const toolsLoading = ref(false);
const tokenRangeOptions = [
  { label: "近 7 天", value: 7 },
  { label: "近 30 天", value: 30 },
  { label: "近 90 天", value: 90 },
];

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const data = await adminApi.edaChats(page.value, pageSize, keyword.value.trim());
    list.value = data.list;
    total.value = data.total;
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}

async function loadStats(): Promise<void> {
  try {
    stats.value = await adminApi.edaChatStats();
  } catch (e) {
    error.value = errMsg(e);
  }
}

async function loadSettings(): Promise<void> {
  try {
    settings.value = await adminApi.edaChatSettings();
    limitInput.value = settings.value.dailyChatLimit;
  } catch (e) {
    error.value = errMsg(e);
  }
}

async function loadTokenReport(): Promise<void> {
  tokenLoading.value = true;
  try {
    tokenReport.value = await adminApi.edaChatTokenUsage(tokenDays.value);
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    tokenLoading.value = false;
  }
}

async function loadTools(): Promise<void> {
  toolsLoading.value = true;
  try {
    const data = await adminApi.edaTools();
    tools.value = data.tools;
    plugins.value = data.plugins;
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    toolsLoading.value = false;
  }
}

async function saveSettings(): Promise<void> {  if (savingSettings.value) return;
  const limit = Number(limitInput.value);
  if (!Number.isFinite(limit) || limit < 0) {
    settingsMessage.value = "上限必须是不小于 0 的整数";
    return;
  }
  savingSettings.value = true;
  settingsMessage.value = "";
  try {
    settings.value = await adminApi.updateEdaChatSettings(Math.floor(limit));
    limitInput.value = settings.value.dailyChatLimit;
    settingsMessage.value = "已保存，立即生效";
    setTimeout(() => {
      if (settingsMessage.value === "已保存，立即生效") settingsMessage.value = "";
    }, 2500);
  } catch (e) {
    settingsMessage.value = errMsg(e);
  } finally {
    savingSettings.value = false;
  }
}

async function refreshAll(): Promise<void> {
  await Promise.all([load(), loadStats(), loadSettings()]);
  if (activeTab.value === "tokens") await loadTokenReport();
}

async function openProject(project: AdminEdaChatProject): Promise<void> {
  selected.value = project;
  messages.value = [];
  messagesLoading.value = true;
  try {
    const data = await adminApi.edaChatMessages(project.id);
    messages.value = data.messages;
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    messagesLoading.value = false;
  }
}

function search(): void {
  page.value = 1;
  void load();
}

function prevPage(): void {
  if (page.value <= 1) return;
  page.value -= 1;
  void load();
}

function nextPage(): void {
  if (page.value * pageSize >= total.value) return;
  page.value += 1;
  void load();
}

function formatTime(value: string | null): string {
  return value ? value.replace("T", " ").slice(0, 19) : "—";
}

function formatNumber(value: number | null | undefined): string {
  return Number(value ?? 0).toLocaleString("zh-CN");
}

function formatDuration(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 1000) return `${value}ms`;
  return `${(value / 1000).toFixed(1)}s`;
}

watch(tokenDays, () => {
  if (activeTab.value === "tokens") void loadTokenReport();
});

function toolModeLabel(mode: AdminEdaTool["mode"]): string {
  return mode === "write" ? "写入" : "只读";
}

function channelLabel(channel: AdminEdaTool["channel"]): string {
  return {
    project: "工程",
    schematic: "原理图",
    pcb: "PCB",
    supplier: "供应商",
  }[channel];
}

function pluginKindLabel(kind: AdminEdaPlugin["kind"]): string {
  return {
    kicad: "KiCad",
    connector: "连接器",
    external: "外部服务",
  }[kind];
}

watch(activeTab, (tab) => {
  if (tab === "tokens" && !tokenReport.value) void loadTokenReport();
  if (tab === "tools" && !tools.value.length) void loadTools();
});

onMounted(refreshAll);
</script>

<template>
  <section class="eda-chats">
    <header class="page-head">
      <div>
        <h1>工程问答</h1>
        <p>用户围绕本地 KiCad 工程向 AI 提问的记录，以及每日调用配额和 token 消耗。</p>
      </div>
      <el-button :loading="loading" @click="refreshAll">刷新数据</el-button>
    </header>

    <el-tabs v-model="activeTab" class="page-tabs">
      <el-tab-pane label="问答记录" name="records">
        <div class="stat-grid">
          <div class="stat-card">
            <span>问答工程</span>
            <strong>{{ formatNumber(stats?.projectCount) }}</strong>
          </div>
          <div class="stat-card">
            <span>消息总数</span>
            <strong>{{ formatNumber(stats?.messageCount) }}</strong>
          </div>
          <div class="stat-card">
            <span>累计调用</span>
            <strong>{{ formatNumber(stats?.totalCalls) }}</strong>
          </div>
          <div class="stat-card">
            <span>累计 Tokens</span>
            <strong>{{ formatNumber(stats?.totalTokens) }}</strong>
          </div>
          <div class="stat-card highlight">
            <span>今日调用</span>
            <strong>{{ formatNumber(stats?.todayCalls) }}</strong>
          </div>
          <div class="stat-card highlight">
            <span>今日 Tokens</span>
            <strong>{{ formatNumber(stats?.todayTokens) }}</strong>
          </div>
        </div>

        <section class="settings-card">
          <div class="settings-copy">
            <strong>每日问答上限</strong>
            <p>每个用户每天最多发起的工程问答次数，0 表示不限制。修改后立即生效。</p>
          </div>
          <div class="settings-form">
            <el-input-number
              v-model="limitInput"
              :min="0"
              :max="100000"
              :step="1"
              controls-position="right"
              aria-label="每日工程问答上限"
            />
            <el-button type="primary" :loading="savingSettings" @click="saveSettings">
              保存
            </el-button>
          </div>
          <span v-if="settingsMessage" class="settings-message">{{ settingsMessage }}</span>
        </section>

        <div class="toolbar">
          <form class="search" @submit.prevent="search">
            <el-input
              v-model="keyword"
              placeholder="搜索工程名、产品名或用户名"
              clearable
              @clear="search"
            />
            <el-button type="primary" native-type="submit">搜索</el-button>
          </form>
          <span class="muted">共 {{ total }} 个工程</span>
        </div>

        <p v-if="error" class="error">{{ error }}</p>
        <p v-if="loading" class="muted">加载中…</p>

        <div v-if="list.length" class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>工程</th>
                <th>产品</th>
                <th>用户</th>
                <th>消息</th>
                <th>调用</th>
                <th>累计 Tokens</th>
                <th>最近提问</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in list" :key="item.id">
                <td>
                  <strong>{{ item.name }}</strong>
                  <span class="mono project-id">{{ item.id }}</span>
                </td>
                <td>{{ item.product_name || "未关联" }}</td>
                <td>{{ item.username || item.user_id }}</td>
                <td>{{ formatNumber(item.message_count) }}</td>
                <td>{{ formatNumber(item.call_count) }}</td>
                <td>{{ formatNumber(item.total_tokens) }}</td>
                <td>{{ formatTime(item.last_message_at) }}</td>
                <td class="actions">
                  <el-button link type="primary" @click="openProject(item)">
                    查看记录
                  </el-button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else-if="!loading" class="muted empty">还没有工程问答记录。</p>

        <footer v-if="total > pageSize" class="pager">
          <el-button size="small" :disabled="page <= 1" @click="prevPage">上一页</el-button>
          <span>{{ page }} / {{ Math.ceil(total / pageSize) }}</span>
          <el-button size="small" :disabled="page * pageSize >= total" @click="nextPage">
            下一页
          </el-button>
        </footer>
      </el-tab-pane>

      <el-tab-pane label="Token 用量" name="tokens">
        <div v-loading="tokenLoading" class="token-panel">
          <div class="toolbar">
            <h2 class="page-h2">Token 用量</h2>
            <el-select v-model="tokenDays" style="width: 120px">
              <el-option
                v-for="item in tokenRangeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
          </div>
          <p v-if="error" class="error">{{ error }}</p>

          <div class="stat-grid">
            <div class="stat-card">
              <span>今日 Token</span>
              <strong>{{ formatNumber(tokenReport?.today.totalTokens) }}</strong>
            </div>
            <div class="stat-card">
              <span>今日问答</span>
              <strong>{{ formatNumber(tokenReport?.today.calls) }}</strong>
            </div>
            <div class="stat-card">
              <span>近 {{ tokenReport?.days || tokenDays }} 天 Token</span>
              <strong>{{ formatNumber(tokenReport?.period.totalTokens) }}</strong>
            </div>
            <div class="stat-card">
              <span>近 {{ tokenReport?.days || tokenDays }} 天问答</span>
              <strong>{{ formatNumber(tokenReport?.period.calls) }}</strong>
            </div>
            <div class="stat-card highlight">
              <span>平均耗时</span>
              <strong>{{ formatDuration(tokenReport?.period.avgDurationMs) }}</strong>
            </div>
          </div>

          <div class="panel">
            <div class="panel-header">
              <span class="ph-title">每日用量</span>
              <span class="muted">
                输入 {{ formatNumber(tokenReport?.period.inputTokens) }} / 输出
                {{ formatNumber(tokenReport?.period.outputTokens) }}
              </span>
            </div>
            <el-table :data="tokenReport?.daily || []" border size="small" style="width: 100%">
              <el-table-column prop="date" label="日期" width="120" />
              <el-table-column prop="calls" label="问答数" width="90" />
              <el-table-column label="输入" width="110">
                <template #default="{ row }">{{ formatNumber(row.inputTokens) }}</template>
              </el-table-column>
              <el-table-column label="输出" width="110">
                <template #default="{ row }">{{ formatNumber(row.outputTokens) }}</template>
              </el-table-column>
              <el-table-column label="总 Token" width="120">
                <template #default="{ row }">
                  <strong>{{ formatNumber(row.totalTokens) }}</strong>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="panel">
            <div class="panel-header">
              <span class="ph-title">按模型</span>
            </div>
            <el-table :data="tokenReport?.byModel || []" border size="small" style="width: 100%">
              <el-table-column prop="model" label="模型" min-width="180" />
              <el-table-column prop="calls" label="问答数" width="90" />
              <el-table-column label="输入" width="110">
                <template #default="{ row }">{{ formatNumber(row.inputTokens) }}</template>
              </el-table-column>
              <el-table-column label="输出" width="110">
                <template #default="{ row }">{{ formatNumber(row.outputTokens) }}</template>
              </el-table-column>
              <el-table-column label="总 Token" width="120">
                <template #default="{ row }">
                  <strong>{{ formatNumber(row.totalTokens) }}</strong>
                </template>
              </el-table-column>
              <el-table-column label="平均耗时" width="100">
                <template #default="{ row }">{{ formatDuration(row.avgDurationMs) }}</template>
              </el-table-column>
            </el-table>
          </div>

          <div class="panel">
            <div class="panel-header">
              <span class="ph-title">按用户</span>
            </div>
            <el-table :data="tokenReport?.byUser || []" border size="small" style="width: 100%">
              <el-table-column prop="username" label="用户" min-width="160" />
              <el-table-column prop="calls" label="问答数" width="90" />
              <el-table-column label="输入" width="110">
                <template #default="{ row }">{{ formatNumber(row.inputTokens) }}</template>
              </el-table-column>
              <el-table-column label="输出" width="110">
                <template #default="{ row }">{{ formatNumber(row.outputTokens) }}</template>
              </el-table-column>
              <el-table-column label="总 Token" width="120">
                <template #default="{ row }">
                  <strong>{{ formatNumber(row.totalTokens) }}</strong>
                </template>
              </el-table-column>
            </el-table>
          </div>

          <div class="panel">
            <div class="panel-header">
              <span class="ph-title">最近问答</span>
              <span class="muted">最多 50 条</span>
            </div>
            <el-table :data="tokenReport?.recent || []" border size="small" style="width: 100%">
              <el-table-column label="时间" width="170">
                <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
              </el-table-column>
              <el-table-column prop="username" label="用户" width="120" />
              <el-table-column prop="model" label="模型" min-width="160" />
              <el-table-column label="输入" width="95">
                <template #default="{ row }">{{ formatNumber(row.inputTokens) }}</template>
              </el-table-column>
              <el-table-column label="输出" width="95">
                <template #default="{ row }">{{ formatNumber(row.outputTokens) }}</template>
              </el-table-column>
              <el-table-column label="总 Token" width="110">
                <template #default="{ row }">
                  <strong>{{ formatNumber(row.totalTokens) }}</strong>
                </template>
              </el-table-column>
              <el-table-column label="耗时" width="90">
                <template #default="{ row }">{{ formatDuration(row.durationMs) }}</template>
              </el-table-column>
            </el-table>
          </div>
        </div>
      </el-tab-pane>

      <el-tab-pane label="工具与插件" name="tools">
        <div v-loading="toolsLoading" class="tools-panel">
          <div class="stat-grid">
            <div class="stat-card">
              <span>模型可用工具</span>
              <strong>{{ tools.length }}</strong>
            </div>
            <div class="stat-card">
              <span>只读工具</span>
              <strong>{{ tools.filter((item) => item.mode === "read").length }}</strong>
            </div>
            <div class="stat-card highlight">
              <span>写入工具</span>
              <strong>{{ tools.filter((item) => item.mode === "write").length }}</strong>
            </div>
            <div class="stat-card">
              <span>依赖/插件</span>
              <strong>{{ plugins.length }}</strong>
            </div>
          </div>

          <p class="tools-intro">
            本地 KiCad 工程问答通过下列工具读取工程并生成修改计划。写入工具只生成计划，
            必须在卡片确认后才会执行。
          </p>

          <section class="panel">
            <div class="panel-header">
              <span class="ph-title">模型工具</span>
              <span class="muted">按工具名、权限和通道列出</span>
            </div>
            <el-table :data="tools" border size="small" style="width: 100%">
              <el-table-column prop="name" label="工具名" min-width="230">
                <template #default="{ row }">
                  <span class="mono">{{ row.name }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="label" label="名称" width="140" />
              <el-table-column label="权限" width="90">
                <template #default="{ row }">
                  <el-tag
                    size="small"
                    :type="row.mode === 'write' ? 'warning' : 'info'"
                  >
                    {{ toolModeLabel(row.mode) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="通道" width="90">
                <template #default="{ row }">{{ channelLabel(row.channel) }}</template>
              </el-table-column>
              <el-table-column prop="description" label="用途" min-width="360" />
            </el-table>
          </section>

          <section class="panel">
            <div class="panel-header">
              <span class="ph-title">插件与依赖</span>
              <span class="muted">连接器、KiCad API 和外部服务</span>
            </div>
            <el-table :data="plugins" border size="small" style="width: 100%">
              <el-table-column prop="name" label="名称" min-width="210" />
              <el-table-column label="类型" width="100">
                <template #default="{ row }">{{ pluginKindLabel(row.kind) }}</template>
              </el-table-column>
              <el-table-column label="必需" width="80">
                <template #default="{ row }">
                  <el-tag size="small" :type="row.required ? 'danger' : 'info'">
                    {{ row.required ? "必需" : "可选" }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="description" label="用途" min-width="260" />
              <el-table-column prop="requirement" label="配置要求" min-width="320" />
            </el-table>
          </section>
        </div>
      </el-tab-pane>
    </el-tabs>

    <div v-if="selected" class="dialog-mask" @click.self="selected = null">
      <div class="dialog">
        <header class="dialog-head">
          <div>
            <h2>{{ selected.name }} · 问答记录</h2>
            <p class="muted">{{ selected.username || selected.user_id }} · {{ selected.product_name || "未关联产品" }} · {{ messages.length }} 条消息</p>
          </div>
          <el-button link type="primary" @click="selected = null">关闭</el-button>
        </header>

        <div class="dialog-stats">
          <span class="pill">{{ formatNumber(selected.call_count) }} 次调用</span>
          <span class="pill">{{ formatNumber(selected.total_tokens) }} tokens</span>
          <span class="pill">最近 {{ formatTime(selected.last_message_at) }}</span>
        </div>

        <p v-if="messagesLoading" class="muted">加载中…</p>
        <div v-else class="messages">
          <div
            v-for="message in messages"
            :key="message.id"
            class="message"
            :class="message.role"
          >
            <div class="message-meta">
              <span class="role">{{ message.role === "human" ? "用户" : "AI" }}</span>
              <span class="time">{{ formatTime(message.created_at) }}</span>
            </div>
            <p>{{ message.content }}</p>
          </div>
          <p v-if="!messages.length" class="muted">没有消息。</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.eda-chats {
  max-width: 1180px;
  padding: 28px 32px 60px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
}

.kicker {
  display: block;
  margin-bottom: 4px;
  color: var(--c-primary, var(--accent));
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
}

.page-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.page-head p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.page-tabs {
  margin-top: 4px;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 16px;
}

.stat-card {
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.stat-card span {
  display: block;
  margin-bottom: 6px;
  color: var(--text-secondary);
  font-size: 12px;
}

.stat-card strong {
  color: var(--text);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
}

.stat-card.highlight {
  background: var(--accent-light);
  border-color: color-mix(in srgb, var(--accent) 30%, var(--border));
}

.stat-card.highlight strong {
  color: var(--accent);
}

.settings-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
  margin-bottom: 16px;
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.settings-copy {
  flex: 1;
  min-width: 240px;
}

.settings-copy strong {
  font-size: 14px;
}

.settings-copy p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
}

.settings-form {
  display: flex;
  align-items: center;
  gap: 8px;
}

.settings-message {
  color: var(--success, #15803d);
  font-size: 12px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.search {
  display: flex;
  flex: 1;
  gap: 8px;
  max-width: 520px;
}

.table-wrap {
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

th,
td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
}

th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-weight: 500;
}

tbody tr:hover {
  background: color-mix(in srgb, var(--accent) 4%, transparent);
}

.project-id {
  display: block;
  margin-top: 2px;
  color: var(--text-muted);
  font-size: 11px;
}

.actions {
  text-align: right;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 14px;
  color: var(--text-secondary);
  font-size: 12px;
}

.error {
  color: var(--danger);
  font-size: 13px;
}

.muted {
  color: var(--text-muted);
  font-size: 13px;
}

.empty {
  padding: 16px 0;
}

.token-panel .panel {
  margin-top: 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary);
}

.ph-title {
  font-size: 13px;
  font-weight: 600;
}

.dialog-mask {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 17, 23, 0.5);
}

.dialog {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 860px;
  max-height: 84vh;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg);
  color: var(--text);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.25);
}

.dialog-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.dialog-head h2 {
  margin: 0 0 2px;
  font-size: 16px;
}

.dialog-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.pill {
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 11px;
}

.messages {
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding-right: 4px;
}

.message {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.message.human {
  margin-left: 10%;
  border-color: color-mix(in srgb, var(--accent) 30%, var(--border));
  background: color-mix(in srgb, var(--accent) 6%, var(--bg));
}

.message.ai {
  margin-right: 10%;
}

.message-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 4px;
}

.role {
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.message p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

.time {
  color: var(--text-muted);
  font-size: 11px;
}

.tools-panel {
  display: grid;
  gap: 16px;
}

.tools-intro {
  margin: 0;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.7;
}

@media (max-width: 760px) {
  .eda-chats {
    padding: 20px 16px 48px;
  }

  .page-head,
  .toolbar {
    flex-direction: column;
    align-items: flex-start;
  }

  .search {
    max-width: none;
    width: 100%;
  }

  .settings-form {
    width: 100%;
  }
}
</style>
