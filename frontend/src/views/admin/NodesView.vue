<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { adminApi, type NodeStat, type OmniNode } from "@/api/admin";
import { errMsg } from "@/api/client";
import { useAdminStore } from "@/stores/admin";

const admin = useAdminStore();

const stats = ref<NodeStat | null>(null);
const nodes = ref<OmniNode[]>([]);
const loading = ref(false);
const healthFilter = ref("");

const detailVisible = ref(false);
const nodeDetail = ref<Record<string, unknown> | null>(null);
const detailTitle = ref("");

const healthLabel: Record<string, string> = {
  healthy: "健康",
  degraded: "降级",
  error: "异常",
  offline: "离线",
  unknown: "未知",
};

const filtered = () => {
  if (!healthFilter.value) return nodes.value;
  return nodes.value.filter((n) => (n.health?.status || "unknown") === healthFilter.value);
};

async function loadStats() {
  try {
    stats.value = await adminApi.nodeStats(admin.selectedSiteId ?? undefined);
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function loadNodes() {
  loading.value = true;
  try {
    const data = await adminApi.nodes(admin.selectedSiteId ?? undefined);
    nodes.value = data.list;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function refresh() {
  await Promise.all([loadStats(), loadNodes()]);
}

async function openDetail(n: OmniNode) {
  detailTitle.value = `${n.name || n.nodeId}`;
  detailVisible.value = true;
  nodeDetail.value = null;
  try {
    nodeDetail.value = (await adminApi.nodeDetail(n.nodeId, "info", admin.selectedSiteId ?? undefined)) as Record<
      string,
      unknown
    >;
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function setFilter(f: string) {
  healthFilter.value = f;
}

onMounted(refresh);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">
        节点管理
        <span v-if="admin.selectedSiteId" style="font-size: 12px; color: var(--c-text3); font-weight: 400">
          · {{ admin.sites.find((s) => s.id === admin.selectedSiteId)?.name || "" }}
        </span>
      </h2>
      <el-button @click="refresh">刷新</el-button>
    </div>

    <div v-if="stats" class="stat-grid" style="grid-template-columns: repeat(5, 1fr)">
      <div class="stat-card clickable" :class="{ active: healthFilter === '' }" @click="setFilter('')">
        <div class="label">节点总数</div>
        <div class="value" style="color: var(--c-primary)">{{ stats.totalNodes }}</div>
      </div>
      <div class="stat-card clickable" :class="{ active: healthFilter === 'healthy' }" @click="setFilter('healthy')">
        <div class="label">健康</div>
        <div class="value" style="color: var(--c-success)">{{ stats.healthy }}</div>
      </div>
      <div class="stat-card clickable" :class="{ active: healthFilter === 'degraded' }" @click="setFilter('degraded')">
        <div class="label">降级</div>
        <div class="value" style="color: var(--c-warning)">{{ stats.degraded }}</div>
      </div>
      <div class="stat-card clickable" :class="{ active: healthFilter === 'error' }" @click="setFilter('error')">
        <div class="label">异常</div>
        <div class="value" style="color: var(--c-danger)">{{ stats.error }}</div>
      </div>
      <div class="stat-card clickable" :class="{ active: healthFilter === 'offline' }" @click="setFilter('offline')">
        <div class="label">离线</div>
        <div class="value" style="color: var(--c-text3)">{{ stats.offline }}</div>
      </div>
    </div>

    <el-table :data="filtered()" v-loading="loading" border style="width: 100%" @row-click="openDetail">
      <el-table-column prop="nodeId" label="节点 ID" min-width="180">
        <template #default="{ row }">
          <code style="font-size: 11px; background: var(--c-bg); padding: 2px 6px; border-radius: 4px">{{ row.nodeId }}</code>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="名称" min-width="140" />
      <el-table-column label="系统" min-width="140">
        <template #default="{ row }">{{ row.os }} / {{ row.arch }}</template>
      </el-table-column>
      <el-table-column label="健康" width="120">
        <template #default="{ row }">
          <span class="health-dot" :class="row.health?.status || 'unknown'"></span>
          {{ healthLabel[row.health?.status || "unknown"] }}
        </template>
      </el-table-column>
      <el-table-column label="版本" width="120">
        <template #default="{ row }">v{{ row.version }}</template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="detailVisible" :title="`节点详情 · ${detailTitle}`" width="640px">
      <pre style="white-space: pre-wrap; background: var(--c-surface2); padding: 12px; border-radius: 8px; font-size: 12px; max-height: 55vh; overflow: auto">{{
        JSON.stringify(nodeDetail, null, 2)
      }}</pre>
    </el-dialog>
  </div>
</template>
