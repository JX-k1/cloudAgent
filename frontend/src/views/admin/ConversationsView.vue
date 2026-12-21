<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminConversation,
  type AdminConversationMessage,
  type DbStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { renderMarkdown, escapeHtml } from "@/utils/markdown";
import MessageAttachments from "@/components/MessageAttachments.vue";
import { copyText } from "@/utils/clipboard";

const PAGE_SIZE = 20;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const ROLE_FILTERS = [
  { id: "all", label: "全部" },
  { id: "human", label: "用户" },
  { id: "ai", label: "助手" },
  { id: "system", label: "系统" },
] as const;
type RoleFilter = (typeof ROLE_FILTERS)[number]["id"];

/* ── 列表 ─────────────────────────────────────────────────────────────── */

const route = useRoute();
const list = ref<AdminConversation[]>([]);
const total = ref(0);
const page = ref(1);
const keyword = ref("");
const loading = ref(false);
const refreshing = ref(false);
const stats = ref<DbStats | null>(null);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)));
const avgPerConversation = computed(() => {
  const conv = stats.value?.conversationCount ?? 0;
  const msg = stats.value?.messageCount ?? 0;
  return conv > 0 ? (msg / conv).toFixed(1) : "—";
});

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.conversations(p, PAGE_SIZE, keyword.value.trim());
    list.value = data.list;
    total.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadStats() {
  try {
    stats.value = await adminApi.stats();
  } catch {
    /* 统计不可用时保持占位，不影响列表 */
  }
}

async function refresh() {
  refreshing.value = true;
  try {
    await Promise.all([load(page.value), loadStats()]);
  } finally {
    refreshing.value = false;
  }
}

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(1), 300);
}

function resetSearch() {
  keyword.value = "";
  void load(1);
}

