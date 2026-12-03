<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type Site } from "@/api/admin";
import { errMsg } from "@/api/client";
import { useAdminStore } from "@/stores/admin";

const admin = useAdminStore();

const list = ref<Site[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const loading = ref(false);

const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const form = ref({ name: "", omnihil_url: "", omnihil_apikey: "" });
const saving = ref(false);

const checking = ref<number | null>(null);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.sites(p, pageSize, keyword.value);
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

function openCreate() {
  editingId.value = null;
  form.value = { name: "", omnihil_url: "", omnihil_apikey: "" };
  dialogVisible.value = true;
}

function openEdit(s: Site) {
  editingId.value = s.id;
  form.value = { name: s.name, omnihil_url: s.omnihil_url, omnihil_apikey: s.omnihil_apikey };
  dialogVisible.value = true;
}

async function save() {
  if (!form.value.name || !form.value.omnihil_url || !form.value.omnihil_apikey) {
    ElMessage.warning("名称、URL、API Key 不能为空");
    return;
  }
  saving.value = true;
  try {
    if (editingId.value == null) {
      await adminApi.createSite(form.value);
      ElMessage.success("站点已创建");
    } else {
      await adminApi.updateSite(editingId.value, form.value);
      ElMessage.success("站点已更新");
    }
    dialogVisible.value = false;
    await load();
    await admin.loadSites();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function del(s: Site) {
  try {
    await ElMessageBox.confirm(`确定删除站点「${s.name}」？`, "提示", { type: "warning" });
  } catch {
    return;
  }
  try {
    await adminApi.deleteSite(s.id);
    ElMessage.success("已删除");
    await load();
    await admin.loadSites();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function healthCheck(s: Site) {
  checking.value = s.id;
  try {
    const r = await adminApi.healthCheck(s.id);
    ElMessage.success(`健康检查: ${r.status}`);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    checking.value = null;
  }
}

function statusType(st: string) {
  return st === "connected" ? "success" : st === "error" ? "danger" : "info";
}

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">站点管理</h2>
      <el-button type="primary" @click="openCreate">+ 添加站点</el-button>
    </div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">站点总数</div><div class="value" style="color: var(--c-primary)">{{ total }}</div></div>
    </div>

    <div class="toolbar">
      <input v-model="keyword" class="search-input" placeholder="搜索站点名称..." @input="onSearch" />
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="name" label="名称" min-width="140" />
      <el-table-column prop="omnihil_url" label="OmniHIL URL" min-width="220" show-overflow-tooltip />
      <el-table-column label="状态" width="120">
        <template #default="{ row }">
          <el-tag :type="statusType(row.status)" effect="light">{{ row.status }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="last_check_at" label="最后检查" min-width="160" />
      <el-table-column label="操作" width="220" fixed="right">
        <template #default="{ row }">
          <el-button size="small" :loading="checking === row.id" @click="healthCheck(row)">检查</el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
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

    <el-dialog v-model="dialogVisible" :title="editingId == null ? '添加站点' : '编辑站点'" width="520px">
      <el-form label-width="90px">
        <el-form-item label="名称"><el-input v-model="form.name" /></el-form-item>
        <el-form-item label="OmniHIL URL"><el-input v-model="form.omnihil_url" /></el-form-item>
        <el-form-item label="API Key"><el-input v-model="form.omnihil_apikey" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>
