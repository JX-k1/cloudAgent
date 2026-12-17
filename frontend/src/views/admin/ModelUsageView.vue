<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminModelUsageByUser,
  type AdminModelUsageByUserModel,
  type AdminModelUsageRecent,
  type AdminModelUsageReport,
  type AdminModelUsageScope,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const report = ref<AdminModelUsageReport | null>(null);
const loading = ref(false);
const days = ref(7);
const rangeOptions = [
  { label: "近 7 天", value: 7 },
  { label: "近 30 天", value: 30 },
  { label: "近 90 天", value: 90 },
  { label: "近 365 天", value: 365 },
];

const records = ref<AdminModelUsageRecent[]>([]);
const recordsLoading = ref(false);
const recordTotal = ref(0);
const recordPage = ref(1);
const recordPageSize = ref(20);
const recordScope = ref<AdminModelUsageScope | "">("");
const scopeOptions = [
  { label: "全部场景", value: "" },
  { label: "对话", value: "chat" },
  { label: "硬件设计", value: "hardware" },
  { label: "工程问答", value: "eda" },
];

const users = ref<AdminModelUsageByUser[]>([]);
const usersLoading = ref(false);
const usersTotal = ref(0);
const usersPage = ref(1);
const usersPageSize = ref(10);

const details = ref<AdminModelUsageByUserModel[]>([]);
const detailsLoading = ref(false);
const detailsTotal = ref(0);
const detailsPage = ref(1);
const detailsPageSize = ref(20);

const modelPage = ref(1);
const modelPageSize = ref(10);
const dailyPage = ref(1);
const dailyPageSize = ref(15);

const SCOPE_LABELS: Record<AdminModelUsageScope, string> = {
  chat: "对话",
  hardware: "硬件设计",
  eda: "工程问答",
};

const SCOPE_ORDER: AdminModelUsageScope[] = ["chat", "hardware", "eda"];

const KIND_LABELS: Record<string, string> = {
  reply: "对话回复",
  brief: "需求简报",
  classify: "任务分类",
  intent: "意图识别",
  sf_review: "SF 审查裁决",
  generate: "硬件生成",
  repair: "AI 修复",
  ask: "工程问答",
};

function formatNum(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value.toLocaleString("zh-CN");
}

function scopeLabel(scope: AdminModelUsageScope): string {
  return SCOPE_LABELS[scope] || scope;
}

function scopeTagType(scope: AdminModelUsageScope): "primary" | "warning" | "success" {
  if (scope === "hardware") return "warning";
  if (scope === "eda") return "success";
  return "primary";
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] || kind;
}

function periodScope(scope: AdminModelUsageScope) {
  return report.value?.period.scopes.find((item) => item.scope === scope);
}

const chatScope = computed(() => periodScope("chat"));
const hardwareScope = computed(() => periodScope("hardware"));
const edaScope = computed(() => periodScope("eda"));

function modelsText(user: AdminModelUsageByUser, scope: AdminModelUsageScope): string {
  const models = user.scopes[scope]?.models || [];
  return models.length ? models.join("、") : "—";
}

function pageSlice<T>(list: T[], page: number, size: number): T[] {
  const start = (page - 1) * size;
  return list.slice(start, start + size);
}

const pagedByModel = computed(() =>
  pageSlice(report.value?.byModel || [], modelPage.value, modelPageSize.value),
);
const pagedDaily = computed(() =>
  pageSlice(report.value?.daily || [], dailyPage.value, dailyPageSize.value),
);

