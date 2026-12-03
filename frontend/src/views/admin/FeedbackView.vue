<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { adminApi, type AdminFeedback } from "@/api/admin";
import { errMsg } from "@/api/client";

const list = ref<AdminFeedback[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const rating = ref<string>("");
const loading = ref(false);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.feedback(p, pageSize, keyword.value, rating.value ? Number(rating.value) : undefined);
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

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar"><h2 class="page-h2">反馈管理</h2></div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">反馈总数</div><div class="value" style="color: var(--c-primary)">{{ total }}</div></div>
    </div>

    <div class="toolbar">
      <el-select v-model="rating" placeholder="全部评价" style="width: 140px" @change="load(1)">
        <el-option label="全部评价" value="" />
        <el-option label="👍 点赞" value="1" />
        <el-option label="👎 点踩" value="-1" />
      </el-select>
      <input v-model="keyword" class="search-input" placeholder="搜索用户名或消息内容..." @input="onSearch" />
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="username" label="用户" width="120" />
      <el-table-column label="评价" width="110">
        <template #default="{ row }">
          <span :style="{ color: row.rating === 1 ? 'var(--c-success)' : 'var(--c-danger)', fontWeight: 600 }">
            {{ row.rating === 1 ? "👍 点赞" : "👎 点踩" }}
          </span>
        </template>
      </el-table-column>
      <el-table-column prop="message_preview" label="消息预览" min-width="240" show-overflow-tooltip />
      <el-table-column label="反馈意见" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">{{ row.comment || "-" }}</template>
      </el-table-column>
      <el-table-column label="时间" min-width="160">
        <template #default="{ row }">{{ row.created_at?.slice(0, 19) }}</template>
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
  </div>
</template>
