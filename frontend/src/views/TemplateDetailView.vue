<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { errMsg } from "@/api/client";
import { getProductTemplate, type TemplateDemo } from "@/api/productTemplates";
import ShowcaseArt from "@/components/ShowcaseArt.vue";
import { useAuthStore } from "@/stores/auth";
import { templateCategoryLabel } from "@/utils/templateLabels";
import { saveProductDraft } from "@/utils/productDraft";
import { templateArtVariant } from "@/utils/templateArt";
import type { ProductTemplate } from "@/types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const template = ref<ProductTemplate | null>(null);
const related = ref<ProductTemplate[]>([]);
const demo = ref<TemplateDemo | null>(null);
const loading = ref(true);
const error = ref("");
const coverFailed = ref(false);
const coverLoaded = ref(false);

const coverArt = computed(
  () => (template.value ? templateArtVariant(template.value) : "env"),
);

const board = computed<{ widthMm?: number; heightMm?: number; layers?: number } | null>(() => {
  const spec = template.value?.hardware_spec_json as
    | { board?: Record<string, unknown> }
    | null
    | undefined;
  const value = spec?.board;
  return value && typeof value === "object"
    ? (value as { widthMm?: number; heightMm?: number; layers?: number })
    : null;
});

const capabilities = computed(() =>
  Array.isArray(template.value?.capabilities_json)
    ? template.value!.capabilities_json!.map(String)
    : [],
);

const deliverables = computed(() =>
  (template.value?.deliverables_json || []).map((item) =>
    typeof item === "string" ? item : JSON.stringify(item),
  ),
);

const highlights = computed(() =>
  Array.isArray(template.value?.highlights_json)
    ? template.value!.highlights_json!.map(String).filter(Boolean)
    : [],
);

const acceptance = computed(() =>
  Array.isArray(template.value?.acceptance_json)
    ? template.value!.acceptance_json!.map(String).filter(Boolean)
    : [],
);

const gallery = computed(() =>
  Array.isArray(template.value?.gallery_json)
    ? template.value!.gallery_json!.filter((item) => item && item.url)
    : [],
);

interface PreviewImage {
  src: string;
  title: string;
  caption?: string;
}

const previewImages = computed<PreviewImage[]>(() => {
  const items: PreviewImage[] = gallery.value.map((item) => ({
    src: item.url,
    title: item.caption || "样例图",
  }));
  for (const design of demo.value?.designs || []) {
    const src = design.pcb || design.schematic;
    if (!src) continue;
    const meta: string[] = [];
    if (design.revision) meta.push(`v${design.revision}`);
    if (design.parts != null) meta.push(`${design.parts} 元件`);
    if (design.drcErrors != null) meta.push(`DRC ${design.drcErrors}`);
    items.push({ src, title: design.projectName, caption: meta.join(" · ") });
  }
  return items;
});

const previewIndex = ref(-1);
const activePreview = computed(() => previewImages.value[previewIndex.value] ?? null);
const previewCloseRef = ref<HTMLButtonElement | null>(null);
const previewImgRef = ref<HTMLImageElement | null>(null);
let lastFocusedElement: HTMLElement | null = null;

function openPreview(src: string): void {
  const index = previewImages.value.findIndex((item) => item.src === src);
  if (index < 0) return;
  if (previewIndex.value < 0) {
    lastFocusedElement = document.activeElement as HTMLElement | null;
  }
  previewIndex.value = index;
}

function closePreview(): void {
  if (previewIndex.value < 0) return;
  previewIndex.value = -1;
  const target = lastFocusedElement;
  lastFocusedElement = null;
  target?.focus();
}

function stepPreview(delta: number): void {
  const total = previewImages.value.length;
  if (total <= 1 || previewIndex.value < 0) return;
  previewIndex.value = (previewIndex.value + delta + total) % total;
}

function fitPreviewImage(): void {
  const img = previewImgRef.value;
  if (!img || !img.naturalWidth || !img.naturalHeight || typeof window === "undefined") return;
  const compact = window.matchMedia("(max-width: 640px)").matches;
  const maxWidth = window.innerWidth - (compact ? 24 : 56);
  const maxHeight = window.innerHeight - (compact ? 176 : 116);
  const scale = Math.min(
    maxWidth / img.naturalWidth,
    maxHeight / img.naturalHeight,
    2.5,
  );
  img.style.width = `${Math.round(img.naturalWidth * scale)}px`;
  img.style.height = `${Math.round(img.naturalHeight * scale)}px`;
}

function onPreviewKeydown(event: KeyboardEvent): void {
  if (previewIndex.value < 0) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closePreview();
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    stepPreview(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    stepPreview(1);
  }
}

watch(previewIndex, (value) => {
  if (typeof document === "undefined") return;
  document.body.style.overflow = value >= 0 ? "hidden" : "";
  if (value >= 0) {
    void nextTick(() => {
      fitPreviewImage();
      previewCloseRef.value?.focus();
    });
  }
});

const faq = computed(() =>
  Array.isArray(template.value?.faq_json)
    ? template.value!.faq_json!.filter((item) => item && item.q && item.a)
    : [],
);

const questions = computed(() =>
  (template.value?.questions_json || []).map((item) =>
    typeof item === "string" ? item : JSON.stringify(item),
  ),
);

const scopeLabel = computed(() => {
  const scope = template.value?.scope;
  if (scope === "software") return "仅软件";
  if (scope === "hardware") return "仅硬件";
  return "软硬结合";
});

