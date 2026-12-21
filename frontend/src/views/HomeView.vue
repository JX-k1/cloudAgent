<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import { useBrandingStore } from "@/stores/branding";
import {
  archiveProduct,
  createProduct,
  deleteProduct,
  listProductPage,
  getLastProductChat, type LastProductChat,
  restoreProduct,
} from "@/api/products";
import { createConversation } from "@/api/conversations";
import { errMsg } from "@/api/client";
import { uploadChatAttachment } from "@/api/chatAttachments";
import { listProductTemplates } from "@/api/productTemplates";
import PlatformBrand from "@/components/PlatformBrand.vue";
import UserMenu from "@/components/UserMenu.vue";
import {
  deriveProductName,
  saveProductDraft,
  takeProductDraft,
} from "@/utils/productDraft";
import { templateCategoryLabel } from "@/utils/templateLabels";
import type { ChatAttachment, ProductSummary, ProductTemplate } from "@/types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const theme = useThemeStore();
const branding = useBrandingStore();

const prompt = ref("");
const promptEl = ref<HTMLTextAreaElement | null>(null);
const promptError = ref("");
const building = ref(false);
// ── 首页输入框的附件（图片 / 文件）：上传后随首条消息一起带到对话页 ──
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const FILE_MAX_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 6;
const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const homeAttachments = ref<ChatAttachment[]>([]);
const homeUploading = ref(0);
const homeFileInputEl = ref<HTMLInputElement | null>(null);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function pickHomeFiles() {
  if (building.value || !auth.token) return;
  homeFileInputEl.value?.click();
}

function onHomeFileChange(event: Event) {
  const target = event.target as HTMLInputElement;
  const files = target.files ? [...target.files] : [];
  target.value = "";
  void addHomeFiles(files);
}

async function addHomeFiles(files: File[]) {
  if (!auth.token || !files.length) return;
  for (const file of files) {
    if (homeAttachments.value.length >= MAX_ATTACHMENTS) {
      promptError.value = `一条消息最多带 ${MAX_ATTACHMENTS} 个附件`;
      break;
    }
    const image = IMAGE_MIME.includes(file.type);
    const limit = image ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
    if (!file.size) {
      promptError.value = `${file.name || "文件"} 是空文件，已跳过`;
      continue;
    }
    if (file.size > limit) {
      promptError.value = `${file.name || "文件"} 超过 ${formatBytes(limit)}，已跳过`;
      continue;
    }
    homeUploading.value += 1;
    try {
      const attachment = await uploadChatAttachment(file);
      homeAttachments.value = [...homeAttachments.value, attachment];
      promptError.value = "";
    } catch (err) {
      promptError.value = `${file.name || "文件"} 上传失败：${errMsg(err)}`;
    } finally {
      homeUploading.value = Math.max(0, homeUploading.value - 1);
    }
    if (homeAttachments.value.length >= MAX_ATTACHMENTS) break;
  }
}

