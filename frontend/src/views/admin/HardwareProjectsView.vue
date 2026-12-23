<script setup lang="ts">
import HardwareContextPanel from "./HardwareContextPanel.vue";
import { onBeforeUnmount, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminHardwareArtifact,
  type AdminHardwareDesign,
  type AdminHardwareDesignSummary,
  type AdminHardwareProject,
  type AdminHardwareStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const list = ref<AdminHardwareProject[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const status = ref("");
const loading = ref(false);
const stats = ref<AdminHardwareStats | null>(null);
/** 窄屏隐藏「所属产品」列，产品名并入设计名称副标题，避免表格横向溢出 */
const compact = ref(false);
let compactQuery: MediaQueryList | null = null;

const detailVisible = ref(false);
const requirement = ref("");
const records = ref<import("@/api/hardware").DesignRecord[]>();
const projectDetail = ref<AdminHardwareProject | null>(null);
const designs = ref<AdminHardwareDesignSummary[]>([]);
const detailLoading = ref(false);

const designVisible = ref(false);
const designDetail = ref<AdminHardwareDesign | null>(null);
const designLoading = ref(false);
const artifacts = ref<AdminHardwareArtifact[]>([]);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.hardwareProjects(p, pageSize, keyword.value, status.value);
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
    stats.value = await adminApi.hardwareStats();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function refresh() {
  await Promise.all([load(page.value), loadStats()]);
}

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(1), 300);
}

function resetFilters() {
  keyword.value = "";
  status.value = "";
  void load(1);
}

