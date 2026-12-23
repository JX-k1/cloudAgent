<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminInteractionLog,
  type CodingTask,
  type TaskStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { copyText } from "@/utils/clipboard";

const route = useRoute();
const router = useRouter();

const TABS = [
  { id: "tasks", label: "编程任务", icon: "M4 17l6-6-6-6M12 19h8" },
  { id: "interactions", label: "交互记录", icon: "M22 12h-4l-3 9L9 3l-3 9H2" },
] as const;
type TabId = (typeof TABS)[number]["id"];
const TAB_IDS = TABS.map((item) => item.id) as readonly TabId[];

function normalizeTab(value: unknown): TabId {
  const tab = String(value || "");
  return TAB_IDS.includes(tab as TabId) ? (tab as TabId) : "tasks";
}

const TASK_STATUSES = [
  { value: "", label: "全部状态" },
  { value: "pending", label: "等待中" },
  { value: "running", label: "运行中" },
  { value: "completed", label: "已完成" },
  { value: "failed", label: "失败" },
  { value: "timeout", label: "超时" },
] as const;

function normalizeStatus(value: unknown): string {
  const status = String(value || "");
  return TASK_STATUSES.some((item) => item.value === status) ? status : "";
}

const tab = ref<TabId>(normalizeTab(route.query.tab));
const refreshing = ref(false);
const updatedAt = ref("");

