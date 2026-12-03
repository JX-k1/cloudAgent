<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminHardwareStats,
  type AdminHardwareTokenReport,
  type DbStats,
  type NodeStat,
  type TaskStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { useAdminStore } from "@/stores/admin";

interface SiteStat {
  id: number;
  name: string;
  status: string;
  nodeCount: number;
  taskCount: number;
}

const router = useRouter();
const admin = useAdminStore();

const stats = ref<DbStats | null>(null);
const taskStats = ref<TaskStats | null>(null);
const nodeStats = ref<NodeStat | null>(null);
const siteStats = ref<SiteStat[]>([]);
const tokenUsage = ref<AdminHardwareTokenReport | null>(null);
const hardware = ref<AdminHardwareStats | null>(null);
const productTotal = ref(0);
const productCounts = ref({ active: 0, archived: 0 });
const loading = ref(false);
const updatedAt = ref("");

function go(tab: string, query?: Record<string, string>) {
  router.push({ name: `admin-${tab}`, query });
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

const onlineSites = computed(
  () => siteStats.value.filter((site) => site.status === "connected").length,
);

const derivedNodeHealth = computed(() => {
  const total = nodeStats.value?.totalNodes ?? 0;
  const healthy = nodeStats.value?.healthy ?? 0;
  return total ? Math.round((healthy / total) * 100) : 0;
});

async function load(): Promise<void> {
  loading.value = true;
  try {
    const [s, ts, ns, ss, tu, hw, prod] = await Promise.all([
      adminApi.stats(),
      adminApi.taskStats(),
      adminApi.nodeStats(admin.selectedSiteId ?? undefined).catch(() => null),
      adminApi.sitesStats().catch(() => []),
      adminApi.hardwareTokenUsage(7).catch(() => null),
      adminApi.hardwareStats().catch(() => null),
      adminApi
        .products({ page: 1, pageSize: 1, status: "all" })
        .catch(() => null),
    ]);
    stats.value = s;
    taskStats.value = ts;
    nodeStats.value = ns;
    siteStats.value = (ss as SiteStat[]) ?? [];
    tokenUsage.value = tu;
    hardware.value = hw as AdminHardwareStats | null;
    if (prod) {
      productTotal.value = prod.total ?? 0;
      productCounts.value = prod.counts ?? { active: 0, archived: 0 };
    }
    updatedAt.value = new Date().toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function selectSite(id: number): void {
  admin.selectedSiteId = id;
  void load();
}

onMounted(load);
</script>

<template>
  <div v-loading="loading" class="ov">
    <header class="ov-head">
      <div>
        <h1>概览</h1>
        <p>
          平台规模与运行状态一览
          <span v-if="updatedAt" class="ov-updated">· 更新于 {{ updatedAt }}</span>
        </p>
      </div>
      <div class="ov-head-actions">
        <button class="ov-btn ghost" type="button" :disabled="loading" @click="load">
          刷新
        </button>
      </div>
    </header>

    <!-- 业务规模 -->
    <section class="ov-block">
      <div class="ov-block-head">
        <h2>业务规模</h2>
        <span>累计数据</span>
      </div>
      <div class="ov-kpis">
        <button class="ov-kpi" type="button" @click="go('users')">
          <span class="ov-kpi-label">用户</span>
          <strong>{{ fmt(stats?.userCount) }}</strong>
          <span class="ov-kpi-hint">注册账号</span>
        </button>
        <button class="ov-kpi" type="button" @click="go('products')">
          <span class="ov-kpi-label">产品</span>
          <strong>{{ fmt(productTotal) }}</strong>
          <span class="ov-kpi-hint">
            进行中 {{ fmt(productCounts.active) }} · 归档 {{ fmt(productCounts.archived) }}
          </span>
        </button>
        <button class="ov-kpi" type="button" @click="go('conversations')">
          <span class="ov-kpi-label">会话</span>
          <strong>{{ fmt(stats?.conversationCount) }}</strong>
          <span class="ov-kpi-hint">软件设计对话</span>
        </button>
        <button class="ov-kpi" type="button" @click="go('conversations')">
          <span class="ov-kpi-label">消息</span>
          <strong>{{ fmt(stats?.messageCount) }}</strong>
          <span class="ov-kpi-hint">用户与 AI 往来</span>
        </button>
      </div>
    </section>

    <!-- 运行状态 -->
    <section class="ov-block">
      <div class="ov-block-head">
        <h2>运行状态</h2>
        <span>近 7 天 / 实时</span>
      </div>
      <div class="ov-kpis">
        <button class="ov-kpi" type="button" @click="go('hardware', { tab: 'tokens' })">
          <span class="ov-kpi-label">今日 AI Token</span>
          <strong>{{ fmt(tokenUsage?.today.totalTokens) }}</strong>
          <span class="ov-kpi-hint">
            7 天 {{ fmt(tokenUsage?.period.totalTokens) }} · {{ fmt(tokenUsage?.period.calls) }} 次调用
          </span>
        </button>
        <button class="ov-kpi" type="button" @click="go('hardware', { tab: 'projects' })">
          <span class="ov-kpi-label">硬件项目</span>
          <strong>{{ fmt(hardware?.project_count) }}</strong>
          <span class="ov-kpi-hint">
            {{ fmt(hardware?.design_count) }} 个设计 · 今日生成 {{ fmt(hardware?.generations_today) }}
          </span>
        </button>
        <button class="ov-kpi" type="button" @click="go('coding-tasks')">
          <span class="ov-kpi-label">运行中任务</span>
          <strong class="warn">{{ fmt(taskStats?.running) }}</strong>
          <span class="ov-kpi-hint">
            累计 {{ fmt(taskStats?.total) }} · 失败/超时 {{ fmt(taskStats?.failed) }}
          </span>
        </button>
        <button class="ov-kpi" type="button" @click="go('nodes')">
          <span class="ov-kpi-label">在线节点</span>
          <strong class="ok">{{ fmt(nodeStats?.healthy) }}</strong>
          <span class="ov-kpi-hint">
            共 {{ fmt(nodeStats?.totalNodes) }} 个 · 健康率 {{ derivedNodeHealth }}%
          </span>
        </button>
      </div>
    </section>

    <div class="ov-panels">
      <section class="ov-panel">
        <header class="ov-panel-head">
          <h3>AI 编程任务</h3>
          <a @click="go('coding-tasks')">查看全部 →</a>
        </header>
        <div class="ov-panel-body">
          <div class="ov-mini-row">
            <div class="ov-mini">
              <span class="ov-mini-num">{{ fmt(taskStats?.total) }}</span>
              <span class="ov-mini-label">总数</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num muted">{{ fmt(taskStats?.pending) }}</span>
              <span class="ov-mini-label">等待中</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num warn">{{ fmt(taskStats?.running) }}</span>
              <span class="ov-mini-label">运行中</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num ok">{{ fmt(taskStats?.completed) }}</span>
              <span class="ov-mini-label">已完成</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num danger">{{ fmt(taskStats?.failed) }}</span>
              <span class="ov-mini-label">失败/超时</span>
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
            <span><i style="background: var(--c-success)"></i>已完成 {{ pct(taskStats?.completed, taskStats?.total) }}%</span>
            <span><i style="background: var(--c-warning)"></i>运行中 {{ pct(taskStats?.running, taskStats?.total) }}%</span>
            <span><i style="background: var(--c-text3)"></i>等待中 {{ pct(taskStats?.pending, taskStats?.total) }}%</span>
            <span><i style="background: var(--c-danger)"></i>失败/超时 {{ pct(taskStats?.failed, taskStats?.total) }}%</span>
          </div>
        </div>
      </section>

      <section class="ov-panel">
        <header class="ov-panel-head">
          <h3>节点健康</h3>
          <a @click="go('nodes')">查看全部 →</a>
        </header>
        <div class="ov-panel-body">
          <div class="ov-mini-row">
            <div class="ov-mini">
              <span class="ov-mini-num ok">{{ fmt(nodeStats?.healthy) }}</span>
              <span class="ov-mini-label">健康</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num warn">{{ fmt(nodeStats?.degraded) }}</span>
              <span class="ov-mini-label">降级</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num danger">{{ fmt(nodeStats?.error) }}</span>
              <span class="ov-mini-label">异常</span>
            </div>
            <div class="ov-mini">
              <span class="ov-mini-num muted">{{ fmt(nodeStats?.offline) }}</span>
              <span class="ov-mini-label">离线</span>
            </div>
          </div>
          <div class="ov-bar">
            <span
              :style="{ width: width(nodeStats?.healthy, nodeStats?.totalNodes), background: 'var(--c-success)' }"
            ></span>
            <span
              :style="{ width: width(nodeStats?.degraded, nodeStats?.totalNodes), background: 'var(--c-warning)' }"
            ></span>
            <span
              :style="{ width: width(nodeStats?.error, nodeStats?.totalNodes), background: 'var(--c-danger)' }"
            ></span>
            <span
              :style="{ width: width(nodeStats?.offline, nodeStats?.totalNodes), background: 'var(--c-text3)' }"
            ></span>
          </div>
          <div class="ov-meta">
            <span>设备 <b>{{ fmt(nodeStats?.totalDevices) }}</b></span>
            <span>执行中任务 <b class="warn">{{ fmt(nodeStats?.runningTasks) }}</b></span>
            <span>站点 <b>{{ siteStats.length }}</b> · 已连接 <b class="ok">{{ onlineSites }}</b></span>
          </div>
        </div>
      </section>

      <section class="ov-panel">
        <header class="ov-panel-head">
          <h3>硬件设计</h3>
          <a @click="go('hardware', { tab: 'projects' })">进入工作台 →</a>
        </header>
        <div class="ov-panel-body">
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
              <span class="ov-mini-num warn">{{ fmt(hardware?.generations_today) }}</span>
              <span class="ov-mini-label">今日生成</span>
            </div>
          </div>
          <div class="ov-meta">
            <span>存储占用 <b>{{ ((hardware?.artifact_bytes ?? 0) / 1024 / 1024).toFixed(1) }} MB</b></span>
            <span>归档 <b>{{ fmt(hardware?.archived_count) }}</b></span>
          </div>
        </div>
      </section>

      <section class="ov-panel">
        <header class="ov-panel-head">
          <h3>站点</h3>
          <a @click="go('sites')">管理站点 →</a>
        </header>
        <div class="ov-panel-body">
          <p v-if="!siteStats.length" class="ov-empty">暂无站点，请先在「平台运维 → 站点管理」中添加。</p>
          <ul v-else class="ov-sites">
            <li v-for="site in siteStats" :key="site.id" @click="selectSite(site.id)">
              <span class="ov-site-dot" :class="site.status === 'connected' ? 'ok' : 'off'"></span>
              <span class="ov-site-name">{{ site.name }}</span>
              <span class="ov-site-stat">{{ site.nodeCount }} 节点</span>
              <span class="ov-site-stat">{{ site.taskCount }} 任务</span>
            </li>
          </ul>
          <p v-if="siteStats.length" class="ov-sites-hint">点击站点可切换概览统计范围。</p>
        </div>
      </section>
    </div>

    <section class="ov-block">
      <div class="ov-block-head">
        <h2>常用入口</h2>
      </div>
      <div class="ov-shortcuts">
        <button type="button" @click="go('products')">产品管理</button>
        <button type="button" @click="go('requirement-briefs')">需求简报</button>
        <button type="button" @click="go('coding-tasks')">AI 编程任务</button>
        <button type="button" @click="go('hardware', { tab: 'projects' })">硬件工作台</button>
        <button type="button" @click="go('model-settings')">模型配置</button>
        <button type="button" @click="go('platform-settings')">平台设置</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ov {
  max-width: 1180px;
}

.ov-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 22px;
}

.ov-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
  font-weight: 700;
}

.ov-head p {
  margin: 0;
  font-size: 13px;
  color: var(--c-text3);
}

.ov-updated {
  margin-left: 2px;
}

.ov-head-actions {
  display: flex;
  gap: 8px;
}

.ov-btn {
  padding: 8px 16px;
  border-radius: var(--r-sm);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid transparent;
  transition: all var(--t-sm);
}

.ov-btn.ghost {
  background: var(--c-surface);
  border-color: var(--c-border);
  color: var(--c-text2);
}

.ov-btn.ghost:hover:not(:disabled) {
  border-color: var(--c-text3);
  color: var(--c-text);
}

.ov-btn.primary {
  background: var(--c-primary);
  color: #fff;
}

.ov-btn.primary:hover {
  background: var(--c-primary-h);
}

.ov-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.ov-block {
  margin-bottom: 22px;
}

.ov-block-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 10px;
}