const difficultyLabel = computed(() => {
  const value = template.value?.difficulty;
  if (value === "advanced") return "专业";
  if (value === "intermediate") return "进阶";
  return "入门";
});

const timeLabel = computed(() => {
  const minutes = template.value?.estimated_minutes;
  if (!minutes) return "";
  if (minutes < 60) return `约 ${minutes} 分钟`;
  return `约 ${Math.round((minutes / 60) * 10) / 10} 小时`;
});

const referenceLabel = computed(() =>
  template.value?.reference_mode === "kicad_project" ? "本地 KiCad" : "AI 生成参考",
);

const categoryLabel = computed(() =>
  template.value
    ? template.value.category_label ||
      templateCategoryLabel(template.value.category)
    : "",
);

const categoryDisplay = computed(() =>
  categoryLabel.value && categoryLabel.value !== "其他" ? categoryLabel.value : "",
);

const productUsageCount = computed(() => Number(template.value?.product_count || 0));

function formatBytes(bytes: number | null | undefined): string {
  const value = Number(bytes || 0);
  if (!value) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

interface DeliverableCard {
  title: string;
  desc: string;
}

const deliverableCards = computed<DeliverableCard[]>(() => {
  if (deliverables.value.length) {
    return deliverables.value.slice(0, 6).map((title) => ({
      title,
      desc: "模板声明的交付内容",
    }));
  }
  const item = template.value;
  if (!item) return [];
  const cards: DeliverableCard[] = [
    { title: "需求简报", desc: "整理目标、约束与执行计划，先确认再推进" },
    { title: "实现方案", desc: "明确功能拆分、技术路线与交付范围" },
  ];
  if (item.scope !== "software") {
    cards.push({ title: "电路与 PCB", desc: "硬件选型、原理图与 PCB 设计草稿" });
  }
  if (item.scope !== "hardware") {
    cards.push({ title: "固件代码", desc: "按需求生成固件任务与代码产物" });
  }
  cards.push({ title: "交付清单", desc: "方案、文件和验收项统一沉淀在产品空间" });
  return cards.slice(0, 5);
});

const requirementPoints = computed(() => {
  const raw = String(template.value?.prompt || "").trim();
  if (!raw) return [];
  return raw
    .split(/[。；;\n]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 5)
    .slice(0, 8);
});

interface FaqItem {
  q: string;
  a: string;
}

const displayFaq = computed<FaqItem[]>(() => {
  if (faq.value.length) return faq.value;
  const item = template.value;
  if (!item) return [];
  const outcome =
    item.scope === "software"
      ? "平台会围绕这份需求整理需求简报、实现方案和交付清单，并继续生成软件固件。"
      : item.scope === "hardware"
        ? "平台会围绕这份需求整理需求简报、实现方案和交付清单，并继续推进硬件设计。"
        : "平台会围绕这份需求整理需求简报、实现方案和交付清单，并可分别推进软件固件与硬件设计。";
  return [
    {
      q: "使用模板后会直接开始构建吗？",
      a: "点击「用此模板创建」会带入模板需求；登录后会继续进入创建流程，并在确认需求简报后再推进生成。",
    },
    {
      q: "模板里的需求可以修改吗？",
      a: "可以。模板只是默认起点，进入对话后可以继续补充或调整功能、硬件选型和交付范围。",
    },
    { q: "这个模板会产出什么？", a: outcome },
  ];
});

function buildPrompt(item: ProductTemplate): string {
  const parts = [item.prompt];
  const brief = item.brief_json;
  if (brief && typeof brief === "object" && Object.keys(brief).length) {
    parts.push(`结构化默认要求：\n${JSON.stringify(brief, null, 2)}`);
  }
  if (Array.isArray(item.deliverables_json) && item.deliverables_json.length) {
    parts.push(`期望交付物：${item.deliverables_json.map(String).join("、")}`);
  }
  return parts.join("\n\n");
}

function useTemplate(): void {
  const item = template.value;
  if (!item) return;
  const prompt = buildPrompt(item);
  saveProductDraft({
    prompt,
    name: item.name,
    brief: prompt,
    autoSend: true,
    templateId: String(item.id),
  });
  if (!auth.token) {
    void router.push({
      name: "login",
      query: { redirect: "/?compose=1" },
    });
    return;
  }
  void router.push({ path: "/", query: { compose: "1" } });
}

async function load(id: number): Promise<void> {
  loading.value = true;
  error.value = "";
  coverFailed.value = false;
  coverLoaded.value = false;
  previewIndex.value = -1;
  lastFocusedElement = null;
  try {
    const data = await getProductTemplate(id);
    template.value = data.template;
    related.value = data.related || [];
    demo.value = data.demo || null;
  } catch (e) {
    error.value = errMsg(e);
    template.value = null;
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  window.addEventListener("keydown", onPreviewKeydown);
  window.addEventListener("resize", fitPreviewImage);
  void load(Number(route.params.id));
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onPreviewKeydown);
  window.removeEventListener("resize", fitPreviewImage);
  document.body.style.overflow = "";
});
watch(
  () => route.params.id,
  (value) => {
    void load(Number(value));
  },
);
</script>

