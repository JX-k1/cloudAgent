<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import TopNav from "@/components/TopNav.vue";
import { errMsg } from "@/api/client";
import {
  archiveProduct,
  deleteProduct,
  listProductPage,
  restoreProduct,
} from "@/api/products";
import { useAuthStore } from "@/stores/auth";
import type { ProductSummary } from "@/types";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const products = ref<ProductSummary[]>([]);
const scope = ref<"active" | "archived">(
  route.query.status === "archived" ? "archived" : "active",
);
const keyword = ref("");
const total = ref(0);
const page = ref(1);
const pageSize = 9;
const loading = ref(true);
const error = ref("");
const counts = ref({ active: 0, archived: 0 });
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let requestId = 0;

type ProductAction = "archive" | "delete";

const actionType = ref<ProductAction>("archive");
const actionTarget = ref<ProductSummary | null>(null);
const actionBusy = ref(false);

const confirmMessage = computed(() => {
  const name = actionTarget.value?.name || "这个产品";
  return actionType.value === "delete"
    ? `永久删除「${name}」？产品条目不可恢复，已有对话和硬件设计会保留。`
    : `归档「${name}」？已有对话和硬件设计会保留，可随时在「已归档」中恢复。`;
});

async function fetchPage(targetPage: number, append = false): Promise<void> {
  if (!auth.token) return;
  const currentRequest = ++requestId;
  loading.value = true;
  error.value = "";
  try {
    // 加载更多只追加一页，归档等操作后则从头刷新已展开的全部页。
    const limit = targetPage * pageSize;
    const query = {
      pageSize: append ? pageSize : Math.min(limit, 100),
      keyword: keyword.value.trim(),
      status: scope.value,
    };
    const items = append ? [...products.value] : [];
    let nextPage = append ? targetPage : 1;
    let data;
    // 接口每页最多返回 100 条，超过上限时分批取齐后再更新列表。
    do {
      data = await listProductPage({ ...query, page: nextPage++ });
      if (currentRequest !== requestId) return;
      items.push(...data.items);
    } while (data.items.length > 0 && items.length < Math.min(limit, data.total));
    products.value = items.slice(0, limit);
    total.value = data.total;
    counts.value = data.counts;
    page.value = Math.max(1, Math.ceil(products.value.length / pageSize));
  } catch (e) {
    if (currentRequest === requestId) error.value = errMsg(e);
  } finally {
    if (currentRequest === requestId) loading.value = false;
  }
}

function onSearch(): void {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void fetchPage(1, false), 300);
}

function switchScope(next: "active" | "archived"): void {
  if (scope.value === next) return;
  scope.value = next;
  const nextQuery = { ...route.query };
  if (next === "archived") nextQuery.status = "archived";
  else delete nextQuery.status;
  void router.replace({ query: nextQuery });
  products.value = [];
  total.value = 0;
  page.value = 1;
  void fetchPage(1, false);
}

function openProduct(id: number): void {
  void router.push({ name: "product", params: { id } });
}

function goCreate(): void {
  void router.push({ name: "home", hash: "#create" });
}

function askAction(product: ProductSummary, action: ProductAction): void {
  if (actionBusy.value) return;
  actionType.value = action;
  actionTarget.value = product;
}

function closeAction(): void {
  if (actionBusy.value) return;
  actionTarget.value = null;
}

async function confirmAction(): Promise<void> {
  const target = actionTarget.value;
  if (!target || actionBusy.value) return;
  actionBusy.value = true;
  try {
    if (actionType.value === "delete") {
      await deleteProduct(target.id);
    } else {
      await archiveProduct(target.id);
    }
    await fetchPage(page.value);
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    actionBusy.value = false;
    actionTarget.value = null;
  }
}

async function restoreCard(product: ProductSummary): Promise<void> {
  try {
    await restoreProduct(product.id);
    await fetchPage(page.value);
  } catch (e) {
    error.value = errMsg(e);
  }
}

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "";
}

