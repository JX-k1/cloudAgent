<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createVersionUpdate,
  deleteVersionUpdate,
  listAllVersionUpdates,
  updateVersionUpdate,
} from "@/api/versionUpdates";
import { errMsg } from "@/api/client";
import { useVersionStore } from "@/stores/version";
import type { VersionUpdate } from "@/types";

interface VersionForm {
  version: string;
  title: string;
  content: string;
  publishedAt: string | null;
  remindFrom: string | null;
  remindUntil: string | null;
  enabled: boolean;
}

const versionStore = useVersionStore();

const list = ref<VersionUpdate[]>([]);
const loading = ref(false);
const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const form = ref<VersionForm>(emptyForm());

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function nowString(): string {
  const date = new Date();
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function emptyForm(): VersionForm {
  const now = nowString();
  return {
    version: "",
    title: "版本更新",
    content: "",
    publishedAt: now,
    remindFrom: now,
    remindUntil: null,
    enabled: true,
  };
}

const currentId = computed(() => {
  const now = nowString();
  const candidates = list.value
    .filter((item) => item.enabled === 1 && item.published_at <= now)
    .sort(
      (a, b) =>
        b.published_at.localeCompare(a.published_at) || b.id - a.id,
    );
  return candidates[0]?.id ?? null;
});

const enabledCount = computed(
  () => list.value.filter((item) => item.enabled === 1).length,
);

async function load() {
  loading.value = true;
  try {
    list.value = await listAllVersionUpdates();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = emptyForm();
  dialogVisible.value = true;
}

function openEdit(item: VersionUpdate) {
  editingId.value = item.id;
  form.value = {
    version: item.version,
    title: item.title,
    content: item.content,
    publishedAt: item.published_at,
    remindFrom: item.remind_from,
    remindUntil: item.remind_until,
    enabled: item.enabled === 1,
  };
  dialogVisible.value = true;
}

async function save() {
  const version = form.value.version.trim().replace(/^v/i, "");
  const content = form.value.content.trim();
  const title = form.value.title.trim() || "版本更新";

  if (!version) {
    ElMessage.warning("请填写版本号");
    return;
  }
  if (!content) {
    ElMessage.warning("请填写重要更新内容");
    return;
  }
  if (!form.value.publishedAt) {
    ElMessage.warning("请选择发布时间");
    return;
  }
  if (
    form.value.remindFrom &&
    form.value.remindUntil &&
    form.value.remindUntil <= form.value.remindFrom
  ) {
    ElMessage.warning("提醒截止时间必须晚于开始时间");
    return;
  }

  saving.value = true;
  try {
    const payload = {
      version,
      title,
      content,
      publishedAt: form.value.publishedAt,
      remindFrom: form.value.remindFrom || null,
      remindUntil: form.value.remindUntil || null,
      enabled: form.value.enabled,
    };
    if (editingId.value == null) {
      await createVersionUpdate(payload);
      ElMessage.success("版本更新已发布");
    } else {
      await updateVersionUpdate(editingId.value, payload);
      ElMessage.success("版本更新已保存");
    }
    dialogVisible.value = false;
    await load();
    // 同步用户端的“当前版本”缓存
    await versionStore.load(true);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function del(item: VersionUpdate) {
  try {
    await ElMessageBox.confirm(
      `确定删除版本「v${item.version}」吗？已产生的提醒记录会一并删除。`,
      "删除版本更新",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await deleteVersionUpdate(item.id);
    ElMessage.success("已删除");
    await load();
    await versionStore.load(true);
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function preview(content: string): string {
  const text = content
    .replace(/[#>*`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

function windowText(item: VersionUpdate): string {
  const from = item.remind_from ? item.remind_from.slice(0, 16) : "";
  const until = item.remind_until ? item.remind_until.slice(0, 16) : "";
  if (from && until) return `${from} ~ ${until}`;
  if (from) return `${from} 起 · 长期`;
  if (until) return `发布后 · 截止 ${until}`;
  return "长期有效";
}

function formatTime(value: string | null): string {
  return value ? value.slice(0, 16) : "—";
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">版本更新</h2>
      <div style="display: flex; align-items: center; gap: 8px">
        <el-tag type="info" effect="plain">
          共 {{ list.length }} 个版本 · 启用 {{ enabledCount }} 个
        </el-tag>
        <el-button type="primary" @click="openCreate">+ 发布版本更新</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      style="margin-bottom: 14px"
      title="用户登录后会检查最新版本：处于提醒有效期内且尚未看过该版本的用户，会收到一次弹窗提醒。每个用户每个版本只提醒一次；用户也可以在账号菜单或对话页侧边栏随时查看当前版本的重要更新。"
    />

    <el-table
      :data="list"
      v-loading="loading"
      border
      style="width: 100%"
      empty-text="还没有发布版本更新"
    >
      <el-table-column label="版本" width="150">
        <template #default="{ row }">
          <span class="version-number">v{{ row.version }}</span>
          <el-tag
            v-if="row.id === currentId"
            size="small"
            type="success"
            effect="plain"
            style="margin-left: 6px"
          >
            当前
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="更新内容" min-width="280">
        <template #default="{ row }">
          <div class="version-title">{{ row.title }}</div>
          <div class="version-preview">{{ preview(row.content) }}</div>
        </template>
      </el-table-column>
      <el-table-column label="发布时间" width="150">
        <template #default="{ row }">{{ formatTime(row.published_at) }}</template>
      </el-table-column>
      <el-table-column label="提醒有效期" width="240">
        <template #default="{ row }">
          <span class="version-window">{{ windowText(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.enabled === 1 ? 'success' : 'info'" effect="light">
            {{ row.enabled === 1 ? "已启用" : "已停用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="已提醒" width="90">
        <template #default="{ row }">{{ row.ack_count || 0 }} 人</template>
      </el-table-column>
      <el-table-column label="操作" width="150" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId == null ? '发布版本更新' : '编辑版本更新'"
      width="660px"
      top="6vh"
    >
      <el-form label-width="104px">
        <el-form-item label="版本号" required>
          <el-input
            v-model="form.version"
            maxlength="30"
            placeholder="例如：1.2.0"
            style="width: 220px"
          />
          <span class="form-hint">用户端展示时自动加 v 前缀</span>
        </el-form-item>

        <el-form-item label="更新标题">
          <el-input
            v-model="form.title"
            maxlength="120"
            show-word-limit
            placeholder="例如：任务面板与固件下载体验升级"
          />
        </el-form-item>

        <el-form-item label="重要更新" required>
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="8"
            maxlength="10000"
            show-word-limit
            placeholder="每行一条，建议使用 - 开头，例如：&#10;- 新增版本更新提醒，每个版本只提醒一次&#10;- 优化对话页思考过程展示&#10;- 固件下载入口移至回复正文底部"
          />
          <div class="form-hint">支持 Markdown；用户端会按列表展示。</div>
        </el-form-item>

        <el-form-item label="发布时间" required>
          <el-date-picker
            v-model="form.publishedAt"
            type="datetime"
            format="YYYY-MM-DD HH:mm"
            value-format="YYYY-MM-DD HH:mm:ss"
            :clearable="false"
            style="width: 100%"
          />
          <div class="form-hint">晚于当前时间的版本会在到点后才对用户可见。</div>
        </el-form-item>

        <el-form-item label="提醒有效期">
          <div class="remind-range">
            <el-date-picker
              v-model="form.remindFrom"
              type="datetime"
              format="YYYY-MM-DD HH:mm"
              value-format="YYYY-MM-DD HH:mm:ss"
              placeholder="开始时间（留空=发布后立即）"
              clearable
              style="width: 100%"
            />
            <span class="remind-sep">至</span>
            <el-date-picker
              v-model="form.remindUntil"
              type="datetime"
              format="YYYY-MM-DD HH:mm"
              value-format="YYYY-MM-DD HH:mm:ss"
              placeholder="截止时间（留空=长期有效）"
              clearable
              style="width: 100%"
            />
          </div>
          <div class="form-hint">
            只有在该时间段内登录、且尚未看过此版本的用户才会收到提醒。
          </div>
        </el-form-item>

        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
          <span class="form-hint">停用后用户端不再展示该版本。</span>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">
          {{ editingId == null ? "发布" : "保存" }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.version-number {
  font-family: "SF Mono", "Cascadia Code", Consolas, monospace;
  font-size: 13px;
  font-weight: 600;
  color: var(--c-text);
}

.version-title {
  overflow: hidden;
  color: var(--c-text);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-preview {
  overflow: hidden;
  margin-top: 2px;
  color: var(--c-text3);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.version-window {
  color: var(--c-text2);
  font-size: 12px;
  white-space: nowrap;
}

.form-hint {
  margin-left: 10px;
  color: var(--c-text3);
  font-size: 12px;
}

.remind-range {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.remind-sep {
  flex-shrink: 0;
  color: var(--c-text3);
  font-size: 12px;
}
</style>
