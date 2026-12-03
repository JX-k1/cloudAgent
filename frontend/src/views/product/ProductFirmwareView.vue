<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getProduct } from "@/api/products";
import type { ProductDetail } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import ProductNav from "@/components/ProductNav.vue";

const route = useRoute();
const router = useRouter();
const productId = computed(() => Number(route.params.id));

const detail = ref<ProductDetail | null>(null);
const loading = ref(true);
const error = ref("");

const product = computed(() => detail.value?.product || null);
const artifacts = computed(() => detail.value?.firmwareArtifacts || []);
const requirementBrief = computed(() => detail.value?.requirementBrief || null);
const softwareStatus = computed(() => requirementBrief.value?.executionStatus || "");
const softwareFailed = computed(
  () => softwareStatus.value === "failed" || softwareStatus.value === "timeout",
);
const softwareRunning = computed(() => softwareStatus.value === "running");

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
          <p>完成软件任务后生成的固件会出现在这里。</p>
        </div>
        <span class="product-panel-count">{{ artifacts.length }} 个固件</span>
      </header>

      <p v-if="loading" class="product-list-hint">加载中…</p>
      <p v-else-if="error" class="product-list-error">{{ error }}</p>
      <div v-else-if="artifacts.length" class="firmware-list">
        <div v-for="artifact in artifacts" :key="artifact.task_id" class="firmware-row">
          <div class="firmware-main">
            <strong>{{ artifact.task_name || "固件" }}</strong>
            <span>{{ artifact.conversation_title }} · {{ artifact.created_at?.slice(0, 10) }}</span>
          </div>
          <a
            class="product-action-btn primary"
            :href="artifact.firmware_link"
            target="_blank"
            rel="noopener noreferrer"
          >
            下载固件
          </a>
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
          <span>任务完成后，生成的固件会自动出现在这里。</span>
        </template>
        <template v-else>
          <p>还没有固件</p>
          <span>在对话里完成一个软件任务后，固件会自动出现在这里。</span>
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