function formatBytes(value: number) {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let index = 0;
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }
  return `${size.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

/** 分隔 "2026-11-26 15:50:13" 为日期与时间，列表里分两行更易扫读 */
function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["-", ""];
  const [date, time] = value.split(" ");
  return [date || value, (time || "").slice(0, 8)];
}

function shortDate(value: string | null | undefined) {
  if (!value) return "";
  return value.slice(5, 16);
}

function initial(value: string | null | undefined) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 1).toUpperCase() : "?";
}

function statusType(value: string) {
  if (value === "ready" || value === "checked" || value === "compiled") return "success";
  if (value === "draft" || value === "pending") return "warning";
  if (value === "failed") return "danger";
  return "info";
}

function statusClass(value: string) {
  const type = statusType(value);
  if (type === "success") return "is-ready";
  if (type === "warning") return "is-draft";
  if (type === "danger") return "is-failed";
  if (value === "archived") return "is-muted";
  return "is-info";
}

function statusLabel(value: string) {
  const labels: Record<string, string> = {
    draft: "草稿",
    ready: "已就绪",
    archived: "已归档",
    compiled: "已编译",
    checked: "已检查",
    failed: "失败",
  };
  return labels[value] || value || "-";
}

function versionRequirement(design: AdminHardwareDesign): string {
  const raw = design.spec_json;
  try {
    const spec = typeof raw === "string" ? JSON.parse(raw) : raw;
    return typeof spec?.requirement === "string" ? spec.requirement.trim() : "";
  } catch {
    return "";
  }
}

// 兼容仅返回 project、designs 的后台接口，按当前版本 ID 获取保存时的快照。
let detailRequest = 0;
async function openDetail(project: AdminHardwareProject) {
  const request = ++detailRequest;
  detailVisible.value = true;
  projectDetail.value = null;
  designs.value = [];
  detailLoading.value = true;
  try {
    const data = await adminApi.hardwareProject(project.id);
    if (request !== detailRequest) return;
    const designId = data.project.current_design_id;
    let text = data.requirement?.trim();
    if (!text && designId) {
      try {
        const design = await adminApi.hardwareDesign(designId);
        text = versionRequirement(design) || "此版本未保存需求快照，可切换到原始需求查看项目原文。";
      } catch {
        text = "版本需求读取失败，请重新打开项目详情。";
      }
    }
    if (request !== detailRequest) return;
    projectDetail.value = data.project;
    designs.value = data.designs;
    requirement.value = text || data.project.source_prompt || data.project.description || "";
    records.value = data.records;
  } catch (e) {
    if (request !== detailRequest) return;
    ElMessage.error(errMsg(e));
    detailVisible.value = false;
  } finally {
    if (request === detailRequest) detailLoading.value = false;
  }
}

async function openDesign(design: AdminHardwareDesignSummary) {
  designVisible.value = true;
  designDetail.value = null;
  artifacts.value = [];
  designLoading.value = true;
  try {
    const [detail, artifactList] = await Promise.all([
      adminApi.hardwareDesign(design.id),
      adminApi.hardwareDesignArtifacts(design.id),
    ]);
    designDetail.value = detail;
    artifacts.value = artifactList;
  } catch (e) {
    ElMessage.error(errMsg(e));
    designVisible.value = false;
  } finally {
    designLoading.value = false;
  }
}

async function removeProject(project: AdminHardwareProject) {
  try {
    await ElMessageBox.confirm(
      `确定删除硬件设计「${project.name}」及其所有版本、产物吗？该操作不可恢复。`,
      "删除硬件设计",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteHardwareProject(project.id);
    ElMessage.success("硬件设计已删除");
    await refresh();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function downloadArtifact(artifact: AdminHardwareArtifact) {
  try {
    const result = await adminApi.downloadHardwareArtifact(artifact.id);
    triggerDownload(result.blob, result.filename);
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function removeArtifact(artifact: AdminHardwareArtifact) {
  try {
    await ElMessageBox.confirm(
      `确定删除产物「${artifact.filename}」吗？`,
      "删除产物",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteHardwareArtifact(artifact.id);
    artifacts.value = artifacts.value.filter((item) => item.id !== artifact.id);
    ElMessage.success("产物已删除");
    await loadStats();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(() => {
  void load();
  void loadStats();
  compactQuery = window.matchMedia("(max-width: 1319px)");
  compact.value = compactQuery.matches;
  compactQuery.addEventListener("change", syncCompact);
});

onBeforeUnmount(() => {
  compactQuery?.removeEventListener("change", syncCompact);
});

function syncCompact(event: MediaQueryListEvent) {
  compact.value = event.matches;
}

defineExpose({ refresh });
</script>

<template>
  <div class="hwadmin-stack">
    <div class="hwadmin-kpis">
      <div class="hwadmin-kpi">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">进行中的项目</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 8a2.5 2.5 0 0 1 2.5-2.5h3.2c.5 0 1 .2 1.35.57l1.2 1.35h6.25A2.5 2.5 0 0 1 20 9.92v6.58A2.5 2.5 0 0 1 17.5 19h-12A2.5 2.5 0 0 1 3 16.5V8Z" />
            </svg>
          </span>
        </div>
        <strong>{{ stats?.project_count ?? "—" }}</strong>
        <span class="hwadmin-kpi-hint">草稿与已就绪</span>
      </div>

      <div class="hwadmin-kpi is-muted">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">已归档</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 7h16v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7Z" />
              <path d="M3 4h18v3H3zM9.5 11h5" />
            </svg>
          </span>
        </div>
        <strong>{{ stats?.archived_count ?? "—" }}</strong>
        <span class="hwadmin-kpi-hint">只读，可随时恢复</span>
      </div>

      <div class="hwadmin-kpi is-info">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">版本总数</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3 3 7.5l9 4.5 9-4.5L12 3Z" />
              <path d="M3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5" />
            </svg>
          </span>
        </div>
        <strong>{{ stats?.design_count ?? "—" }}</strong>
        <span class="hwadmin-kpi-hint">每次保存生成一版</span>
      </div>

      <div class="hwadmin-kpi is-warning">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">产物占用</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3c4.42 0 8 1.34 8 3s-3.58 3-8 3-8-1.34-8-3 3.58-3 8-3Z" />
              <path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6" />
            </svg>
          </span>
        </div>
        <strong>{{ formatBytes(stats?.artifact_bytes ?? 0) }}</strong>
        <span class="hwadmin-kpi-hint">{{ stats?.artifact_count ?? 0 }} 个制造文件</span>
      </div>

      <div class="hwadmin-kpi is-success">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">今日生成</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13 2 4.5 13H11l-1 9 8.5-11H12l1-9Z" />
            </svg>
          </span>
        </div>
        <strong>{{ stats?.generations_today ?? "—" }}</strong>
        <span class="hwadmin-kpi-hint">AI 生成 + 自动修复</span>
      </div>
    </div>

    <section class="hwadmin-panel">
      <header class="hwadmin-panel-head">
        <div class="hwadmin-panel-title">
          <h2>设计项目</h2>
          <span>共 {{ total }} 个</span>
        </div>
        <div class="hwadmin-panel-tools">
          <el-input
            v-model="keyword"
            placeholder="搜索设计名称 / 用户 / 产品"
            clearable
            style="width: 250px"
            @input="onSearch"
            @clear="load(1)"
          />
          <el-select
            v-model="status"
            placeholder="全部状态"
            clearable
            style="width: 130px"
            @change="load(1)"
          >
            <el-option label="进行中" value="ready" />
            <el-option label="草稿" value="draft" />
            <el-option label="已归档" value="archived" />
          </el-select>
        </div>
      </header>

      <div v-loading="loading" class="hwadmin-panel-body is-flush">
        <el-table :data="list" class="hwadmin-table" row-key="id">
          <el-table-column label="设计名称" min-width="230">
            <template #default="{ row }">
              <div class="hwadmin-cell">
                <span class="hwadmin-name">{{ row.name }}</span>
                <span class="hwadmin-cell-sub">
                  #{{ row.id }}
                  <template v-if="row.created_at"> · 创建于 {{ shortDate(row.created_at) }}</template>
                  <template v-if="compact && row.product_name"> · {{ row.product_name }}</template>
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column v-if="!compact" label="所属产品" min-width="170" show-overflow-tooltip>
            <template #default="{ row }">
              <span :class="{ 'hwadmin-muted': !row.product_name }">{{ row.product_name || "未关联产品" }}</span>
            </template>
          </el-table-column>
          <el-table-column label="用户" width="110">
            <template #default="{ row }">
              <span class="hwadmin-user">
                <span class="hwadmin-avatar">{{ initial(row.username) }}</span>
                <span class="hwadmin-cell-sub">{{ row.username || "-" }}</span>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <span class="hwadmin-status" :class="statusClass(row.status)">
                <i></i>{{ statusLabel(row.status) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="版本" width="112">
            <template #default="{ row }">
              <div class="hwadmin-cell">
                <span class="hwadmin-version-count">{{ row.design_count }}</span>
                <span class="hwadmin-cell-sub">
                  {{ row.current_revision ? `当前 v${row.current_revision}` : "尚未保存版本" }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="更新时间" width="145">
            <template #default="{ row }">
              <span class="hwadmin-time">
                <span>{{ splitTime(row.updated_at)[0] }}</span>
                <em>{{ splitTime(row.updated_at)[1] }}</em>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="124" fixed="right">
            <template #default="{ row }">
              <div class="hwadmin-actions">
                <el-button link type="primary" @click="openDetail(row)">详情</el-button>
                <el-button link type="danger" @click="removeProject(row)">删除</el-button>
              </div>
            </template>
          </el-table-column>

          <template #empty>
            <div class="hwadmin-empty">
              <span class="hwadmin-empty-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M4 7h16v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7Z" />
                  <path d="M3 4h18v3H3zM12 10v6M9 13h6" />
                </svg>
              </span>
              <strong>{{ keyword || status ? "没有匹配的硬件设计" : "还没有硬件设计" }}</strong>
              <span>
                {{
                  keyword || status
                    ? "换个关键词或清空筛选条件再试试"
                    : "在产品对话里确认需求后，生成的 KiCad 设计会出现在这里"
                }}
              </span>
              <el-button v-if="keyword || status" size="small" @click="resetFilters">清空筛选</el-button>
            </div>
          </template>
        </el-table>
      </div>

      <footer class="hwadmin-list-foot">
        <span class="hwadmin-panel-note">
          共 <b>{{ total }}</b> 个项目 · 第 <b>{{ page }}</b> / {{ Math.max(1, Math.ceil(total / pageSize)) }} 页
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

    <el-drawer
      v-model="detailVisible"
      class="hwadmin-drawer"
      title="硬件设计详情"
      size="min(720px, 92vw)"
    >
      <div v-loading="detailLoading">
        <template v-if="projectDetail">
          <div class="hwadmin-detail-head">
            <div>
              <h3>{{ projectDetail.name }}</h3>
              <p>
                #{{ projectDetail.id }} · {{ projectDetail.username || "-" }} ·
                {{ projectDetail.product_name || "未关联产品" }}
              </p>
            </div>
            <span class="hwadmin-status" :class="statusClass(projectDetail.status)">
              <i></i>{{ statusLabel(projectDetail.status) }}
            </span>
          </div>

          <div class="hwadmin-detail-grid">
            <div class="hwadmin-detail-item">
              <dt>版本数</dt>
              <dd>{{ designs.length }} 个</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>当前版本</dt>
              <dd>{{ projectDetail.current_revision ? `v${projectDetail.current_revision}` : "无" }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>创建时间</dt>
              <dd>{{ projectDetail.created_at || "-" }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>更新时间</dt>
              <dd>{{ projectDetail.updated_at || "-" }}</dd>
            </div>
          </div>


          <div class="hwadmin-detail-block">
            <h4>版本 <span>{{ designs.length }} 个</span></h4>
            <el-table :data="designs" class="hwadmin-table" size="small" max-height="360" empty-text="还没有保存的版本">
              <el-table-column prop="revision" label="版本" width="72">
                <template #default="{ row }"><span class="hwadmin-mono">v{{ row.revision }}</span></template>
              </el-table-column>
              <el-table-column prop="description" label="版本描述" min-width="170" show-overflow-tooltip>
                <template #default="{ row }">
                  <span :class="{ 'hwadmin-muted': !row.description }">{{ row.description || "-" }}</span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="96">
                <template #default="{ row }">
                  <span class="hwadmin-status" :class="statusClass(row.status)">
                    <i></i>{{ statusLabel(row.status) }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column prop="artifact_count" label="产物" width="66" />
              <el-table-column label="创建时间" width="150">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.created_at)[0] }}</span>
                    <em>{{ splitTime(row.created_at)[1] }}</em>
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="78" fixed="right">
                <template #default="{ row }">
                  <el-button link type="primary" @click="openDesign(row)">查看</el-button>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </template>
      </div>
      <template #footer>
        <HardwareContextPanel v-if="projectDetail" :key="projectDetail.id"
          :sections="[
            { label: projectDetail.current_revision ? '设计需求 · v' + projectDetail.current_revision : '设计需求', text: requirement },
            { label: '原始需求', text: projectDetail.source_prompt || projectDetail.description || '' },
          ]" :records="records" />
      </template>
    </el-drawer>

    <el-dialog v-model="designVisible" title="版本详情" width="min(860px, 94vw)">
      <div v-loading="designLoading">
        <template v-if="designDetail">
          <div class="hwadmin-detail-head">
            <div>
              <h3>v{{ designDetail.revision }}</h3>
              <p>{{ designDetail.description || "暂无版本描述" }}</p>
            </div>
            <span class="hwadmin-status" :class="statusClass(designDetail.status)">
              <i></i>{{ statusLabel(designDetail.status) }}
            </span>
          </div>

          <div v-if="versionRequirement(designDetail)" class="hwadmin-detail-block">
            <h4>设计需求 · v{{ designDetail.revision }}</h4>
            <p class="hwadmin-prompt">{{ versionRequirement(designDetail) }}</p>
          </div>

          <div class="hwadmin-detail-block">
            <h4>产物 <span>{{ artifacts.length }} 个文件</span></h4>
            <el-table :data="artifacts" class="hwadmin-table" size="small" empty-text="暂无产物">
              <el-table-column prop="filename" label="文件名" min-width="230" show-overflow-tooltip />
              <el-table-column label="大小" width="88">
                <template #default="{ row }">{{ formatBytes(row.size) }}</template>
              </el-table-column>
              <el-table-column prop="sha256" label="SHA-256" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">
                  <span class="hwadmin-mono">{{ row.sha256 }}</span>
                </template>
              </el-table-column>
              <el-table-column label="创建时间" width="148">
                <template #default="{ row }">
                  <span class="hwadmin-time">
                    <span>{{ splitTime(row.created_at)[0] }}</span>
                    <em>{{ splitTime(row.created_at)[1] }}</em>
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="118" fixed="right">
                <template #default="{ row }">
                  <div class="hwadmin-actions">
                    <el-button link type="primary" @click="downloadArtifact(row)">下载</el-button>
                    <el-button link type="danger" @click="removeArtifact(row)">删除</el-button>
                  </div>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </template>
      </div>
    </el-dialog>
  </div>
</template>