<template>
  <div class="td-page">
    <header class="td-nav">
      <div class="td-nav-inner">
        <router-link class="td-nav-back" :to="{ name: 'home' }">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M19 12H5"></path>
            <path d="m12 19-7-7 7-7"></path>
          </svg>
          返回首页
        </router-link>
      </div>
    </header>

    <main class="td-main">
      <p v-if="loading" class="td-state">正在加载模板…</p>
      <p v-else-if="error" class="td-state is-error">
        {{ error }}
        <router-link class="td-state-link" :to="{ name: 'home' }">返回首页</router-link>
      </p>

      <template v-else-if="template">
        <section class="td-hero">
          <div class="td-cover-wrap">
            <ShowcaseArt :variant="coverArt" />
            <img
              v-if="template.cover_url && !coverFailed"
              :src="template.cover_url"
              :alt="template.name"
              :class="{ 'is-loaded': coverLoaded }"
              loading="eager"
              @load="coverLoaded = true"
              @error="coverFailed = true"
            />
            <span class="td-cover-badge">产品模板 · v{{ template.version }}</span>
          </div>

          <div class="td-hero-main">
            <div class="td-eyebrow">
              <span class="td-eyebrow-dot" aria-hidden="true"></span>
              AI 产品共创模板
            </div>

            <div class="td-title-row">
              <h1>{{ template.name }}</h1>
              <span v-if="template.tag" class="td-tag">{{ template.tag }}</span>
            </div>

            <p class="td-desc">{{ template.description }}</p>

            <div class="td-chips">
              <span>{{ scopeLabel }}</span>
              <span>{{ referenceLabel }}</span>
              <span v-if="categoryDisplay">{{ categoryDisplay }}</span>
              <span>v{{ template.version }}</span>
            </div>

            <div class="td-actions">
              <button class="td-btn td-btn-primary" type="button" @click="useTemplate">
                {{ auth.token ? "用此模板创建" : "登录后使用" }}
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M5 12h14"></path>
                  <path d="m13 6 6 6-6 6"></path>
                </svg>
              </button>
            </div>

            <div class="td-stats">
              <div>
                <span>已创建产品</span>
                <strong>{{ productUsageCount || "新" }}</strong>
              </div>
              <div>
                <span>上手难度</span>
                <strong>{{ difficultyLabel }}</strong>
              </div>
              <div>
                <span>预计用时</span>
                <strong>{{ timeLabel || "灵活" }}</strong>
              </div>
            </div>
          </div>
        </section>

        <div class="td-overview-grid">
          <section class="td-card td-deliverables-card">
            <header class="td-section-head">
              <div>
                <h2>你会得到什么</h2>
              </div>
            </header>

            <div class="td-deliverable-grid">
              <article v-for="item in deliverableCards" :key="item.title">
                <span class="td-check" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m5 12 4 4L19 6"></path>
                  </svg>
                </span>
                <div>
                  <strong>{{ item.title }}</strong>
                  <p>{{ item.desc }}</p>
                </div>
              </article>
            </div>

            <ul v-if="acceptance.length" class="td-list">
              <li v-for="item in acceptance" :key="item">{{ item }}</li>
            </ul>
            <div v-if="gallery.length" class="td-gallery">
              <figure v-for="item in gallery" :key="item.url">
                <button
                  class="td-thumb"
                  type="button"
                  :aria-label="`放大查看${item.caption || '样例图'}`"
                  @click="openPreview(item.url)"
                >
                  <img :src="item.url" :alt="item.caption || '样例图'" loading="lazy" />
                  <span class="td-thumb-zoom" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="11" cy="11" r="7"></circle>
                      <path d="m21 21-4.3-4.3M11 8v6M8 11h6"></path>
                    </svg>
                  </span>
                </button>
                <figcaption v-if="item.caption">{{ item.caption }}</figcaption>
              </figure>
            </div>
            <p v-if="!deliverables.length" class="td-footnote">
              交付范围会随模板需求与确认后的方案调整。
            </p>
          </section>

          <section class="td-card td-spec-card">
            <header class="td-section-head">
              <div>
                <h2>模板规格</h2>
              </div>
            </header>

            <div class="td-specs">
              <div>
                <span>产品范围</span>
                <strong>{{ scopeLabel }}</strong>
              </div>
              <div>
                <span>上手难度</span>
                <strong>{{ difficultyLabel }}</strong>
              </div>
              <div>
                <span>预计用时</span>
                <strong>{{ timeLabel || "按需" }}</strong>
              </div>
              <div>
                <span>参考模式</span>
                <strong>{{ referenceLabel }}</strong>
              </div>
              <div>
                <span>版本</span>
                <strong>v{{ template.version }}</strong>
              </div>
              <div>
                <span>已创建产品</span>
                <strong>{{ productUsageCount || "—" }}</strong>
              </div>
              <div v-if="board?.widthMm && board?.heightMm">
                <span>板框</span>
                <strong>{{ board.widthMm }}×{{ board.heightMm }} mm</strong>
              </div>
              <div v-if="board?.layers">
                <span>层数</span>
                <strong>{{ board.layers }} 层</strong>
              </div>
            </div>

            <div v-if="capabilities.length" class="td-block">
              <strong>能力</strong>
              <div class="td-chips td-chips-compact">
                <span v-for="item in capabilities" :key="item">{{ item }}</span>
              </div>
            </div>
            <div v-if="questions.length" class="td-block">
              <strong>创建前会确认</strong>
              <ul class="td-list">
                <li v-for="(item, index) in questions" :key="index">{{ item }}</li>
              </ul>
            </div>
          </section>
        </div>

        <section v-if="requirementPoints.length" id="requirements" class="td-card td-requirements">
          <header class="td-section-head">
            <div>
              <h2>模板需求要点</h2>
            </div>
          </header>
          <ol class="td-requirement-list">
            <li v-for="(item, index) in requirementPoints" :key="index">
              <span class="td-requirement-index">{{ String(index + 1).padStart(2, "0") }}</span>
              <span>{{ item }}</span>
            </li>
          </ol>
        </section>

        <section v-if="highlights.length" class="td-card">
          <header class="td-section-head">
            <div>
              <h2>为什么是它</h2>
            </div>
          </header>
          <ul class="td-highlights">
            <li v-for="item in highlights" :key="item">{{ item }}</li>
          </ul>
        </section>

        <section v-if="demo" class="td-card td-demo-card">
          <header class="td-section-head">
            <div>
              <h2>示例产物</h2>
            </div>
          </header>
          <div v-if="demo.designs.length" class="td-demo-grid">
            <figure
              v-for="design in demo.designs"
              :key="`${design.projectName}-${design.revision}`"
            >
              <button
                v-if="design.pcb || design.schematic"
                class="td-thumb"
                type="button"
                :aria-label="`放大查看 ${design.projectName} 预览图`"
                @click="openPreview(design.pcb || design.schematic || '')"
              >
                <img
                  :src="design.pcb || design.schematic || ''"
                  :alt="design.projectName"
                  loading="lazy"
                />
                <span class="td-thumb-zoom" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="11" cy="11" r="7"></circle>
                    <path d="m21 21-4.3-4.3M11 8v6M8 11h6"></path>
                  </svg>
                </span>
              </button>
              <figcaption>
                {{ design.projectName }}
                <template v-if="design.revision"> v{{ design.revision }}</template>
                <template v-if="design.parts != null"> · {{ design.parts }} 元件</template>
                <template v-if="design.drcErrors != null"> · DRC {{ design.drcErrors }}</template>
              </figcaption>
            </figure>
          </div>
          <div v-else class="td-demo-empty">
            <span class="td-demo-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"></path>
                <path d="m4.5 7.5 7.5 4.2 7.5-4.2"></path>
                <path d="M12 11.7V21"></path>
              </svg>
            </span>
            <div>
              <strong>已关联示例产品「{{ demo.name }}」</strong>
              <p v-if="demo.firmwareCount">
                该示例已生成 {{ demo.softwareTotal ?? demo.firmwareCount }} 个软件产物，暂无可预览的 PCB / 原理图。
              </p>
              <p v-else>该示例暂未生成可公开展示的 PCB / 原理图或固件产物。</p>
            </div>
          </div>
          <div class="td-demo-meta">
            <span v-if="demo.designs.length">
              硬件设计预览 <strong>{{ demo.designs.length }}</strong> 个
            </span>
            <span v-if="demo.firmwareCount">
              软件产物 <strong>{{ demo.softwareTotal ?? demo.firmwareCount }}</strong> 个
            </span>
          </div>

          <div class="td-download-grid">
            <section class="td-download-panel">
              <header class="td-download-head">
                <span class="td-download-icon is-software" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"></path>
                  </svg>
                </span>
                <div>
                  <strong>软件产物</strong>
                  <p>固件、产品版本 JSON 与说明文档</p>
                </div>
                <em>{{ demo.softwareTotal ?? demo.software?.length ?? 0 }} 个</em>
              </header>
              <ul v-if="demo.software?.length" class="td-download-list">
                <li
                  v-for="(item, index) in demo.software"
                  :key="`${item.kind}-${item.taskName}-${index}`"
                >
                  <span class="td-download-type">{{ item.label }}</span>
                  <span class="td-download-copy">
                    <strong :title="item.filename">{{ item.filename }}</strong>
                    <small>
                      {{ item.taskName }}
                      <template v-if="formatBytes(item.sizeBytes)">
                        · {{ formatBytes(item.sizeBytes) }}
                      </template>
                    </small>
                  </span>
                  <a
                    class="td-download-btn"
                    :href="item.downloadUrl"
                    :download="item.filename"
                    :aria-label="`下载 ${item.filename}`"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 3v12M7 10l5 5 5-5M5 21h14"></path>
                    </svg>
                    下载
                  </a>
                </li>
              </ul>
              <p v-else class="td-download-empty">该示例暂无可下载的软件产物。</p>
            </section>

            <section class="td-download-panel">
              <header class="td-download-head">
                <span class="td-download-icon is-hardware" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="7" y="7" width="10" height="10" rx="2"></rect>
                    <path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"></path>
                  </svg>
                </span>
                <div>
                  <strong>硬件产物</strong>
                  <p>原理图、PCB、Gerber 与工程文件</p>
                </div>
                <em>{{ demo.hardwareTotal ?? demo.hardware?.length ?? 0 }} 个</em>
              </header>
              <ul v-if="demo.hardware?.length" class="td-download-list">
                <li v-for="item in demo.hardware" :key="item.id">
                  <span class="td-download-type">{{ item.label }}</span>
                  <span class="td-download-copy">
                    <strong :title="item.filename">{{ item.filename }}</strong>
                    <small>
                      {{ item.projectName }}
                      <template v-if="item.revision"> · v{{ item.revision }}</template>
                      <template v-if="formatBytes(item.sizeBytes)">
                        · {{ formatBytes(item.sizeBytes) }}
                      </template>
                    </small>
                  </span>
                  <a
                    class="td-download-btn"
                    :href="item.downloadUrl"
                    :download="item.filename"
                    :aria-label="`下载 ${item.filename}`"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 3v12M7 10l5 5 5-5M5 21h14"></path>
                    </svg>
                    下载
                  </a>
                </li>
              </ul>
              <p v-else class="td-download-empty">该示例暂无可下载的硬件产物。</p>
            </section>
          </div>
        </section>

        <section class="td-card td-faq-card">
          <header class="td-section-head">
            <div>
              <h2>常见问题</h2>
            </div>
          </header>
          <details v-for="item in displayFaq" :key="item.q" class="td-faq">
            <summary>{{ item.q }}</summary>
            <p>{{ item.a }}</p>
          </details>
        </section>

        <section v-if="related.length" class="td-card">
          <header class="td-section-head">
            <div>
              <h2>相关模板</h2>
            </div>
          </header>
          <div class="td-related">
            <router-link
              v-for="item in related"
              :key="item.id"
              class="td-related-card"
              :to="{ name: 'template-detail', params: { id: item.id } }"
            >
              <span class="td-related-icon">{{ item.icon || "📦" }}</span>
              <span class="td-related-copy">
                <strong>{{ item.name }}</strong>
                <em>{{ item.description }}</em>
              </span>
              <span class="td-related-arrow" aria-hidden="true">→</span>
            </router-link>
          </div>
        </section>

        <section class="td-cta">
          <div>
            <h2>从「{{ template.name }}」开始</h2>
            <p>带上模板需求进入创建流程，后续可以继续调整功能、方案与交付范围。</p>
          </div>
          <button class="td-btn td-btn-primary td-cta-btn" type="button" @click="useTemplate">
            {{ auth.token ? "用此模板创建" : "登录后使用" }}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M5 12h14"></path>
              <path d="m13 6 6 6-6 6"></path>
            </svg>
          </button>
        </section>
      </template>
    </main>

    <footer class="td-footer">
      <span>JXAgent · AI创作产品平台</span>
      <router-link :to="{ name: 'home' }">返回首页</router-link>
    </footer>

    <Teleport to="body">
      <div
        v-if="activePreview"
        class="td-lightbox"
        role="presentation"
        @click.self="closePreview"
      >
        <figure class="td-lightbox-stage" role="dialog" aria-modal="true" aria-label="样例图放大预览">
          <img
            ref="previewImgRef"
            :src="activePreview.src"
            :alt="activePreview.title"
            @load="fitPreviewImage"
          />
          <figcaption>
            <strong>{{ activePreview.title }}</strong>
            <span v-if="activePreview.caption">{{ activePreview.caption }}</span>
            <a
              class="td-lightbox-original"
              :href="activePreview.src"
              target="_blank"
              rel="noopener"
            >
              查看原图
            </a>
          </figcaption>
        </figure>

        <button
          ref="previewCloseRef"
          class="td-lightbox-close"
          type="button"
          aria-label="关闭预览"
          @click="closePreview"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18"></path>
          </svg>
        </button>

        <template v-if="previewImages.length > 1">
          <button
            class="td-lightbox-nav is-prev"
            type="button"
            aria-label="上一张"
            @click="stepPreview(-1)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m15 6-6 6 6 6"></path>
            </svg>
          </button>
          <button
            class="td-lightbox-nav is-next"
            type="button"
            aria-label="下一张"
            @click="stepPreview(1)"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m9 6 6 6-6 6"></path>
            </svg>
          </button>
          <span class="td-lightbox-count">{{ previewIndex + 1 }} / {{ previewImages.length }}</span>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.td-page {
  min-height: 100vh;
  background:
    radial-gradient(circle at 82% -8%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 34%),
    var(--bg);
  color: var(--text);
}

