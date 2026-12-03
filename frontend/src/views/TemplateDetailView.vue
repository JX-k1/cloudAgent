<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { errMsg } from "@/api/client";
import { getProductTemplate, type TemplateDemo } from "@/api/productTemplates";
import PlatformBrand from "@/components/PlatformBrand.vue";
import { useAuthStore } from "@/stores/auth";
import { templateCategoryLabel } from "@/utils/templateLabels";
import { saveProductDraft } from "@/utils/productDraft";
import type { ProductTemplate } from "@/types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const template = ref<ProductTemplate | null>(null);
const related = ref<ProductTemplate[]>([]);
const demo = ref<TemplateDemo | null>(null);
const loading = ref(true);
const error = ref("");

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

const categoryLabel = computed(() =>
  template.value
    ? template.value.category_label ||
      templateCategoryLabel(template.value.category)
    : "",
);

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
    chipId: item.module_chip_id ?? null,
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
  void load(Number(route.params.id));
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
      <router-link class="td-brand" :to="{ name: 'home' }">
        <PlatformBrand subtitle="AI创作产品平台" />
      </router-link>
      <router-link class="td-back" :to="{ name: 'home' }">返回首页</router-link>
    </header>

    <main class="td-main">
      <p v-if="loading" class="td-state">正在加载模板…</p>
      <p v-else-if="error" class="td-state is-error">{{ error }}</p>

      <template v-else-if="template">
        <section class="td-hero">
          <div
            class="td-cover"
            :style="
              template.cover_url
                ? { backgroundImage: `url(${template.cover_url})` }
                : {}
            "
          >
            <span v-if="!template.cover_url" class="td-cover-icon">
              {{ template.icon || "📦" }}
            </span>
          </div>
          <div class="td-hero-main">
            <div class="td-title-row">
              <h1>{{ template.name }}</h1>
              <span v-if="template.tag" class="td-tag">{{ template.tag }}</span>
            </div>
            <p class="td-desc">{{ template.description }}</p>
            <div class="td-meta">
              <span>{{ scopeLabel }}</span>
              <span>{{ difficultyLabel }}</span>
              <span v-if="timeLabel">{{ timeLabel }}</span>
              <span v-if="categoryLabel">{{ categoryLabel }}</span>
              <span v-if="template.module_chip_name">推荐 {{ template.module_chip_name }}</span>
              <span>v{{ template.version }}</span>
            </div>
            <div class="td-actions">
              <button class="td-btn td-btn-primary" type="button" @click="useTemplate">
                {{ auth.token ? "用此模板创建 →" : "登录后使用 →" }}
              </button>
              <span class="td-proof" v-if="template.product_count">
                已被用来创建 {{ template.product_count }} 个产品
                <template v-if="template.success_count">
                  · {{ template.success_count }} 个已跑通
                </template>
              </span>
            </div>
          </div>
        </section>

        <div class="td-grid">
          <section class="td-card">
            <h2>你会得到什么</h2>
            <ul v-if="deliverables.length" class="td-list">
              <li v-for="item in deliverables" :key="item">{{ item }}</li>
            </ul>
            <p v-else class="td-muted">模板没有声明交付物，创建后可在对话里补充。</p>
            <div v-if="acceptance.length" class="td-block">
              <strong>验收标准</strong>
              <ul class="td-list">
                <li v-for="item in acceptance" :key="item">{{ item }}</li>
              </ul>
            </div>
            <div v-if="gallery.length" class="td-gallery">
              <figure v-for="item in gallery" :key="item.url">
                <img :src="item.url" :alt="item.caption || '样例图'" loading="lazy" />
                <figcaption v-if="item.caption">{{ item.caption }}</figcaption>
              </figure>
            </div>
          </section>

          <section class="td-card">
            <h2>技术规格</h2>
            <div class="td-specs">
              <div>
                <span>产品范围</span>
                <strong>{{ scopeLabel }}</strong>
              </div>
              <div v-if="template.module_chip_name">
                <span>推荐芯片</span>
                <strong>{{ template.module_chip_name }}</strong>
              </div>
              <div v-if="board?.widthMm && board?.heightMm">
                <span>板框</span>
                <strong>{{ board.widthMm }}×{{ board.heightMm }} mm</strong>
              </div>
              <div v-if="board?.layers">
                <span>层数</span>
                <strong>{{ board.layers }} 层</strong>
              </div>
              <div>
                <span>参考模式</span>
                <strong>{{ template.reference_mode === "kicad_project" ? "本地 KiCad" : "AI 生成" }}</strong>
              </div>
            </div>
            <div v-if="capabilities.length" class="td-block">
              <strong>能力</strong>
              <div class="td-chips">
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

        <section v-if="highlights.length" class="td-card">
          <h2>为什么是它</h2>
          <ul class="td-highlights">
            <li v-for="item in highlights" :key="item">{{ item }}</li>
          </ul>
        </section>

        <section v-if="demo && demo.designs.length" class="td-card">
          <h2>
            示例产物
            <span class="td-demo-name">{{ demo.name }}</span>
          </h2>
          <div class="td-demo-grid">
            <figure
              v-for="design in demo.designs"
              :key="`${design.projectName}-${design.revision}`"
            >
              <img
                v-if="design.pcb || design.schematic"
                :src="design.pcb || design.schematic || ''"
                :alt="design.projectName"
                loading="lazy"
              />
              <figcaption>
                {{ design.projectName }}
                <template v-if="design.revision"> v{{ design.revision }}</template>
                <template v-if="design.parts != null"> · {{ design.parts }} 元件</template>
                <template v-if="design.drcErrors != null"> · DRC {{ design.drcErrors }}</template>
              </figcaption>
            </figure>
          </div>
          <p v-if="demo.firmwareCount" class="td-muted">
            该示例还包含 {{ demo.firmwareCount }} 个固件产物。
          </p>
        </section>

        <section v-if="faq.length" class="td-card">
          <h2>常见问题</h2>
          <details v-for="item in faq" :key="item.q" class="td-faq">
            <summary>{{ item.q }}</summary>
            <p>{{ item.a }}</p>
          </details>
        </section>

        <section v-if="related.length" class="td-card">
          <h2>相关模板</h2>
          <div class="td-related">
            <router-link
              v-for="item in related"
              :key="item.id"
              class="td-related-card"
              :to="{ name: 'template-detail', params: { id: item.id } }"
            >
              <span class="td-related-icon">{{ item.icon || "📦" }}</span>
              <span>
                <strong>{{ item.name }}</strong>
                <em>{{ item.description }}</em>
              </span>
            </router-link>
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.td-page {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}