onMounted(async () => {
  if (!auth.token) {
    await router.replace({ name: "login", query: { redirect: "/my-products" } });
    return;
  }
  try {
    await auth.loadMe();
  } catch {
    auth.clear();
    await router.replace({ name: "login", query: { redirect: "/my-products" } });
    return;
  }
  await fetchPage(1, false);
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});
</script>

<template>
  <div class="my-products-shell">
    <TopNav :back-to="{ name: 'home' }" back-label="返回首页" />

    <main class="my-products-page">
      <section class="my-products-head">
        <div>
          <h1>我的产品</h1>
          <p>{{ counts.active }} 个进行中 · {{ counts.archived }} 个已归档</p>
        </div>
        <div class="my-products-head-actions">
          <button class="my-products-create" type="button" @click="goCreate">＋ 新建产品</button>
        </div>
      </section>

      <div class="my-products-toolbar">
        <div class="home-product-tabs" role="tablist" aria-label="产品状态">
          <button
            type="button"
            role="tab"
            :aria-selected="scope === 'active'"
            :class="{ active: scope === 'active' }"
            @click="switchScope('active')"
          >
            进行中
            <span>{{ counts.active }}</span>
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="scope === 'archived'"
            :class="{ active: scope === 'archived' }"
            @click="switchScope('archived')"
          >
            已归档
            <span>{{ counts.archived }}</span>
          </button>
        </div>
        <input
          v-model="keyword"
          class="home-product-search"
          type="search"
          placeholder="搜索产品名称或简报…"
          aria-label="搜索产品"
          @input="onSearch"
        />
      </div>

      <p v-if="loading && !products.length" class="my-products-state">正在加载产品…</p>
      <p v-else-if="error" class="my-products-state is-error" role="alert">{{ error }}</p>
      <div v-else-if="!products.length" class="my-products-empty">
        <span class="my-products-empty-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"></path>
            <path d="m4.5 7.5 7.5 4.2 7.5-4.2"></path>
            <path d="M12 11.7V21"></path>
          </svg>
        </span>
        <strong>
          {{
            keyword
              ? "没有匹配的产品"
              : scope === "archived"
                ? "还没有归档的产品"
                : "还没有产品"
          }}
        </strong>
        <p>
          {{
            keyword
              ? "换个关键词试试。"
              : scope === "archived"
                ? "归档后的产品会出现在这里，也可以随时恢复。"
                : "去首页描述一个想法，开始创建第一个产品。"
          }}
        </p>
        <button v-if="!keyword && scope === 'active'" class="my-products-create" type="button" @click="goCreate">
          去首页开始
        </button>
      </div>

      <div v-else class="home-product-grid">
        <article
          v-for="product in products"
          :key="product.id"
          class="home-product-card"
          :class="{ 'is-archived': product.status === 'archived' }"
          role="button"
          tabindex="0"
          @click="openProduct(product.id)"
          @keydown.enter.self.prevent="openProduct(product.id)"
          @keydown.space.self.prevent="openProduct(product.id)"
        >
          <div class="home-product-cover" :style="{ '--cover-hue': String(165 + product.id * 37 % 115) }">
            <img v-if="product.cover_url" :src="product.cover_url" :alt="`${product.name} 封面图`" loading="lazy" />
          </div>
          <div class="home-product-top">
            <span class="home-product-date">{{ formatDate(product.updated_at) }}</span>
            <span v-if="product.status === 'archived'" class="home-product-badge">已归档</span>
            <div class="home-product-actions" @click.stop>
              <button
                v-if="product.status === 'active'"
                class="home-product-action"
                type="button"
                @click.stop="askAction(product, 'archive')"
              >
                归档
              </button>
              <template v-else>
                <button
                  class="home-product-action"
                  type="button"
                  @click.stop="restoreCard(product)"
                >
                  恢复
                </button>
                <button
                  class="home-product-action is-danger"
                  type="button"
                  @click.stop="askAction(product, 'delete')"
                >
                  删除
                </button>
              </template>
            </div>
          </div>
          <strong :title="product.name">{{ product.name }}</strong>
          <p>{{ product.brief || "还没有产品简报，进入产品空间继续补充。" }}</p>
          <div class="home-product-meta">
            <span>{{ product.conversation_count }} 个对话 · {{ product.hardware_count }} 个硬件设计 · {{ product.eda_count }} 个工程问答</span>
            <span aria-hidden="true">→</span>
          </div>
        </article>
      </div>

      <div v-if="products.length < total" class="home-product-more">
        <button type="button" :disabled="loading" @click="fetchPage(page + 1, true)">
          {{ loading ? "加载中…" : "加载更多（" + products.length + "/" + total + "）" }}
        </button>
      </div>
    </main>

    <ConfirmDialog
      :open="Boolean(actionTarget)"
      :title="actionType === 'delete' ? '永久删除产品？' : '归档产品？'"
      :message="confirmMessage"
      :confirm-label="actionBusy ? '处理中…' : actionType === 'delete' ? '永久删除' : '确认归档'"
      :tone="actionType === 'delete' ? 'danger' : 'default'"
      @confirm="confirmAction"
      @cancel="closeAction"
    />
  </div>
