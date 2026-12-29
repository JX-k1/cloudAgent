<script setup lang="ts">
import { computed, watch, ref } from "vue";
import { useRoute } from "vue-router";
import { getProduct } from "@/api/products";
import type { Product } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import ProductNav from "@/components/ProductNav.vue";
import ChatView from "@/views/ChatView.vue";

const route = useRoute();
const productId = computed(() => Number(route.params.id));
const productName = ref<string | null>(null);
const product = ref<Product | null>(null);

const error = ref("");
const loading = ref(true);
watch(productId, async (id, _, onCleanup) => {
  let stale = false;
  onCleanup(() => { stale = true; });
  product.value = null;
  productName.value = null;
  loading.value = true;
  error.value = "";
  try {
    const detail = await getProduct(id);
    if (stale) return;
    product.value = detail.product;
    productName.value = detail.product.name;
  } catch (e: any) {
    if (stale) return;
    error.value = [400, 403, 404].includes(e.response?.status)
      ? "无权访问或产品不存在"
      : "暂时无法加载产品，请刷新重试";
  } finally {
    if (!stale) loading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <div class="product-shell product-shell-chat">
    <ProductNav v-if="product" :product-id="productId" :product-name="productName" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <div v-if="loading" class="product-state" role="status">正在加载产品…</div>
    <div v-else-if="error" class="product-state is-error" role="alert">
      <p>{{ error }}</p>
      <router-link :to="{ name: 'my-products' }">返回我的产品</router-link>
    </div>
    <div v-else class="product-chat-body">
      <ChatView :key="productId" :workspace-product-id="productId" :initial-product="product || undefined" />
    </div>
  </div>
</template>

<style scoped>
.product-state { margin: auto; text-align: center; color: var(--text-secondary); padding: 32px; }
.product-state a { display: inline-block; color: var(--accent); margin-top: 12px; }
</style>