.td-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  max-width: 1120px;
  margin: 0 auto;
  padding: 18px 28px;
}

.td-brand {
  text-decoration: none;
}

.td-back {
  color: var(--text-muted);
  font-size: 12.5px;
  text-decoration: none;
}

.td-back:hover {
  color: var(--accent);
}

.td-main {
  max-width: 1120px;
  margin: 0 auto;
  padding: 8px 28px 80px;
}

.td-state {
  padding: 80px 20px;
  color: var(--text-muted);
  font-size: 14px;
  text-align: center;
}

.td-state.is-error {
  color: var(--danger);
}

.td-hero {
  display: grid;
  grid-template-columns: minmax(0, 360px) minmax(0, 1fr);
  gap: 24px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 20px;
  background: var(--bg-secondary);
}

.td-cover {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  border-radius: 14px;
  background-color: var(--bg-tertiary);
  background-size: cover;
  background-position: center;
  background-image: linear-gradient(135deg, var(--accent-light), transparent 70%);
}

.td-cover-icon {
  font-size: 64px;
}

.td-hero-main {
  display: flex;
  flex-direction: column;
  gap: 10px;
  justify-content: center;
}

.td-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.td-title-row h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.td-tag {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.td-desc {
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.75;
}

.td-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  color: var(--text-muted);
  font-size: 12px;
}

.td-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 6px;
}

.td-btn {
  min-height: 38px;
  padding: 0 18px;
  border: 1px solid transparent;
  border-radius: 10px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.td-btn-primary {
  background: var(--text);
  color: var(--bg);
}

.td-proof {
  color: var(--text-muted);
  font-size: 11.5px;
}

.td-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  gap: 16px;
  margin-top: 16px;
}

.td-card {
  margin-top: 16px;
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--bg-secondary);
}

.td-grid .td-card {
  margin-top: 0;
}

.td-card h2 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 650;
}

.td-list {
  margin: 0;
  padding-left: 18px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.9;
}

.td-muted {
  margin: 0;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.7;
}

.td-block {
  margin-top: 16px;
}

.td-block > strong {
  display: block;
  margin-bottom: 8px;
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 650;
}

.td-specs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.td-specs > div {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--bg);
}

.td-specs span {
  color: var(--text-muted);
  font-size: 11px;
}

.td-specs strong {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.td-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.td-chips span {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 11.5px;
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
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--bg);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.6;
}

.td-faq {
  padding: 10px 0;
  border-top: 1px solid var(--border);
}

.td-faq:first-of-type {
  border-top: none;
  padding-top: 0;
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

.td-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 10px;
  margin-top: 14px;
}

.td-gallery figure {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
}

.td-gallery img {
  display: block;
  width: 100%;
  height: 130px;
  object-fit: contain;
}

.td-gallery figcaption {
  padding: 6px 9px;
  color: var(--text-muted);
  font-size: 11px;
}

.td-demo-name {
  margin-left: 8px;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 400;
}

.td-demo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 10px;
}

.td-demo-grid figure {
  margin: 0;
  border: 1px solid var(--border);
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
}

.td-demo-grid img {
  display: block;
  width: 100%;
  height: 140px;
  object-fit: contain;
}

.td-demo-grid figcaption {
  padding: 6px 9px;
  color: var(--text-muted);
  font-size: 11px;
}

.td-related {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.td-related-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  color: inherit;
  text-decoration: none;
  background: var(--bg);
}

.td-related-card:hover {
  border-color: var(--accent);
}

.td-related-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: 10px;
  background: var(--bg-tertiary);
  font-size: 18px;
}

.td-related-card span:last-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.td-related-card strong {
  color: var(--text);
  font-size: 13px;
}

.td-related-card em {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 11.5px;
  font-style: normal;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 900px) {
  .td-hero {
    grid-template-columns: 1fr;
  }
  .td-grid {
    grid-template-columns: 1fr;
  }
  .td-highlights {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 620px) {
  .td-main {
    padding: 8px 16px 60px;
  }
  .td-nav {
    padding: 14px 16px;
  }
  .td-specs {
    grid-template-columns: 1fr;
  }
}
</style>