onMounted(() => {
  // 支持从「用户管理 → 查看 TA 的会话」带关键词跳转过来
  const initialKeyword = typeof route.query.keyword === "string" ? route.query.keyword : "";
  if (initialKeyword) keyword.value = initialKeyword;
  void load(1);
  void loadStats();
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

/* ── 会话查看器 ───────────────────────────────────────────────────────── */

const viewerOpen = ref(false);
const active = ref<AdminConversation | null>(null);
const messages = ref<AdminConversationMessage[]>([]);
const messagesLoading = ref(false);
const viewerError = ref("");
const roleFilter = ref<RoleFilter>("all");
const msgKeyword = ref("");
const expandedIds = ref(new Set<number>());
const streamEl = ref<HTMLDivElement | null>(null);
const atBottom = ref(true);

/** 防止快速切换会话时旧请求覆盖新内容 */
let viewerToken = 0;
/** markdown 渲染结果缓存，避免筛选 / 滚动时重复解析长消息 */
const htmlCache = new Map<number, string>();

const roleCounts = computed<Record<string, number>>(() => {
  const counts: Record<string, number> = {
    all: messages.value.length,
    human: 0,
    ai: 0,
    system: 0,
  };
  for (const m of messages.value) {
    if (m.role === "human" || m.role === "ai" || m.role === "system") counts[m.role] += 1;
  }
  return counts;
});

interface StreamEntry {
  msg: AdminConversationMessage;
  /** 与上一条不同天时给出日期分组标题 */
  day: string;
}

const stream = computed<StreamEntry[]>(() => {
  const kw = msgKeyword.value.trim().toLowerCase();
  const filtered = messages.value.filter((m) => {
    if (roleFilter.value !== "all" && m.role !== roleFilter.value) return false;
    return !kw || (m.content || "").toLowerCase().includes(kw) ||
      (Array.isArray(m.attachments) && m.attachments.some((file) => file.name?.toLowerCase().includes(kw)));
  });

  const out: StreamEntry[] = [];
  let lastDay = "";
  for (const msg of filtered) {
    const key = String(msg.created_at || "").slice(0, 10);
    out.push({ msg, day: key && key !== lastDay ? dayLabel(msg.created_at) : "" });
    lastDay = key;
  }
  return out;
});

const visibleChars = computed(() =>
  stream.value.reduce((sum, entry) => sum + (entry.msg.content || "").length, 0),
);

function roleCount(id: RoleFilter): number {
  return roleCounts.value[id] ?? 0;
}

function resetFilters() {
  roleFilter.value = "all";
  msgKeyword.value = "";
}

async function openViewer(conversation: AdminConversation) {
  active.value = conversation;
  messages.value = [];
  viewerError.value = "";
  expandedIds.value = new Set();
  roleFilter.value = "all";
  msgKeyword.value = "";
  atBottom.value = true;
  htmlCache.clear();
  viewerOpen.value = true;
  void refreshMessages();
}

function closeViewer() {
  viewerOpen.value = false;
}

/** 抽屉关闭动画结束后再清空，避免收起时内容闪烁 */
function onViewerClosed() {
  viewerToken += 1;
  active.value = null;
  messages.value = [];
  viewerError.value = "";
  expandedIds.value = new Set();
  roleFilter.value = "all";
  msgKeyword.value = "";
  htmlCache.clear();
  atBottom.value = true;
}

async function refreshMessages() {
  const conversation = active.value;
  if (!conversation) return;

  const token = ++viewerToken;
  messagesLoading.value = true;
  viewerError.value = "";
  let loaded = false;
  try {
    const data = await adminApi.conversationMessages(conversation.id);
    if (token !== viewerToken) return;
    messages.value = Array.isArray(data) ? data : [];
    htmlCache.clear();
    loaded = true;
  } catch (e) {
    if (token === viewerToken) viewerError.value = errMsg(e);
  } finally {
    if (token === viewerToken) messagesLoading.value = false;
  }

  if (!loaded || token !== viewerToken) return;
  // 等消息真正渲染进 DOM 后再滚到底，否则读到的是骨架屏的高度
  await nextTick();
  scrollToBottom();
}

function onStreamScroll() {
  const el = streamEl.value;
  if (!el) return;
  atBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

function scrollToBottom(smooth = false) {
  const el = streamEl.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  window.requestAnimationFrame(onStreamScroll);
}

watch([roleFilter, msgKeyword], () => {
  void nextTick(() => {
    streamEl.value?.scrollTo({ top: 0 });
    onStreamScroll();
  });
});

/* ── 消息渲染 ─────────────────────────────────────────────────────────── */

function bodyHtml(msg: AdminConversationMessage): string {
  const cached = htmlCache.get(msg.id);
  if (cached !== undefined) return cached;

  const content = msg.content || "";
  const trimmed = content.trim();
  let html: string;
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      // 需求简报等结构化消息直接平铺原始 JSON 很难读，这里格式化成代码块
      const pretty = JSON.stringify(JSON.parse(trimmed), null, 2);
      html = `<pre class="cv-json"><code>${escapeHtml(pretty)}</code></pre>`;
    } catch {
      html = "";
    }
  } else {
    html = "";
  }

  if (!html) {
    // markdown-it 已关闭原始 HTML，这里只补充外链在新标签页打开
    html = renderMarkdown(content).replace(
      /<a /g,
      '<a target="_blank" rel="noopener noreferrer" ',
    );
  }

  htmlCache.set(msg.id, html);
  return html;
}

const LONG_CHARS = 900;
const LONG_LINES = 18;

function isLong(msg: AdminConversationMessage): boolean {
  const content = msg.content || "";
  return content.length > LONG_CHARS || content.split("\n").length > LONG_LINES;
}

function isClamped(msg: AdminConversationMessage): boolean {
  return isLong(msg) && !expandedIds.value.has(msg.id);
}

function toggleExpand(id: number) {
  if (expandedIds.value.has(id)) expandedIds.value.delete(id);
  else expandedIds.value.add(id);
}

function roleLabel(role: string): string {
  if (role === "human") return "用户";
  if (role === "ai") return "助手";
  if (role === "system") return "系统";
  return role || "未知";
}

function roleClass(role: string): string {
  if (role === "human") return "human";
  if (role === "ai") return "ai";
  return "system";
}

async function copyMessage(msg: AdminConversationMessage) {
  if (await copyText(msg.content || "")) ElMessage.success("已复制这条消息");
  else ElMessage.error("复制失败，请手动选择文本");
}

async function copyTranscript() {
  const conv = active.value;
  if (!conv) return;
  const lines = [
    `会话 #${conv.id} · ${conv.title || "未命名会话"}`,
    `用户：${conv.username || "—"}　产品：${conv.product_name || "未关联"}`,
    `共 ${messages.value.length} 条消息`,
    "",
  ];
  for (const msg of messages.value) {
    const [date, time] = splitTime(msg.created_at);
    lines.push(`【${roleLabel(msg.role)}】${date} ${time}`, (msg.content || "").trim(), "");
  }
  if (await copyText(lines.join("\n"))) {
    ElMessage.success(`已复制 ${messages.value.length} 条消息`);
  } else {
    ElMessage.error("复制失败，请手动选择文本");
  }
}

/** 代码块右上角的「复制」按钮由 Markdown 渲染产生，这里统一代理点击 */
async function onStreamClick(e: MouseEvent) {
  const btn = (e.target as HTMLElement).closest("[data-copy-code]") as HTMLButtonElement | null;
  if (!btn) return;
  const code = btn.closest(".code-block")?.querySelector("code");
  const original = btn.textContent || "复制";
  if (!(await copyText(code?.textContent || ""))) return;
  btn.textContent = "已复制";
  btn.classList.add("copied");
  setTimeout(() => {
    btn.textContent = original;
    btn.classList.remove("copied");
  }, 1500);
}

/* ── 删除 ─────────────────────────────────────────────────────────────── */

async function del(conversation: AdminConversation | null) {
  if (!conversation) return;
  try {
    await ElMessageBox.confirm(
      `确定删除会话「${conversation.title || "未命名会话"}」？会话内的消息与任务记录会一并删除，且不可恢复。`,
      "删除会话",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteConversation(conversation.id);
    ElMessage.success("已删除");
    if (active.value?.id === conversation.id) closeViewer();
    await load();
    if (!list.value.length && page.value > 1) await load(page.value - 1);
    void loadStats();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

/* ── 展示辅助 ─────────────────────────────────────────────────────────── */

function fmtNum(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : Number(value).toLocaleString("zh-CN");
}

function fmtChars(value: number): string {
  return value >= 10000 ? `${(value / 10000).toFixed(1)} 万` : String(value);
}

/** 后台时间戳可能是 "2026-12-09 15:38:41" 或 ISO，统一拆成日期 + 时间 */
function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["—", ""];
  const normalized = String(value).replace("T", " ");
  const [date, time] = normalized.split(" ");
  return [date || normalized, (time || "").slice(0, 8)];
}

function parseStamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(String(value).replace("T", " ").replace(" ", "T"));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function dayLabel(value: string | null | undefined): string {
  const date = parseStamp(value);
  if (!date) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const that = new Date(date);
  that.setHours(0, 0, 0, 0);
  const diffDays = Math.round((today.getTime() - that.getTime()) / 86400000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日`;
  const weekday = WEEKDAYS[date.getDay()];
  return date.getFullYear() === today.getFullYear()
    ? `${monthDay} ${weekday}`
    : `${date.getFullYear()}年${monthDay} ${weekday}`;
}

function msgTime(value: string | null | undefined): string {
  const date = parseStamp(value);
  if (!date) return "—";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function categoryPill(category: string | null | undefined): { text: string; cls: string } {
  if (category === "code") return { text: "编程", cls: "is-ready" };
  if (category === "chat") return { text: "对话", cls: "is-info" };
  return { text: "未分类", cls: "is-muted" };
}
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>会话管理</h1>
        <p>查看用户与 AI 的完整对话内容，排查需求描述、生成结果和异常反馈。</p>
      </div>
      <div class="hwadmin-head-actions">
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

    <div class="hwadmin-body">
      <div class="hwadmin-kpis conv-kpis">
        <div class="hwadmin-kpi is-info">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">会话总数</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.conversationCount ?? total) }}</strong>
          <span class="hwadmin-kpi-hint">累计创建的全部会话</span>
        </div>

        <div class="hwadmin-kpi is-success">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">消息总数</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h10" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.messageCount) }}</strong>
          <span class="hwadmin-kpi-hint">平均每会话 {{ avgPerConversation }} 条</span>
        </div>

        <div class="hwadmin-kpi">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">平均每会话</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 3v18h18" />
                <path d="M7 15l4-5 3 3 5-7" />
              </svg>
            </span>
          </div>
          <strong>{{ avgPerConversation }}</strong>
          <span class="hwadmin-kpi-hint">全部消息 ÷ 会话数</span>
        </div>

        <div class="hwadmin-kpi is-warning">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">平台用户</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.userCount) }}</strong>
          <span class="hwadmin-kpi-hint">含管理员账号</span>
        </div>
      </div>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>会话列表</h2>
            <span>共 {{ total }} 个 · 按最近更新排序</span>
          </div>
          <div class="hwadmin-panel-tools">
            <el-input
              v-model="keyword"
              placeholder="搜索标题 / 产品名 / 用户名"
              clearable
              style="width: 250px"
              @input="onSearchInput"
              @keyup.enter="load(1)"
              @clear="load(1)"
            />
            <el-button @click="load(1)">搜索</el-button>
          </div>
        </header>

        <div v-loading="loading" class="hwadmin-panel-body is-flush">
          <el-table :data="list" class="hwadmin-table" row-key="id">
            <el-table-column label="会话" min-width="240">
              <template #default="{ row }">
                <div class="hwadmin-cell">
                  <span class="hwadmin-name" :title="row.title">{{ row.title || "未命名会话" }}</span>
                  <span class="hwadmin-cell-sub">#{{ row.id }} · 创建 {{ splitTime(row.created_at)[0] }}</span>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="用户" width="120">
              <template #default="{ row }">
                <span class="hwadmin-user">
                  <span class="hwadmin-avatar">{{ (row.username || "?").slice(0, 1) }}</span>
                  <span class="hwadmin-name" :title="row.username">{{ row.username || "—" }}</span>
                </span>
              </template>
            </el-table-column>

            <el-table-column label="所属产品" min-width="130" show-overflow-tooltip>
              <template #default="{ row }">
                <span :class="row.product_name ? '' : 'hwadmin-muted'">{{ row.product_name || "未关联" }}</span>
              </template>
            </el-table-column>

            <el-table-column label="类型" width="88">
              <template #default="{ row }">
                <span class="hwadmin-status" :class="categoryPill(row.category).cls">
                  <i></i>{{ categoryPill(row.category).text }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="消息 / 任务" width="110">
              <template #default="{ row }">
                <span class="hwadmin-time">
                  <span>{{ row.message_count }} 条消息</span>
                  <em>{{ row.task_count }} 个任务</em>
                </span>
              </template>
            </el-table-column>

            <el-table-column label="更新时间" width="138">
              <template #default="{ row }">
                <span class="hwadmin-time">
                  <span>{{ splitTime(row.updated_at)[0] }}</span>
                  <em>{{ splitTime(row.updated_at)[1] }}</em>
                </span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="112" fixed="right">
              <template #default="{ row }">
                <div class="hwadmin-actions">
                  <el-button link type="primary" @click="openViewer(row)">查看</el-button>
                  <el-button link type="danger" @click="del(row)">删除</el-button>
                </div>
              </template>
            </el-table-column>

            <template #empty>
              <div class="hwadmin-empty">
                <span class="hwadmin-empty-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                  </svg>
                </span>
                <strong>{{ keyword ? "没有匹配的会话" : "还没有用户对话" }}</strong>
                <span>
                  {{
                    keyword
                      ? "换个标题、产品名或用户名再试试"
                      : "用户在前台发起对话后会出现在这里，可以查看完整消息内容"
                  }}
                </span>
                <el-button v-if="keyword" size="small" @click="resetSearch">清空搜索</el-button>
              </div>
            </template>
          </el-table>
        </div>

        <footer class="hwadmin-list-foot">
          <span class="hwadmin-panel-note">
            共 <b>{{ total }}</b> 个会话 · 第 <b>{{ page }}</b> / {{ totalPages }} 页
          </span>
          <el-pagination
            background
            layout="prev, pager, next"
            :total="total"
            :page-size="PAGE_SIZE"
            :current-page="page"
            @current-change="load"
          />
        </footer>
      </section>
    </div>

    <el-drawer
      v-model="viewerOpen"
      class="cv-drawer"
      direction="rtl"
      size="min(920px, 96vw)"
      :with-header="false"
      append-to-body
      @opened="scrollToBottom()"
      @closed="onViewerClosed"
    >
      <div v-if="active" class="cv-shell">
        <header class="cv-head">
          <div class="cv-head-main">
            <div class="cv-title-row">
              <h2>{{ active.title || "未命名会话" }}</h2>
              <span class="hwadmin-status" :class="categoryPill(active.category).cls">
                <i></i>{{ categoryPill(active.category).text }}
              </span>
              <span class="cv-id">#{{ active.id }}</span>
            </div>
            <div class="cv-meta">
              <span class="cv-meta-item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                  <circle cx="12" cy="7" r="4" />
                </svg>
                <b>{{ active.username || "—" }}</b>
              </span>
              <span class="cv-meta-item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 8l-9-5-9 5 9 5 9-5z" />
                  <path d="M3 8v8l9 5 9-5V8" />
                </svg>
                <b>{{ active.product_name || "未关联产品" }}</b>
              </span>
              <span class="cv-meta-item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
                {{ messages.length }} 条消息
              </span>
              <span class="cv-meta-item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M9 11l3 3L22 4" />
                  <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                </svg>
                {{ active.task_count }} 个任务
              </span>
              <span class="cv-meta-item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 7v5l3 2" />
                </svg>
                创建 {{ splitTime(active.created_at)[0] }} · 更新 {{ splitTime(active.updated_at)[0] }} {{ splitTime(active.updated_at)[1] }}
              </span>
            </div>
          </div>
          <button class="cv-close" type="button" aria-label="关闭会话" @click="closeViewer">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div class="cv-tools">
          <div class="cv-seg" role="group" aria-label="按角色筛选消息">
            <button
              v-for="opt in ROLE_FILTERS"
              :key="opt.id"
              type="button"
              :aria-pressed="roleFilter === opt.id"
              @click="roleFilter = opt.id"
            >
              {{ opt.label }}<em>{{ roleCount(opt.id) }}</em>
            </button>
          </div>
          <input
            v-model="msgKeyword"
            class="cv-search"
            type="search"
            placeholder="在当前会话中搜索…"
            aria-label="搜索会话消息"
          />
          <span class="cv-tools-spacer"></span>
          <el-button size="small" :disabled="!messages.length" @click="copyTranscript">复制全文</el-button>
        </div>

        <div class="cv-stream-wrap">
          <div
            ref="streamEl"
            class="cv-stream"
            @scroll.passive="onStreamScroll"
            @click="onStreamClick"
          >
            <div v-if="messagesLoading" class="cv-skeleton" aria-live="polite">
              <div v-for="n in 3" :key="n" class="cv-skel-row">
                <span class="cv-skel-avatar"></span>
                <div class="cv-skel-lines">
                  <span class="cv-skel-line" style="width: 26%"></span>
                  <span class="cv-skel-line" style="width: 92%"></span>
                  <span class="cv-skel-line" style="width: 68%"></span>
                </div>
              </div>
            </div>

            <div v-else-if="viewerError" class="cv-state">
              <span class="cv-state-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <path d="M12 9v4M12 17h.01" />
                </svg>
              </span>
              <strong>消息加载失败</strong>
              <span>{{ viewerError }}</span>
              <el-button size="small" @click="refreshMessages">重试</el-button>
            </div>

            <div v-else-if="!messages.length" class="cv-state">
              <span class="cv-state-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
                  <path d="M9 10h6M9 14h4" />
                </svg>
              </span>
              <strong>这个会话还没有消息</strong>
              <span>用户可能只是创建了会话，或消息记录已被清理。</span>
            </div>

            <div v-else-if="!stream.length" class="cv-state">
              <span class="cv-state-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-3.2-3.2" />
                </svg>
              </span>
              <strong>没有匹配的消息</strong>
              <span>换个关键词，或把角色切换回「全部」。</span>
              <el-button size="small" @click="resetFilters">清除筛选</el-button>
            </div>

            <template v-else>
              <template v-for="item in stream" :key="item.msg.id">
                <div v-if="item.day" class="cv-day"><span>{{ item.day }}</span></div>

                <article class="cv-msg" :class="`is-${roleClass(item.msg.role)}`">
                  <span class="cv-avatar" aria-hidden="true">
                    <svg v-if="roleClass(item.msg.role) === 'human'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                    <svg v-else-if="roleClass(item.msg.role) === 'ai'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
                    </svg>
                    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="3" />
                      <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1" />
                    </svg>
                  </span>

                  <div class="cv-bubble">
                    <div class="cv-msg-head">
                      <span class="cv-role">{{ roleLabel(item.msg.role) }}</span>
                      <time class="cv-msg-time" :datetime="item.msg.created_at || undefined">{{ msgTime(item.msg.created_at) }}</time>
                      <span class="cv-msg-len">{{ fmtNum((item.msg.content || "").length) }} 字</span>
                      <button
                        class="cv-msg-copy"
                        type="button"
                        title="复制这条消息"
                        aria-label="复制这条消息"
                        @click="copyMessage(item.msg)"
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <rect x="9" y="9" width="13" height="13" rx="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                        复制
                      </button>
                    </div>

                    <MessageAttachments :attachments="item.msg.attachments" />
                    <div v-if="item.msg.content || !item.msg.attachments?.length" class="cv-body" :class="{ 'is-clamped': isClamped(item.msg) }" v-html="bodyHtml(item.msg)"></div>

                    <button
                      v-if="isLong(item.msg)"
                      class="cv-expand"
                      type="button"
                      @click="toggleExpand(item.msg.id)"
                    >
                      {{ expandedIds.has(item.msg.id) ? "收起长消息" : `展开全部 · ${fmtNum((item.msg.content || "").length)} 字` }}
                    </button>
                  </div>
                </article>
              </template>

              <div class="cv-end">会话结束 · 共 {{ messages.length }} 条消息</div>
            </template>
          </div>

          <button
            v-if="!atBottom && !messagesLoading && messages.length"
            class="cv-tobottom"
            type="button"
            @click="scrollToBottom(true)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 5v14M19 12l-7 7-7-7" />
            </svg>
            回到底部
          </button>
        </div>

        <footer class="cv-foot">
          <span class="cv-foot-note">
            显示 {{ stream.length }} / {{ messages.length }} 条 · 约 {{ fmtChars(visibleChars) }} 字
          </span>
          <div class="cv-foot-actions">
            <el-button size="small" type="danger" plain @click="del(active)">删除会话</el-button>
            <el-button size="small" @click="closeViewer">关闭</el-button>
          </div>
        </footer>
      </div>
    </el-drawer>
  </section>
</template>

<style>
/* 抽屉被 teleport 到 body，scoped 选择器覆盖不到 Element Plus 的内部节点 */
.el-drawer.cv-drawer {
  display: flex;
  flex-direction: column;
  background: var(--c-surface);
}

.el-drawer.cv-drawer .el-drawer__body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
}

.el-drawer.cv-drawer .el-drawer__body > .cv-shell {
  flex: 1;
  min-height: 0;
}
</style>

<style scoped>
.conv-kpis {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

/* ── 会话查看器骨架 ── */
.cv-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--c-surface);
  color: var(--c-text);
}

.cv-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 22px 14px;
  border-bottom: 1px solid var(--c-border);
}

.cv-head-main {
  min-width: 0;
}

.cv-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.cv-title-row h2 {
  margin: 0;
  color: var(--c-text);
  font-size: 17px;
  font-weight: 700;
  line-height: 1.45;
  word-break: break-word;
}

.cv-id {
  color: var(--c-text3);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.cv-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin-top: 8px;
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.5;
}

.cv-meta-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.cv-meta-item svg {
  width: 13px;
  height: 13px;
  opacity: 0.75;
  flex-shrink: 0;
}

.cv-meta-item b {
  color: var(--c-text2);
  font-weight: 600;
}

.cv-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  padding: 0;
  border: 1px solid var(--c-border);
  border-radius: 9px;
  background: var(--c-surface);
  color: var(--c-text3);
  cursor: pointer;
  transition: color var(--t-sm), border-color var(--t-sm), background var(--t-sm);
}

.cv-close svg {
  width: 15px;
  height: 15px;
}

.cv-close:hover {
  border-color: var(--c-danger);
  background: var(--c-danger-l);
  color: var(--c-danger);
}

/* ── 工具条 ── */
.cv-tools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 10px 22px;
  border-bottom: 1px solid var(--c-border);
  background: var(--c-surface2);
}

.cv-seg {
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-surface);
}

.cv-seg button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--c-text2);
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background var(--t-sm), color var(--t-sm);
}

.cv-seg button:hover {
  background: var(--c-surface2);
  color: var(--c-text);
}

.cv-seg button[aria-pressed="true"] {
  background: var(--c-primary-l);
  color: var(--c-primary);
}

.cv-seg em {
  color: inherit;
  font-style: normal;
  font-variant-numeric: tabular-nums;
  opacity: 0.65;
}

.cv-search {
  flex: 1 1 200px;
  max-width: 320px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--c-border);
  border-radius: 8px;
  background: var(--c-surface);
  color: var(--c-text);
  font-size: 12.5px;
  outline: none;
  transition: border-color var(--t-sm), box-shadow var(--t-sm);
}

.cv-search::placeholder {
  color: var(--c-text3);
}

.cv-search:focus {
  border-color: var(--c-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--c-primary) 18%, transparent);
}

.cv-tools-spacer {
  flex: 1;
}

/* ── 消息流 ── */
.cv-stream-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
}

.cv-stream {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 22px 26px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.cv-day {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 2px 0 0;
  color: var(--c-text3);
  font-size: 11.5px;
  font-weight: 600;
}

.cv-day::before,
.cv-day::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--c-border);
}

.cv-msg {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
}

.cv-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--c-surface2);
  color: var(--c-text3);
  flex-shrink: 0;
}

.cv-avatar svg {
  width: 15px;
  height: 15px;
}

.cv-msg.is-human .cv-avatar {
  background: var(--c-primary-l);
  color: var(--c-primary);
}

.cv-msg.is-ai .cv-avatar {
  background: var(--c-success-l);
  color: var(--c-success);
}

.cv-bubble {
  --cv-bubble-bg: var(--c-surface);
  min-width: 0;
  padding: 10px 14px 12px;
  border: 1px solid var(--c-border);
  border-radius: 12px;
  background: var(--cv-bubble-bg);
}

.cv-msg.is-human .cv-bubble {
  --cv-bubble-bg: color-mix(in srgb, var(--c-primary-l) 58%, var(--c-surface));
  border-color: color-mix(in srgb, var(--c-primary) 22%, var(--c-border));
}

.cv-msg.is-ai .cv-bubble {
  --cv-bubble-bg: var(--c-surface2);
}

.cv-msg-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 11.5px;
  line-height: 1.4;
}

.cv-role {
  color: var(--c-text2);
  font-weight: 700;
}

.cv-msg.is-human .cv-role {
  color: var(--c-primary);
}

.cv-msg.is-ai .cv-role {
  color: var(--c-success);
}

.cv-msg-time {
  color: var(--c-text3);
  font-variant-numeric: tabular-nums;
}

.cv-msg-len {
  color: var(--c-text3);
  font-size: 11px;
  opacity: 0.8;
}

.cv-msg-copy {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--c-text3);
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--t-sm), color var(--t-sm), border-color var(--t-sm), background var(--t-sm);
}

.cv-msg-copy svg {
  width: 12px;
  height: 12px;
}

.cv-msg:hover .cv-msg-copy,
.cv-msg-copy:focus-visible {
  opacity: 1;
}

.cv-msg-copy:hover {
  border-color: var(--c-border);
  background: var(--c-surface);
  color: var(--c-primary);
}

.cv-body {
  position: relative;
  color: var(--c-text);
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cv-body :deep(p) {
  margin: 0 0 8px;
}

.cv-body :deep(p:last-child) {
  margin-bottom: 0;
}

.cv-body :deep(h1),
.cv-body :deep(h2),
.cv-body :deep(h3),
.cv-body :deep(h4) {
  margin: 12px 0 6px;
  color: var(--c-text);
  font-size: 14px;
  font-weight: 700;
  line-height: 1.5;
}

.cv-body :deep(h1:first-child),
.cv-body :deep(h2:first-child),
.cv-body :deep(h3:first-child) {
  margin-top: 0;
}

.cv-body :deep(ul),
.cv-body :deep(ol) {
  margin: 6px 0 8px;
  padding-left: 20px;
}

.cv-body :deep(li) {
  margin: 2px 0;
}

.cv-body :deep(blockquote) {
  margin: 8px 0;
  padding: 2px 12px;
  border-left: 3px solid color-mix(in srgb, var(--c-primary) 35%, var(--c-border));
  color: var(--c-text2);
}

.cv-body :deep(a) {
  color: var(--c-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.cv-body :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--c-text) 7%, transparent);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.cv-body :deep(pre) {
  margin: 8px 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--c-text) 5%, transparent);
  overflow-x: auto;
}

.cv-body :deep(pre code) {
  padding: 0;
  background: transparent;
}

/* 需求简报等结构化消息（原始 JSON）格式化展示 */
.cv-body :deep(pre.cv-json) {
  max-height: 420px;
  padding: 12px 14px;
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-surface2);
  font-size: 12px;
  line-height: 1.65;
  overflow: auto;
}

.cv-body :deep(pre.cv-json code) {
  color: var(--c-text2);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

/* 折叠状态下由外层淡出遮罩负责截断，结构化数据块不再叠加内部滚动条 */
.cv-body.is-clamped :deep(pre.cv-json) {
  max-height: none;
  overflow: hidden;
}

.cv-body :deep(table) {
  margin: 8px 0;
  border-collapse: collapse;
  font-size: 12.5px;
}

.cv-body :deep(th),
.cv-body :deep(td) {
  padding: 5px 9px;
  border: 1px solid var(--c-border);
  text-align: left;
  vertical-align: top;
}

.cv-body :deep(th) {
  background: var(--c-surface2);
  font-weight: 600;
}

.cv-body :deep(img) {
  max-width: 100%;
  border-radius: 8px;
}

.cv-body :deep(hr) {
  margin: 12px 0;
  border: none;
  border-top: 1px solid var(--c-border);
}

.cv-body :deep(.msg-meta) {
  color: var(--c-text2);
  font-size: 12px;
}

.cv-body :deep(.code-block) {
  margin: 8px 0;
}

.cv-body.is-clamped {
  max-height: 300px;
  overflow: hidden;
}

.cv-body.is-clamped::after {
  content: "";
  position: absolute;
  inset: auto 0 0 0;
  height: 64px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--cv-bubble-bg));
}

.cv-expand {
  position: relative;
  z-index: 1;
  margin-top: 8px;
  padding: 0;
  border: none;
  background: none;
  color: var(--c-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.cv-expand:hover {
  text-decoration: underline;
}

.cv-end {
  padding: 2px 0 0;
  color: var(--c-text3);
  font-size: 11.5px;
  text-align: center;
}

/* ── 滚动回底 ── */
.cv-tobottom {
  position: absolute;
  right: 18px;
  bottom: 16px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--c-border);
  border-radius: 999px;
  background: var(--c-surface);
  box-shadow: var(--sh);
  color: var(--c-text2);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.cv-tobottom svg {
  width: 13px;
  height: 13px;
}

.cv-tobottom:hover {
  border-color: var(--c-primary);
  color: var(--c-primary);
}

/* ── 加载 / 空 / 错误状态 ── */
.cv-skeleton {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 6px 0;
}

.cv-skel-row {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 10px;
}

.cv-skel-avatar {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--c-surface2);
  animation: cv-pulse 1.4s ease-in-out infinite;
}

.cv-skel-lines {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 4px;
}

.cv-skel-line {
  height: 10px;
  border-radius: 999px;
  background: var(--c-surface2);
  animation: cv-pulse 1.4s ease-in-out infinite;
}

@keyframes cv-pulse {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}

.cv-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 64px 18px;
  color: var(--c-text3);
  font-size: 12.5px;
  line-height: 1.6;
  text-align: center;
}

.cv-state-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  margin-bottom: 4px;
  border-radius: 14px;
  background: var(--c-surface2);
  color: var(--c-text3);
}

.cv-state-icon svg {
  width: 22px;
  height: 22px;
}

.cv-state strong {
  color: var(--c-text2);
  font-size: 13px;
  font-weight: 600;
}

.cv-state .el-button {
  margin-top: 8px;
}

/* ── 底部 ── */
.cv-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  padding: 11px 22px;
  border-top: 1px solid var(--c-border);
  background: var(--c-surface2);
}

.cv-foot-note {
  color: var(--c-text3);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.cv-foot-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* ── 响应式 ── */
@media (max-width: 1100px) {
  .conv-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .cv-head {
    padding: 14px 16px 12px;
  }

  .cv-tools {
    padding: 10px 16px;
  }

  .cv-search {
    flex: 1 1 100%;
    max-width: none;
  }

  .cv-tools-spacer {
    display: none;
  }

  .cv-tools > .el-button {
    margin-left: auto;
  }

  .cv-stream {
    padding: 16px 16px 22px;
  }

  .cv-foot {
    padding: 10px 16px;
  }

  .cv-msg-copy {
    opacity: 1;
  }
}

@media (max-width: 560px) {
  .conv-kpis {
    grid-template-columns: minmax(0, 1fr);
  }

  .cv-title-row h2 {
    font-size: 16px;
  }

  .cv-seg button {
    padding: 0 8px;
  }

  .cv-msg-len {
    display: none;
  }
}
</style>
