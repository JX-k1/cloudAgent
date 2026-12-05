<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getProduct } from "@/api/products";
import { downloadProductJson } from "@/api/software";
import { SMART_PI_IMPORT_PATH, SMART_PI_PLATFORM_NAME, SMART_PI_PLATFORM_URL } from "@/config";
import type { ProductDetail, ProductFirmwareArtifact } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import ProductNav from "@/components/ProductNav.vue";

const route = useRoute();
const router = useRouter();
const productId = computed(() => Number(route.params.id));

const detail = ref<ProductDetail | null>(null);
const loading = ref(true);
const error = ref("");
const downloading = ref<string | null>(null);
const downloadError = ref("");

const product = computed(() => detail.value?.product || null);
const artifacts = computed(() => detail.value?.firmwareArtifacts || []);
const requirementBrief = computed(() => detail.value?.requirementBrief || null);
const softwareStatus = computed(() => requirementBrief.value?.executionStatus || "");
const softwareFailed = computed(
  () => softwareStatus.value === "failed" || softwareStatus.value === "timeout",
);
const softwareRunning = computed(() => softwareStatus.value === "running");
/** 有没有「产品版本 JSON」这类产物：有就要提示用户去智能公元平台导入 */
const hasProductJson = computed(() =>
  artifacts.value.some((artifact) => artifact.kind === "product_json"),
);

function kindLabel(artifact: ProductFirmwareArtifact): string {
  return artifact.kind === "product_json" ? "产品版本 JSON" : "固件";
}

function formatSize(bytes: number | null | undefined): string {
  const value = Number(bytes || 0);
  if (!value) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

async function downloadJson(artifact: ProductFirmwareArtifact): Promise<void> {
  downloadError.value = "";
  downloading.value = artifact.task_id;
  try {
    await downloadProductJson(artifact.task_id, artifact.filename || undefined);
  } catch (e) {
    downloadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    downloading.value = null;
  }
}

onMounted(async () => {
  try {
    detail.value = await getProduct(productId.value);
    if (productScope(detail.value.product) === "hardware") {
      await router.replace({ name: "product", params: { id: productId.value } });
      return;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});
</script>

<template>
  <div class="product-shell">
    <ProductNav :product-id="productId" :product-name="product?.name" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <main class="product-single">
      <header class="product-single-head">
        <div>
          <strong>软件固件</strong>
          <p>
            完成软件任务后生成的固件与产品版本 JSON 都会出现在这里，可直接下载。
          </p>
        </div>
        <span class="product-panel-count">{{ artifacts.length }} 个产物</span>
      </header>

      <p v-if="loading" class="product-list-hint">加载中…</p>
      <p v-else-if="error" class="product-list-error">{{ error }}</p>
      <p v-else-if="downloadError" class="product-list-error">{{ downloadError }}</p>
      <div v-else-if="artifacts.length" class="firmware-list">
        <div
          v-for="artifact in artifacts"
          :key="`${artifact.kind}-${artifact.task_id}`"
          class="firmware-row"
        >
          <div class="firmware-main">
            <strong>
              <span class="firmware-kind" :class="{ json: artifact.kind === 'product_json' }">
                {{ kindLabel(artifact) }}
              </span>
              {{ artifact.task_name || kindLabel(artifact) }}
            </strong>
            <span>
              {{ artifact.conversation_title }} · {{ artifact.created_at?.slice(0, 10) }}
              <template v-if="artifact.kind === 'product_json' && artifact.size_bytes">
                · {{ formatSize(artifact.size_bytes) }}
              </template>
            </span>
            <span v-if="artifact.kind === 'product_json'" class="firmware-hint">
              下载后请到
              <a :href="SMART_PI_PLATFORM_URL" target="_blank" rel="noopener noreferrer">
                {{ SMART_PI_PLATFORM_NAME }}
              </a>
              「{{ SMART_PI_IMPORT_PATH }}」导入使用
            </span>
          </div>

          <a
            v-if="artifact.firmware_link"
            class="product-action-btn primary firmware-action"
            :href="artifact.firmware_link"
            target="_blank"
            rel="noopener noreferrer"
          >
            下载固件
          </a>
          <button
            v-else
            class="product-action-btn primary firmware-action"
            type="button"
            :disabled="downloading === artifact.task_id"
            @click="downloadJson(artifact)"
          >
            {{ downloading === artifact.task_id ? "下载中…" : "下载 JSON" }}
          </button>
        </div>
      </div>
      <div v-else class="product-detail-empty">
        <template v-if="softwareFailed">
          <p>软件任务失败</p>
          <span>
            最近一次软件任务未能完成（{{ softwareStatus }}）。可以回到对话重试，或确认本机软件生成/执行器是否可用。
          </span>
        </template>
        <template v-else-if="softwareRunning">
          <p>软件任务执行中</p>
          <span>任务完成后，生成的固件与产品版本 JSON 会自动出现在这里。</span>
        </template>
        <template v-else>
          <p>还没有固件</p>
          <span>在对话里完成一个软件任务后，固件与产品版本 JSON 会自动出现在这里。</span>
        </template>
        <router-link
          class="product-action-btn primary"
          :to="{ name: 'product-chat', params: { id: productId } }"
        >
          {{ softwareFailed ? "去对话重试" : "去对话" }}
        </router-link>
      </div>
    </main>
  </div>
</template>

<style scoped>
.firmware-kind {
  display: inline-block;
  margin-right: 6px;
  padding: 1px 6px;
  border-radius: 6px;
  border: 1px solid var(--border);
  font-size: 10px;
  font-weight: 500;
  color: var(--text-secondary);
  vertical-align: 1px;
}

.firmware-kind.json {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  color: var(--accent);
}

.firmware-action {
  margin-left: auto;
  flex-shrink: 0;
}

/* 产品版本 JSON 的导入提示：不抢按钮的风头，但要点得着 */
.firmware-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  max-width: 860px;
  margin-bottom: 14px;
  padding: 10px 14px;
  border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.firmware-notice strong {
  color: var(--text);
  font-size: 12.5px;
}

.firmware-notice-action {
  margin-left: auto;
  flex-shrink: 0;
}

.firmware-inline-link,
.firmware-notice a,
.firmware-hint a {
  color: var(--accent);
  text-decoration: none;
  font-weight: 500;
}

.firmware-inline-link:hover,
.firmware-notice a:hover,
.firmware-hint a:hover {
  text-decoration: underline;
}

.firmware-main .firmware-hint {
  color: var(--text-secondary);
}
</style>