.td-nav {
  position: sticky;
  top: 0;
  z-index: 30;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 68%, transparent);
  background: color-mix(in srgb, var(--bg) 86%, transparent);
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
}

.td-nav-inner {
  display: flex;
  align-items: center;
  max-width: 1160px;
  min-height: 68px;
  margin: 0 auto;
  padding: 0 28px;
}

.td-nav-back {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 12px 8px 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
  transition: background 0.18s, color 0.18s, border-color 0.18s;
}

.td-nav-back:hover {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

.td-nav-back svg {
  width: 15px;
  height: 15px;
}

.td-main {
  max-width: 1160px;
  margin: 0 auto;
  padding: 36px 28px 72px;
}

.td-state {
  padding: 96px 20px;
  color: var(--text-muted);
  font-size: 14px;
  text-align: center;
}

.td-state.is-error {
  color: var(--danger);
}

.td-state-link {
  display: inline-block;
  margin-left: 8px;
  color: var(--accent);
  text-decoration: none;
}

.td-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 0.94fr);
  align-items: center;
  gap: 36px;
  padding: 24px 30px 24px 24px;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
  border-radius: 28px;
  background:
    radial-gradient(circle at 95% 5%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 34%),
    linear-gradient(135deg, color-mix(in srgb, var(--accent) 6%, var(--bg)), var(--bg) 52%);
  box-shadow: 0 26px 70px rgba(15, 23, 42, 0.09);
}

