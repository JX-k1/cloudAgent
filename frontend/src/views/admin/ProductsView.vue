<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type AdminProduct } from "@/api/admin";
import { errMsg } from "@/api/client";

const list = ref<AdminProduct[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const status = ref<"all" | "active" | "archived">("all");
const counts = ref({ active: 0, archived: 0 });
const loading = ref(false);
const detailVisible = ref(false);
const detail = ref<AdminProduct | null>(null);

let searchTimer: ReturnType<typeof setTimeout> | null = null;

function openDetail(product: AdminProduct): void {
  detail.value = product;
  detailVisible.value = true;
}

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.products({
      page: p,
      pageSize,
      keyword: keyword.value.trim(),
      status: status.value,
    });
    list.value = data.list;
    total.value = data.total;
    counts.value = data.counts;
    page.value = data.page;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(1), 300);
}

async function archive(product: AdminProduct) {
  try {
    await ElMessageBox.confirm(
      `归档产品「${product.name}」？归档后不会出现在用户首页，对话和硬件设计会保留。`,
      "归档产品",
      { type: "warning", confirmButtonText: "归档", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.archiveProduct(product.id);
    ElMessage.success("已归档");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function restore(product: AdminProduct) {
  try {
    await adminApi.restoreProduct(product.id);
    ElMessage.success("已恢复");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function remove(product: AdminProduct) {
  try {
    await ElMessageBox.confirm(
      `永久删除产品「${product.name}」？\n\n产品下的对话和硬件设计会保留，但不再归属任何产品。此操作不可恢复。`,
      "删除产品",
      {
        type: "error",
        confirmButtonText: "永久删除",
        cancelButtonText: "取消",
      },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteProduct(product.id);
    ElMessage.success("已删除");
    if (list.value.length === 1 && page.value > 1) page.value -= 1;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function statusType(value: AdminProduct["status"]) {
  return value === "archived" ? "info" : "success";
}

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar"><h2 class="page-h2">产品管理</h2></div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card">
        <div class="label">进行中</div>
        <div class="value" style="color: var(--c-success)">{{ counts.active }}</div>
      </div>
      <div class="stat-card">
        <div class="label">已归档</div>
        <div class="value" style="color: var(--c-text2)">{{ counts.archived }}</div>
      </div>
      <div class="stat-card">
        <div class="label">当前筛选结果</div>
        <div class="value" style="color: var(--c-primary)">{{ total }}</div>
      </div>
    </div>

    <div class="toolbar">
      <input
        v-model="keyword"
        class="search-input"
        placeholder="搜索产品名称、简报或用户名…"
        @input="onSearch"
      />
      <el-select v-model="status" style="width: 140px; margin-left: 10px" @change="load(1)">
        <el-option label="全部状态" value="all" />
        <el-option label="进行中" value="active" />
        <el-option label="已归档" value="archived" />
      </el-select>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column label="封面" width="86">
        <template #default="{ row }">
          <el-image
            v-if="row.cover_url"
            :src="row.cover_url"
            :preview-src-list="[row.cover_url]"
            preview-teleported
            fit="cover"
            style="width: 56px; height: 40px; border-radius: 6px"
          />
          <span v-else style="color: var(--c-text2)">—</span>
        </template>
      </el-table-column>
      <el-table-column prop="name" label="产品名称" min-width="180" show-overflow-tooltip />
      <el-table-column label="产品描述" min-width="240">
        <template #default="{ row }">
          <button
            v-if="row.brief"
            type="button"
            class="product-brief-cell"
            title="点击查看完整产品描述"
            @click="openDetail(row)"
          >
            {{ row.brief }}
          </button>
          <span v-else class="product-brief-empty">—</span>
        </template>
      </el-table-column>
      <el-table-column prop="username" label="所属用户" width="130" />
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="statusType(row.status)" effect="light">
            {{ row.status === "archived" ? "已归档" : "进行中" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="conversation_count" label="软件对话" width="100" />
      <el-table-column prop="hardware_count" label="硬件设计" width="100" />
      <el-table-column prop="eda_count" label="工程问答" width="100" />
      <el-table-column prop="updated_at" label="更新时间" min-width="160" />
      <el-table-column label="操作" width="232" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openDetail(row)">详情</el-button>
          <el-button
            v-if="row.status === 'active'"
            size="small"
            @click="archive(row)"
          >
            归档
          </el-button>
          <el-button v-else size="small" type="success" @click="restore(row)">
            恢复
          </el-button>
          <el-button size="small" type="danger" @click="remove(row)">删除</el-button>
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

    <!-- 产品详情：完整产品描述比较长，列表里只显示两行，点开抽屉看全文 -->
    <el-drawer
      v-model="detailVisible"
      class="hwadmin-drawer"
      title="产品详情"
      size="min(640px, 94vw)"
    >
      <div v-if="detail" class="product-detail">
        <div class="hwadmin-detail-head">
          <div class="product-detail-title">
            <img
              v-if="detail.cover_url"
              :src="detail.cover_url"
              alt="产品封面"
              class="product-detail-cover"
            />
            <div>
              <h3>{{ detail.name }}</h3>
              <p>产品 #{{ detail.id }} · {{ detail.username || `用户 #${detail.user_id}` }}</p>
            </div>
          </div>
          <el-tag :type="statusType(detail.status)" effect="light">
            {{ detail.status === "archived" ? "已归档" : "进行中" }}
          </el-tag>
        </div>

        <div class="hwadmin-detail-grid">
          <div class="hwadmin-detail-item">
            <dt>软件对话</dt>
            <dd>{{ detail.conversation_count }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>硬件设计</dt>
            <dd>{{ detail.hardware_count }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>工程问答</dt>
            <dd>{{ detail.eda_count }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>封面</dt>
            <dd>{{ detail.cover_url ? "已设置" : "未设置" }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>创建时间</dt>
            <dd>{{ detail.created_at || "-" }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>更新时间</dt>
            <dd>{{ detail.updated_at || "-" }}</dd>
          </div>
        </div>

        <div class="hwadmin-detail-block product-detail-brief">
          <h4>产品描述 <span>{{ (detail.brief || "").trim().length }} 字</span></h4>
          <p class="hwadmin-prompt">{{ detail.brief || "（没有填写产品描述）" }}</p>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.product-brief-cell {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--c-text2);
  font: inherit;
  line-height: 1.6;
  text-align: left;
  word-break: break-word;
  cursor: pointer;
}

.product-brief-cell:hover {
  color: var(--c-primary);
}

.product-brief-empty {
  color: var(--c-text2);
}

.product-detail-title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.product-detail-cover {
  width: 96px;
  height: 54px;
  flex-shrink: 0;
  border: 1px solid var(--c-border);
  border-radius: 8px;
  object-fit: cover;
}

.product-detail-brief .hwadmin-prompt {
  max-height: 420px;
}
</style>