function timeNow(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

/* ── 编程任务 ─────────────────────────────────────────────────────────── */

const TASK_PAGE_SIZE = 20;

const taskList = ref<CodingTask[]>([]);
const taskTotal = ref(0);
const taskPage = ref(1);
const taskKeyword = ref("");
const taskStatus = ref(normalizeStatus(route.query.status));
const taskLoading = ref(false);
const taskStats = ref<TaskStats | null>(null);
const tasksLoaded = ref(false);

let taskSearchTimer: ReturnType<typeof setTimeout> | null = null;

async function loadTasks(p = taskPage.value) {
  taskLoading.value = true;
  try {
    const data = await adminApi.codingTasks(
      p,
      TASK_PAGE_SIZE,
      taskKeyword.value.trim(),
      taskStatus.value,
    );
    taskList.value = data.list;
    taskTotal.value = data.total;
    taskPage.value = p;
    tasksLoaded.value = true;
    updatedAt.value = timeNow();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    taskLoading.value = false;
  }
}

async function loadTaskStats() {
  try {
    taskStats.value = await adminApi.taskStats();
  } catch {
    /* 统计不可用时保持占位 */
  }
}

function onTaskSearchInput() {
  if (taskSearchTimer) clearTimeout(taskSearchTimer);
  taskSearchTimer = setTimeout(() => void loadTasks(1), 300);
}

function resetTaskFilters() {
  taskKeyword.value = "";
  taskStatus.value = "";
  void loadTasks(1);
}

const runningTone = computed(() => ((taskStats.value?.running ?? 0) > 0 ? "is-warning" : "is-muted"));
const failedTone = computed(() => ((taskStats.value?.failed ?? 0) > 0 ? "is-danger" : "is-success"));

function taskPill(status: string | null | undefined): { text: string; cls: string } {
  const map: Record<string, { text: string; cls: string }> = {
    completed: { text: "已完成", cls: "is-ready" },
    running: { text: "运行中", cls: "is-warning" },
    pending: { text: "等待中", cls: "is-muted" },
    failed: { text: "失败", cls: "is-failed" },
    timeout: { text: "超时", cls: "is-warning" },
  };
  return map[status || ""] || { text: status || "—", cls: "is-muted" };
}

const PENDING_LABELS: Record<string, string> = {
  hil: "待人工",
  spec_approval: "待确认规格",
  acceptance: "待验收",
  forwarded_lead: "已转交 lead",
};

function pendingLabel(value: string | null | undefined): string {
  if (!value) return "";
  return PENDING_LABELS[value] || value;
}

function executorLabel(value: string | null | undefined): string {
  if (!value) return "";
  if (value === "sf") return "SF";
  if (value === "productjson") return "产品版本";
  return value;
}

function canKill(status: string | null | undefined): boolean {
  return !!status && ["pending", "running", "timeout"].includes(status);
}

/* ── 任务详情 ─────────────────────────────────────────────────────────── */

const taskDetailVisible = ref(false);
const taskDetail = ref<CodingTask | null>(null);
const taskDetailLoading = ref(false);
let detailToken = 0;

async function openTaskDetail(taskOrId: CodingTask | string) {
  const taskId = typeof taskOrId === "string" ? taskOrId : taskOrId.task_id;
  const token = ++detailToken;
  taskDetail.value = typeof taskOrId === "string" ? null : taskOrId;
  taskDetailVisible.value = true;
  taskDetailLoading.value = true;
  try {
    const detail = await adminApi.codingTask(taskId);
    if (token !== detailToken) return;
    taskDetail.value = detail;
  } catch (e) {
    if (token === detailToken) {
      ElMessage.error(errMsg(e));
      taskDetailVisible.value = false;
    }
  } finally {
    if (token === detailToken) taskDetailLoading.value = false;
  }
}

function onTaskDetailClosed() {
  detailToken += 1;
  taskDetail.value = null;
}

async function killTask(task: CodingTask | null) {
  if (!task) return;
  const isSf = task.executor === "sf";
  try {
    await ElMessageBox.confirm(
      isSf
        ? `「${task.task_name}」是 SF 任务：默认只把停止请求转交给项目 lead agent，不会强制取消远端运行。`
        : `确定终止任务「${task.task_name}」？`,
      "终止任务",
      {
        type: "warning",
        confirmButtonText: isSf ? "继续" : "确定终止",
        cancelButtonText: "取消",
      },
    );
  } catch {
    return;
  }

  // SF 远端终止分两级：整条交付计划（plan）优先，单次运行（run）兜底。
  // 平台规则：计划内运行直接取消会 409，必须走计划级取消。
  let level: "run" | "plan" | null = null;
  if (isSf) {
    let force = false;
    try {
      await ElMessageBox.confirm(
        "是否同时强制终止远端？强制终止会调用平台取消接口，可能连带该计划的未完成执行。",
        "是否强制终止远端？",
        {
          type: "warning",
          confirmButtonText: "强制终止远端",
          cancelButtonText: "仅转交 lead agent",
          distinguishCancelAndClose: true,
        },
      );
      force = true;
    } catch (err) {
      // 关闭弹窗（ESC/右上角）视为放弃，不执行任何终止
      if (err === "close") return;
      force = false;
    }

    if (force) {
      const planId = String(task.sf_plan_id ?? "").trim();
      if (planId) {
        try {
          await ElMessageBox.confirm(
            `该任务属于交付计划 ${planId.slice(0, 8)}…。整条计划终止会取消该计划及其全部未完成执行；只终止当前运行则保留计划。`,
            "终止范围",
            {
              type: "warning",
              confirmButtonText: "终止整条交付计划",
              cancelButtonText: "仅终止当前运行",
              distinguishCancelAndClose: true,
            },
          );
          level = "plan";
        } catch (err) {
          if (err === "close") return;
          level = "run";
        }
      } else {
        level = "run";
      }
    }
  }

  try {
    if (!isSf) {
      await adminApi.killTask(task.task_id);
      ElMessage.success("已发送终止请求");
    } else if (!level) {
      await adminApi.killTask(task.task_id);
      ElMessage.success("已转交项目 lead agent");
    } else {
      const res = await adminApi.killTask(task.task_id, { force: true, level });
      if (res?.upstream && res.upstream.ok === false) {
        ElMessage.warning(
          `${level === "plan" ? "整条计划" : "当前运行"}终止未成功：${res.upstream.detail || res.message || "平台未确认"}`,
        );
      } else {
        ElMessage.success(level === "plan" ? "已请求终止整条交付计划" : "已请求强制终止当前运行");
      }
    }
  } catch (e) {
    ElMessage.error(errMsg(e));
    return;
  }

  if (taskDetailVisible.value && taskDetail.value?.task_id === task.task_id) {
    taskDetailVisible.value = false;
  }
  await Promise.all([loadTasks(), loadTaskStats()]);
}

/* ── 交互记录 ─────────────────────────────────────────────────────────── */

const LOG_PAGE_SIZE = 20;
const LOG_PAYLOAD_TIMEOUT_MS = 60000;

const logs = ref<AdminInteractionLog[]>([]);
const logTotal = ref(0);
const logPage = ref(1);
const logKeyword = ref("");
const logConversation = ref("");
/** 精确任务筛选：从任务详情跳转过来时按任务（含远端 issue id）过滤，走索引毫秒级返回 */
const logTaskId = ref("");
const logTaskName = ref("");
/** 关键词是否连 payload 一起搜：payload 是 MEDIUMTEXT，整表扫描要十几秒，默认关闭 */
const logSearchPayload = ref(false);
const logLoading = ref(false);
const logsLoaded = ref(false);

let logSearchTimer: ReturnType<typeof setTimeout> | null = null;

async function loadLogs(p = logPage.value) {
  logLoading.value = true;
  try {
    const conversationId = Number.parseInt(logConversation.value, 10);
    const data = await adminApi.interactions(
      {
        page: p,
        pageSize: LOG_PAGE_SIZE,
        keyword: logKeyword.value.trim() || undefined,
        conversation_id: Number.isFinite(conversationId) ? conversationId : undefined,
        task_id: logTaskId.value || undefined,
        include_payload: logSearchPayload.value ? 1 : undefined,
      },
      logSearchPayload.value ? LOG_PAYLOAD_TIMEOUT_MS : undefined,
    );
    logs.value = data.list || [];
    logTotal.value = data.total || 0;
    logPage.value = p;
    logsLoaded.value = true;
    updatedAt.value = timeNow();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    logLoading.value = false;
  }
}

function onLogSearchInput() {
  if (logSearchTimer) clearTimeout(logSearchTimer);
  logSearchTimer = setTimeout(() => void loadLogs(1), 300);
}

function resetLogFilters() {
  logKeyword.value = "";
  logConversation.value = "";
  logTaskId.value = "";
  logTaskName.value = "";
  logSearchPayload.value = false;
  void loadLogs(1);
}

function clearTaskFilter() {
  logTaskId.value = "";
  logTaskName.value = "";
  void loadLogs(1);
}

function onSearchPayloadChange() {
  void loadLogs(1);
}

const pageLogOk = computed(
  () =>
    logs.value.filter((log) => log.ok === 1 && (log.status_code == null || log.status_code < 400))
      .length,
);

const pageLogErr = computed(
  () =>
    logs.value.filter(
      (log) => log.ok === 0 || (log.status_code != null && log.status_code >= 400),
    ).length,
);

const pageLogTasks = computed(
  () => new Set(logs.value.map((log) => log.task_id).filter(Boolean)).size,
);

function logPill(log: AdminInteractionLog): { text: string; cls: string } {
  if (log.status_code != null) {
    const code = log.status_code;
    const cls = code >= 500 ? "is-failed" : code >= 400 ? "is-warning" : "is-ready";
    return { text: String(code), cls };
  }
  if (log.ok === 1) return { text: "成功", cls: "is-ready" };
  if (log.ok === 0) return { text: "失败", cls: "is-failed" };
  return { text: "—", cls: "is-muted" };
}

function directionPill(direction: string): { text: string; cls: string } {
  return direction === "out"
    ? { text: "↑ 发送", cls: "is-info" }
    : { text: "↓ 接收", cls: "is-muted" };
}

function prettyPayload(payload: string | null): string {
  if (!payload) return "（没有 payload）";
  try {
    return JSON.stringify(JSON.parse(payload), null, 2);
  } catch {
    return payload;
  }
}

function payloadMeta(payload: string | null): { elapsed?: number; attempt?: number } {
  if (!payload) return {};
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    return {
      elapsed: typeof parsed.elapsed === "number" ? parsed.elapsed : undefined,
      attempt: typeof parsed.attempt === "number" ? parsed.attempt : undefined,
    };
  } catch {
    return {};
  }
}