.td-cover-wrap {
  position: relative;
  min-height: 390px;
  overflow: hidden;
  border-radius: 20px;
  background: var(--bg-tertiary);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.15);
}

.td-cover-wrap img,
.td-cover-wrap > svg {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.td-cover-wrap > svg {
  z-index: 0;
}

.td-cover-wrap img {
  z-index: 1;
  opacity: 0;
  transition: opacity 0.3s ease;
}

.td-cover-wrap img.is-loaded {
  opacity: 1;
}

.td-cover-badge {
  position: absolute;
  bottom: 16px;
  left: 16px;
  z-index: 2;
  padding: 7px 12px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 999px;
  background: rgba(9, 13, 28, 0.68);
  color: #fff;
  font-size: 11.5px;
  font-weight: 600;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.td-hero-main {
  min-width: 0;
  padding: 8px 4px;
}

.td-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.td-eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-light);
}

.td-title-row {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
}

.td-title-row h1 {
  margin: 0;
  color: var(--text);
  font-size: clamp(2rem, 3.6vw, 3.1rem);
  font-weight: 800;
  line-height: 1.14;
  letter-spacing: -0.04em;
}

.td-tag {
  margin-top: 10px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.4;
}

.td-desc {
  margin: 16px 0 0;
  color: var(--text-secondary);
  font-size: 15.5px;
  line-height: 1.8;
}

