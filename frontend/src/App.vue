<script setup lang="ts">
import { onMounted, watch } from "vue";
import { useRoute } from "vue-router";
import { useBrandingStore } from "@/stores/branding";
import { useAuthStore } from "@/stores/auth";
import { useVersionStore } from "@/stores/version";
import VersionUpdateDialog from "@/components/VersionUpdateDialog.vue";

const branding = useBrandingStore();
const auth = useAuthStore();
const version = useVersionStore();
const route = useRoute();

function isAdminRoute(path: string): boolean {
  return path.startsWith("/admin");
}

async function maybeCheckVersion() {
  if (!auth.token || isAdminRoute(route.path)) return;
  await version.checkAndRemind();
}

watch(
  () => auth.token,
  (token) => {
    version.reset();
    if (token) void maybeCheckVersion();
  },
);

// 从管理后台回到普通页面时补一次检查；已检查过则直接跳过
watch(
  () => route.path,
  () => {
    if (auth.token && !isAdminRoute(route.path)) void version.checkAndRemind();
  },
);

onMounted(() => {
  void branding.load();
  void maybeCheckVersion();
});
</script>

<template>
  <router-view />
  <VersionUpdateDialog />
</template>
