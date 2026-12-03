<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { type HardwareProject } from "@/api/hardware";
import { getProduct } from "@/api/products";
import type { ProductDetail } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import ProductNav from "@/components/ProductNav.vue";
import HardwareWorkspace from "@/views/hardware/HardwareWorkspace.vue";

const route = useRoute();
const router = useRouter();
const productId = computed(() => Number(route.params.id));

const detail = ref<ProductDetail | null>(null);
const loading = ref(true);
const error = ref("");

const product = computed(() => detail.value?.product || null);
const activeHardware = computed(() =>
  (detail.value?.hardwareProjects || []).filter((item) => item.status !== "archived"),
);
const archivedHardware = computed(() =>
  (detail.value?.hardwareProjects || []).filter((item) => item.status === "archived"),
);

const selectedId = computed(() => {
  const fromQuery = Number(route.query.project);
  if (Number.isFinite(fromQuery) && fromQuery > 0) return fromQuery;
  return activeHardware.value[0]?.id || archivedHardware.value[0]?.id || 0;
});

function selectProject(project: HardwareProject): void {
  void router.replace({
    query: { ...route.query, project: String(project.id) },
  });
}

async function load(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    detail.value = await getProduct(productId.value);
    if (productReferenceMode(detail.value.product) === "kicad_project") {
      await router.replace({ name: "product-local", params: { id: productId.value } });
      return;
    }
    if (productScope(detail.value.product) === "software") {
      await router.replace({ name: "product", params: { id: productId.value } });
      return;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

/** 内嵌工作台改名/恢复/保存版本后，同步左侧列表，避免名称和版本号滞后 */
function onHardwareUpdated(project: HardwareProject): void {
  const list = detail.value?.hardwareProjects;
  if (!list) return;
  const index = list.findIndex((item) => item.id === project.id);
  if (index >= 0) {
    list[index] = { ...list[index], ...project };
  } else {
    list.push(project);
  }
}

onMounted(load);
</script>

<template>
  <div class="product-shell">
    <ProductNav :product-id="productId" :product-name="product?.name" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <main class="product-two-col">
      <aside class="product-list-pane">
        <header class="product-list-head">
          <strong>硬件设计</strong>
        </header>

        <p v-if="loading" class="product-list-hint">加载中…</p>
        <p v-else-if="error" class="product-list-error">{{ error }}</p>

        <template v-else>
          <p v-if="!activeHardware.length && !archivedHardware.length" class="product-list-hint">
            还没有硬件设计。
          </p>
          <button
            v-for="project in activeHardware"
            :key="project.id"
            class="product-list-row"
            :class="{ active: project.id === selectedId }"
            type="button"
            @click="selectProject(project)"
          >
            <span class="product-list-row-name">{{ project.name }}</span>
            <span class="product-list-row-meta">
              {{ project.status === "ready" ? "已完成" : "草稿" }}
              <template v-if="project.current_revision"> · v{{ project.current_revision }}</template>
            </span>
          </button>

          <details v-if="archivedHardware.length" class="product-list-archive">
            <summary>已归档（{{ archivedHardware.length }}）</summary>
            <button
              v-for="project in archivedHardware"
              :key="project.id"
              class="product-list-row is-archived"
              :class="{ active: project.id === selectedId }"
              type="button"
              @click="selectProject(project)"
            >
              <span class="product-list-row-name">{{ project.name }}</span>
              <span class="product-list-row-meta">已归档</span>
            </button>
          </details>
        </template>
      </aside>

      <section class="product-detail-pane product-detail-pane--workspace">
        <HardwareWorkspace
          v-if="selectedId"
          :key="selectedId"
          :project-id="selectedId"
          embedded
          @updated="onHardwareUpdated"
        />
        <div v-else class="product-detail-empty">
          <p>选择左侧硬件设计查看详情</p>
          <span>或新建一个硬件草稿。</span>
        </div>
      </section>
    </main>
  </div>
</template>