async function copyPayload(log: AdminInteractionLog) {
  if (await copyText(prettyPayload(log.payload))) ElMessage.success("已复制 payload");
  else ElMessage.error("复制失败，请手动选择文本");
}

/** 从任务抽屉跳到交互记录：按任务精确筛选（不再把任务 ID 塞进关键词框） */
function viewTaskLogs(task: CodingTask | string | null | undefined) {
  if (!task) return;
  const taskId = typeof task === "string" ? task : task.task_id;
  if (!taskId) return;
  taskDetailVisible.value = false;
  logTaskId.value = taskId;
  logTaskName.value = typeof task === "string" ? "" : task.task_name || "";
  logKeyword.value = "";
  logConversation.value = "";
  logsLoaded.value = false;
  if (tab.value === "interactions") void loadLogs(1);
  else tab.value = "interactions";
}

/* ── 标签切换 / 刷新 ──────────────────────────────────────────────────── */

watch(tab, (next) => {
  if (next === "tasks" && !tasksLoaded.value) void loadTasks(1);
  if (next === "interactions" && !logsLoaded.value) void loadLogs(1);
  if (normalizeTab(route.query.tab) === next) return;
  void router.replace({ name: "admin-tasks", query: { ...route.query, tab: next } });
});

watch(
  () => route.query.tab,
  (value) => {
    const next = normalizeTab(value);
    if (next !== tab.value) tab.value = next;
  },
);

