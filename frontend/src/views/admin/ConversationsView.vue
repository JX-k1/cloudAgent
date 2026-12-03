<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type AdminConversation } from "@/api/admin";
import { errMsg } from "@/api/client";
import type { MessageRow } from "@/types";

const list = ref<AdminConversation[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const loading = ref(false);

const msgsVisible = ref(false);
const msgsLoading = ref(false);
const msgs = ref<MessageRow[]>([]);
const msgsTitle = ref("");

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.conversations(p, pageSize, keyword.value);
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

async function viewMessages(c: AdminConversation) {
  msgsTitle.value = `会话 #${c.id} · ${c.title}`;
  msgsVisible.value = true;
  msgsLoading.value = true;
  try {
    msgs.value = await adminApi.conversationMessages(c.id);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    msgsLoading.value = false;
  }
}

async function del(c: AdminConversation) {
  try {
    await ElMessageBox.confirm(`确定删除会话「${c.title}」？`, "提示", { type: "warning" });
  } catch {
    return;
  }
  try {
    await adminApi.deleteConversation(c.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function catType(cat: string) {
  return cat === "code" ? "success" : cat === "chat" ? "primary" : "info";
}

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar"><h2 class="page-h2">会话管理</h2></div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">对话总数</div><div class="value" style="color: var(--c-primary)">{{ total }}</div></div>
    </div>

    <div class="toolbar">
      <input v-model="keyword" class="search-input" placeholder="搜索标题、产品名或用户名..." @input="onSearch" />
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="title" label="标题" min-width="160" show-overflow-tooltip />
      <el-table-column label="类型" width="90">
        <template #default="{ row }">
          <el-tag :type="catType(row.category)" effect="light">{{ row.category || "none" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="username" label="所属用户" width="120" />
      <el-table-column prop="product_name" label="所属产品" min-width="140" show-overflow-tooltip>
        <template #default="{ row }">{{ row.product_name || "未关联" }}</template>
      </el-table-column>
      <el-table-column label="模块/芯片" min-width="120">
        <template #default="{ row }">
          <span v-if="row.module_chip_name">{{ row.module_chip_type === "chip" ? "💾" : "📦" }} {{ row.module_chip_name }}</span>
          <span v-else style="color: var(--c-text3)">-</span>
        </template>
      </el-table-column>
      <el-table-column prop="message_count" label="消息数" width="90" />
      <el-table-column prop="task_count" label="任务数" width="90" />
      <el-table-column prop="updated_at" label="更新时间" min-width="160" />
      <el-table-column label="操作" width="140" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="viewMessages(row)">查看</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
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

    <el-dialog v-model="msgsVisible" :title="msgsTitle" width="720px">
      <div v-loading="msgsLoading" style="max-height: 60vh; overflow-y: auto">
        <div v-for="(m, i) in msgs" :key="i" style="margin-bottom: 12px">
          <div style="font-size: 11px; font-weight: 600; color: var(--c-text3); margin-bottom: 3px">
            {{ m.role === "human" ? "You" : m.role === "ai" ? "AI" : "SYSTEM" }}
          </div>
          <div
            style="
              font-size: 13px;
              line-height: 1.6;
              background: var(--c-surface2);
              border: 1px solid var(--c-border);
              border-radius: 8px;
              padding: 10px 12px;
              white-space: pre-wrap;
              word-break: break-word;
            "
          >
            {{ m.content.length > 500 ? m.content.slice(0, 500) + "…" : m.content }}
          </div>
        </div>
        <div v-if="!msgs.length && !msgsLoading" class="empty">暂无消息</div>
      </div>
    </el-dialog>
  </div>
</template>