.ov-block-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--c-text2);
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.ov-block-head span {
  font-size: 12px;
  color: var(--c-text3);
}

.ov-kpis {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}

.ov-kpi {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 16px 18px;
  text-align: left;
  background: var(--c-surface);
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  box-shadow: var(--sh-sm);
  cursor: pointer;
  transition: all var(--t-sm);
}

.ov-kpi:hover {
  transform: translateY(-1px);
  box-shadow: var(--sh);
  border-color: var(--c-primary);
}

.ov-kpi-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--c-text3);
}

.ov-kpi strong {
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.5px;
  line-height: 1.25;
  color: var(--c-text);
}

.ov-kpi strong.warn {
  color: var(--c-warning);
}

.ov-kpi strong.ok {
  color: var(--c-success);
}

.ov-kpi-hint {
  font-size: 11px;
  color: var(--c-text3);
}

.ov-panels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-bottom: 22px;
}

.ov-panel {
  background: var(--c-surface);
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  box-shadow: var(--sh-sm);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.ov-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 18px;
  border-bottom: 1px solid var(--c-border);
  background: var(--c-surface2);
}

.ov-panel-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: var(--c-text2);
}

.ov-panel-head a {
  font-size: 12px;
  font-weight: 600;
  color: var(--c-primary);
  cursor: pointer;
}

