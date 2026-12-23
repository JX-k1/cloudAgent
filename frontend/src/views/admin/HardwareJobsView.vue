<script setup lang="ts">
import HardwareContextPanel from "./HardwareContextPanel.vue";
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminHardwareJobDetail,
  type AdminHardwareJobSummary,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const pageSize = 20;
const list = ref<AdminHardwareJobSummary[]>([]);
const total = ref(0);
const page = ref(1);
const keyword = ref("");
const status = ref("");
const loading = ref(false);

const detailVisible = ref(false);
const detail = ref<AdminHardwareJobDetail | null>(null);
const detailLoading = ref(false);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.hardwareJobs(
      p,
      pageSize,
      keyword.value,
      status.value,
    );
    list.value = data.list;
    total.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function refresh() {
  await load(page.value);
}

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(1), 300);
}

function resetFilters() {
  keyword.value = "";
  status.value = "";
  void load(1);
}

const STATUS_LABELS: Record<string, string> = {
  queued: "排队中",
  running: "生成中",
  succeeded: "已完成",
  failed: "失败",
  cancelled: "已取消",
};

const KIND_LABELS: Record<string, string> = {
  generate: "生成",
  revise: "修改",
  preview: "工作台预览",
};

function statusLabel(value: string): string {
  return STATUS_LABELS[value] || value;
}

function statusClass(value: string): string {
  if (value === "succeeded") return "is-ready";
  if (value === "failed") return "is-failed";
  if (value === "running") return "is-warning";
  if (value === "queued") return "is-info";
  return "is-muted";
}

function kindLabel(value: string): string {
  return KIND_LABELS[value] || value;
}

function formatDuration(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms)) return "-";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function splitTime(value: string): [string, string] {
  const text = String(value || "");
  if (!text) return ["-", ""];
  const [date, time] = text.split(" ");
  return [date || text, time || ""];
}

function prettyJson(value: string | null): string {
  if (!value) return "（无结果摘要）";
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function logTime(value: string): string {
  const text = String(value || "");
  const match = /(\d{2}:\d{2}:\d{2})/.exec(text);
  return match ? match[1] : text;
}

async function openDetail(row: AdminHardwareJobSummary) {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await adminApi.hardwareJob(row.id);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    detailLoading.value = false;
  }
}

onMounted(() => void load(1));

defineExpose({ refresh });
</script>

