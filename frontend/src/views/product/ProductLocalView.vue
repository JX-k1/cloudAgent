<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getProduct } from "@/api/products";
import { listEdaDevices, listEdaProjects, linkEdaProjectProduct, type EdaDevice, type EdaProjectSummary } from "@/api/eda";
import type { ProductDetail } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import ProductNav from "@/components/ProductNav.vue";
import DeviceProjectsView from "@/views/eda/DeviceProjectsView.vue";

const route = useRoute();
const router = useRouter();
const productId = computed(() => Number(route.params.id));

const detail = ref<ProductDetail | null>(null);
const projects = ref<EdaProjectSummary[]>([]);
const isKicadReference = computed(
  () => productReferenceMode(detail.value?.product) === "kicad_project",
);
const devices = ref<EdaDevice[]>([]);
const loading = ref(true);
const error = ref("");

const product = computed(() => detail.value?.product || null);
const onlineDevices = computed(() => devices.value.filter((item) => item.online).length);
const deviceHint = computed(() => {
  if (!devices.value.length) {
    return "还没有连接器。请先下载并启动小助手，再回到这里导入工程。";
  }
  if (!onlineDevices.value) {
    return `连接器不在线（0 / ${devices.value.length} 在线）。请启动小助手后点刷新。`;
  }
  return `设备已连接（${onlineDevices.value} / ${devices.value.length} 在线），但还没有导入本地工程。`;
});
let deviceTimer: ReturnType<typeof setInterval> | null = null;
let devicePolling = false;

async function refreshDevices(): Promise<void> {
  if (devicePolling) return;
  devicePolling = true;
  try {
    const wasOnline = onlineDevices.value;
    devices.value = await listEdaDevices();
    if (wasOnline === 0 && onlineDevices.value > 0) {
      void reloadProjects();
    }
  } catch {
    // 状态轮询失败不覆盖页面错误
  } finally {
    devicePolling = false;
  }
}

function startDevicePolling(): void {
  if (deviceTimer) return;
  deviceTimer = setInterval(() => {
    if (!document.hidden) void refreshDevices();
  }, 8000);
}

function stopDevicePolling(): void {
  if (!deviceTimer) return;
  clearInterval(deviceTimer);
  deviceTimer = null;
}

function onVisibilityChange(): void {
  if (!document.hidden) void refreshDevices();
}

function deviceOf(project: EdaProjectSummary): EdaDevice | null {
  return devices.value.find((item) => item.id === project.deviceId) || null;
}
const linked = computed(() =>
  projects.value.filter((item) => item.productId === productId.value),
);
const unlinked = computed(() =>
  projects.value.filter((item) => item.productId !== productId.value),
);
const picked = ref("");
const linking = ref(false);

async function reloadProjects(): Promise<void> {
  projects.value = await listEdaProjects();
}

async function linkProject(): Promise<void> {
  if (!picked.value || linking.value) return;
  linking.value = true;
  try {
    await linkEdaProjectProduct(picked.value, productId.value);
    picked.value = "";
    await reloadProjects();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    linking.value = false;
  }
}

async function unlinkProject(id: string): Promise<void> {
  if (linking.value) return;
  linking.value = true;
  try {
    await linkEdaProjectProduct(id, null);
    await reloadProjects();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    linking.value = false;
  }
}
const selected = computed(() => {
  const fromQuery = String(route.query.project || "");
  return linked.value.find((item) => item.id === fromQuery) || linked.value[0] || null;
});

function selectProject(project: EdaProjectSummary): void {
  void router.replace({ query: { ...route.query, project: project.id } });
}

function goDevices(): void {
  void router.push({ name: "devices" });
}

async function reloadAll(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    const [productDetail, allProjects, allDevices] = await Promise.all([
      getProduct(productId.value),
      listEdaProjects(),
      listEdaDevices().catch(() => []),
    ]);
    detail.value = productDetail;
    if (productScope(productDetail.product) === "software") {
      await router.replace({ name: "product", params: { id: productId.value } });
      return;
    }
    projects.value = allProjects;
    devices.value = allDevices;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  await reloadAll();
  startDevicePolling();
  document.addEventListener("visibilitychange", onVisibilityChange);
});

