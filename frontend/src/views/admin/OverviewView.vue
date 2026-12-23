<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminConversation,
  type AdminHardwareStats,
  type AdminHardwareTokenReport,
  type AdminUser,
  type DbStats,
  type TaskStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const router = useRouter();

const stats = ref<DbStats | null>(null);
const taskStats = ref<TaskStats | null>(null);
const tokenUsage = ref<AdminHardwareTokenReport | null>(null);
const hardware = ref<AdminHardwareStats | null>(null);
const productTotal = ref(0);
const productCounts = ref({ active: 0, archived: 0 });
const recentConversations = ref<AdminConversation[]>([]);
const recentUsers = ref<AdminUser[]>([]);
const loading = ref(false);
const updatedAt = ref("");

interface Shortcut {
  label: string;
  tab: string;
  query?: Record<string, string>;
}

const SHORTCUTS: Shortcut[] = [
  { label: "产品管理", tab: "products" },
  { label: "需求简报", tab: "requirement-briefs" },
  { label: "会话管理", tab: "conversations" },
  { label: "用户管理", tab: "users" },
  { label: "任务与交互", tab: "tasks" },
  { label: "硬件工作台", tab: "hardware", query: { tab: "projects" } },
  { label: "模型配置", tab: "model-settings" },
  { label: "平台设置", tab: "platform-settings" },
];

function go(tab: string, query?: Record<string, string>) {
  void router.push({ name: `admin-${tab}`, query });
}

function fmt(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString("zh-CN");
}

function pct(part: number | undefined, whole: number | undefined): number {
  if (!whole) return 0;
  return Math.round(((part || 0) / whole) * 100);
}

function width(part: number | undefined, whole: number | undefined): string {
  if (!whole) return "0%";
  return `${((part || 0) / whole) * 100}%`;
}

function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["—", ""];
  const normalized = String(value).replace("T", " ");
  const [date, time] = normalized.split(" ");
  return [date || normalized, (time || "").slice(0, 8)];
}

function initial(name: string | null | undefined): string {
  return (name || "?").slice(0, 1).toUpperCase();
}

function openConversation(conversation: AdminConversation) {
  go("conversations", { keyword: conversation.username });
}

const avgMsgsPerConv = computed(() => {
  const conv = stats.value?.conversationCount ?? 0;
  if (!conv) return "—";
  return ((stats.value?.messageCount ?? 0) / conv).toFixed(1);
});

const doneRate = computed(() => pct(taskStats.value?.completed, taskStats.value?.total));
const failRate = computed(() => pct(taskStats.value?.failed, taskStats.value?.total));

const storageMb = computed(() => ((hardware.value?.artifact_bytes ?? 0) / 1024 / 1024).toFixed(1));

const avgProjectMb = computed(() => {
  const count = hardware.value?.project_count ?? 0;
  const bytes = hardware.value?.artifact_bytes ?? 0;
  if (!count) return "—";
  return (bytes / 1024 / 1024 / count).toFixed(1);
});

const taskTone = computed(() => ((taskStats.value?.failed ?? 0) > 0 ? "is-danger" : "is-success"));

async function load(): Promise<void> {
  loading.value = true;
  const [s, ts, tu, hw, prod, conv, usr] = await Promise.allSettled([
    adminApi.stats(),
    adminApi.taskStats(),
    adminApi.hardwareTokenUsage(7),
    adminApi.hardwareStats(),
    adminApi.products({ page: 1, pageSize: 1, status: "all" }),
    adminApi.conversations(1, 5),
    adminApi.users(1, 5),
  ]);

  if (s.status === "fulfilled") stats.value = s.value;
  else ElMessage.error(errMsg(s.reason));
  if (ts.status === "fulfilled") taskStats.value = ts.value;
  if (tu.status === "fulfilled") tokenUsage.value = tu.value;
  if (hw.status === "fulfilled") hardware.value = hw.value;
  if (prod.status === "fulfilled") {
    productTotal.value = prod.value.total ?? 0;
    productCounts.value = prod.value.counts ?? { active: 0, archived: 0 };
  }
  if (conv.status === "fulfilled") recentConversations.value = conv.value.list || [];
  if (usr.status === "fulfilled") recentUsers.value = usr.value.list || [];

  updatedAt.value = new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  loading.value = false;
}

onMounted(load);
</script>

