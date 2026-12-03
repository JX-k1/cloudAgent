<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { adminApi } from "@/api/admin";
import { errMsg } from "@/api/client";

interface InteractionLog {
  id: number;
  conversation_id: number | null;
  user_id: number | null;
  task_id: string | null;
  channel: "omnihil" | "ws";
  direction: "out" | "in";
  event_type: string;
  status_code: number | null;
  ok: number | null;
  payload: string | null;
  created_at: string;
}

const list = ref<InteractionLog[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const convFilter = ref("");
const channel = ref("");
const loading = ref(false);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

function fmtTime(ts: string) {
  if (!ts) return "-";
  return new Date(ts).toLocaleString("zh-CN");
}

function prettyPayload(p: string | null) {
  if (!p) return "";
  try {
    return JSON.stringify(JSON.parse(p), null, 2);
  } catch {
    return String(p);
  }
}

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.interactions({
      page: p,
      pageSize,
      channel: channel.value || undefined,
      conversation_id: convFilter.value || undefined,
      keyword: keyword.value || undefined,
    });
    list.value = data.list || [];
    total.value = data.total || 0;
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
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">OmniHIL / Studio 交互记录</h2>
      <el-button @click="load(page)">刷新</el-button>
    </div>

    <div class="toolbar">
      <input v-model="keyword" class="search-input" placeholder="搜索事件类型、路径、内容..." @input="onSearch" />
      <input
        v-model="convFilter"
        class="search-input"
        style="max-width: 140px"
        placeholder="会话 ID"
        @input="onSearch"
      />
      <el-select v-model="channel" placeholder="全部通道" style="width: 180px" @change="load(1)">
        <el-option label="全部通道" value="" />
        <el-option label="OmniHIL (HTTP)" value="omnihil" />
        <el-option label="Studio (WS)" value="ws" />
      </el-select>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column type="expand">
        <template #default="{ row }">
          <pre
            style="
              white-space: pre-wrap;
              word-break: break-all;
              max-height: 360px;
              overflow: auto;
              font-size: 12px;
              background: var(--c-bg);
              padding: 10px;
              border-radius: 8px;
              margin: 0;
            "
            >{{ prettyPayload(row.payload) }}</pre
          >
        </template>
      </el-table-column>
      <el-table-column label="时间" width="170">
        <template #default="{ row }"><span style="font-size: 11px">{{ fmtTime(row.created_at) }}</span></template>
      </el-table-column>
      <el-table-column label="会话" width="90">
        <template #default="{ row }">
          <span style="font-size: 12px">{{ row.conversation_id ? "#" + row.conversation_id : "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="用户" width="80">
        <template #default="{ row }">{{ row.user_id || "-" }}</template>
      </el-table-column>
      <el-table-column label="任务" min-width="160">
        <template #default="{ row }">
          <code
            v-if="row.task_id"
            style="background: var(--c-bg); padding: 2px 6px; border-radius: 4px; word-break: break-all; font-size: 11px"
            >{{ row.task_id }}</code
          >
          <span v-else>-</span>
        </template>
      </el-table-column>
      <el-table-column label="通道" width="100">
        <template #default="{ row }">
          <el-tag :type="row.channel === 'omnihil' ? 'primary' : 'warning'" effect="light">
            {{ row.channel === "omnihil" ? "OmniHIL" : "Studio" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="方向" width="90">
        <template #default="{ row }">
          <span style="font-size: 12px">{{ row.direction === "out" ? "↑ 发送" : "↓ 接收" }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="event_type" label="事件" min-width="150" />
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <span v-if="row.status_code != null">{{ row.status_code }}</span>
          <span v-else-if="row.ok === 1" style="color: var(--c-success)">ok</span>
          <span v-else-if="row.ok === 0" style="color: var(--c-danger)">err</span>
          <span v-else>-</span>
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
  </div>
</template>