.td-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}

.td-chips > span {
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg) 78%, transparent);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
}

.td-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 24px;
}

.td-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 46px;
  padding: 0 20px;
  border: 1px solid transparent;
  border-radius: 12px;
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s, color 0.2s, box-shadow 0.2s, transform 0.16s;
}

.td-btn svg {
  width: 16px;
  height: 16px;
  transition: transform 0.2s;
}

.td-btn-primary {
  border-color: var(--accent);
  background: linear-gradient(120deg, var(--accent), #6366f1);
  color: #fff;
  box-shadow: 0 10px 24px rgba(79, 70, 229, 0.26);
}

.td-btn-primary:hover {
  box-shadow: 0 14px 30px rgba(79, 70, 229, 0.32);
  transform: translateY(-1px);
}

.td-btn-primary:hover svg {
  transform: translateX(2px);
}

.td-btn-ghost {
  border-color: var(--border);
  background: var(--bg);
  color: var(--text-secondary);
}

.td-btn-ghost:hover {
  border-color: var(--accent);
  background: var(--accent-light);
  color: var(--accent);
}

.td-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-top: 24px;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}

.td-stats > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.td-stats span {
  color: var(--text-muted);
  font-size: 11px;
}

.td-stats strong {
  color: var(--text);
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.td-overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 0.85fr);
  align-items: stretch;
  gap: 18px;
  margin-top: 22px;
}

.td-card {
  margin-top: 18px;
  padding: 26px 28px;
  border: 1px solid var(--border);
  border-radius: 20px;
  background: linear-gradient(180deg, var(--bg-secondary), color-mix(in srgb, var(--bg-secondary) 72%, var(--bg)));
}

.td-overview-grid .td-card {
  margin-top: 0;
}

.td-section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 16px;
}

.td-section-kicker {
  display: block;
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
}

.td-section-head h2 {
  margin: 5px 0 0;
  color: var(--text);
  font-size: 22px;
  font-weight: 750;
  letter-spacing: -0.025em;
}

.td-section-head p {
  max-width: 340px;
  padding-bottom: 2px;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.6;
  text-align: right;
}

.td-deliverable-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.td-deliverable-grid article {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 13px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.td-deliverable-grid article:last-child:nth-child(odd) {
  grid-column: span 2;
}

.td-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 7px;
  background: var(--accent-light);
  color: var(--accent);
}

.td-check svg {
  width: 12px;
  height: 12px;
}

.td-deliverable-grid strong {
  display: block;
  color: var(--text);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.5;
}

.td-deliverable-grid p {
  margin: 2px 0 0;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.55;
}

.td-footnote {
  margin: 14px 0 0;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.td-specs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.td-specs > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 13px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--bg);
}

.td-specs span {
  color: var(--text-muted);
  font-size: 10.5px;
}

.td-specs strong {
  color: var(--text);
  font-size: 13.5px;
  font-weight: 650;
}

.td-block {
  margin-top: 16px;
}

.td-block > strong {
  display: block;
  margin-bottom: 8px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 650;
}

.td-chips-compact {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.td-chips-compact > span {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 11.5px;
}

.td-list {
  margin: 14px 0 0;
  padding-left: 18px;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.85;
}

.td-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 10px;
  margin-top: 14px;
}

.td-gallery figure,
.td-demo-grid figure {
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: #fff;
}

.td-gallery img {
  display: block;
  width: 100%;
  height: 130px;
  object-fit: contain;
}

.td-thumb {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: #fff;
  font: inherit;
  cursor: zoom-in;
}

.td-thumb:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.td-thumb img {
  transition: transform 0.25s ease;
}

.td-thumb:hover img,
.td-thumb:focus-visible img {
  transform: scale(1.04);
}

.td-thumb-zoom {
  position: absolute;
  top: 8px;
  right: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.62);
  color: #fff;
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 0.18s ease, transform 0.18s ease;
  pointer-events: none;
}

.td-thumb:hover .td-thumb-zoom,
.td-thumb:focus-visible .td-thumb-zoom {
  opacity: 1;
  transform: none;
}

.td-thumb-zoom svg {
  width: 14px;
  height: 14px;
}

@media (hover: none) {
  .td-thumb-zoom {
    opacity: 0.92;
    transform: none;
  }
}

.td-gallery figcaption,
.td-demo-grid figcaption {
  padding: 7px 9px;
  color: var(--text-muted);
  font-size: 11px;
}

.td-lightbox {
  position: fixed;
  inset: 0;
  z-index: 300;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 28px;
  background: rgba(8, 11, 18, 0.86);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

.td-lightbox-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  max-width: min(1200px, 94vw);
  max-height: 94vh;
  margin: 0;
}

.td-lightbox-stage > img {
  display: block;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: calc(92vh - 88px);
  object-fit: contain;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.45);
  user-select: none;
}

