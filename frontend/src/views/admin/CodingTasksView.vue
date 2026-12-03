<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type CodingTask } from "@/api/admin";
import { errMsg } from "@/api/client";

const list = ref<CodingTask[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const status = ref("");
const loading = ref(false);

const detailVisible = ref(false);
const detail = ref<CodingTask | null>(null);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.codingTasks(p, pageSize, keyword.value, status.value);
    list.value = data.list;
    total.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(1), 300);
}

function statusType(s: string) {
  if (s === "completed") return "success";
  if (s === "running" || s === "pending") return "warning";
  return "danger";
}

async function kill(t: CodingTask) {
  try {
    await ElMessageBox.confirm(`确定终止任务「${t.task_name}」？`, "提示", { type: "warning" });
  } catch {
    return;
  }
  try {
    await adminApi.killTask(t.task_id);
    ElMessage.success("已发送终止请求");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function openDetail(t: CodingTask) {
  try {
    detail.value = await adminApi.codingTask(t.task_id);
    detailVisible.value = true;
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar"><h2 class="page-h2">AI 编程任务</h2></div>

    <div class="toolbar">
      <el-select v-model="status" placeholder="全部状态" style="width: 150px" @change="load(1)">
        <el-option label="全部状态" value="" />
        <el-option label="等待中" value="pending" />
        <el-option label="运行中" value="running" />
        <el-option label="已完成" value="completed" />
        <el-option label="失败" value="failed" />
        <el-option label="超时" value="timeout" />
      </el-select>
      <input v-model="keyword" class="search-input" placeholder="搜索任务名称/ID..." @input="onSearch" />
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="task_id" label="任务 ID" min-width="180" show-overflow-tooltip />
      <el-table-column prop="task_name" label="名称" min-width="160" show-overflow-tooltip />
      <el-table-column property="conversation_id" label="会话" width="80" />
      <el-table-column property="user_id" label="用户" width="80" />
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="statusType(row.status)" effect="light">{{ row.status }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="updated_at" label="更新时间" min-width="160" />
      <el-table-column label="操作" width="170" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openDetail(row)">详情</el-button>
          <el-button
            v-if="['pending', 'running', 'timeout'].includes(row.status)"
            size="small"
            type="danger"
            @click="kill(row)"
            >终止</el-button
          >
        </template>
      </el-table-column>
    </el-table>

    <div style="display: flex; justify-content: center; padding: 14px">
      <el-pagination
        layout="prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="page"
        @current-change="load"
      />
    </div>

    <el-dialog v-model="detailVisible" title="任务详情" width="640px">
      <div v-if="detail">
        <p><b>任务ID：</b>{{ detail.task_id }}</p>
        <p><b>名称：</b>{{ detail.task_name }}</p>
        <p><b>状态：</b>{{ detail.status }}</p>
        <p style="margin-top: 8px"><b>描述：</b></p>
        <pre style="white-space: pre-wrap; background: var(--c-surface2); padding: 10px; border-radius: 8px">{{
          detail.task_description || "-"
        }}</pre>
        <p style="margin-top: 8px"><b>结果：</b></p>
        <pre style="white-space: pre-wrap; background: var(--c-surface2); padding: 10px; border-radius: 8px">{{
          detail.result || "-"
        }}</pre>
        <p v-if="detail.firmware_link" style="margin-top: 8px">
          <b>固件：</b><a :href="detail.firmware_link" target="_blank">{{ detail.firmware_link }}</a>
        </p>
      </div>
    </el-dialog>
  </div>
</template>