onBeforeUnmount(() => {
  stopDevicePolling();
  document.removeEventListener("visibilitychange", onVisibilityChange);
});
</script>

<template>
  <div class="product-shell">
    <ProductNav :product-id="productId" :product-name="product?.name" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <div v-if="isKicadReference" class="product-kicad-reference-banner">
      当前产品使用本地 KiCad 参考工程模式：请关联并打开参考工程，由 EDA 小助手提出修改计划，确认后执行并重新 ERC/DRC。
    </div>
    <main class="product-two-col">
      <aside class="product-list-pane">
        <header class="product-list-head">
          <strong>本地 KiCad 工程</strong>
          <div class="product-list-actions">
            <button
              type="button"
              class="hw-btn hw-btn-ghost"
              :disabled="loading"
              @click="reloadAll"
            >
              刷新
            </button>
            <button type="button" class="hw-btn hw-btn-ghost" @click="goDevices">
              设备管理
            </button>
          </div>
        </header>

        <div v-if="devices.length" class="local-health">
          <span class="local-health-dot" :class="{ online: onlineDevices > 0 }"></span>
          {{ onlineDevices }} / {{ devices.length }} 台设备在线
        </div>

        <p v-if="loading" class="product-list-hint">加载中…</p>
        <p v-else-if="error" class="product-list-error">{{ error }}</p>
        <p v-else-if="!projects.length" class="product-list-hint">
          {{ deviceHint }}
        </p>
        <template v-else>
          <p v-if="!linked.length" class="product-list-hint">
            这个产品还没有关联工程，可从下方选择。
          </p>
          <div
            v-for="project in linked"
            :key="project.id"
            class="product-local-item"
            :class="{ active: project.id === selected?.id }"
          >
            <button
              class="product-list-row"
              type="button"
              @click="selectProject(project)"
            >
              <span class="product-list-row-name">{{ project.name }}</span>
              <span class="product-list-row-meta">
                {{ deviceOf(project)?.name || "未知设备" }} ·
                {{ project.counts.components }} 器件 · {{ project.counts.nets }} 网络
              </span>
            </button>
            <button
              class="product-local-unlink"
              type="button"
              title="取消关联"
              :disabled="linking"
              @click="unlinkProject(project.id)"
            >
              ×
            </button>
          </div>

          <div v-if="unlinked.length" class="product-list-link">
            <span class="product-list-subhead">
              未关联工程（{{ unlinked.length }}）
            </span>
            <select
              v-model="picked"
              class="product-select"
              aria-label="选择要关联的本地工程"
            >
              <option value="">选择工程…</option>
              <option v-for="project in unlinked" :key="project.id" :value="project.id">
                {{ project.name }} · {{ deviceOf(project)?.name || "未知设备" }}
              </option>
            </select>
            <button
              type="button"
              class="product-list-add"
              :disabled="!picked || linking"
              @click="linkProject"
            >
              关联
            </button>
          </div>
        </template>

        <div v-if="!loading && !projects.length" class="product-list-empty-actions">
          <button type="button" class="product-action-btn primary" @click="goDevices">
            去我的设备导入
          </button>
          <p>先在「我的设备」连接 KiCad 并导入工程，再回产品页关联。</p>
        </div>
      </aside>

      <section class="product-detail-pane">
        <DeviceProjectsView
          v-if="selected"
          :key="selected.id"
          :device-id="selected.deviceId"
          :initial-project-id="selected.id"
          embedded
          detail-only
        />
        <div v-else class="product-detail-empty">
          <p>选择左侧工程查看详情</p>
          <span>或先到「我的设备」连接 KiCad。</span>
        </div>
      </section>
    </main>
  </div>
</template>