<template>
  <section class="hwadmin-stack">
    <section class="hwadmin-panel">
      <header class="hwadmin-panel-head">
        <div class="hwadmin-panel-title">
          <h2>生成任务</h2>
          <span>每次「生成 / 修改 / 预览」都是一条任务，可查看状态、耗时、失败原因与生成日志</span>
        </div>
        <div class="hwadmin-panel-tools">
          <el-input
            v-model="keyword"
            placeholder="搜索项目 / 用户 / 需求 / 指令"
            clearable
            style="width: 240px"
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
            <el-option label="排队中" value="queued" />
            <el-option label="生成中" value="running" />
            <el-option label="已完成" value="succeeded" />
            <el-option label="失败" value="failed" />
            <el-option label="已取消" value="cancelled" />
          </el-select>
        </div>
      </header>

      <div v-loading="loading" class="hwadmin-panel-body is-flush">
        <el-table :data="list" class="hwadmin-table" row-key="id">
          <el-table-column label="任务" min-width="250">
            <template #default="{ row }">
              <div class="hwadmin-cell">
                <span class="hwadmin-name">
                  #{{ row.id }} · {{ kindLabel(row.kind) }}
                  <template v-if="row.baseRevision"> · v{{ row.baseRevision }}</template>
                  <template v-if="row.revision"> → v{{ row.revision }}</template>
                </span>
                <span class="hwadmin-cell-sub">
                  {{ row.promptPreview || "（无需求文本）" }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="项目" min-width="170" show-overflow-tooltip>
            <template #default="{ row }">
              <span :class="{ 'hwadmin-muted': !row.projectName }" class="hwadmin-name">
                {{ row.projectName || `项目 #${row.projectId}` }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="用户" width="110">
            <template #default="{ row }">
              <span class="hwadmin-cell-sub">{{ row.username || `#${row.userId}` }}</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="150">
            <template #default="{ row }">
              <div class="hwadmin-cell">
                <span class="hwadmin-status" :class="statusClass(row.status)">
                  <i></i>{{ statusLabel(row.status) }}
                </span>
                <span v-if="row.phase && row.status !== 'succeeded'" class="hwadmin-cell-sub">
                  {{ row.phase }}
                </span>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="耗时" width="92">
            <template #default="{ row }">
              <span class="hwadmin-mono">{{ formatDuration(row.durationMs) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" width="150">
            <template #default="{ row }">
              <span class="hwadmin-time">
                <span>{{ splitTime(row.createdAt)[0] }}</span>
                <em>{{ splitTime(row.createdAt)[1] }}</em>
              </span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="90" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="openDetail(row)">详情</el-button>
            </template>
          </el-table-column>

          <template #empty>
            <div class="hwadmin-empty">
              <strong>{{ keyword || status ? "没有匹配的任务" : "还没有生成任务" }}</strong>
              <span>
                {{
                  keyword || status
                    ? "换个关键词或清空筛选条件再试试"
                    : "在对话里确认需求、或在硬件设计页点「开始生成」后，任务会出现在这里"
                }}
              </span>
              <el-button v-if="keyword || status" size="small" @click="resetFilters">
                清空筛选
              </el-button>
            </div>
          </template>
        </el-table>
      </div>

      <footer class="hwadmin-list-foot">
        <span class="hwadmin-panel-note">
          共 <b>{{ total }}</b> 条任务 · 第 <b>{{ page }}</b> /
          {{ Math.max(1, Math.ceil(total / pageSize)) }} 页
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
      title="生成任务详情"
      size="min(760px, 94vw)"
    >
      <div v-loading="detailLoading">
        <template v-if="detail">
          <div class="hwadmin-detail-head">
            <div>
              <h3>#{{ detail.id }} · {{ kindLabel(detail.kind) }}</h3>
              <p>
                {{ detail.projectName || `项目 #${detail.projectId}` }} ·
                {{ detail.username || `用户 #${detail.userId}` }}
              </p>
            </div>
            <span class="hwadmin-status" :class="statusClass(detail.status)">
              <i></i>{{ statusLabel(detail.status) }}
            </span>
          </div>

          <div class="hwadmin-detail-grid">
            <div class="hwadmin-detail-item">
              <dt>阶段</dt>
              <dd>{{ detail.phase || "-" }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>耗时</dt>
              <dd>{{ formatDuration(detail.durationMs) }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>创建时间</dt>
              <dd>{{ detail.createdAt || "-" }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>更新时间</dt>
              <dd>{{ detail.updatedAt || "-" }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>基础版本</dt>
              <dd>{{ detail.baseRevision ? 'v' + detail.baseRevision : '—' }}</dd>
            </div>
            <div class="hwadmin-detail-item">
              <dt>产出设计版本</dt>
              <dd>{{ detail.revision ? 'v' + detail.revision + ' · ' : '' }}{{ detail.designId ? '#' + detail.designId : '未生成版本' }}</dd>
            </div>
          </div>

          <div v-if="detail.error" class="hwadmin-detail-block">
            <h4>失败原因</h4>
            <p class="hwadmin-prompt is-error">{{ detail.error }}</p>
          </div>


          <div class="hwadmin-detail-block">
            <h4>生成日志 <span>{{ detail.logs.length }} 行</span></h4>
            <div v-if="detail.logs.length" class="hwadmin-log-list">
              <p v-for="line in detail.logs" :key="line.id">
                <time>{{ logTime(line.createdAt) }}</time>
                <span :class="{ 'is-error': /失败|错误|异常|error/i.test(line.message) }">
                  {{ line.message }}
                </span>
              </p>
            </div>
            <p v-else class="hwadmin-muted">这个任务还没有日志（旧任务或尚未开始执行）。</p>
          </div>

          <div class="hwadmin-detail-block">
            <h4>结果摘要</h4>
            <pre class="hwadmin-code">{{ prettyJson(detail.resultJson) }}</pre>
          </div>
        </template>
      </div>
      <template #footer>
        <HardwareContextPanel v-if="detail" :key="detail.id"
          :sections="[
            ...(detail.instruction ? [{ label: '本次修改', text: detail.instruction }] : []),
            ...(detail.baseRequirement ? [{ label: '基础版本需求', text: detail.baseRequirement }] : []),
            ...(detail.requirement && detail.kind === 'revise' ? [{ label: '修改后需求', text: detail.requirement }] : []),
            { label: detail.kind === 'revise' ? '项目原文' : '本次需求', text: detail.prompt },
          ]" />
      </template>
    </el-drawer>
  </section>
</template>

<style scoped>
.hwadmin-code {
  margin: 0;
  padding: 10px 12px;
  max-height: 260px;
  overflow: auto;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.hwadmin-log-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 300px;
  overflow: auto;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.6;
}

.hwadmin-log-list p {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
}

.hwadmin-log-list time {
  flex: none;
  color: var(--el-text-color-secondary);
  font-variant-numeric: tabular-nums;
}

.hwadmin-log-list span {
  color: var(--el-text-color-regular);
  word-break: break-word;
}

.hwadmin-log-list span.is-error {
  color: var(--el-color-danger);
}

.hwadmin-prompt.is-error {
  color: var(--el-color-danger);
}
</style>
