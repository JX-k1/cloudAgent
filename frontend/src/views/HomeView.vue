<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { createProduct } from "@/api/products";
import { createConversation } from "@/api/conversations";
import { errMsg } from "@/api/client";
import { uploadChatAttachment } from "@/api/chatAttachments";
import { listProductTemplates } from "@/api/productTemplates";
import PlatformBrand from "@/components/PlatformBrand.vue";
import ShowcaseArt from "@/components/ShowcaseArt.vue";
import UserMenu from "@/components/UserMenu.vue";
import { useAuthStore } from "@/stores/auth";
import { useBrandingStore } from "@/stores/branding";
import { useThemeStore } from "@/stores/theme";
import {
  deriveProductName,
  saveProductDraft,
  takeProductDraft,
} from "@/utils/productDraft";
import { templateArtVariant } from "@/utils/templateArt";
import type { ChatAttachment, ProductTemplate } from "@/types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const theme = useThemeStore();
const branding = useBrandingStore();

const prompt = ref("");
const promptEl = ref<HTMLTextAreaElement | null>(null);
const promptCardEl = ref<HTMLElement | null>(null);
const promptError = ref("");
const building = ref(false);

interface ShowcaseItem {
  key: string;
  title: string;
  tag: string;
  description: string;
  prompt: string;
  art: string;
  cover?: string | null;
  template?: ProductTemplate;
}

const inspirationItems: ShowcaseItem[] = [
  {
    key: "idea-env",
    title: "桌面环境站",
    tag: "智能硬件",
    description: "温度、湿度、空气质量，一屏掌握。",
    art: "env",
    prompt:
      "做一个桌面环境站：OLED 显示温度、湿度和空气质量，超过阈值时蜂鸣器提醒，支持按键切换页面。",
  },
  {
    key: "idea-garden",
    title: "自动养护盆栽",
    tag: "植物养护",
    description: "检测土壤湿度，缺水时自动浇水。",
    art: "garden",
    prompt:
      "做一个自动养护盆栽：检测土壤湿度，低于阈值自动浇水，屏幕显示当前状态，并提醒我补充水箱。",
  },
  {
    key: "idea-robot",
    title: "AI 桌面伙伴",
    tag: "AI 伙伴",
    description: "会说话、有表情的桌面小机器人。",
    art: "robot",
    prompt:
      "做一个 AI 桌面伙伴机器人：支持语音对话和触摸互动，屏幕显示动态表情，可以转头和摆动手臂。",
  },
  {
    key: "idea-health",
    title: "智能健康提醒盒",
    tag: "健康关怀",
    description: "按时提醒服药，记录每一次完成。",
    art: "health",
    prompt:
      "做一个智能健康提醒盒：到点提醒服药，屏幕显示下次服药时间，按键确认后记录完成情况。",
  },
  {
    key: "idea-home",
    title: "全屋中控屏",
    tag: "智能家居",
    description: "灯光、空调、窗帘，一块屏统一控制。",
    art: "home",
    prompt:
      "做一个智能家居中控屏：触摸控制灯光、空调和窗帘，显示室内温湿度，并支持定时场景。",
  },
  {
    key: "idea-weather",
    title: "户外微型气象站",
    tag: "户外工具",
    description: "风速、雨量、温湿度，随身可查。",
    art: "outdoor",
    prompt:
      "做一个户外微型气象站：采集风速、雨量、温度和湿度，屏幕实时显示，并支持无线上报数据。",
  },
  {
    key: "idea-audio",
    title: "便携 AI 音箱",
    tag: "音频设备",
    description: "语音问答、音乐播放，装进口袋。",
    art: "audio",
    prompt:
      "做一个便携 AI 音箱：支持语音唤醒和对话、音乐播放，屏幕显示状态，电池供电并支持按键音量调节。",
  },
];

const templates = ref<ProductTemplate[]>([]);
const failedCovers = ref<Set<string>>(new Set());

// ── 首页输入框的附件（图片 / 文件）：上传后随首条消息一起带到对话页 ──
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const FILE_MAX_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 6;
const IMAGE_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const homeAttachments = ref<ChatAttachment[]>([]);
const homeUploading = ref(0);
const homeFileInputEl = ref<HTMLInputElement | null>(null);
const activeTemplateId = ref<number | null>(null);
const activeTemplateName = ref("");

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