async function load() {
  loading.value = true;
  try {
    report.value = await adminApi.modelUsage(days.value);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadRecords() {
  recordsLoading.value = true;
  try {
    const page = await adminApi.modelUsageRecords({
      days: days.value,
      page: recordPage.value,
      pageSize: recordPageSize.value,
      scope: recordScope.value || undefined,
    });
    records.value = page.list;
    recordTotal.value = page.total;
    recordPage.value = page.page;
    recordPageSize.value = page.pageSize;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    recordsLoading.value = false;
  }
}

function reloadRecordsFromFirstPage() {
  recordPage.value = 1;
  void loadRecords();
}

function onRecordPageChange(page: number) {
  recordPage.value = page;
  void loadRecords();
}

function onRecordSizeChange(size: number) {
  recordPageSize.value = size;
  recordPage.value = 1;
  void loadRecords();
}

async function loadUsers() {
  usersLoading.value = true;
  try {
    const page = await adminApi.modelUsageUsers({
      days: days.value,
      page: usersPage.value,
      pageSize: usersPageSize.value,
    });
    users.value = page.list;
    usersTotal.value = page.total;
    usersPage.value = page.page;
    usersPageSize.value = page.pageSize;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    usersLoading.value = false;
  }
}

function onUsersPageChange(page: number) {
  usersPage.value = page;
  void loadUsers();
}

function onUsersSizeChange(size: number) {
  usersPageSize.value = size;
  usersPage.value = 1;
  void loadUsers();
}

async function loadDetails() {
  detailsLoading.value = true;
  try {
    const page = await adminApi.modelUsageDetails({
      days: days.value,
      page: detailsPage.value,
      pageSize: detailsPageSize.value,
    });
    details.value = page.list;
    detailsTotal.value = page.total;
    detailsPage.value = page.page;
    detailsPageSize.value = page.pageSize;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    detailsLoading.value = false;
  }
}

function onDetailsPageChange(page: number) {
  detailsPage.value = page;
  void loadDetails();
}

function onDetailsSizeChange(size: number) {
  detailsPageSize.value = size;
  detailsPage.value = 1;
  void loadDetails();
}

function onModelPageChange(page: number) {
  modelPage.value = page;
}

function onModelSizeChange(size: number) {
  modelPageSize.value = size;
  modelPage.value = 1;
}

function onDailyPageChange(page: number) {
  dailyPage.value = page;
}

function onDailySizeChange(size: number) {
  dailyPageSize.value = size;
  dailyPage.value = 1;
}

function resetPages() {
  recordPage.value = 1;
  usersPage.value = 1;
  detailsPage.value = 1;
  modelPage.value = 1;
  dailyPage.value = 1;
}

watch(days, () => {
  resetPages();
  void load();
  void loadUsers();
  void loadDetails();
  void loadRecords();
});
watch(recordScope, reloadRecordsFromFirstPage);
onMounted(() => {
  void load();
  void loadUsers();
  void loadDetails();
  void loadRecords();
});
</script>

<template>
  <div v-loading="loading">
    <div class="toolbar">
      <div>
        <h2 class="page-h2">模型用量</h2>
        <p class="page-desc">
          按用户在「对话、硬件设计、工程问答」三个场景统计所用模型与 Token 消耗。
        </p>
      </div>
      <el-select v-model="days" style="width: 130px">
        <el-option
          v-for="item in rangeOptions"
          :key="item.value"
          :label="item.label"
          :value="item.value"
        />
      </el-select>
    </div>

    <div class="overview-metrics">
      <div class="metric-card">
        <div class="mc-icon" style="background: #eef2ff; color: #4f46e5">对</div>
        <div>
          <div class="mc-num">{{ formatNum(chatScope?.totalTokens) }}</div>
          <div class="mc-label">对话 Token · {{ formatNum(chatScope?.calls) }} 次</div>
        </div>
      </div>
      <div class="metric-card">
        <div class="mc-icon" style="background: var(--c-warning-l); color: var(--c-warning)">硬</div>
        <div>
          <div class="mc-num">{{ formatNum(hardwareScope?.totalTokens) }}</div>
          <div class="mc-label">硬件设计 Token · {{ formatNum(hardwareScope?.calls) }} 次</div>
        </div>
      </div>
      <div class="metric-card">
        <div class="mc-icon" style="background: var(--c-success-l); color: var(--c-success)">问</div>
        <div>
          <div class="mc-num">{{ formatNum(edaScope?.totalTokens) }}</div>
          <div class="mc-label">工程问答 Token · {{ formatNum(edaScope?.calls) }} 次</div>
        </div>
      </div>
      <div class="metric-card">
        <div class="mc-icon" style="background: #f3e8ff; color: #9333ea">Σ</div>
        <div>
          <div class="mc-num">{{ formatNum(report?.period.totals.totalTokens) }}</div>
          <div class="mc-label">近 {{ report?.days || days }} 天合计</div>
        </div>
      </div>
      <div class="metric-card">
        <div class="mc-icon" style="background: var(--c-info-l); color: var(--c-info)">今</div>
        <div>
          <div class="mc-num">{{ formatNum(report?.today.totals.totalTokens) }}</div>
          <div class="mc-label">
            今日 Token · 输入 {{ formatNum(report?.today.totals.inputTokens) }} / 输出
            {{ formatNum(report?.today.totals.outputTokens) }}
          </div>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-bottom: 18px">
      <div class="panel-header">
        <span class="ph-title">用户用量总览</span>
        <span class="muted">
          输入 {{ formatNum(report?.period.totals.inputTokens) }} / 输出
          {{ formatNum(report?.period.totals.outputTokens) }}
        </span>
      </div>
      <div v-loading="usersLoading" class="panel-body">
        <el-table :data="users" border style="width: 100%">
          <el-table-column label="用户" min-width="130" show-overflow-tooltip>
            <template #default="{ row }">
              <strong>{{ row.username }}</strong>
              <span v-if="row.userId" class="muted">#{{ row.userId }}</span>
            </template>
          </el-table-column>
          <el-table-column
            v-for="scope in SCOPE_ORDER"
            :key="scope"
            :label="scopeLabel(scope)"
            min-width="190"
          >
            <template #default="{ row }">
              <div class="usage-cell">
                <strong>{{ formatNum(row.scopes[scope]?.totalTokens) }}</strong>
                <small>
                  {{ formatNum(row.scopes[scope]?.calls) }} 次 · 模型：{{ modelsText(row, scope) }}
                </small>
              </div>
            </template>
          </el-table-column>
          <el-table-column label="合计" width="130">
            <template #default="{ row }">
              <strong>{{ formatNum(row.totalTokens) }}</strong>
              <div class="muted">{{ formatNum(row.calls) }} 次</div>
            </template>
          </el-table-column>
        </el-table>
        <div class="record-pagination">
          <el-pagination
            :current-page="usersPage"
            :page-size="usersPageSize"
            :page-sizes="[10, 20, 50]"
            :total="usersTotal"
            layout="total, sizes, prev, pager, next"
            background
            @current-change="onUsersPageChange"
            @size-change="onUsersSizeChange"
          />
        </div>
      </div>
    </div>

    <div class="panel" style="margin-bottom: 18px">
      <div class="panel-header">
        <span class="ph-title">用户 · 场景 · 模型明细</span>
        <span class="muted">同一用户在不同场景使用的模型与 Token</span>
      </div>
      <div v-loading="detailsLoading" class="panel-body">
        <el-table :data="details" border style="width: 100%">
          <el-table-column label="用户" min-width="130" show-overflow-tooltip>
            <template #default="{ row }">{{ row.username }}</template>
          </el-table-column>
          <el-table-column label="场景" width="110">
            <template #default="{ row }">
              <el-tag size="small" :type="scopeTagType(row.scope)" effect="light">
                {{ scopeLabel(row.scope) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="model" label="模型" min-width="150" show-overflow-tooltip />
          <el-table-column label="调用次数" width="100">
            <template #default="{ row }">{{ formatNum(row.calls) }}</template>
          </el-table-column>
          <el-table-column label="输入" width="110">
            <template #default="{ row }">{{ formatNum(row.inputTokens) }}</template>
          </el-table-column>
          <el-table-column label="输出" width="110">
            <template #default="{ row }">{{ formatNum(row.outputTokens) }}</template>
          </el-table-column>
          <el-table-column label="总 Token" width="120">
            <template #default="{ row }">
              <strong>{{ formatNum(row.totalTokens) }}</strong>
            </template>
          </el-table-column>
        </el-table>
        <div class="record-pagination">
          <el-pagination
            :current-page="detailsPage"
            :page-size="detailsPageSize"
            :page-sizes="[20, 50, 100]"
            :total="detailsTotal"
            layout="total, sizes, prev, pager, next"
            background
            @current-change="onDetailsPageChange"
            @size-change="onDetailsSizeChange"
          />
        </div>
      </div>
    </div>

    <div class="overview-panels">
      <div class="panel">
        <div class="panel-header">
          <span class="ph-title">按场景与模型</span>
        </div>
        <div class="panel-body">
          <el-table :data="pagedByModel" border style="width: 100%">
            <el-table-column label="场景" width="100">
              <template #default="{ row }">
                <el-tag size="small" :type="scopeTagType(row.scope)" effect="light">
                  {{ scopeLabel(row.scope) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="model" label="模型" min-width="140" show-overflow-tooltip />
            <el-table-column label="用户数" width="80">
              <template #default="{ row }">{{ formatNum(row.users) }}</template>
            </el-table-column>
            <el-table-column label="调用" width="80">
              <template #default="{ row }">{{ formatNum(row.calls) }}</template>
            </el-table-column>
            <el-table-column label="总 Token" width="110">
              <template #default="{ row }">
                <strong>{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
          </el-table>
          <div class="record-pagination">
            <el-pagination
              :current-page="modelPage"
              :page-size="modelPageSize"
              :page-sizes="[10, 20, 50]"
              :total="report?.byModel.length || 0"
              layout="total, sizes, prev, pager, next"
              background
              @current-change="onModelPageChange"
              @size-change="onModelSizeChange"
            />
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header">
          <span class="ph-title">每日用量</span>
        </div>
        <div class="panel-body">
          <el-table :data="pagedDaily" border style="width: 100%">
            <el-table-column prop="date" label="日期" width="115" />
            <el-table-column label="对话" width="95">
              <template #default="{ row }">{{ formatNum(row.chatTokens) }}</template>
            </el-table-column>
            <el-table-column label="硬件设计" width="100">
              <template #default="{ row }">{{ formatNum(row.hardwareTokens) }}</template>
            </el-table-column>
            <el-table-column label="工程问答" width="100">
              <template #default="{ row }">{{ formatNum(row.edaTokens) }}</template>
            </el-table-column>
            <el-table-column label="总 Token" min-width="100">
              <template #default="{ row }">
                <strong>{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
          </el-table>
          <div class="record-pagination">
            <el-pagination
              :current-page="dailyPage"
              :page-size="dailyPageSize"
              :page-sizes="[15, 30, 60]"
              :total="report?.daily.length || 0"
              layout="total, sizes, prev, pager, next"
              background
              @current-change="onDailyPageChange"
              @size-change="onDailySizeChange"
            />
          </div>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header">
        <span class="ph-title">用量记录</span>
        <div class="record-filters">
          <el-select v-model="recordScope" size="small" style="width: 120px">
            <el-option
              v-for="item in scopeOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
          <span class="muted">共 {{ formatNum(recordTotal) }} 条</span>
        </div>
      </div>
      <div v-loading="recordsLoading" class="panel-body">
        <el-table :data="records" border style="width: 100%">
          <el-table-column prop="createdAt" label="时间" width="160" />
          <el-table-column prop="username" label="用户" min-width="110" show-overflow-tooltip />
          <el-table-column label="场景" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="scopeTagType(row.scope)" effect="light">
                {{ scopeLabel(row.scope) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="model" label="模型" min-width="130" show-overflow-tooltip />
          <el-table-column label="类型" width="100">
            <template #default="{ row }">{{ kindLabel(row.kind) }}</template>
          </el-table-column>
          <el-table-column label="输入" width="100">
            <template #default="{ row }">{{ formatNum(row.inputTokens) }}</template>
          </el-table-column>
          <el-table-column label="输出" width="100">
            <template #default="{ row }">{{ formatNum(row.outputTokens) }}</template>
          </el-table-column>
          <el-table-column label="总 Token" width="110">
            <template #default="{ row }">
              <strong>{{ formatNum(row.totalTokens) }}</strong>
            </template>
          </el-table-column>
        </el-table>
        <div class="record-pagination">
          <el-pagination
            :current-page="recordPage"
            :page-size="recordPageSize"
            :page-sizes="[20, 50, 100]"
            :total="recordTotal"
            layout="total, sizes, prev, pager, next, jumper"
            background
            @current-change="onRecordPageChange"
            @size-change="onRecordSizeChange"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page-desc {
  margin: 4px 0 0;
  color: var(--c-text3);
  font-size: 12.5px;
}
.usage-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.4;
}
.usage-cell small {
  color: var(--c-text3);
  font-size: 11.5px;
}
.record-filters {
  display: flex;
  align-items: center;
  gap: 10px;
}
.record-pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 14px;
}
</style>