<template>
  <section v-loading="loading" class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>概览</h1>
        <p>平台规模、任务与硬件运行状态一览；点击指标卡片可直接进入对应管理页。</p>
      </div>
      <div class="hwadmin-head-actions">
        <span v-if="updatedAt" class="ov-updated">更新于 {{ updatedAt }}</span>
        <el-button :loading="loading" @click="load">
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

    <div class="hwadmin-body">
      <div class="hwadmin-kpis ov-kpis">
        <button type="button" class="hwadmin-kpi ov-kpi is-info" @click="go('users')">
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">用户</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(stats?.userCount) }}</strong>
          <span class="hwadmin-kpi-hint">注册账号</span>
        </button>

        <button type="button" class="hwadmin-kpi ov-kpi is-success" @click="go('products')">
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">产品</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 8l-9-5-9 5 9 5 9-5z" />
                <path d="M3 8v8l9 5 9-5V8" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(productTotal) }}</strong>
          <span class="hwadmin-kpi-hint">
            进行中 {{ fmt(productCounts.active) }} · 归档 {{ fmt(productCounts.archived) }}
          </span>
        </button>

        <button type="button" class="hwadmin-kpi ov-kpi" @click="go('conversations')">
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">会话</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(stats?.conversationCount) }}</strong>
          <span class="hwadmin-kpi-hint">软件设计对话</span>
        </button>

        <button type="button" class="hwadmin-kpi ov-kpi is-info" @click="go('conversations')">
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">消息</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h10" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(stats?.messageCount) }}</strong>
          <span class="hwadmin-kpi-hint">平均每会话 {{ avgMsgsPerConv }} 条</span>
        </button>

        <button type="button" class="hwadmin-kpi ov-kpi is-warning" @click="go('hardware', { tab: 'tokens' })">
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">今日 Token</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(tokenUsage?.today.totalTokens) }}</strong>
          <span class="hwadmin-kpi-hint">
            7 天 {{ fmt(tokenUsage?.period.totalTokens) }} · {{ fmt(tokenUsage?.period.calls) }} 次调用
          </span>
        </button>

        <button
          type="button"
          class="hwadmin-kpi ov-kpi"
          :class="taskTone"
          @click="go('tasks', { status: 'failed' })"
        >
          <span class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">失败 / 超时</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                <path d="M12 9v4M12 17h.01" />
              </svg>
            </span>
          </span>
          <strong>{{ fmt(taskStats?.failed) }}</strong>
          <span class="hwadmin-kpi-hint">
            失败率 {{ failRate }}% · 运行中 {{ fmt(taskStats?.running) }}
          </span>
        </button>
      </div>

      <div class="hwadmin-grid-2">
        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>AI 编程任务</h2>
              <span>近 7 天共 {{ fmt(taskStats?.total) }} 个</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-button link type="primary" @click="go('tasks')">查看全部 →</el-button>
            </div>
          </header>

          <div class="hwadmin-panel-body">
            <div class="ov-mini-row">
              <div class="ov-mini">
                <span class="ov-mini-num">{{ fmt(taskStats?.total) }}</span>
                <span class="ov-mini-label">总数</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num is-muted">{{ fmt(taskStats?.pending) }}</span>
                <span class="ov-mini-label">等待中</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num is-warning">{{ fmt(taskStats?.running) }}</span>
                <span class="ov-mini-label">运行中</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num is-success">{{ fmt(taskStats?.completed) }}</span>
                <span class="ov-mini-label">已完成</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num is-danger">{{ fmt(taskStats?.failed) }}</span>
                <span class="ov-mini-label">失败 / 超时</span>
              </div>
            </div>

            <div class="ov-bar">
              <span
                :style="{ width: width(taskStats?.completed, taskStats?.total), background: 'var(--c-success)' }"
              ></span>
              <span
                :style="{ width: width(taskStats?.running, taskStats?.total), background: 'var(--c-warning)' }"
              ></span>
              <span
                :style="{ width: width(taskStats?.pending, taskStats?.total), background: 'var(--c-text3)' }"
              ></span>
              <span
                :style="{ width: width(taskStats?.failed, taskStats?.total), background: 'var(--c-danger)' }"
              ></span>
            </div>

            <div class="ov-legend">
              <span><i style="background: var(--c-success)"></i>已完成 {{ doneRate }}%</span>
              <span><i style="background: var(--c-warning)"></i>运行中 {{ pct(taskStats?.running, taskStats?.total) }}%</span>
              <span><i style="background: var(--c-text3)"></i>等待中 {{ pct(taskStats?.pending, taskStats?.total) }}%</span>
              <span><i style="background: var(--c-danger)"></i>失败 / 超时 {{ failRate }}%</span>
            </div>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">完成率 <b>{{ doneRate }}%</b> · 失败率 <b>{{ failRate }}%</b></span>
          </footer>
        </section>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>硬件设计</h2>
              <span>{{ fmt(hardware?.project_count) }} 个项目</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-button link type="primary" @click="go('hardware', { tab: 'projects' })">进入工作台 →</el-button>
            </div>
          </header>

          <div class="hwadmin-panel-body">
            <div class="ov-mini-row">
              <div class="ov-mini">
                <span class="ov-mini-num">{{ fmt(hardware?.project_count) }}</span>
                <span class="ov-mini-label">项目</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num">{{ fmt(hardware?.design_count) }}</span>
                <span class="ov-mini-label">设计版本</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num">{{ fmt(hardware?.artifact_count) }}</span>
                <span class="ov-mini-label">制造文件</span>
              </div>
              <div class="ov-mini">
                <span class="ov-mini-num is-warning">{{ fmt(hardware?.generations_today) }}</span>
                <span class="ov-mini-label">今日生成</span>
              </div>
            </div>

            <div class="ov-meta">
              <span class="ov-meta-item">存储占用 <b>{{ storageMb }} MB</b></span>
              <span class="ov-meta-item">已归档 <b>{{ fmt(hardware?.archived_count) }}</b></span>
              <span class="ov-meta-item">平均每个项目 <b>{{ avgProjectMb }} MB</b></span>
            </div>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">
              今日已生成 <b>{{ fmt(hardware?.generations_today) }}</b> 次 · 制造文件 {{ fmt(hardware?.artifact_count) }} 个
            </span>
            <el-button link type="primary" @click="go('hardware', { tab: 'tokens' })">Token 用量 →</el-button>
          </footer>
        </section>
      </div>

      <div class="hwadmin-grid-2">
        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>最近会话</h2>
              <span>按最近更新排序</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-button link type="primary" @click="go('conversations')">全部会话 →</el-button>
            </div>
          </header>

          <div class="hwadmin-panel-body is-flush">
            <p v-if="!recentConversations.length" class="ov-empty">还没有会话数据</p>
            <button
              v-for="conv in recentConversations"
              :key="conv.id"
              type="button"
              class="ov-row"
              @click="openConversation(conv)"
            >
              <span class="ov-row-main">
                <span class="hwadmin-name">{{ conv.title || "未命名会话" }}</span>
                <span class="hwadmin-cell-sub">
                  #{{ conv.id }} · {{ conv.username }} · {{ conv.product_name || "未关联产品" }} ·
                  {{ conv.message_count }} 条消息
                </span>
              </span>
              <span class="hwadmin-time">
                <span>{{ splitTime(conv.updated_at)[0] }}</span>
                <em>{{ splitTime(conv.updated_at)[1] }}</em>
              </span>
            </button>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">共 <b>{{ fmt(stats?.conversationCount) }}</b> 个会话</span>
            <span class="hwadmin-panel-note">点击一行可按用户筛选会话</span>
          </footer>
        </section>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>最近注册用户</h2>
              <span>按注册时间倒序</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-button link type="primary" @click="go('users')">全部用户 →</el-button>
            </div>
          </header>

          <div class="hwadmin-panel-body is-flush">
            <p v-if="!recentUsers.length" class="ov-empty">还没有注册用户</p>
            <button
              v-for="user in recentUsers"
              :key="user.id"
              type="button"
              class="ov-row"
              @click="go('users')"
            >
              <span class="hwadmin-avatar">{{ initial(user.username) }}</span>
              <span class="ov-row-main">
                <span class="hwadmin-name">{{ user.username }}</span>
                <span class="hwadmin-cell-sub">
                  #{{ user.id }} · {{ user.is_admin ? "管理员" : "普通用户" }} ·
                  {{ user.conversation_count }} 个会话 · {{ user.message_count }} 条消息
                </span>
              </span>
              <span class="hwadmin-time">
                <span>{{ splitTime(user.created_at)[0] }}</span>
                <em>{{ splitTime(user.created_at)[1] }}</em>
              </span>
            </button>
          </div>

          <footer class="hwadmin-panel-foot">
            <span class="hwadmin-panel-note">共 <b>{{ fmt(stats?.userCount) }}</b> 个账号</span>
            <el-button link type="primary" @click="go('users')">用户管理 →</el-button>
          </footer>
        </section>
      </div>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>常用入口</h2>
            <span>快速进入日常管理页</span>
          </div>
        </header>
        <div class="hwadmin-panel-body">
          <div class="ov-shortcuts">
            <button
              v-for="item in SHORTCUTS"
              :key="item.label"
              type="button"
              @click="go(item.tab, item.query)"
            >
              {{ item.label }}
            </button>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.ov-updated {
  margin-right: 2px;
  color: var(--c-text3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* ── 指标卡片 ── */
.ov-kpis {
  grid-template-columns: repeat(6, minmax(0, 1fr));
}

/* 6 张卡片在窄屏按 3×2 / 2×3 排列，不沿用设计系统「最后一张占满整行」的规则 */
.ov-kpis .hwadmin-kpi:last-child {
  grid-column: auto;
}

.ov-kpi {
  width: 100%;
  font-family: inherit;
  font-size: inherit;
  color: var(--c-text);
  text-align: left;
  cursor: pointer;
}

.ov-kpi:focus-visible {
  outline: 2px solid var(--c-primary);
  outline-offset: 2px;
}

/* 失败 / 超时 卡片有异常时用红色数字，静止状态也能被注意到 */
.ov-kpi.is-danger {
  border-color: color-mix(in srgb, var(--c-danger) 28%, var(--c-border));
}

.ov-kpi.is-danger strong {
  color: var(--c-danger);
}

/* ── 任务 / 硬件指标 ── */
.ov-mini-row {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
  margin-bottom: 14px;
}

.ov-mini {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 56px;
}

.ov-mini-num {
  color: var(--c-text);
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.3px;
  font-variant-numeric: tabular-nums;
}

.ov-mini-num.is-muted {
  color: var(--c-text3);
}

.ov-mini-num.is-warning {
  color: var(--c-warning);
}

.ov-mini-num.is-success {
  color: var(--c-success);
}

.ov-mini-num.is-danger {
  color: var(--c-danger);
}

.ov-mini-label {
  color: var(--c-text3);
  font-size: 11.5px;
  font-weight: 600;
}

.ov-bar {
  display: flex;
  gap: 2px;
  height: 10px;
  overflow: hidden;
  border-radius: 5px;
  background: var(--c-bg);
}

.ov-bar span {
  display: block;
  height: 100%;
  transition: width 0.4s ease;
}

.ov-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 10px;
  color: var(--c-text3);
  font-size: 12px;
}

.ov-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ov-legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

.ov-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ov-meta-item {
  padding: 5px 10px;
  border: 1px solid var(--c-border);
  border-radius: 999px;
  background: var(--c-surface2);
  color: var(--c-text3);
  font-size: 11.5px;
}

.ov-meta-item b {
  color: var(--c-text2);
  font-weight: 600;
}

/* ── 最近列表 ── */
.ov-empty {
  margin: 0;
  padding: 30px 18px;
  color: var(--c-text3);
  font-size: 12.5px;
  text-align: center;
}

.ov-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 18px;
  border: 0;
  border-bottom: 1px solid var(--c-border);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background var(--t-sm);
}

.ov-row:last-child {
  border-bottom: 0;
}

.ov-row:hover {
  background: var(--c-primary-l);
}

.ov-row:focus-visible {
  outline: 2px solid var(--c-primary);
  outline-offset: -2px;
}

.ov-row-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ov-row .hwadmin-avatar {
  width: 28px;
  height: 28px;
  border-radius: 9px;
}

.ov-row .hwadmin-time {
  flex-shrink: 0;
  text-align: right;
}

/* ── 常用入口 ── */
.ov-shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ov-shortcuts button {
  padding: 7px 14px;
  border: 1px solid var(--c-border);
  border-radius: 999px;
  background: var(--c-surface);
  color: var(--c-text2);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color var(--t-sm), color var(--t-sm), background var(--t-sm);
}

.ov-shortcuts button:hover {
  border-color: var(--c-primary);
  background: var(--c-primary-l);
  color: var(--c-primary);
}

.ov-shortcuts button:focus-visible {
  outline: 2px solid var(--c-primary);
  outline-offset: 2px;
}

/* ── 响应式 ── */
@media (max-width: 1280px) {
  .ov-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 900px) {
  .ov-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .ov-mini-row {
    gap: 14px;
  }

  .ov-meta-item {
    width: 100%;
  }
}
</style>