function removeHomeAttachment(id: string) {
  homeAttachments.value = homeAttachments.value.filter((item) => item.id !== id);
}
const products = ref<ProductSummary[]>([]);
const lastChat = ref<LastProductChat | null>(null);
const templates = ref<ProductTemplate[]>([]);
const activeTemplateId = ref<number | null>(null);
const activeTemplateName = ref("");
const selectedTemplate = ref<ProductTemplate | null>(null);
const templateCategory = ref("");
const templateQuery = ref("");
const templateSort = ref<"recommended" | "newest" | "popular">("recommended");
const templateCategories = computed(() => {
  const seen = new Set<string>();
  const list: Array<{ value: string; label: string }> = [];
  for (const item of templates.value) {
    const value = String(item.category ?? "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    list.push({ value, label: templateCategoryLabel(value) });
  }
  return list;
});
const filteredTemplates = computed(() => {
  const query = templateQuery.value.trim().toLowerCase();
  const list = templates.value.filter((item) => {
    if (templateCategory.value && item.category !== templateCategory.value) {
      return false;
    }
    if (!query) return true;
    const haystack = [
      item.name,
      item.description,
      item.category_label,
      ...(item.tags_json || []),
      ...(item.capabilities_json || []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
  const quality = (item: ProductTemplate) =>
    Number(item.success_count || 0) * 3 + Number(item.product_count || 0) * 2;
  return [...list].sort((a, b) => {
    if (templateSort.value === "newest") {
      return String(b.published_at || b.updated_at || "").localeCompare(
        String(a.published_at || a.updated_at || ""),
      );
    }
    if (templateSort.value === "popular") {
      return (
        Number(b.product_count || 0) - Number(a.product_count || 0) ||
        Number(b.success_count || 0) - Number(a.success_count || 0)
      );
    }
    return quality(b) - quality(a) || (a.sort_order ?? 0) - (b.sort_order ?? 0);
  });
});
const recommendedTemplateId = computed(() => {
  return (
    [...templates.value]
      .filter((item) => Number(item.product_count || 0) > 0)
      .sort(
        (a, b) =>
          Number(b.success_count || 0) - Number(a.success_count || 0) ||
          Number(b.product_count || 0) - Number(a.product_count || 0),
      )[0]?.id || null
  );
});

const productScope = ref<"active" | "archived">("active");
const productKeyword = ref("");
const productTotal = ref(0);
const productPage = ref(1);
const productPageSize = 9;
const productLoading = ref(false);
const productError = ref("");
const productCounts = ref({ active: 0, archived: 0 });
let productSearchTimer: ReturnType<typeof setTimeout> | null = null;
let productRequestId = 0;

async function fetchProductPage(page: number, append = false): Promise<void> {
  if (!auth.token) return;
  const requestId = ++productRequestId;
  productLoading.value = true;
  productError.value = "";
  try {
    const data = await listProductPage({
      page,
      pageSize: productPageSize,
      keyword: productKeyword.value.trim(),
      status: productScope.value,
    });
    if (requestId !== productRequestId) return;
    products.value = append ? [...products.value, ...data.items] : data.items;
    productTotal.value = data.total;
    productCounts.value = data.counts;
    productPage.value = data.page;
  } catch (e) {
    if (requestId === productRequestId) productError.value = errMsg(e);
  } finally {
    if (requestId === productRequestId) productLoading.value = false;
  }
}

function loadProducts(reset = false): Promise<void> {
  return reset
    ? fetchProductPage(1, false)
    : fetchProductPage(productPage.value + 1, true);
}

function reloadProducts(): Promise<void> {
  return fetchProductPage(productPage.value, false);
}

async function loadRecentProducts(): Promise<void> {
  try {
    lastChat.value = await getLastProductChat();
  } catch {
    lastChat.value = null;
  }
}

function onProductSearch(): void {
  if (productSearchTimer) clearTimeout(productSearchTimer);
  productSearchTimer = setTimeout(() => void fetchProductPage(1, false), 300);
}

function switchProductScope(scope: "active" | "archived"): void {
  if (productScope.value === scope) return;
  productScope.value = scope;
  products.value = [];
  productTotal.value = 0;
  productPage.value = 1;
  void fetchProductPage(1, false);
}

type ProductAction = "archive" | "delete";

const productAction = ref<ProductAction | null>(null);
const productActionTarget = ref<ProductSummary | null>(null);
const productActionBusy = ref(false);

function openArchiveConfirm(product: ProductSummary): void {
  productAction.value = "archive";
  productActionTarget.value = product;
}

function openDeleteConfirm(product: ProductSummary): void {
  productAction.value = "delete";
  productActionTarget.value = product;
}

function closeProductAction(): void {
  if (productActionBusy.value) return;
  productAction.value = null;
  productActionTarget.value = null;
}

async function confirmProductAction(): Promise<void> {
  const target = productActionTarget.value;
  const action = productAction.value;
  if (!target || !action || productActionBusy.value) return;
  productActionBusy.value = true;
  try {
    if (action === "delete") {
      await deleteProduct(target.id);
      await loadRecentProducts();
      if (products.value.length === 1 && productPage.value > 1) {
        productPage.value -= 1;
      }
      await reloadProducts();
    } else {
      await archiveProduct(target.id);
      await Promise.all([loadRecentProducts(), reloadAfterChange()]);
    }
  } catch (e) {
    productError.value = errMsg(e);
  } finally {
    productActionBusy.value = false;
    productAction.value = null;
    productActionTarget.value = null;
  }
}

async function restoreProductCard(product: ProductSummary): Promise<void> {
  try {
    await restoreProduct(product.id);
    await Promise.all([loadRecentProducts(), reloadAfterChange()]);
  } catch (e) {
    productError.value = errMsg(e);
  }
}

async function reloadAfterChange(): Promise<void> {
  if (products.value.length <= 1 && productPage.value > 1) {
    productPage.value -= 1;
  }
  await reloadProducts();
}

async function loadTemplates() {
  try {
    templates.value = await listProductTemplates();
  } catch {
    templates.value = [];
  }
}

function formatDate(value: string): string {
  return value ? value.slice(0, 10) : "";
}

async function loadHomeData() {
  if (!auth.token) return;
  try {
    await auth.loadMe();
  } catch {
    auth.clear();
    return;
  }
  await Promise.all([loadRecentProducts(), fetchProductPage(1, false)]);
}

async function startBuild() {
  const text = prompt.value.trim();
  if (!auth.token) {
    // 未登录不允许直接提交需求；带着草稿去登录，回到首页后自动继续构建
    if (text) {
      saveProductDraft({
        prompt: text,
        name: activeTemplateName.value || deriveProductName(text),
        brief: text,
        autoSend: true,
        templateId: activeTemplateId.value ? String(activeTemplateId.value) : undefined,
      });
    }
    await router.push({
      name: "login",
      query: text ? { redirect: "/?compose=1" } : undefined,
    });
    return;
  }
  if (!text) {
    promptError.value = "先描述一下你想做的产品";
    await nextTick();
    promptEl.value?.focus();
    return;
  }
  if (homeUploading.value > 0) {
    promptError.value = "附件还在上传，请稍候";
    return;
  }
  if (building.value) return;
  building.value = true;
  promptError.value = "";
  try {
    const product = await createProduct({
      name: activeTemplateName.value || deriveProductName(text),
      brief: text,
      templateId: activeTemplateId.value,
    });
    let conversationId: number | undefined;
    try {
      const conversation = await createConversation(product.id);
      conversationId = conversation.id;
    } catch {
      // 会话创建失败时由产品对话页在发送首条消息时重试
    }
    saveProductDraft({
      prompt: text,
      productId: product.id,
      conversationId,
      name: product.name,
      brief: text,
      autoSend: true,
      templateId: activeTemplateId.value ? String(activeTemplateId.value) : undefined,
      attachments: homeAttachments.value.length ? [...homeAttachments.value] : undefined,
    });
    await router.push({
      name: "product-chat",
      params: { id: product.id },
      query: conversationId
        ? { conversationId: String(conversationId) }
        : undefined,
    });
  } catch (e) {
    promptError.value = errMsg(e) || "创建产品失败，请稍后重试";
  } finally {
    building.value = false;
  }
}

async function resumePendingBuild() {
  if (route.query.compose !== "1") return;
  const query = { ...route.query };
  delete query.compose;
  await router.replace({ query });
  const draft = takeProductDraft();
  if (!draft || !auth.token) return;
  prompt.value = draft.prompt;
  activeTemplateId.value = draft.templateId ? Number(draft.templateId) : null;
  activeTemplateName.value = draft.templateId ? draft.name || "" : "";
  await startBuild();
}

function onPromptKeydown(event: KeyboardEvent) {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  void startBuild();
}

function templatePrompt(template: ProductTemplate): string {
  const parts = [template.prompt];
  const brief = template.brief_json;
  if (brief && typeof brief === "object" && Object.keys(brief).length) {
    parts.push(`结构化默认要求：\n${JSON.stringify(brief, null, 2)}`);
  }
  if (Array.isArray(template.deliverables_json) && template.deliverables_json.length) {
    parts.push(`期望交付物：${template.deliverables_json.map(String).join("、")}`);
  }
  return parts.join("\n\n");
}

function openTemplateDetail(template: ProductTemplate) {
  selectedTemplate.value = template;
}

function closeTemplateDetail() {
  selectedTemplate.value = null;
}

function useTemplate(template: ProductTemplate) {
  if (!auth.token) {
    void router.push({ name: "login" });
    return;
  }
  activeTemplateId.value = template.id;
  activeTemplateName.value = template.name;
  prompt.value = templatePrompt(template);
  promptError.value = "";
  closeTemplateDetail();
  nextTick(() => {
    promptEl.value?.focus();
    promptEl.value?.scrollIntoView({ behavior: "smooth", block: "center" });
  });
}

function templateScopeLabel(template: ProductTemplate): string {
  if (template.scope === "software") return "软件";
  if (template.scope === "hardware") return "硬件";
  return "软硬结合";
}

function templateDifficultyLabel(template: ProductTemplate): string {
  if (template.difficulty === "advanced") return "专业";
  if (template.difficulty === "intermediate") return "进阶";
  return "入门";
}

function templateReferenceLabel(template: ProductTemplate): string {
  return template.reference_mode === "kicad_project" ? "本地 KiCad 参考" : "AI 生成参考";
}

function templateDeliverableCount(template: ProductTemplate): number {
  return Array.isArray(template.deliverables_json)
    ? template.deliverables_json.length
    : 0;
}

function startTemplate(template: ProductTemplate) {
  if (!auth.token) {
    saveProductDraft({
      prompt: templatePrompt(template),
      name: template.name,
      brief: templatePrompt(template),
      autoSend: true,
      templateId: String(template.id),
    });
    void router.push({
      name: "login",
      query: { redirect: "/?compose=1" },
    });
    return;
  }
  useTemplate(template);
  void startBuild();
}

function openProduct(id: number) {
  router.push({ name: "product", params: { id } });
}

function continueLast() {
  const last = lastChat.value;
  if (last) router.push({ name: "product-chat", params: { id: last.id }, query: { conversationId: last.conversationId } });
}
function goLogin() {
  router.push({ name: "login" });
}

onMounted(() => {
  void loadTemplates();
  void loadHomeData();
  void resumePendingBuild();
});
</script>

<template>
  <div class="home-page">
    <div class="home-ambient" aria-hidden="true"></div>

    <header class="home-nav">
      <div class="home-nav-inner">
        <router-link class="home-brand" :to="{ name: 'home' }" aria-label="返回首页">
          <PlatformBrand subtitle="AI创作产品平台" />
        </router-link>

        <div class="home-nav-actions">
          <button
            class="home-icon-btn"
            type="button"
            :aria-label="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
            :title="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
            @click="theme.toggle()"
          >
            <svg v-if="theme.isDark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="4"></circle>
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
            </svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"></path>
            </svg>
          </button>

          <template v-if="auth.token">
            <!-- <router-link class="home-btn home-btn-ghost home-devices-link" :to="{ name: 'devices' }">
              我的设备
            </router-link> -->
            <router-link class="home-btn home-btn-ghost home-devices-link" :to="{ name: 'help' }">
              使用说明
            </router-link>
            <UserMenu />
          </template>
        </div>
      </div>
    </header>

    <main class="home-main">
      <section class="home-hero">
        <div class="home-hero-inner">
          <!-- <div class="home-eyebrow">
            <span class="home-pulse"></span>
            AI NATIVE · 从想法到产品
          </div> -->

          <h1 class="home-title">
            描述你的产品，<br />
            让 AI 从<span class="home-grad">想法</span>走到<span class="home-grad-alt">现实</span>
          </h1>

          <p class="home-lede">
            固件、电路、结构在同一个产品空间里协同推进。
          </p>

          <div class="home-prompt-card">
            <template v-if="auth.token">
              <textarea
                ref="promptEl"
                v-model="prompt"
                class="home-prompt-input"
                rows="4"
                placeholder="例如：做一个桌面温湿度计，OLED 显示，超过阈值时蜂鸣器报警……"
                @input="promptError = ''"
                @keydown="onPromptKeydown"
              ></textarea>
              <!-- 首页也能带附件：先在首页上传，随首条消息一起带到对话页 -->
              <div v-if="homeAttachments.length" class="home-prompt-attachments">
                <div
                  v-for="file in homeAttachments"
                  :key="file.id"
                  class="attachment-chip"
                  :class="file.kind"
                  :title="file.name"
                >
                  <img
                    v-if="file.kind === 'image'"
                    class="attachment-thumb"
                    :src="file.url"
                    :alt="file.name"
                  />
                  <span v-else class="attachment-file">
                    <span class="attachment-file-name">{{ file.name }}</span>
                    <span class="attachment-file-size">{{ formatBytes(file.size) }}</span>
                  </span>
                  <button
                    class="attachment-remove"
                    type="button"
                    :aria-label="`移除 ${file.name}`"
                    @click.stop="removeHomeAttachment(file.id)"
                  >
                    ×
                  </button>
                </div>
              </div>
              <div class="home-prompt-bar">
                <div class="home-prompt-tools">
                  <button
                    class="home-prompt-attach"
                    type="button"
                    title="上传图片或文件"
                    aria-label="上传图片或文件"
                    :disabled="building || homeAttachments.length >= MAX_ATTACHMENTS"
                    @click="pickHomeFiles"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 5v14M5 12h14"></path>
                    </svg>
                  </button>
                  <input
                    ref="homeFileInputEl"
                    type="file"
                    multiple
                    hidden
                    @change="onHomeFileChange"
                  />
                  <span v-if="homeUploading" class="home-prompt-uploading">上传中…</span>
                </div>
                <button
                  class="home-btn home-btn-primary home-prompt-submit"
                  type="button"
                  :disabled="!prompt.trim() || building || homeUploading > 0"
                  @click="startBuild"
                >
                  {{ building ? "创建中…" : "开始构建" }}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 12h14"></path>
                    <path d="m13 6 6 6-6 6"></path>
                  </svg>
                </button>
              </div>
            </template>

            <div v-else class="home-prompt-gate">
              <div class="home-prompt-gate-glow" aria-hidden="true"></div>
              <div class="home-prompt-gate-copy">
                <span class="home-prompt-gate-badge">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M12 3.5 14 9l5.5 2-5.5 2L12 18.5 10 13l-5.5-2L10 9l2-5.5Z"></path>
                  </svg>
                  AI 构建
                </span>
                <strong>登录后开始构建你的产品</strong>
              </div>
              <div class="home-prompt-gate-actions">
                <button class="home-btn home-btn-primary" type="button" @click="goLogin">
                  登录 / 注册
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 12h14"></path>
                    <path d="m13 6 6 6-6 6"></path>
                  </svg>
                </button>
              </div>
            </div>
          </div>

          <div class="home-prompt-hint">
            <!-- <span>AI 会自动判断需要固件、电路还是结构</span> -->
            <button v-if="lastChat" class="home-continue" :title="lastChat.name" type="button" @click="continueLast">
              继续上次 · {{ lastChat.name }} →
            </button>
          </div>

          <!-- <div class="home-meta">
            <span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m5 12 4 4L19 6"></path>
              </svg>
              对话式需求拆解
            </span>
            <span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m5 12 4 4L19 6"></path>
              </svg>
              固件与电路协同
            </span>
            <span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m5 12 4 4L19 6"></path>
              </svg>
              产物可追溯交付
            </span>
          </div> -->
        </div>
      </section>

      <section
        v-if="
          auth.token &&
          (productCounts.active + productCounts.archived > 0 ||
            productKeyword ||
            productScope === 'archived')
        "
        id="products"
        class="home-products"
      >
        <div class="home-section-head home-products-head">
          <div>
            <h2>我的产品</h2>
            <p class="home-products-sub">
              {{ productCounts.active }} 个进行中 · {{ productCounts.archived }} 个已归档
            </p>
          </div>
          <div class="home-product-tools">
            <div class="home-product-tabs" role="tablist" aria-label="产品状态">
              <button
                type="button"
                role="tab"
                :aria-selected="productScope === 'active'"
                :class="{ active: productScope === 'active' }"
                @click="switchProductScope('active')"
              >
                进行中
                <span>{{ productCounts.active }}</span>
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="productScope === 'archived'"
                :class="{ active: productScope === 'archived' }"
                @click="switchProductScope('archived')"
              >
                已归档
                <span>{{ productCounts.archived }}</span>
              </button>
            </div>
            <input
              v-model="productKeyword"
              class="home-product-search"
              type="search"
              placeholder="搜索产品名称或简报…"
              aria-label="搜索产品"
              @input="onProductSearch"
            />
          </div>
        </div>

        <p v-if="productLoading && !products.length" class="home-product-state">正在加载产品…</p>
        <p v-else-if="productError" class="home-product-state is-error">{{ productError }}</p>
        <p v-else-if="!products.length" class="home-product-state">
          {{
            productKeyword
              ? "没有匹配的产品，换个关键词试试。"
              : productScope === "archived"
                ? "还没有归档的产品。"
                : "还没有产品，从上方输入框开始第一个吧。"
          }}
        </p>

        <div v-else class="home-product-grid">
          <article
            v-for="product in products"
            :key="product.id"
            class="home-product-card"
            :class="{ 'is-archived': product.status === 'archived' }"
            role="button"
            tabindex="0"
            @click="openProduct(product.id)"
            @keydown.enter.self.prevent="openProduct(product.id)"
          >
            <div class="home-product-cover" :style="{ '--cover-hue': String(165 + product.id * 37 % 115) }">
              <img v-if="product.cover_url" :src="product.cover_url" :alt="`${product.name} 封面图`" loading="lazy" />
            </div>
            <div class="home-product-top">
              <span class="home-product-date">{{ formatDate(product.updated_at) }}</span>
              <span v-if="product.status === 'archived'" class="home-product-badge">已归档</span>
              <div class="home-product-actions" @click.stop>
                <button
                  v-if="product.status === 'active'"
                  class="home-product-action"
                  type="button"
                  @click.stop="openArchiveConfirm(product)"
                >
                  归档
                </button>
                <template v-else>
                  <button
                    class="home-product-action"
                    type="button"
                    @click.stop="restoreProductCard(product)"
                  >
                    恢复
                  </button>
                  <button
                    class="home-product-action is-danger"
                    type="button"
                    @click.stop="openDeleteConfirm(product)"
                  >
                    删除
                  </button>
                </template>
              </div>
            </div>
            <strong :title="product.name">{{ product.name }}</strong>
            <p>{{ product.brief || "还没有产品简报，进入产品空间继续补充。" }}</p>
            <div class="home-product-meta">
              <span>{{ product.conversation_count }} 个对话 · {{ product.hardware_count }} 个硬件设计 · {{ product.eda_count }} 个工程问答</span>
              <span aria-hidden="true">→</span>
            </div>
          </article>
        </div>

        <div v-if="products.length < productTotal" class="home-product-more">
          <button type="button" :disabled="productLoading" @click="loadProducts(false)">
            {{ productLoading ? "加载中…" : "加载更多（" + products.length + "/" + productTotal + "）" }}
          </button>
        </div>
      </section>

      <section v-if="templates.length" class="home-templates">
        <div class="home-section-head">
          <div>
            <!-- <span class="home-kicker">START FROM A TEMPLATE</span> -->
            <h2>从模板开始</h2>
          </div>
          <div class="home-template-tools">
            <input
              v-model="templateQuery"
              class="home-template-search"
              type="search"
              placeholder="搜索名称、能力或标签"
              aria-label="搜索模板"
            />
            <select v-model="templateSort" class="home-template-sort" aria-label="模板排序">
              <option value="recommended">推荐</option>
              <option value="newest">最新</option>
              <option value="popular">最热</option>
            </select>
          </div>
        </div>
        <div v-if="templateCategories.length" class="home-template-filters">
          <button
            type="button"
            :class="{ active: !templateCategory }"
            @click="templateCategory = ''"
          >
            全部
          </button>
          <button
            v-for="category in templateCategories"
            :key="category.value"
            type="button"
            :class="{ active: templateCategory === category.value }"
            @click="templateCategory = category.value"
          >
            {{ category.label }}
          </button>
        </div>
        <div class="home-template-grid">
          <div
            v-for="template in filteredTemplates"
            :key="template.id"
            class="home-template-card"
            :class="{ 'has-cover': Boolean(template.cover_url) }"
            @click="openTemplateDetail(template)"
          >
            <span
              v-if="template.cover_url"
              class="home-template-cover"
              :style="{ backgroundImage: `url(${template.cover_url})` }"
              aria-hidden="true"
            ></span>
            <span v-if="!template.cover_url" class="home-template-icon" aria-hidden="true">{{ template.icon }}</span>
            <span class="home-template-body">
              <strong>
                {{ template.name }}
                <span v-if="recommendedTemplateId === template.id" class="home-template-recommend">
                  推荐
                </span>
              </strong>
              <span class="home-template-desc">{{ template.description }}</span>
              <span class="home-template-desc" style="font-size: 11px; opacity: 0.72">
                {{ templateScopeLabel(template) }} · {{ templateDifficultyLabel(template) }}
                · {{ templateReferenceLabel(template) }}
                <template v-if="templateDeliverableCount(template)">
                  · {{ templateDeliverableCount(template) }} 项交付
                </template>
                <template v-if="template.category">
                  · {{ templateCategoryLabel(template.category) }}
                </template>
              </span>
              <span
                v-if="Number(template.product_count || 0) > 0"
                class="home-template-proof"
              >
                已被用来创建 {{ template.product_count }} 个产品
                <template v-if="Number(template.success_count || 0) > 0">
                  · {{ template.success_count }} 个已跑通
                </template>
              </span>
            </span>
            <span class="home-template-foot">
              <span v-if="template.tag" class="home-template-tag">{{ template.tag }}</span>
              <span v-else class="home-template-tag">产品模板</span>
              <button
                class="home-template-use"
                type="button"
                @click.stop="startTemplate(template)"
              >
                {{ auth.token ? "→" : "登录后使用 →" }}
              </button>
            </span>
          </div>
        </div>
        <p v-if="!filteredTemplates.length" class="home-template-empty">
          没有匹配的模板，换个关键词或分类试试。
        </p>
      </section>

      <div
        v-if="selectedTemplate"
        class="home-template-detail-mask"
        @click.self="closeTemplateDetail"
      >
        <article class="home-template-detail">
          <div
            v-if="selectedTemplate.cover_url"
            class="home-template-detail-cover"
            :style="{ backgroundImage: `url(${selectedTemplate.cover_url})` }"
            aria-hidden="true"
          ></div>
          <header class="home-template-detail-head">
            <span v-if="!selectedTemplate.cover_url" class="home-template-detail-icon">{{ selectedTemplate.icon }}</span>
            <div>
              <strong>{{ selectedTemplate.name }}</strong>
              <div class="home-template-detail-meta">
                <span>{{ templateScopeLabel(selectedTemplate) }}</span>
                <span>{{ templateDifficultyLabel(selectedTemplate) }}</span>
                <span v-if="selectedTemplate.product_family">
                  {{ selectedTemplate.product_family }}
                </span>
                <span>{{ templateReferenceLabel(selectedTemplate) }}</span>
                <span>v{{ selectedTemplate.version }}</span>
              </div>
            </div>
            <button
              class="home-template-detail-close"
              type="button"
              aria-label="关闭"
              @click="closeTemplateDetail"
            >
              ×
            </button>
          </header>

          <p class="home-template-detail-desc">{{ selectedTemplate.description }}</p>

          <div
            v-if="selectedTemplate.highlights_json?.length"
            class="home-template-detail-block"
          >
            <strong>亮点</strong>
            <ul>
              <li v-for="(item, index) in selectedTemplate.highlights_json" :key="index">
                {{ item }}
              </li>
            </ul>
          </div>

          <div v-if="selectedTemplate.capabilities_json?.length" class="home-template-detail-block">
            <strong>能力</strong>
            <div class="home-template-detail-tags">
              <span v-for="cap in selectedTemplate.capabilities_json" :key="cap">{{ cap }}</span>
            </div>
          </div>

          <div
            v-if="selectedTemplate.deliverables_json?.length"
            class="home-template-detail-block"
          >
            <strong>交付物</strong>
            <ul>
              <li v-for="(item, index) in selectedTemplate.deliverables_json" :key="index">
                {{ typeof item === "string" ? item : JSON.stringify(item) }}
              </li>
            </ul>
          </div>

          <div class="home-template-detail-block">
            <strong>模板需求</strong>
            <p>{{ selectedTemplate.prompt }}</p>
          </div>

          <div
            v-if="selectedTemplate.acceptance_json?.length"
            class="home-template-detail-block"
          >
            <strong>验收标准</strong>
            <ul>
              <li v-for="(item, index) in selectedTemplate.acceptance_json" :key="index">
                {{ item }}
              </li>
            </ul>
          </div>

          <details
            v-if="selectedTemplate.faq_json?.length"
            class="home-template-detail-faq"
          >
            <summary>常见问题（{{ selectedTemplate.faq_json.length }}）</summary>
            <div v-for="item in selectedTemplate.faq_json" :key="item.q" class="home-template-detail-faq-row">
              <strong>{{ item.q }}</strong>
              <p>{{ item.a }}</p>
            </div>
          </details>

          <div class="home-template-detail-actions">
            <button type="button" class="home-btn home-btn-ghost" @click="useTemplate(selectedTemplate)">
              填入需求
            </button>
            <router-link
              class="home-btn home-btn-ghost"
              :to="{ name: 'template-detail', params: { id: selectedTemplate.id } }"
              @click="closeTemplateDetail"
            >
              查看详情
            </router-link>
            <button type="button" class="home-btn home-btn-primary" @click="startTemplate(selectedTemplate)">
              {{ auth.token ? "用此模板创建 →" : "登录后使用 →" }}
            </button>
          </div>
        </article>
      </div>
    </main>

    <footer class="home-footer">
      <span>{{ branding.name }} · AI创作产品平台</span>
      <span>© 2026 机芯智能</span>
    </footer>

    <div
      v-if="productActionTarget"
      class="home-confirm-overlay"
      @click.self="closeProductAction"
    >
      <div
        class="home-confirm"
        role="dialog"
        aria-modal="true"
        :aria-label="productAction === 'delete' ? '删除产品' : '归档产品'"
      >
        <span
          class="home-confirm-icon"
          :class="{ 'is-danger': productAction === 'delete' }"
          aria-hidden="true"
        >
          <svg
            v-if="productAction === 'delete'"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M4 7h16"></path>
            <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
            <path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"></path>
            <path d="M10 11v6"></path>
            <path d="M14 11v6"></path>
          </svg>
          <svg
            v-else
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M4 7h16"></path>
            <path d="M5 7v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V7"></path>
            <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
            <path d="M10 12h4"></path>
          </svg>
        </span>

        <h3>{{ productAction === "delete" ? "永久删除这个产品？" : "归档这个产品？" }}</h3>
        <p class="home-confirm-text">
          <template v-if="productAction === 'delete'">
            「{{ productActionTarget.name }}」会被永久删除，操作不可恢复。
          </template>
          <template v-else>
            「{{ productActionTarget.name }}」归档后不会出现在首页产品列表，可随时恢复。
          </template>
        </p>

        <ul class="home-confirm-list">
          <template v-if="productAction === 'delete'">
            <li>产品下的对话、硬件设计和固件都会保留</li>
            <li>这些内容会解除与产品的归属关系</li>
            <li>产品条目本身不可恢复</li>
          </template>
          <template v-else>
            <li>已有对话和硬件设计全部保留</li>
            <li>可在「已归档」中找回并恢复</li>
          </template>
        </ul>

        <div class="home-confirm-actions">
          <button
            class="home-confirm-btn is-ghost"
            type="button"
            :disabled="productActionBusy"
            @click="closeProductAction"
          >
            取消
          </button>
          <button
            class="home-confirm-btn is-danger"
            type="button"
            :disabled="productActionBusy"
            @click="confirmProductAction"
          >
            {{
              productActionBusy
                ? "处理中…"
                : productAction === "delete"
                  ? "永久删除"
                  : "确认归档"
            }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
