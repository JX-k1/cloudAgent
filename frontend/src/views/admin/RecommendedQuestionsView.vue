<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createRecommendedQuestion,
  deleteRecommendedQuestion,
  listAllRecommendedQuestions,
  updateRecommendedQuestion,
  type RecommendedQuestion,
} from "@/api/recommendedQuestions";
import { errMsg } from "@/api/client";

const list = ref<RecommendedQuestion[]>([]);
const loading = ref(false);
const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const form = ref({
  content: "",
  sortOrder: 0,
  enabled: true,
});

const enabledCount = computed(
  () => list.value.filter((item) => item.enabled === 1).length,
);

async function load() {
  loading.value = true;
  try {
    list.value = await listAllRecommendedQuestions();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  const maxSort = list.value.reduce(
    (max, item) => Math.max(max, item.sort_order ?? 0),
    -10,
  );
  editingId.value = null;
  form.value = { content: "", sortOrder: maxSort + 10, enabled: true };
  dialogVisible.value = true;
}

function openEdit(item: RecommendedQuestion) {
  editingId.value = item.id;
  form.value = {
    content: item.content,
    sortOrder: item.sort_order ?? 0,
    enabled: item.enabled === 1,
  };
  dialogVisible.value = true;
}

async function save() {
  const content = form.value.content.trim();
  if (!content) {
    ElMessage.warning("请填写推荐问题");
    return;
  }
  if (content.length > 500) {
    ElMessage.warning("推荐问题不能超过 500 个字符");
    return;
  }
  saving.value = true;
  try {
    const payload = {
      content,
      sortOrder: form.value.sortOrder,
      enabled: form.value.enabled,
    };
    if (editingId.value == null) {
      await createRecommendedQuestion(payload);
      ElMessage.success("已添加推荐问题");
    } else {
      await updateRecommendedQuestion(editingId.value, payload);
      ElMessage.success("推荐问题已保存");
    }
    dialogVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function del(item: RecommendedQuestion) {
  try {
    await ElMessageBox.confirm(`确定要删除「${item.content}」吗？`, "删除推荐问题", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await deleteRecommendedQuestion(item.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function move(item: RecommendedQuestion, index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= list.value.length) return;
  try {
    await updateRecommendedQuestion(item.id, {
      sortOrder: (item.sort_order ?? 0) + delta,
    });
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">推荐问题</h2>
      <div style="display: flex; align-items: center; gap: 8px">
        <el-tag type="info" effect="plain">
          共 {{ list.length }} 条 · 启用 {{ enabledCount }} 条
        </el-tag>
        <el-button type="primary" @click="openCreate">+ 添加推荐问题</el-button>
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      style="margin-bottom: 14px"
      title="新建对话且没有历史消息时，会在对话窗口中间显示已启用的推荐问题；未配置或全部停用时，该区域不显示。"
    />

    <el-table :data="list" v-loading="loading" border style="width: 100%" empty-text="还没有配置推荐问题">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column label="推荐问题" min-width="320">
        <template #default="{ row }">
          <span style="font-size: 13px">{{ row.content }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.enabled === 1 ? 'success' : 'info'" effect="light">
            {{ row.enabled === 1 ? "已启用" : "已停用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="sort_order" label="排序" width="80" />
      <el-table-column label="更新时间" width="170">
        <template #default="{ row }">
          {{ row.updated_at?.slice(0, 19) }}
        </template>
      </el-table-column>
      <el-table-column label="操作" width="250" fixed="right">
        <template #default="{ row, $index }">
          <el-button size="small" :disabled="$index === 0" @click="move(row, $index, -1)">
            ↑
          </el-button>
          <el-button
            size="small"
            :disabled="$index === list.length - 1"
            @click="move(row, $index, 1)"
          >
            ↓
          </el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId == null ? '添加推荐问题' : '编辑推荐问题'"
      width="560px"
    >
      <el-form label-width="90px">
        <el-form-item label="问题内容">
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="例如：帮我设计一个 STM32 温湿度采集程序"
          />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sortOrder" :min="0" :step="10" />
          <span class="muted" style="margin-left: 10px; font-size: 12px">
            数值越小越靠前
          </span>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
          <span class="muted" style="margin-left: 10px; font-size: 12px">
            停用后不会出现在对话窗口
          </span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>
