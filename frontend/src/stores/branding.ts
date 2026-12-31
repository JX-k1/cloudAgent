import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import { getPlatformConfig, type PlatformConfig } from "@/api/platform";
import {
  normalizePlatformScope,
  type PlatformScope,
} from "@/utils/platformScope";
import {
  normalizeHomeStarterIdeas,
  type HomeStarterIdea,
} from "@/utils/homeStarterIdeas";
import { readProductInspirations } from "../../../src/productInspirations";

const CACHE_KEY = "platform_branding";
const DEFAULT_NAME = "Cloud Agent";
const DEFAULT_VERSION_LABEL = "内测版";
const DEFAULT_FAVICON = `${import.meta.env.BASE_URL}favicon.svg`;

/** 浏览器页签图标：优先使用管理后台配置的平台 Logo，未配置时回退默认图标。 */
function syncFavicon(logoUrl: string | null): void {
  if (typeof document === "undefined") return;
  let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  if (logoUrl) {
    link.removeAttribute("type");
    link.setAttribute("href", logoUrl);
  } else {
    link.type = "image/svg+xml";
    link.setAttribute("href", DEFAULT_FAVICON);
  }
}

function readCache(): Partial<PlatformConfig> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Partial<PlatformConfig>) : {};
  } catch {
    return {};
  }
}

function writeCache(config: PlatformConfig): void {
  try {
    localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({
        name: config.name,
        versionLabel: config.versionLabel,
        logoUrl: config.logoUrl,
        scope: config.scope,
        homeStarterIdeas: config.homeStarterIdeas,
        productInspirations: config.productInspirations,
        conversationHardwareEnabled: config.conversationHardwareEnabled,
      }),
    );
  } catch {}
}

export const useBrandingStore = defineStore("branding", () => {
  const cached = readCache();
  const name = ref(cached.name || DEFAULT_NAME);
  const versionLabel = ref(cached.versionLabel || DEFAULT_VERSION_LABEL);
  const logoUrl = ref<string | null>(cached.logoUrl || null);
  const scope = ref<PlatformScope>(normalizePlatformScope(cached.scope));
  const homeStarterIdeas = ref<HomeStarterIdea[]>(
    normalizeHomeStarterIdeas(cached.homeStarterIdeas),
  );
  const productInspirations = ref(readProductInspirations(cached.productInspirations));
  /** 对话里是否允许生成硬件（管理后台「运行配置」可关，关掉只跑软件生成） */
  const conversationHardwareEnabled = ref(
    cached.conversationHardwareEnabled !== false,
  );
  const loaded = ref(false);
  let loadingPromise: Promise<void> | null = null;

  watch(logoUrl, (url) => syncFavicon(url || null), { immediate: true });

  const initials = computed(() => {
    const chars = Array.from(name.value.trim());
    return chars.slice(0, 2).join("").toUpperCase() || "CA";
  });

  function applyTitle(): void {
    document.title = `${name.value}${versionLabel.value ? ` · ${versionLabel.value}` : ""}`;
  }

  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return;
    if (loadingPromise) return loadingPromise;
    loadingPromise = (async () => {
      try {
        const config = await getPlatformConfig();
        name.value = config.name || DEFAULT_NAME;
        versionLabel.value = config.versionLabel || DEFAULT_VERSION_LABEL;
        logoUrl.value = config.logoUrl || null;
        scope.value = normalizePlatformScope(config.scope);
        homeStarterIdeas.value = normalizeHomeStarterIdeas(config.homeStarterIdeas);
        productInspirations.value = readProductInspirations(config.productInspirations);
        conversationHardwareEnabled.value =
          config.conversationHardwareEnabled !== false;
        writeCache({
          name: name.value,
          versionLabel: versionLabel.value,
          logoUrl: logoUrl.value,
          scope: scope.value,
          homeStarterIdeas: homeStarterIdeas.value,
          productInspirations: productInspirations.value,
          conversationHardwareEnabled: conversationHardwareEnabled.value,
        });
      } catch {
        // 平台配置接口不可用时使用本地默认值，不影响登录和业务页面。
      } finally {
        loaded.value = true;
        applyTitle();
        loadingPromise = null;
      }
    })();
    return loadingPromise;
  }

  return {
    name,
    versionLabel,
    logoUrl,
    scope,
    homeStarterIdeas,
    productInspirations,
    conversationHardwareEnabled,
    loaded,
    initials,
    load,
    applyTitle,
  };
});