function templateTimeLabel(template: ProductTemplate): string {
  const minutes = Number(template.estimated_minutes || 0);
  if (!minutes) return "";
  if (minutes < 60) return `约 ${minutes} 分钟`;
  const hours = minutes / 60;
  return `约 ${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
}

function templateDeliverableCount(template: ProductTemplate): number {
  return Array.isArray(template.deliverables_json) ? template.deliverables_json.length : 0;
}

const featuredTemplates = computed<ProductTemplate[]>(() =>
  templates.value.filter((template) => Number(template.featured ?? 1) === 1),
);

function templateOutputs(template: ProductTemplate): string[] {
  const deliverables = Array.isArray(template.deliverables_json)
    ? template.deliverables_json.map((item) => String(item)).filter(Boolean)
    : [];
  if (deliverables.length) return deliverables.slice(0, 4);
  const outputs = ["需求简报", "实现方案"];
  if (template.scope !== "software") outputs.push("电路与 PCB");
  if (template.scope !== "hardware") outputs.push("固件代码");
  outputs.push("交付清单");
  return outputs;
}

const showcaseItems = computed<ShowcaseItem[]>(() => {
  const featuredIds = new Set(featuredTemplates.value.map((template) => template.id));
  const fromTemplates: ShowcaseItem[] = templates.value
    .filter((template) => !featuredIds.has(template.id))
    .map((template) => ({
      key: `template-${template.id}`,
      title: template.name,
      tag: "现成模板",
      description: template.description || "现成的产品模板，填入后可以继续修改。",
      prompt: templatePrompt(template),
      art: templateArtVariant(template),
      cover: template.cover_url || null,
      template,
    }));
  return [...fromTemplates, ...inspirationItems];
});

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

async function loadTemplates() {
  try {
    const list = await listProductTemplates();
    templates.value = Array.isArray(list) ? list : [];
  } catch {
    templates.value = [];
  }
}

async function loadUser() {
  if (!auth.token) return;
  try {
    await auth.loadMe();
  } catch {
    auth.clear();
  }
}

async function startBuild() {
  const text = prompt.value.trim();
  if (!auth.token) {
    // 未登录不直接提交；带着草稿去登录，回到首页后自动继续构建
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

function applyStarterPrompt(text: string) {
  if (building.value) return;
  prompt.value = text;
  activeTemplateId.value = null;
  activeTemplateName.value = "";
  promptError.value = "";
  focusComposer();
}

function applyShowcase(item: ShowcaseItem) {
  if (building.value) return;
  if (item.template) {
    applyTemplate(item.template);
    return;
  } else {
    activeTemplateId.value = null;
    activeTemplateName.value = "";
    prompt.value = item.prompt;
  }
  promptError.value = "";
  focusComposer();
}

function applyTemplate(template: ProductTemplate) {
  if (building.value) return;
  activeTemplateId.value = template.id;
  activeTemplateName.value = template.name;
  prompt.value = templatePrompt(template);
  promptError.value = "";
  focusComposer();
}

function focusComposer() {
  promptCardEl.value?.scrollIntoView({ behavior: "smooth", block: "center" });
  nextTick(() => promptEl.value?.focus({ preventScroll: true }));
}

function markCoverFailed(key: string) {
  const next = new Set(failedCovers.value);
  next.add(key);
  failedCovers.value = next;
}

function goLogin() {
  void router.push({ name: "login" });
}

onMounted(() => {
  void loadTemplates();
  void loadUser();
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
          <router-link
            v-if="auth.token"
            class="home-my-products"
            :to="{ name: 'my-products' }"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"></path>
              <path d="m4.5 7.5 7.5 4.2 7.5-4.2"></path>
              <path d="M12 11.7V21"></path>
            </svg>
            <span>我的产品</span>
          </router-link>
          <router-link class="home-nav-link" :to="{ name: 'help' }">使用说明</router-link>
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

          <UserMenu v-if="auth.token" />
          <button v-else class="home-btn home-btn-ghost home-nav-login" type="button" @click="goLogin">
            登录 / 注册
          </button>
        </div>
      </div>
    </header>

    <main class="home-main">
      <section class="home-hero">
        <div class="home-hero-inner">
          <div class="home-hero-copy">
            <h1 class="home-title">
              想象无界<br />
              <span class="home-grad">产品有形</span>
            </h1>
            <p class="home-lede">
              从构想出发，AI 与你厘清需求、打磨方案，直至产品落地。
            </p>
            <div class="home-hero-actions">
              <button class="home-btn home-btn-primary home-btn-lg" type="button" @click="focusComposer">
                开始创建
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14"></path>
                  <path d="m13 6 6 6-6 6"></path>
                </svg>
              </button>
              <router-link
                v-if="auth.token"
                class="home-btn home-btn-lg home-btn-my-products"
                :to="{ name: 'my-products' }"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"></path>
                  <path d="m4.5 7.5 7.5 4.2 7.5-4.2"></path>
                  <path d="M12 11.7V21"></path>
                </svg>
                我的产品
              </router-link>
              <a v-else class="home-btn home-btn-ghost home-btn-lg" href="#showcase">
                看看能做什么
              </a>
            </div>
          </div>

          <div class="home-hero-demo">
            <figure class="home-demo-card">
              <div class="home-demo-chrome" aria-hidden="true">
                <span class="home-demo-dots"><i></i><i></i><i></i></span>
                <span class="home-demo-title">JXAgent · 操作演示</span>
                <span class="home-demo-time">15s</span>
              </div>
              <div class="home-demo-media">
                <img
                  class="home-demo-anim"
                  src="/home/demo.gif"
                  alt="操作演示：输入产品想法，AI 拆解需求，确认后生成软件固件与硬件设计结果"
                  width="1000"
                  height="640"
                />
                <img
                  class="home-demo-poster"
                  src="/home/demo-poster.webp"
                  alt="操作演示：输入产品想法，AI 拆解需求，确认后生成软件固件与硬件设计结果"
                  width="1000"
                  height="640"
                />
              </div>
            </figure>
          </div>
        </div>
      </section>

      <section id="create" class="home-create">
        <div class="home-create-inner">
          <div class="home-create-head">
            <h2>说说你想做什么</h2>
            <p v-if="!auth.token">先写下想法，登录后会自动接着创建。</p>
          </div>

          <section class="home-scope" aria-labelledby="home-scope-title">
            <div class="home-scope-head">
              <h2 id="home-scope-title">{{ branding.scope.title }}</h2>
              <p v-if="branding.scope.intro">{{ branding.scope.intro }}</p>
            </div>
            <div class="home-scope-grid">
              <article class="home-scope-card home-scope-card-can">
                <div class="home-scope-card-head">
                  <span class="home-scope-card-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="9"></circle>
                      <path d="m8.2 12.2 2.6 2.6 5-5.2"></path>
                    </svg>
                  </span>
                  <h3>能做什么</h3>
                </div>
                <ul class="home-scope-list">
                  <li v-for="(item, index) in branding.scope.can" :key="`can-${index}`">
                    <span>{{ item }}</span>
                  </li>
                </ul>
              </article>
              <article class="home-scope-card home-scope-card-cannot">
                <div class="home-scope-card-head">
                  <span class="home-scope-card-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="9"></circle>
                      <path d="M8 12h8"></path>
                    </svg>
                  </span>
                  <h3>不能做什么</h3>
                </div>
                <ul class="home-scope-list">
                  <li v-for="(item, index) in branding.scope.cannot" :key="`cannot-${index}`">
                    <span>{{ item }}</span>
                  </li>
                </ul>
              </article>
            </div>
          </section>

          <div ref="promptCardEl" class="home-prompt-card">
            <div class="home-prompt-head">
              <span class="home-prompt-head-label">
                <span class="home-prompt-spark" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M12 3.5 14 9l5.5 2-5.5 2L12 18.5 10 13l-5.5-2L10 9l2-5.5Z"></path>
                  </svg>
                </span>
                {{ auth.token ? "新建产品" : "开始创建" }}
              </span>
            </div>

            <textarea
              ref="promptEl"
              v-model="prompt"
              class="home-prompt-input"
              rows="2"
              aria-label="描述你想做的产品"
              placeholder="例如：做一个桌面温湿度计，OLED 显示，超过阈值时蜂鸣器报警……"
              @input="promptError = ''"
              @keydown="onPromptKeydown"
            ></textarea>

            <!-- 首页也能带附件：先在首页上传，随首条消息一起带到对话页 -->
            <div v-if="auth.token && homeAttachments.length" class="home-prompt-attachments">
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

            <p v-if="promptError" class="home-prompt-error" role="alert">{{ promptError }}</p>

            <div class="home-prompt-bar">
              <div class="home-prompt-tools">
                <button
                  v-if="auth.token"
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
                  v-if="auth.token"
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
                :disabled="building || homeUploading > 0 || (Boolean(auth.token) && !prompt.trim())"
                @click="startBuild"
              >
                {{
                  building
                    ? "创建中…"
                    : auth.token
                      ? "开始构建"
                      : prompt.trim()
                        ? "登录并开始构建"
                        : "登录 / 注册"
                }}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14"></path>
                  <path d="m13 6 6 6-6 6"></path>
                </svg>
              </button>
            </div>
          </div>

          <div v-if="branding.homeStarterIdeas.length" class="home-create-ideas">
            <span>试试：</span>
            <button
              v-for="(idea, index) in branding.homeStarterIdeas"
              :key="`${index}-${idea.label}`"
              type="button"
              :title="idea.prompt"
              @click="applyStarterPrompt(idea.prompt)"
            >
              {{ idea.label }}
            </button>
          </div>
        </div>
      </section>

      <section id="showcase" class="home-template-band">
        <div class="home-showcase">
        <div class="home-showcase-head">
          <div>
            <h2>{{ featuredTemplates.length ? "产品模板" : "产品灵感" }}</h2>
          </div>
        </div>

        <div
          v-if="featuredTemplates.length"
          class="home-featured-grid"
          :class="{ 'is-multi': featuredTemplates.length > 1 }"
        >
          <article
            v-for="tpl in featuredTemplates"
            :key="tpl.id"
            class="home-template-spotlight"
          >
            <div class="home-template-spotlight-cover">
              <ShowcaseArt :variant="templateArtVariant(tpl)" />
              <img
                v-if="tpl.cover_url && !failedCovers.has(`template-${tpl.id}`)"
                :src="tpl.cover_url"
                :alt="tpl.name"
                loading="eager"
                @error="markCoverFailed(`template-${tpl.id}`)"
              />
              <span class="home-template-spotlight-badge">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 3.5 14 9l5.5 2-5.5 2L12 18.5 10 13l-5.5-2L10 9l2-5.5Z"></path>
                </svg>
                精选模板
              </span>
              <span
                v-if="Number(tpl.product_count || 0) > 0"
                class="home-template-spotlight-proof"
              >
                {{ tpl.product_count }} 个产品已从这里开始
              </span>
            </div>

            <div class="home-template-spotlight-body">
              <div class="home-template-spotlight-eyebrow">
                <span class="home-template-spotlight-tag">
                  {{ tpl.tag || "可复用产品模板" }}
                </span>
                <span class="home-template-spotlight-version">v{{ tpl.version }}</span>
              </div>

              <h3>{{ tpl.name }}</h3>
              <p class="home-template-spotlight-desc">{{ tpl.description }}</p>

              <div class="home-template-spotlight-meta">
                <span>{{ templateScopeLabel(tpl) }}</span>
                <span>{{ templateDifficultyLabel(tpl) }}</span>
                <span v-if="templateTimeLabel(tpl)">
                  {{ templateTimeLabel(tpl) }}
                </span>
                <span v-if="templateDeliverableCount(tpl)">
                  {{ templateDeliverableCount(tpl) }} 项交付
                </span>
              </div>

              <div
                v-if="templateOutputs(tpl).length"
                class="home-template-spotlight-outputs"
              >
                <span class="home-template-spotlight-outputs-label">模板可获得</span>
                <div class="home-template-spotlight-outputs-list">
                  <span v-for="output in templateOutputs(tpl)" :key="output">
                    {{ output }}
                  </span>
                </div>
              </div>

              <div class="home-template-spotlight-actions">
                <router-link
                  class="home-template-cta-primary"
                  :to="{ name: 'template-detail', params: { id: tpl.id } }"
                >
                  查看详情
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M5 12h14"></path>
                    <path d="m13 6 6 6-6 6"></path>
                  </svg>
                </router-link>
              </div>
            </div>
          </article>
        </div>

        <template v-if="showcaseItems.length">
          <div v-if="featuredTemplates.length" class="home-showcase-subhead">
            <h3>更多产品灵感</h3>
          </div>

          <div class="home-showcase-grid">
            <button
              v-for="item in showcaseItems"
              :key="item.key"
              class="home-showcase-card"
              type="button"
              :aria-label="`用「${item.title}」这个灵感开始`"
              @click="applyShowcase(item)"
            >
              <span class="home-showcase-art">
                <img
                  v-if="item.cover && !failedCovers.has(item.key)"
                  :src="item.cover"
                  :alt="item.title"
                  loading="lazy"
                  @error="markCoverFailed(item.key)"
                />
                <ShowcaseArt v-else :variant="item.art" />
                <span class="home-showcase-tag">{{ item.tag }}</span>
              </span>
              <span class="home-showcase-body">
                <strong>{{ item.title }}</strong>
                <span>{{ item.description }}</span>
              </span>
              <span class="home-showcase-use">
                用这个灵感开始
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14"></path>
                  <path d="m13 6 6 6-6 6"></path>
                </svg>
              </span>
            </button>
          </div>
        </template>
        </div>
      </section>

    </main>

    <footer class="home-footer">
      <span>{{ branding.name }} · AI创作产品平台</span>
      <span>© 2026 机芯智能</span>
    </footer>
  </div>
</template>