.td-lightbox-stage figcaption {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: center;
  gap: 4px 10px;
  max-width: min(820px, 86vw);
  color: rgba(255, 255, 255, 0.86);
  font-size: 13px;
  line-height: 1.6;
  text-align: center;
}

.td-lightbox-stage figcaption strong {
  color: #fff;
  font-weight: 600;
}

.td-lightbox-stage figcaption span {
  color: rgba(255, 255, 255, 0.64);
  font-size: 12px;
}

.td-lightbox-original {
  color: #a5b4fc;
  font-size: 12px;
  text-decoration: none;
  border-bottom: 1px dashed rgba(165, 180, 252, 0.5);
}

.td-lightbox-original:hover {
  color: #c7d2fe;
  border-bottom-color: currentColor;
}

.td-lightbox-close,
.td-lightbox-nav {
  position: fixed;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  cursor: pointer;
  transition: background 0.18s ease;
}

.td-lightbox-close:hover,
.td-lightbox-nav:hover {
  background: rgba(255, 255, 255, 0.22);
}

.td-lightbox-close:focus-visible,
.td-lightbox-nav:focus-visible {
  outline: 2px solid #a5b4fc;
  outline-offset: 2px;
}

.td-lightbox-close {
  top: 20px;
  right: 24px;
  width: 42px;
  height: 42px;
}

.td-lightbox-close svg {
  width: 18px;
  height: 18px;
}

.td-lightbox-nav {
  top: 50%;
  width: 44px;
  height: 44px;
  transform: translateY(-50%);
}

.td-lightbox-nav.is-prev {
  left: 24px;
}

.td-lightbox-nav.is-next {
  right: 24px;
}

.td-lightbox-nav svg {
  width: 20px;
  height: 20px;
}

.td-lightbox-count {
  position: fixed;
  top: 31px;
  left: 50%;
  transform: translateX(-50%);
  padding: 4px 11px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.86);
  font-size: 12px;
  letter-spacing: 0.04em;
  pointer-events: none;
}

@media (max-width: 640px) {
  .td-lightbox {
    padding: 56px 12px 72px;
  }

  .td-lightbox-stage > img {
    max-height: calc(100vh - 176px);
    border-radius: 8px;
  }

  .td-lightbox-close {
    top: 12px;
    right: 12px;
    width: 38px;
    height: 38px;
  }

  .td-lightbox-nav {
    width: 36px;
    height: 36px;
    background: rgba(8, 11, 18, 0.62);
  }

  .td-lightbox-nav.is-prev {
    left: 10px;
  }

  .td-lightbox-nav.is-next {
    right: 10px;
  }

  .td-lightbox-count {
    top: 22px;
  }
}

.td-requirements {
  scroll-margin-top: 92px;
}

.td-requirement-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.td-requirement-list li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.65;
}

.td-requirement-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 24px;
  flex: none;
  border-radius: 8px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.03em;
}

.td-flow {
  margin-top: 18px;
  padding: 26px 28px;
  border: 1px solid color-mix(in srgb, var(--accent) 18%, var(--border));
  border-radius: 20px;
  background: linear-gradient(
    135deg,
    color-mix(in srgb, var(--accent) 5%, var(--bg-secondary)),
    var(--bg-secondary) 64%
  );
}

.td-flow-steps {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.td-flow-steps li {
  position: relative;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg);
}

.td-flow-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 9px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 12px;
  font-weight: 800;
}

.td-flow-steps strong {
  display: block;
  margin-top: 10px;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 650;
}

.td-flow-steps p {
  margin: 5px 0 0;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.65;
}

.td-highlights {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.td-highlights li {
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.65;
}

.td-demo-name {
  max-width: 300px;
  color: var(--text-muted);
  font-size: 12px;
}

.td-demo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
}

.td-demo-grid img {
  display: block;
  width: 100%;
  height: 150px;
  object-fit: contain;
}

.td-demo-empty {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 18px;
  border: 1px dashed color-mix(in srgb, var(--accent) 28%, var(--border));
  border-radius: 14px;
  background: var(--bg);
}

.td-demo-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  height: 46px;
  flex: none;
  border-radius: 13px;
  background: var(--accent-light);
  color: var(--accent);
}

.td-demo-empty-icon svg {
  width: 22px;
  height: 22px;
}

.td-demo-empty strong {
  display: block;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.55;
  word-break: break-word;
}

.td-demo-empty p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.65;
}

.td-demo-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.td-demo-meta span {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--text-secondary);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.4;
}

.td-demo-meta strong {
  color: var(--accent);
  font-size: 12.5px;
  font-weight: 750;
}

.td-download-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 14px;
  margin-top: 18px;
}

.td-download-panel {
  min-width: 0;
  padding: 16px 16px 14px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg);
}

.td-download-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.td-download-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 11px;
}

.td-download-icon.is-software {
  background: var(--accent-light);
  color: var(--accent);
}

.td-download-icon.is-hardware {
  background: color-mix(in srgb, var(--success) 13%, var(--bg));
  color: var(--success);
}

.td-download-icon svg {
  width: 19px;
  height: 19px;
}

.td-download-head > div {
  flex: 1;
  min-width: 0;
}

.td-download-head strong {
  display: block;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 700;
}

.td-download-head p {
  margin: 2px 0 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.td-download-head em {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 11px;
  font-style: normal;
  font-weight: 650;
}

.td-download-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.td-download-list li {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 8px 9px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--bg-secondary);
}

.td-download-type {
  flex: none;
  max-width: 92px;
  padding: 3px 7px;
  border-radius: 7px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 650;
  line-height: 1.4;
  text-align: center;
}

