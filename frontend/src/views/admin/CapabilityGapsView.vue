<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminCapabilityGap,
  type CapabilityGapSeverity,
  type CapabilityGapStatus,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const list = ref<AdminCapabilityGap[]>([]);
const counts = ref<Record<string, number>>({});
const total = ref(0);
const page = ref(1);
const pageSize = ref(20);
const status = ref("");
const keyword = ref("");
const loading = ref(false);

const dialogVisible = ref(false);
const editing = ref<AdminCapabilityGap | null>(null);
const formStatus = ref<CapabilityGapStatus>("open");
const formNote = ref("");
const saving = ref(false);

const statusOptions: Array<{ label: string; value: CapabilityGapStatus }> = [
  { label: "待处理", value: "open" },
  { label: "处理中", value: "triaged" },
  { label: "已解决", value: "resolved" },
  { label: "已忽略", value: "ignored" },
];

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize.value)));

function statusLabel(value: string): string {
  return statusOptions.find((item) => item.value === value)?.label || value;
}

function statusTagType(value: string): "danger" | "warning" | "success" | "info" {
  if (value === "open") return "danger";
  if (value === "triaged") return "warning";
  if (value === "resolved") return "success";
  return "info";
}

function severityLabel(value: CapabilityGapSeverity): string {
  if (value === "blocking") return "阻断";
  if (value === "nice_to_have") return "可选";
  return "需降级";
}

function severityTagType(value: CapabilityGapSeverity): "danger" | "warning" | "info" {
  if (value === "blocking") return "danger";
  if (value === "degraded") return "warning";
  return "info";
}

function formatDate(value: string | null): string {
  return value ? value.slice(0, 19).replace("T", " ") : "-";
}

async function load() {
  loading.value = true;
  try {
    const data = await adminApi.capabilityGaps({
      page: page.value,
      pageSize: pageSize.value,
      status: status.value || undefined,
      keyword: keyword.value.trim() || undefined,
    });
    list.value = data.list;
    total.value = data.total;
    counts.value = data.counts || {};
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function search() {
  page.value = 1;
  void load();
}

function previousPage() {
  if (page.value <= 1) return;
  page.value -= 1;
  void load();
}

function nextPage() {
  if (page.value >= totalPages.value) return;
  page.value += 1;
  void load();
}

function openDetail(item: AdminCapabilityGap) {
  editing.value = item;
  formStatus.value = item.status;
  formNote.value = item.admin_note || "";
  dialogVisible.value = true;
}

async function saveDetail() {
  if (!editing.value) return;
  saving.value = true;
  try {
    const updated = await adminApi.updateCapabilityGap(editing.value.id, {
      status: formStatus.value,
      adminNote: formNote.value,
    });
    editing.value = updated;
    ElMessage.success("已保存");
    dialogVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <div>
        <h2 class="page-h2">能力缺口</h2>
        <div class="muted" style="font-size: 12px; line-height: 1.5">
          用户在需求里提出、但平台暂未配置的芯片 / 云服务 / 能力。补充目录后，下次简报会优先命中。
        </div>
      </div>
    </div>

    <div class="stat-grid" style="grid-template-columns: repeat(4, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">待处理</div><div class="value">{{ counts.open || 0 }}</div></div>
      <div class="stat-card"><div class="label">处理中</div><div class="value">{{ counts.triaged || 0 }}</div></div>
      <div class="stat-card"><div class="label">已解决</div><div class="value">{{ counts.resolved || 0 }}</div></div>
      <div class="stat-card"><div class="label">已忽略</div><div class="value">{{ counts.ignored || 0 }}</div></div>
    </div>

    <div class="toolbar" style="gap: 10px; margin-bottom: 12px">
      <el-select v-model="status" clearable placeholder="全部状态" style="width: 140px" @change="search">
        <el-option v-for="option in statusOptions" :key="option.value" :label="option.label" :value="option.value" />
      </el-select>
      <el-input
        v-model="keyword"
        placeholder="搜索能力、原因、用户原话"
        clearable
        style="max-width: 280px"
        @keydown.enter="search"
      />
      <el-button @click="search">查询</el-button>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="capability" label="缺失能力" min-width="180">
        <template #default="{ row }">
          <strong>{{ row.capability }}</strong>
          <div class="muted" style="font-size: 11px">{{ row.capability_key }}</div>
        </template>
      </el-table-column>
      <el-table-column label="严重程度" width="100">
        <template #default="{ row }">
          <el-tag :type="severityTagType(row.severity)" size="small">
            {{ severityLabel(row.severity) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="statusTagType(row.status)" size="small">
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="occurrences" label="出现" width="70" />
      <el-table-column prop="source" label="来源" width="90" />
      <el-table-column label="用户原话" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <span style="font-size: 12px; color: var(--c-text2)">{{ row.requested_text || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="最近出现" width="160">
        <template #default="{ row }">{{ formatDate(row.last_seen_at) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="100" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openDetail(row)">处理</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="toolbar" style="justify-content: flex-end; margin-top: 12px; gap: 8px">
      <span class="muted" style="font-size: 12px">共 {{ total }} 条</span>
      <el-button size="small" :disabled="page <= 1" @click="previousPage">上一页</el-button>
      <span style="font-size: 12px">{{ page }} / {{ totalPages }}</span>
      <el-button size="small" :disabled="page >= totalPages" @click="nextPage">下一页</el-button>
    </div>

    <el-dialog v-model="dialogVisible" title="处理能力缺口" width="620px">
      <template v-if="editing">
        <el-descriptions :column="2" border size="small" style="margin-bottom: 16px">
          <el-descriptions-item label="缺失能力">{{ editing.capability }}</el-descriptions-item>
          <el-descriptions-item label="标准化键">{{ editing.capability_key }}</el-descriptions-item>
          <el-descriptions-item label="来源">{{ editing.source }}</el-descriptions-item>
          <el-descriptions-item label="严重程度">{{ severityLabel(editing.severity) }}</el-descriptions-item>
          <el-descriptions-item label="出现次数">{{ editing.occurrences }}</el-descriptions-item>
          <el-descriptions-item label="最近出现">{{ formatDate(editing.last_seen_at) }}</el-descriptions-item>
          <el-descriptions-item label="用户原话" :span="2">{{ editing.requested_text || "-" }}</el-descriptions-item>
          <el-descriptions-item label="原因" :span="2">{{ editing.reason || "-" }}</el-descriptions-item>
          <el-descriptions-item label="影响" :span="2">{{ editing.impact || "-" }}</el-descriptions-item>
          <el-descriptions-item label="替代方案" :span="2">{{ editing.fallback || "-" }}</el-descriptions-item>
        </el-descriptions>
        <el-form label-width="80px">
          <el-form-item label="状态">
            <el-select v-model="formStatus" style="width: 100%">
              <el-option v-for="option in statusOptions" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
          </el-form-item>
          <el-form-item label="备注">
            <el-input v-model="formNote" type="textarea" :rows="4" maxlength="2000" show-word-limit />
          </el-form-item>
        </el-form>
      </template>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveDetail">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