</template>

<style scoped>
.my-products-shell {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}

.my-products-page {
  max-width: 1120px;
  margin: 0 auto;
  padding: 36px 24px 64px;
}

.my-products-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 24px;
}

.my-products-kicker {
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
}

.my-products-head h1 {
  margin: 7px 0 0;
  font-size: 30px;
  font-weight: 750;
  letter-spacing: -0.03em;
}

.my-products-head p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.my-products-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 9px;
}

.my-products-continue {
  max-width: 280px;
  overflow: hidden;
  padding: 8px 11px;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.my-products-continue:hover {
  text-decoration: underline;
}

.my-products-create {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 38px;
  padding: 0 15px;
  border: 1px solid var(--accent);
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  box-shadow: 0 6px 16px rgba(79, 70, 229, 0.2);
  transition: background 0.2s, transform 0.16s, box-shadow 0.2s;
}

.my-products-create:hover {
  background: var(--accent-hover);
  box-shadow: 0 9px 20px rgba(79, 70, 229, 0.26);
  transform: translateY(-1px);
}

.my-products-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 18px;
}

.my-products-state {
  margin: 14px 0 0;
  padding: 34px;
  border: 1px dashed var(--border);
  border-radius: 16px;
  color: var(--text-muted);
  font-size: 13px;
  text-align: center;
}

.my-products-state.is-error {
  border-color: color-mix(in srgb, var(--danger) 32%, var(--border));
  color: var(--danger);
}

.my-products-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 64px 24px 70px;
  border: 1px dashed var(--border);
  border-radius: 18px;
  background: var(--bg-secondary);
  text-align: center;
}

.my-products-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border-radius: 15px;
  background: var(--accent-light);
  color: var(--accent);
}

.my-products-empty-icon svg {
  width: 26px;
  height: 26px;
}

.my-products-empty strong {
  margin-top: 16px;
  font-size: 16px;
  font-weight: 650;
}

.my-products-empty p {
  margin: 6px 0 18px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
}

.my-products-page :deep(.home-product-grid) {
  margin-top: 0;
}

@media (max-width: 720px) {
  .my-products-page {
    padding: 26px 18px 48px;
  }
  .my-products-head {
    align-items: flex-start;
    flex-direction: column;
    gap: 16px;
  }
  .my-products-head h1 {
    font-size: 26px;
  }
  .my-products-head-actions {
    width: 100%;
    justify-content: space-between;
  }
  .my-products-toolbar {
    align-items: stretch;
    flex-direction: column;
  }
  .my-products-toolbar .home-product-tabs {
    align-self: flex-start;
  }
  .my-products-toolbar .home-product-search {
    width: 100%;
  }
}
</style>
