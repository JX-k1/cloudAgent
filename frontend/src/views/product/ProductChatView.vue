<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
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

onMounted(async () => {
  try {
    const detail = await getProduct(productId.value);
    product.value = detail.product;
    productName.value = detail.product.name;
  } catch {
    productName.value = null;
  }
});
</script>

<template>
  <div class="product-shell product-shell-chat">
    <ProductNav :product-id="productId" :product-name="productName" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <div class="product-chat-body">
      <ChatView :workspace-product-id="productId" />
    </div>
  </div>
</template>