.td-download-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.td-download-copy strong {
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.td-download-copy small {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 10.5px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.td-download-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  border-radius: 8px;
  background: var(--bg);
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
  text-decoration: none;
  white-space: nowrap;
  transition: background 0.18s, border-color 0.18s, color 0.18s;
}

.td-download-btn:hover {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.td-download-btn svg {
  width: 12px;
  height: 12px;
}

.td-download-empty {
  margin: 0;
  padding: 18px 12px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
}

.td-faq {
  padding: 14px 0;
  border-top: 1px solid var(--border);
}

.td-faq:first-of-type {
  border-top: none;
  padding-top: 0;
}

.td-faq:last-of-type {
  padding-bottom: 0;
}

.td-faq summary {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.td-faq p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.75;
}

.td-related {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.td-related-card {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: var(--bg);
  color: inherit;
  text-decoration: none;
  transition: border-color 0.18s, box-shadow 0.18s, transform 0.18s;
}

.td-related-card:hover {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--border));
  box-shadow: var(--shadow);
  transform: translateY(-1px);
}

.td-related-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 11px;
  background: var(--bg-tertiary);
  font-size: 20px;
}

.td-related-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.td-related-copy strong {
  color: var(--text);
  font-size: 13px;
}

.td-related-copy em {
  display: -webkit-box;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 11.5px;
  font-style: normal;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.td-related-arrow {
  color: var(--text-muted);
  font-size: 14px;
}

.td-cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  margin-top: 18px;
  padding: 28px 30px;
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
  border-radius: 20px;
  background:
    radial-gradient(circle at 90% 10%, color-mix(in srgb, #0891b2 10%, transparent), transparent 34%),
    linear-gradient(120deg, color-mix(in srgb, var(--accent) 10%, var(--bg-secondary)), var(--bg-secondary) 64%);
}

.td-cta h2 {
  margin: 6px 0 0;
  color: var(--text);
  font-size: 24px;
  font-weight: 750;
  letter-spacing: -0.025em;
}

.td-cta p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
}

.td-cta-btn {
  flex: none;
}

.td-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  max-width: 1160px;
  margin: 0 auto;
  padding: 22px 28px 38px;
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 12px;
}

.td-footer a {
  color: var(--text-muted);
  text-decoration: none;
}

.td-footer a:hover {
  color: var(--accent);
}

@media (max-width: 960px) {
  .td-hero {
    grid-template-columns: 1fr;
    gap: 24px;
    padding: 20px;
  }
  .td-cover-wrap {
    min-height: 0;
    aspect-ratio: 16 / 10;
  }
  .td-hero-main {
    padding: 0 2px 4px;
  }
  .td-overview-grid {
    grid-template-columns: 1fr;
  }
  .td-flow-steps {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .td-highlights {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 720px) {
  .td-nav-inner {
    min-height: 60px;
    padding: 0 16px;
  }
  .td-main {
    padding: 24px 16px 54px;
  }
  .td-requirements {
    scroll-margin-top: 76px;
  }
  .td-hero {
    padding: 14px;
    border-radius: 22px;
  }
  .td-cover-wrap {
    border-radius: 16px;
  }
  .td-title-row h1 {
    font-size: clamp(1.9rem, 9vw, 2.5rem);
  }
  .td-desc {
    font-size: 14px;
    line-height: 1.72;
  }
  .td-actions .td-btn {
    flex: 1 1 auto;
  }
  .td-stats {
    gap: 6px;
    margin-top: 20px;
    padding-top: 16px;
  }
  .td-stats strong {
    font-size: 14px;
  }
  .td-overview-grid,
  .td-card,
  .td-flow {
    margin-top: 14px;
  }
  .td-card,
  .td-flow {
    padding: 20px 18px;
    border-radius: 18px;
  }
  .td-overview-grid {
    margin-top: 14px;
  }
  .td-section-head {
    align-items: flex-start;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 14px;
  }
  .td-section-head h2 {
    font-size: 19px;
  }
  .td-section-head p {
    max-width: none;
    padding-bottom: 0;
    text-align: left;
  }
  .td-deliverable-grid,
  .td-requirement-list,
  .td-related {
    grid-template-columns: 1fr;
  }
  .td-deliverable-grid article:last-child:nth-child(odd) {
    grid-column: auto;
  }
  .td-flow-steps {
    grid-template-columns: 1fr;
  }
  .td-download-grid {
    grid-template-columns: 1fr;
  }
  .td-download-panel {
    padding: 14px;
  }
  .td-download-type {
    max-width: 76px;
    font-size: 10px;
  }
  .td-download-btn {
    padding: 5px 7px;
  }
  .td-highlights {
    grid-template-columns: 1fr;
  }
  .td-cta {
    align-items: flex-start;
    flex-direction: column;
    gap: 18px;
    padding: 22px 20px;
    border-radius: 18px;
  }
  .td-cta h2 {
    font-size: 21px;
  }
  .td-cta-btn {
    width: 100%;
  }
  .td-footer {
    padding: 20px 16px 30px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .td-btn,
  .td-btn svg,
  .td-related-card,
  .td-nav-back,
  .td-download-btn,
  .td-cover-wrap img,
  .td-thumb img,
  .td-thumb-zoom {
    transition: none;
  }
  .td-btn-primary:hover,
  .td-related-card:hover,
  .td-thumb:hover img,
  .td-thumb:focus-visible img {
    transform: none;
  }
  .td-btn-primary:hover svg {
    transform: none;
  }
}
</style>
