import { computed, ref } from "vue";
import { getConnectorRelease, type ConnectorRelease } from "@/api/eda";

/**
 * 小助手（KiCad 连接器）安装包下载信息。
 * 后端未发布安装包时接口返回 404，这里静默降级为「暂无下载入口」。
 */
export function useConnectorDownload() {
  const release = ref<ConnectorRelease | null>(null);

  const downloadUrl = computed(() =>
    release.value
      ? new URL(release.value.url, window.location.origin).toString()
      : "",
  );

  async function loadConnectorRelease(): Promise<void> {
    if (release.value) return;
    try {
      release.value = await getConnectorRelease();
    } catch {
      release.value = null;
    }
  }

  return { release, downloadUrl, loadConnectorRelease };
}