async function refresh() {
  refreshing.value = true;
  try {
    if (tab.value === "tasks") {
      await Promise.all([loadTasks(taskPage.value), loadTaskStats()]);
    } else {
      await loadLogs(logPage.value);
    }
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
}

onMounted(() => {
  void loadTaskStats();
  if (tab.value === "tasks") void loadTasks(1);
  else void loadLogs(1);
});

onBeforeUnmount(() => {
  if (taskSearchTimer) clearTimeout(taskSearchTimer);
  if (logSearchTimer) clearTimeout(logSearchTimer);
});

/* ── 展示辅助 ─────────────────────────────────────────────────────────── */

function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["—", ""];
  const normalized = String(value).replace("T", " ");
  const [date, time] = normalized.split(" ");
  return [date || normalized, (time || "").slice(0, 8)];
}

function formatResult(result: string | null): string {
  if (!result) return "";
  const trimmed = result.trim();
  const looksJson =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (looksJson) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      /* 不是合法 JSON，按原文展示 */
    }
  }
  return result;
}

const taskTotalPages = computed(() => Math.max(1, Math.ceil(taskTotal.value / TASK_PAGE_SIZE)));
const logTotalPages = computed(() => Math.max(1, Math.ceil(logTotal.value / LOG_PAGE_SIZE)));
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>任务与交互</h1>
        <p>显示最近 7 天创建的 AI 编程任务。交互记录默认保留 1 天、最多 5,000 条，成功的 GET 请求按 10% 采样。</p>
      </div>
      <div class="hwadmin-head-actions">
        <span v-if="updatedAt" class="ti-updated">更新于 {{ updatedAt }}</span>
        <el-button :loading="refreshing" @click="refresh">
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

    <nav class="hwadmin-tabs" role="tablist" aria-label="任务与交互视图">
      <button
        v-for="(item, index) in TABS"
        :id="`admin-tasks-tab-${item.id}`"
        :key="item.id"
        type="button"
        role="tab"
        class="hwadmin-tab"
        :aria-selected="tab === item.id"
        :aria-controls="`admin-tasks-panel-${item.id}`"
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
      <!-- 编程任务 -->
      <div
        v-show="tab === 'tasks'"
        id="admin-tasks-panel-tasks"
        role="tabpanel"
        aria-labelledby="admin-tasks-tab-tasks"
        class="hwadmin-stack"
      >
        <div class="hwadmin-kpis">
          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">任务总数</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
              </span>
            </div>
            <strong>{{ (taskStats?.total ?? 0).toLocaleString("zh-CN") }}</strong>
            <span class="hwadmin-kpi-hint">近 7 天派发的编程任务</span>
          </div>

          <div class="hwadmin-kpi is-muted">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">等待中</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
              </span>
            </div>
            <strong>{{ taskStats?.pending ?? 0 }}</strong>
            <span class="hwadmin-kpi-hint">排队等待执行</span>
          </div>

          <div class="hwadmin-kpi" :class="runningTone">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">运行中</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
                </svg>
              </span>
            </div>
            <strong>{{ taskStats?.running ?? 0 }}</strong>
            <span class="hwadmin-kpi-hint">正在执行的任务</span>
          </div>

          <div class="hwadmin-kpi is-success">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">已完成</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </span>
            </div>
            <strong>{{ taskStats?.completed ?? 0 }}</strong>
            <span class="hwadmin-kpi-hint">执行成功的任务</span>
          </div>

          <div class="hwadmin-kpi" :class="failedTone">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">失败 / 超时</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <path d="M12 9v4M12 17h.01" />
                </svg>
              </span>
            </div>
            <strong>{{ taskStats?.failed ?? 0 }}</strong>
            <span class="hwadmin-kpi-hint">需要排查或重试</span>
          </div>
        </div>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>任务列表</h2>
              <span>共 {{ taskTotal }} 个 · 按更新时间倒序</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-select
                v-model="taskStatus"
                placeholder="全部状态"
                style="width: 130px"
                @change="loadTasks(1)"
              >
                <el-option
                  v-for="item in TASK_STATUSES"
                  :key="item.value"
                  :label="item.label"
                  :value="item.value"
                />
              </el-select>
              <el-input
                v-model="taskKeyword"
                placeholder="搜索任务名称 / ID"
                clearable
                style="width: 220px"
                @input="onTaskSearchInput"
                @keyup.enter="loadTasks(1)"
                @clear="loadTasks(1)"
              />
              <el-button @click="loadTasks(1)">搜索</el-button>
            </div>
          </header>

          <div v-loading="taskLoading" class="hwadmin-panel-body is-flush">
            <el-table :data="taskList" class="hwadmin-table" row-key="id">
              <el-table-column label="任务" min-width="250">
                <template #default="{ row }">
                  <div class="hwadmin-cell">
                    <span class="hwadmin-name" :title="row.task_name">{{ row.task_name }}</span>
                    <span class="hwadmin-cell-sub ti-mono" :title="row.task_id">{{ row.task_id }}</span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="状态" width="96">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="taskPill(row.status).cls">
                    <i></i>{{ taskPill(row.status).text }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="后端 / 待人工" width="158">
                <template #default="{ row }">
                  <span
                    v-if="row.executor"
                    class="hwadmin-status"
                    :class="row.executor === 'sf' ? 'is-info' : 'is-muted'"
                  >
                    <i></i>{{ executorLabel(row.executor) }}
                  </span>
                  <span v-if="row.pending_action" class="hwadmin-status is-warning">
                    <i></i>{{ pendingLabel(row.pending_action) }}
                  </span>
                  <span v-if="!row.executor && !row.pending_action" class="hwadmin-muted">—</span>
                </template>
              </el-table-column>

              <el-table-column label="会话 / 用户" width="120">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>#{{ row.conversation_id }}</span>
                    <em>用户 {{ row.user_id }}</em>
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="更新时间" width="140">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.updated_at)[0] }}</span>
                    <em>{{ splitTime(row.updated_at)[1] }}</em>
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="操作" width="126" fixed="right">
                <template #default="{ row }">
                  <div class="hwadmin-actions">
                    <el-button link type="primary" @click="openTaskDetail(row)">详情</el-button>
                    <el-button
                      v-if="canKill(row.status)"
                      link
                      type="danger"
                      @click="killTask(row)"
                    >
                      终止
                    </el-button>
                  </div>
                </template>
              </el-table-column>

              <template #empty>
                <div class="hwadmin-empty">
                  <span class="hwadmin-empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9 11l3 3L22 4" />
                      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                    </svg>
                  </span>
                  <strong>{{ taskKeyword || taskStatus ? "没有匹配的任务" : "还没有编程任务" }}</strong>
                  <span>{{ taskKeyword || taskStatus ? "换个关键词或状态再试试" : "用户确认执行计划后，任务会出现在这里" }}</span>
                  <el-button v-if="taskKeyword || taskStatus" size="small" @click="resetTaskFilters">
                    清空筛选
                  </el-button>
                </div>
              </template>
            </el-table>
          </div>

          <footer class="hwadmin-list-foot">
            <span class="hwadmin-panel-note">
              共 <b>{{ taskTotal }}</b> 个任务 · 第 <b>{{ taskPage }}</b> / {{ taskTotalPages }} 页
            </span>
            <el-pagination
              background
              layout="prev, pager, next"
              :total="taskTotal"
              :page-size="TASK_PAGE_SIZE"
              :current-page="taskPage"
              @current-change="loadTasks"
            />
          </footer>
        </section>
      </div>

      <!-- 交互记录 -->
      <div
        v-show="tab === 'interactions'"
        id="admin-tasks-panel-interactions"
        role="tabpanel"
        aria-labelledby="admin-tasks-tab-interactions"
        class="hwadmin-stack"
      >
        <div class="hwadmin-kpis ti-kpis-4">
          <div class="hwadmin-kpi is-info">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">记录总数</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 6h16M4 12h16M4 18h10" />
                </svg>
              </span>
            </div>
            <strong>{{ logTotal.toLocaleString("zh-CN") }}</strong>
            <span class="hwadmin-kpi-hint">SF 通道交互日志</span>
          </div>

          <div class="hwadmin-kpi is-success">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">本页成功</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              </span>
            </div>
            <strong>{{ pageLogOk }}</strong>
            <span class="hwadmin-kpi-hint">当前 {{ logs.length }} 条记录中</span>
          </div>

          <div class="hwadmin-kpi" :class="pageLogErr > 0 ? 'is-danger' : 'is-muted'">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">本页失败</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <path d="M12 9v4M12 17h.01" />
                </svg>
              </span>
            </div>
            <strong>{{ pageLogErr }}</strong>
            <span class="hwadmin-kpi-hint">含 4xx / 5xx 响应</span>
          </div>

          <div class="hwadmin-kpi">
            <div class="hwadmin-kpi-top">
              <span class="hwadmin-kpi-label">本页任务</span>
              <span class="hwadmin-kpi-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
              </span>
            </div>
            <strong>{{ pageLogTasks }}</strong>
            <span class="hwadmin-kpi-hint">去重后的关联任务</span>
          </div>
        </div>

        <section class="hwadmin-panel">
          <header class="hwadmin-panel-head">
            <div class="hwadmin-panel-title">
              <h2>交互记录</h2>
              <span>共 {{ logTotal }} 条 · 按时间倒序</span>
            </div>
            <div class="hwadmin-panel-tools">
              <el-input
                v-model="logKeyword"
                placeholder="搜索事件、路径或任务 ID"
                clearable
                style="width: 230px"
                @input="onLogSearchInput"
                @keyup.enter="loadLogs(1)"
                @clear="loadLogs(1)"
              />
              <el-input
                v-model="logConversation"
                placeholder="会话 ID"
                clearable
                style="width: 110px"
                @input="onLogSearchInput"
                @keyup.enter="loadLogs(1)"
                @clear="loadLogs(1)"
              />
              <el-checkbox
                v-model="logSearchPayload"
                class="ti-deep-search"
                title="同时搜索交互摘要，可能需要扫描更多记录"
                @change="onSearchPayloadChange"
              >
                含 payload
              </el-checkbox>
              <el-button @click="loadLogs(1)">搜索</el-button>
            </div>
          </header>

          <div v-if="logTaskId" class="ti-taskfilter">
            <span class="ti-chip is-active">任务筛选</span>
            <span class="ti-taskfilter-name" :title="logTaskName || logTaskId">
              {{ logTaskName || "（未命名任务）" }}
            </span>
            <code class="ti-taskfilter-id">{{ logTaskId }}</code>
            <span class="ti-expand-spacer"></span>
            <el-button link type="primary" @click="clearTaskFilter">清除任务筛选</el-button>
          </div>

          <div v-loading="logLoading" class="hwadmin-panel-body is-flush">
            <el-table :data="logs" class="hwadmin-table" row-key="id">
              <el-table-column type="expand">
                <template #default="{ row }">
                  <div class="ti-expand">
                    <div class="ti-expand-head">
                      <span class="ti-chip">ID #{{ row.id }}</span>
                      <span v-if="payloadMeta(row.payload).elapsed !== undefined" class="ti-chip">
                        耗时 {{ payloadMeta(row.payload).elapsed }} ms
                      </span>
                      <span v-if="payloadMeta(row.payload).attempt !== undefined" class="ti-chip">
                        尝试 {{ payloadMeta(row.payload).attempt }} 次
                      </span>
                      <span class="ti-chip">{{ (row.payload || "").length }} 字符</span>
                      <span class="ti-expand-spacer"></span>
                      <el-button link type="primary" @click="copyPayload(row)">复制 JSON</el-button>
                      <el-button
                        v-if="row.task_id"
                        link
                        type="primary"
                        @click="openTaskDetail(row.task_id)"
                      >
                        任务详情
                      </el-button>
                    </div>
                    <pre class="ti-payload">{{ prettyPayload(row.payload) }}</pre>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="时间" width="148">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.created_at)[0] }}</span>
                    <em>{{ splitTime(row.created_at)[1] }}</em>
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="状态" width="92">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="logPill(row).cls">
                    <i></i>{{ logPill(row).text }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="方向" width="92">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="directionPill(row.direction).cls">
                    <i></i>{{ directionPill(row.direction).text }}
                  </span>
                </template>
              </el-table-column>

              <el-table-column label="事件" min-width="300">
                <template #default="{ row }">
                  <div class="hwadmin-cell">
                    <span class="hwadmin-name ti-event" :title="row.event_type">
                      {{ row.event_type }}
                    </span>
                    <span class="hwadmin-cell-sub">
                      {{ (row.channel || "sf").toUpperCase() }} ·
                      {{ row.conversation_id ? `#${row.conversation_id}` : "未关联会话" }} ·
                      用户 {{ row.user_id ?? "—" }}
                    </span>
                  </div>
                </template>
              </el-table-column>

              <el-table-column label="任务" min-width="180">
                <template #default="{ row }">
                  <el-button
                    v-if="row.task_id"
                    link
                    type="primary"
                    class="ti-task-link"
                    :title="row.task_id"
                    @click="openTaskDetail(row.task_id)"
                  >
                    {{ row.task_id }}
                  </el-button>
                  <span v-else class="hwadmin-muted">—</span>
                </template>
              </el-table-column>

              <template #empty>
                <!-- 首次加载/切筛选时不要把“转圈中”显示成“没有记录” -->
                <div v-if="logLoading" class="hwadmin-empty">
                  <strong>正在加载交互记录…</strong>
                  <span v-if="logSearchPayload">已勾选 payload 检索，需要整表扫描，可能要十几秒</span>
                </div>
                <div v-else class="hwadmin-empty">
                  <span class="hwadmin-empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
                    </svg>
                  </span>
                  <strong>{{ logKeyword || logConversation || logTaskId ? "没有匹配的交互记录" : "还没有交互记录" }}</strong>
                  <span>{{ logKeyword || logConversation || logTaskId ? "换个关键词、会话 ID 或任务再试试" : "任务执行时与 SF 之间的请求会记录在这里" }}</span>
                  <el-button v-if="logKeyword || logConversation || logTaskId" size="small" @click="resetLogFilters">
                    清空筛选
                  </el-button>
                </div>
              </template>
            </el-table>
          </div>

          <footer class="hwadmin-list-foot">
            <span class="hwadmin-panel-note">
              共 <b>{{ logTotal }}</b> 条记录 · 第 <b>{{ logPage }}</b> / {{ logTotalPages }} 页
            </span>
            <span class="hwadmin-panel-note">按任务筛选走索引，毫秒级；关键词搜事件 / 路径，勾选「含 payload」才会扫大字段（较慢）</span>
            <el-pagination
              background
              layout="prev, pager, next"
              :total="logTotal"
              :page-size="LOG_PAGE_SIZE"
              :current-page="logPage"
              @current-change="loadLogs"
            />
          </footer>
        </section>
      </div>
    </div>

    <!-- 任务详情 -->
    <el-drawer
      v-model="taskDetailVisible"
      class="hwadmin-drawer"
      title="任务详情"
      size="min(720px, 94vw)"
      @closed="onTaskDetailClosed"
    >
      <div v-if="taskDetail" class="ti-detail">
        <div class="hwadmin-detail-head">
          <div>
            <h3>
              {{ taskDetail.task_name }}
              <span class="hwadmin-status" :class="taskPill(taskDetail.status).cls">
                <i></i>{{ taskPill(taskDetail.status).text }}
              </span>
            </h3>
            <p class="ti-mono">{{ taskDetail.task_id }}</p>
          </div>
        </div>

        <div class="hwadmin-detail-grid">
          <div class="hwadmin-detail-item">
            <dt>执行后端</dt>
            <dd>{{ executorLabel(taskDetail.executor) || "—" }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>待人工</dt>
            <dd>{{ pendingLabel(taskDetail.pending_action) || "—" }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>会话 / 用户</dt>
            <dd>#{{ taskDetail.conversation_id }} · 用户 {{ taskDetail.user_id }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>创建时间</dt>
            <dd>
              {{ splitTime(taskDetail.created_at)[0] }}
              <span class="ti-sub">{{ splitTime(taskDetail.created_at)[1] }}</span>
            </dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>更新时间</dt>
            <dd>
              {{ splitTime(taskDetail.updated_at)[0] }}
              <span class="ti-sub">{{ splitTime(taskDetail.updated_at)[1] }}</span>
            </dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>固件</dt>
            <dd>{{ taskDetail.firmware_link ? "已生成" : "无" }}</dd>
          </div>
          <div v-if="taskDetail.external_id" class="hwadmin-detail-item is-wide">
            <dt>远端任务 ID</dt>
            <dd class="ti-mono ti-sub">{{ taskDetail.external_id }}</dd>
          </div>
          <div v-if="taskDetail.sf_plan_id" class="hwadmin-detail-item is-wide">
            <dt>交付计划（planId）</dt>
            <dd class="ti-mono ti-sub">{{ taskDetail.sf_plan_id }}</dd>
          </div>
        </div>

        <div class="hwadmin-detail-block">
          <h4>任务描述</h4>
          <pre class="hwadmin-prompt">{{ taskDetail.task_description || "（没有任务描述）" }}</pre>
        </div>

        <div class="hwadmin-detail-block">
          <h4>执行结果 <span>{{ (taskDetail.result || "").length }} 字</span></h4>
          <pre class="hwadmin-prompt ti-result">{{ formatResult(taskDetail.result) || "（还没有执行结果）" }}</pre>
        </div>

        <div v-if="taskDetail.firmware_link" class="hwadmin-detail-block">
          <h4>固件下载</h4>
          <a class="ti-fw" :href="taskDetail.firmware_link" target="_blank" rel="noopener noreferrer">
            下载固件 ↗
          </a>
        </div>

        <div class="hwadmin-detail-block">
          <h4>交互记录</h4>
          <p class="ti-muted">
            点「查看交互记录」会按该任务精确筛选（本地任务 ID + 远端 issue ID），走索引毫秒级返回；
            需要全文搜 payload 时再在交互记录里勾选「含 payload」。
          </p>
        </div>

        <div class="ti-actions">
          <el-button
            v-if="canKill(taskDetail.status)"
            type="danger"
            plain
            @click="killTask(taskDetail)"
          >
            终止任务
          </el-button>
          <el-button @click="viewTaskLogs(taskDetail)">查看交互记录</el-button>
        </div>
      </div>
      <div v-else v-loading="taskDetailLoading" class="ti-detail-loading"></div>
    </el-drawer>
  </section>
</template>

<style scoped>
.ti-updated {
  margin-right: 2px;
  color: var(--c-text3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ti-kpis-4 {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.ti-kpis-4 .hwadmin-kpi:last-child {
  grid-column: auto;
}

/* 失败/超时指标用红色数字，静止状态也能被注意到 */
.hwadmin-kpi.is-danger strong {
  color: var(--c-danger);
}

.ti-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

/* ── 交互记录表格 ── */
.ti-event {
  font-weight: 600;
}

.ti-task-link {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}

.hwadmin-table :deep(.el-table__expanded-cell) {
  padding: 12px 18px;
  background: var(--c-surface2);
}

.ti-expand-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ti-chip {
  padding: 2px 9px;
  border: 1px solid var(--c-border);
  border-radius: 999px;
  background: var(--c-surface);
  color: var(--c-text3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.ti-expand-spacer {
  flex: 1;
}

.ti-payload {
  max-height: 340px;
  margin: 8px 0 0;
  padding: 12px 14px;
  overflow: auto;
  border: 1px solid var(--c-border);
  border-radius: var(--r);
  background: var(--c-surface);
  color: var(--c-text2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}

/* ── 任务筛选条 ── */
.ti-taskfilter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 9px 18px;
  border-top: 1px solid var(--c-border);
  background: var(--c-primary-l);
}

.ti-taskfilter-name {
  max-width: 320px;
  overflow: hidden;
  color: var(--c-text);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ti-taskfilter-id {
  color: var(--c-text3);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.ti-chip.is-active {
  border-color: var(--c-primary);
  background: var(--c-surface);
  color: var(--c-primary);
  font-weight: 600;
}

.ti-deep-search {
  height: 32px;
}

.ti-deep-search :deep(.el-checkbox__label) {
  font-size: 12.5px;
}

/* ── 任务详情 ── */
.ti-detail-head h3 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ti-sub {
  color: var(--c-text3);
  font-size: 11.5px;
  font-weight: 400;
}

/* 远端任务 ID 占满整行，避免长 UUID 把两列网格撑歪 */
.hwadmin-detail-item.is-wide {
  grid-column: 1 / -1;
}

.ti-detail :deep(.hwadmin-prompt) {
  max-height: 240px;
}

.ti-result {
  max-height: 300px;
}

.ti-fw {
  display: inline-flex;
  align-items: center;
  padding: 6px 12px;
  border: 1px solid var(--c-border);
  border-radius: var(--r-sm);
  background: var(--c-surface2);
  color: var(--c-primary);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
}

.ti-fw:hover {
  border-color: var(--c-primary);
  background: var(--c-primary-l);
}

.ti-muted {
  margin: 0;
  color: var(--c-text3);
  font-size: 12.5px;
  line-height: 1.6;
}

.ti-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--c-border);
}

.ti-detail-loading {
  min-height: 220px;
}

@media (max-width: 1200px) {
  .ti-kpis-4 {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  /* 窄屏保留两列指标，避免 5 张卡片竖排把列表挤到很下面 */
  .hwadmin-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
