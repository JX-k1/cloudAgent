<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useThemeStore } from "@/stores/theme";

const props = defineProps<{
  productId: number;
  productName?: string | null;
  scope?: "software" | "hardware" | "both";
  referenceMode?: "ai" | "kicad_project";
}>();

const route = useRoute();
const theme = useThemeStore();

const tabs = computed(() => {
  const all = [
    {
      key: "product",
      label: "产品页",
      to: { name: "product", params: { id: props.productId } },
    },
    {
      key: "chat",
      label: "对话",
      to: { name: "product-chat", params: { id: props.productId } },
    },
    {
      key: "firmware",
      label: "软件固件",
      to: { name: "product-firmware", params: { id: props.productId } },
    },
    {
      key: "hardware",
      label: "硬件设计",
      to: { name: "product-hardware", params: { id: props.productId } },
    },
    {
      key: "local",
      label: "本地 KiCad 工程",
      to: { name: "product-local", params: { id: props.productId } },
    },
  ];
  if (props.scope === "software") {
    return all.filter((tab) => tab.key !== "hardware" && tab.key !== "local");
  }
  if (props.referenceMode === "kicad_project") {
    return all.filter((tab) => tab.key !== "hardware");
  }
  if (props.scope === "hardware") {
    return all.filter((tab) => tab.key !== "firmware");
  }
  return all;
});

function isActive(key: string): boolean {
  if (key === "product") return route.name === "product";
  return route.name === `product-${key}`;
}
</script>

<template>
  <header class="product-nav">
    <div class="product-nav-left">
      <router-link class="product-nav-back" :to="{ name: 'my-products' }">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M19 12H5"></path>
          <path d="m12 19-7-7 7-7"></path>
        </svg>
        <span>返回我的产品</span>
      </router-link>
      <span class="product-nav-divider" aria-hidden="true"></span>
      <strong class="product-nav-name" :title="productName || undefined">{{ productName || "产品空间" }}</strong>
    </div>
    <nav class="product-nav-tabs">
      <router-link
        v-for="tab in tabs"
        :key="tab.key"
        :to="tab.to"
        class="product-nav-tab"
        :class="{ active: isActive(tab.key) }"
      >
        {{ tab.label }}
      </router-link>
    </nav>
    <div class="product-nav-right">
      <button
        class="product-nav-icon"
        type="button"
        :title="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
        :aria-label="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
        @click="theme.toggle()"
      >
        <svg
          v-if="theme.isDark"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4"></circle>
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
        </svg>
        <svg
          v-else
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
        </svg>
      </button>
    </div>
  </header>
</template>
