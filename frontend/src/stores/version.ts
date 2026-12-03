import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  acknowledgeVersionUpdate,
  getCurrentVersionUpdate,
} from "@/api/versionUpdates";
import type { VersionUpdate } from "@/types";

export const useVersionStore = defineStore("version", () => {
  const current = ref<VersionUpdate | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  const checked = ref(false);
  const dialogVisible = ref(false);

  let loadPromise: Promise<void> | null = null;

  const versionLabel = computed(() =>
    current.value ? `v${current.value.version}` : "",
  );

  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return;
    if (loadPromise) return loadPromise;
    loading.value = true;
    loadPromise = (async () => {
      try {
        const data = await getCurrentVersionUpdate();
        current.value = data.current;
        loaded.value = true;
      } catch {
        // 版本信息属于增强提示，失败时不影响主流程
      } finally {
        loading.value = false;
        loadPromise = null;
      }
    })();
    return loadPromise;
  }

  /**
   * 登录后检查一次版本提醒。
   * 服务端按「用户 + 版本」去重，因此每个版本只会弹一次。
   */
  async function checkAndRemind(): Promise<void> {
    if (checked.value) return;
    checked.value = true;
    try {
      const data = await getCurrentVersionUpdate();
      current.value = data.current;
      loaded.value = true;
      if (!data.current || !data.shouldRemind) return;
      dialogVisible.value = true;
      // 弹出即视为已提醒，避免刷新页面后重复提示
      await acknowledgeVersionUpdate(data.current.id).catch(() => {});
    } catch {
      // ignore
    }
  }

  async function open(): Promise<void> {
    await load();
    dialogVisible.value = true;
  }

  function close(): void {
    dialogVisible.value = false;
  }

  function reset(): void {
    current.value = null;
    loaded.value = false;
    loading.value = false;
    checked.value = false;
    dialogVisible.value = false;
    loadPromise = null;
  }

  return {
    current,
    loaded,
    loading,
    checked,
    dialogVisible,
    versionLabel,
    load,
    checkAndRemind,
    open,
    close,
    reset,
  };
});