.ov-panel-head a:hover {
  text-decoration: underline;
}

.ov-panel-body {
  padding: 16px 18px;
  flex: 1;
}

.ov-mini-row {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.ov-mini {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 56px;
}

.ov-mini-num {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.2;
}

.ov-mini-num.muted {
  color: var(--c-text3);
}

.ov-mini-num.warn {
  color: var(--c-warning);
}

.ov-mini-num.ok {
  color: var(--c-success);
}

.ov-mini-num.danger {
  color: var(--c-danger);
}

.ov-mini-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--c-text3);
}

.ov-bar {
  display: flex;
  height: 10px;
  gap: 2px;
  border-radius: 5px;
  overflow: hidden;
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
  font-size: 12px;
  color: var(--c-text3);
}

.ov-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ov-legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}

.ov-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 14px;
  font-size: 12px;
  color: var(--c-text3);
}

.ov-meta b {
  color: var(--c-text);
}

.ov-meta b.warn {
  color: var(--c-warning);
}

.ov-meta b.ok {
  color: var(--c-success);
}

.ov-sites {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.ov-sites li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 6px;
  border-radius: var(--r-sm);
  cursor: pointer;
  font-size: 13px;
}

.ov-sites li + li {
  border-top: 1px dashed var(--c-border);
}

.ov-sites li:hover {
  background: var(--c-bg);
}

.ov-site-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}

.ov-site-dot.ok {
  background: var(--c-success);
}

.ov-site-dot.off {
  background: var(--c-text3);
}

.ov-site-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}

.ov-site-stat {
  font-size: 12px;
  color: var(--c-text3);
}

.ov-sites-hint,
.ov-empty {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--c-text3);
}

.ov-shortcuts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ov-shortcuts button {
  padding: 8px 14px;
  border: 1px solid var(--c-border);
  border-radius: 999px;
  background: var(--c-surface);
  color: var(--c-text2);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--t-sm);
}

.ov-shortcuts button:hover {
  border-color: var(--c-primary);
  color: var(--c-primary);
  background: var(--c-primary-l);
}

@media (max-width: 1100px) {
  .ov-kpis {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 900px) {
  .ov-panels {
    grid-template-columns: 1fr;
  }
}
</style>
