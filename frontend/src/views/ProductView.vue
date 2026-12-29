<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { errMsg } from "@/api/client";
import { getProductOverview, updateProduct } from "@/api/products";
import { createConversation, selectConversation } from "@/api/conversations";
import {
  createHardwareProject,
} from "@/api/hardware";
import ProductNav from "@/components/ProductNav.vue";
import ProductImages from "@/components/ProductImages.vue";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import type { Conversation, ProductImage, ProductOverview } from "@/types";
import type { HardwareProject } from "@/api/hardware";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const detail = ref<ProductOverview | null>(null);
const loading = ref(true);
const error = ref("");
const creatingChat = ref(false);
const creatingHardware = ref(false);
const saving = ref(false);
const statusBusy = ref(false);
const statusConfirmVisible = ref(false);
const statusConfirmAction = ref<"archive" | "restore">("archive");
const editVisible = ref(false);
const form = ref({ name: "", brief: "" });

const product = computed(() => detail.value?.product || null);
const readOnly = computed(() => product.value?.status === "archived");
const conversations = computed(() => detail.value?.conversations || []);
const hardwareProjects = computed(() => detail.value?.hardwareProjects || []);
const activeHardware = computed(() =>
  hardwareProjects.value.filter((project) => project.status !== "archived"),
);
const archivedHardware = computed(() =>
  hardwareProjects.value.filter((project) => project.status === "archived"),
);

const linkedProjects = computed(() => detail.value?.edaProjects || []);
const images = computed<ProductImage[]>(() => detail.value?.images || []);

const nextStep = computed(() => {
  if (!conversations.value.length) {
    return {
      title: "先聊清需求",
      description: "软件功能、硬件板卡或软硬结合都可以从一句话开始，AI 会帮你拆成可执行简报。",
      actionLabel: "开始需求对话",
      action: () => void startChat(),
    };
  }
  if (!hardwareProjects.value.length) {
    return {
      title: "把需求变成硬件草稿",
      description: "如果这份需求包含电路板，可以直接生成草稿；纯软件需求可以继续在对话里执行。",
      actionLabel: "生成硬件草稿",
      action: () => void createHardware(),
    };
  }
  const draft = hardwareProjects.value[0];
  return {
    title: "继续完善硬件草稿",
    description: "生成原理图/PCB 后，检查 DRC，再发送到本地 KiCad 继续正式设计。",
    actionLabel: "打开硬件草稿",
    action: () => openHardware(draft),
  };
});
const firmwareArtifacts = computed(() => detail.value?.firmwareArtifacts || []);
/** 平台固件产物已不在详情里同步返回，用这个廉价标记参与阶段判断 */
const sfFirmwareReady = computed(() => Boolean(detail.value?.sfFirmwareReady));
const briefs = computed(() => detail.value?.briefs || null);

const stageLabel = computed(() => {
  if (!product.value) return "";
  if (product.value.status === "archived") return "已归档";
  // 固件与产品版本 JSON 都算软件交付物，但阶段文案要区分（JSON ≠ 可烧录固件）
  if (
    firmwareArtifacts.value.some((item) => item.kind === "firmware") ||
    sfFirmwareReady.value
  ) {
    return "已产出固件";
  }
  if (firmwareArtifacts.value.length) return "已产出软件配置";
  if (
    hardwareProjects.value.some(
      (project) => project.design_status === "checked",
    )
  ) {
    return "设计已校验";
  }
  if (hardwareProjects.value.length) return "硬件草稿";
  if (briefs.value?.primary) return "需求已确认";
  if (conversations.value.length) return "需求沟通中";
  return "刚创建";
});

const templateSnapshot = computed<Record<string, any> | null>(() => {
  const raw = product.value?.template_snapshot_json;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
});

const lineageCapabilities = computed<string[]>(() => {
  const list = templateSnapshot.value?.capabilities;
  return Array.isArray(list) ? list.map(String).filter(Boolean) : [];
});

const showLineage = computed(
  () => Boolean(product.value?.template_id && templateSnapshot.value?.name),
);

function formatDate(value: string): string {
  return value ? value.slice(0, 16) : "";
}

function scrollToHash() {
  if (!route.hash) return;
  nextTick(() => {
    document
      .querySelector(route.hash)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

async function load() {
  const id = Number(route.params.id);
  if (!Number.isFinite(id) || id <= 0) {
    error.value = "无效的产品 ID";
    loading.value = false;
    return;
  }
  loading.value = true;
  error.value = "";
  try {
    if (auth.token) {
      try {
        await auth.loadMe();
      } catch {
        auth.clear();
        router.replace({ name: "login", query: { redirect: route.fullPath } });
        return;
      }
    }
    detail.value = await getProductOverview(id);
    scrollToHash();
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}

async function startChat() {
  if (!product.value || creatingChat.value) return;
  if (readOnly.value) {
    error.value = "产品已归档，仅支持查看，不能继续对话";
    return;
  }
  creatingChat.value = true;
  try {
    const conversation = await createConversation(product.value.id);
    await selectConversation(conversation.id);
    await router.push({
      name: "product-chat",
      params: { id: product.value.id },
      query: { conversationId: String(conversation.id) },
    });
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    creatingChat.value = false;
  }
}

async function continueChat() {
  if (readOnly.value) {
    error.value = "产品已归档，仅支持查看，不能继续对话";
    return;
  }
  const latest = conversations.value[0];
  if (latest) {
    await openConversation(latest);
    return;
  }
  await startChat();
}

async function openConversation(conversation: Conversation) {
  if (!product.value) return;
  try {
    await selectConversation(conversation.id);
    await router.push({
      name: "product-chat",
      params: { id: product.value.id },
      query: { conversationId: String(conversation.id) },
    });
  } catch (e) {
    error.value = errMsg(e);
  }
}

async function createHardware() {
  if (!product.value || creatingHardware.value) return;
  if (readOnly.value) {
    error.value = "产品已归档，仅支持查看，不能新增硬件设计";
    return;
  }
  creatingHardware.value = true;
  try {
    const { project } = await createHardwareProject(
      product.value.name,
      product.value.brief || "",
      product.value.id,
    );
    await router.push({
      name: "product-hardware",
      params: { id: product.value.id },
      query: { project: String(project.id) },
    });
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    creatingHardware.value = false;
  }
}

function openHardware(project: HardwareProject) {
  if (!product.value) return;
  void router.push({
    name: "product-hardware",
    params: { id: product.value.id },
    query: { project: String(project.id) },
  });
}

function openEdit() {
  if (!product.value) return;
  if (readOnly.value) {
    error.value = "产品已归档，仅支持查看，不能编辑产品";
    return;
  }
  form.value = {
    name: product.value.name,
    brief: product.value.brief || "",
  };
  editVisible.value = true;
}

async function saveEdit() {
  if (!product.value || saving.value) return;
  const name = form.value.name.trim();
  if (!name) {
    error.value = "产品名称不能为空";
    return;
  }
  saving.value = true;
  try {
    const updated = await updateProduct(product.value.id, {
      name,
      brief: form.value.brief.trim(),
    });
    if (detail.value) detail.value.product = updated;
    editVisible.value = false;
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    saving.value = false;
  }
}

function onImagesChanged(next: ProductImage[]): void {
  if (!detail.value) return;
  detail.value.images = next;
  const cover = next.find((image) => image.role === "cover");
  if (detail.value.product) detail.value.product.cover_url = cover?.url || null;
}

async function toggleArchive() {
  if (!product.value || statusBusy.value) return;
  const archived = product.value.status === "archived";
  statusConfirmAction.value = archived ? "restore" : "archive";
  statusConfirmVisible.value = true;
}

async function confirmStatusToggle() {
  if (!product.value || statusBusy.value) return;
  const archive = statusConfirmAction.value === "archive";
  statusBusy.value = true;
  try {
    const updated = await updateProduct(product.value.id, {
      status: archive ? "archived" : "active",
    });
    if (detail.value) detail.value.product = updated;
    statusConfirmVisible.value = false;
    if (archive) {
      await router.push({ name: "my-products", query: { status: "archived" } });
    }
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    statusBusy.value = false;
  }
}

function closeStatusConfirm() {
  if (!statusBusy.value) statusConfirmVisible.value = false;
}

onMounted(() => {
  void load();
});
watch(() => route.params.id, load);
watch(() => route.hash, scrollToHash);
</script>

<template>
  <div class="product-page">
    <ProductNav :product-id="Number(route.params.id)" :product-name="product?.name" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />

    <main class="product-main">
      <div v-if="loading" class="product-state">正在加载产品…</div>
      <div v-else-if="error && !product" class="product-state is-error">
        <p>{{ error }}</p>
        <router-link class="product-btn product-btn-ghost" :to="{ name: 'my-products' }">返回我的产品</router-link>
      </div>

      <template v-else-if="product">
        <div class="product-breadcrumb">
          <router-link :to="{ name: 'my-products' }">我的产品</router-link>
          <span>/</span>
          <span>{{ product.name }}</span>
        </div>

        <section id="overview" class="product-hero">
          <div class="product-hero-main">
            <div class="product-title-row">
              <h1>{{ product.name }}</h1>
              <span v-if="product.status === 'archived'" class="product-status-badge">已归档</span>
              <span v-else class="product-stage-badge">{{ stageLabel }}</span>
            </div>
            <p class="product-brief">{{ product.brief || "还没有产品简报，点击“编辑”补充产品目标与约束。" }}</p>
            <p v-if="product.status === 'archived'" class="product-archived-hint">
              该产品已归档，当前为只读状态：不能继续对话、编辑产品或新增硬件设计；已有对话和硬件设计可以查看，恢复产品后可继续编辑。
            </p>
            <div class="product-meta-row">
              <span>{{ conversations.length }} 个对话</span>
              <span>
                {{ activeHardware.length }} 个硬件设计<template v-if="archivedHardware.length">（{{ archivedHardware.length }} 个已归档）</template>
              </span>
              <span v-if="linkedProjects.length">{{ linkedProjects.length }} 个本地 KiCad 工程</span>
              <span>更新于 {{ formatDate(product.updated_at) }}</span>
            </div>
          </div>
          <div v-if="product.cover_url" class="product-hero-media">
            <img :src="product.cover_url" :alt="`${product.name} 封面图`" />
          </div>
          <div class="product-hero-actions">
            <button v-if="!readOnly" class="product-btn product-btn-primary" type="button" :disabled="creatingChat" @click="continueChat">
              {{ creatingChat ? "创建中…" : "继续对话" }}
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M5 12h14"></path>
                <path d="m13 6 6 6-6 6"></path>
              </svg>
            </button>
            <!-- <button class="product-btn product-btn-ghost" type="button" :disabled="creatingChat" @click="startChat">
              + 新对话
            </button> -->
            <button v-if="!readOnly" class="product-btn product-btn-ghost" type="button" @click="openEdit">编辑产品</button>
            <button
              v-if="product.status === 'archived'"
              class="product-btn product-btn-primary"
              type="button"
              :disabled="statusBusy"
              @click="toggleArchive"
            >
              恢复产品
            </button>
            <button
              v-else
              class="product-btn product-btn-ghost"
              type="button"
              :disabled="statusBusy"
              @click="toggleArchive"
            >
              归档产品
            </button>
          </div>
        </section>

        <div v-if="error" class="product-alert">{{ error }}</div>

        <section v-if="!readOnly && !conversations.length && !hardwareProjects.length" class="product-next">
          <div class="product-next-main">
            <span class="product-next-kicker">下一步</span>
            <strong>{{ nextStep.title }}</strong>
            <p>{{ nextStep.description }}</p>
          </div>
          <button class="product-btn product-btn-primary" type="button" @click="nextStep.action">
            {{ nextStep.actionLabel }}
          </button>
        </section>

        <ProductImages
          v-if="!readOnly || images.length"
          :product-id="product.id"
          :images="images"
          :read-only="readOnly"
          @changed="onImagesChanged"
          @error="error = $event"
        />

<!-- 不显示
        <section class="product-dashboard">
          <router-link
            class="product-dash-card"
            :to="{ name: 'product-chat', params: { id: product.id } }"
          >
            <span class="product-dash-kicker">对话</span>
            <strong class="product-dash-count">{{ conversations.length }}</strong>
            <p class="product-dash-desc">
              {{ recentConversation?.title || "还没有对话" }}
              <template v-if="recentConversation?.message_count">
                · {{ recentConversation.message_count }} 条消息
              </template>
            </p>
            <span class="product-dash-action">继续对话 →</span>
          </router-link>

          <router-link
            class="product-dash-card"
            :to="{ name: 'product-firmware', params: { id: product.id } }"
          >
            <span class="product-dash-kicker">软件固件</span>
            <strong class="product-dash-count">{{ firmwareArtifacts.length }}</strong>
            <p class="product-dash-desc">
              {{ firmwareArtifacts[0]?.task_name || "还没有固件" }}
            </p>
            <span class="product-dash-action">查看固件 →</span>
          </router-link>

          <router-link
            class="product-dash-card"
            :to="{ name: 'product-hardware', params: { id: product.id } }"
          >
            <span class="product-dash-kicker">硬件设计</span>
            <strong class="product-dash-count">{{ activeHardware.length }}</strong>
            <p class="product-dash-desc">
              {{ recentHardware?.name || "还没有硬件设计" }}
              <template v-if="recentHardware">
                · v{{ recentHardware.current_revision || 1 }} ·
                {{ designStatusLabel(recentHardware) }}
              </template>
              <template v-if="archivedHardware.length"> · 已归档 {{ archivedHardware.length }}</template>
            </p>
            <span class="product-dash-action">打开硬件 →</span>
          </router-link>

          <router-link
            class="product-dash-card"
            :to="{ name: 'product-local', params: { id: product.id } }"
          >
            <span class="product-dash-kicker">本地 KiCad 工程</span>
            <strong class="product-dash-count">{{ linkedProjects.length }}</strong>
            <p class="product-dash-desc">
              {{ recentLocal?.name || "还没有关联工程" }}
            </p>
            <span class="product-dash-action">查看工程 →</span>
          </router-link>
        </section> -->

        <section v-if="showLineage" class="product-lineage">
          <div class="product-lineage-main">
            <span class="product-lineage-kicker">来自模板</span>
            <strong>
              {{ templateSnapshot?.name }}
              <template v-if="templateSnapshot?.version">v{{ templateSnapshot.version }}</template>
            </strong>
            <p>创建产品时已锁定模板快照，之后模板的修改不会影响这个产品。</p>
            <div v-if="lineageCapabilities.length" class="product-lineage-tags">
              <span v-for="cap in lineageCapabilities.slice(0, 8)" :key="cap">{{ cap }}</span>
            </div>
          </div>
          <div class="product-lineage-meta">
            <span v-if="product.product_family">{{ product.product_family }}</span>
            <span>{{ product.product_scope === "software" ? "仅软件" : product.product_scope === "hardware" ? "仅硬件" : "软硬结合" }}</span>
            <span>{{ product.reference_mode === "kicad_project" ? "本地 KiCad 工程" : "AI 生成" }}</span>
            <span>{{ formatDate(product.created_at) }} 创建</span>
          </div>
        </section>
      </template>
    </main>

    <div
      v-if="statusConfirmVisible"
      class="product-modal-overlay"
      @click.self="closeStatusConfirm"
    >
      <div
        class="product-modal product-confirm"
        role="dialog"
        aria-modal="true"
        :aria-label="statusConfirmAction === 'archive' ? '归档产品' : '恢复产品'"
      >
        <span
          class="product-confirm-icon"
          :class="{ 'is-danger': statusConfirmAction === 'archive' }"
          aria-hidden="true"
        >
          <svg
            v-if="statusConfirmAction === 'archive'"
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
          <svg
            v-else
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M3 12a9 9 0 1 0 3-6.7"></path>
            <path d="M3 3v5h5"></path>
            <path d="M12 8v5l3 2"></path>
          </svg>
        </span>

        <h3>{{ statusConfirmAction === "archive" ? "归档这个产品？" : "恢复这个产品？" }}</h3>
        <p class="product-confirm-text">
          <template v-if="statusConfirmAction === 'archive'">
            「{{ product?.name }}」归档后不会出现在首页产品列表，但数据不会丢失。
          </template>
          <template v-else>
            「{{ product?.name }}」会重新出现在首页的进行中产品列表。
          </template>
        </p>

        <ul v-if="statusConfirmAction === 'archive'" class="product-confirm-list">
          <li>产品会从首页隐藏，可随时在「已归档」里找回</li>
          <li>已有对话和硬件设计全部保留</li>
        </ul>

        <footer>
          <button
            class="product-btn product-btn-ghost"
            type="button"
            :disabled="statusBusy"
            @click="closeStatusConfirm"
          >
            取消
          </button>
          <button
            class="product-btn"
            :class="statusConfirmAction === 'archive' ? 'product-btn-danger' : 'product-btn-primary'"
            type="button"
            :disabled="statusBusy"
            @click="confirmStatusToggle"
          >
            {{
              statusBusy
                ? "处理中…"
                : statusConfirmAction === "archive"
                  ? "确认归档"
                  : "确认恢复"
            }}
          </button>
        </footer>
      </div>
    </div>

    <div v-if="editVisible" class="product-modal-overlay">
      <div class="product-modal" role="dialog" aria-modal="true" aria-label="编辑产品">
        <h3>编辑产品</h3>
        <label>
          <span>产品名称</span>
          <input v-model="form.name" maxlength="200" />
        </label>
        <label>
          <span>产品描述</span>
          <textarea v-model="form.brief" rows="6" maxlength="10000" placeholder="产品目标、使用场景、接口、供电、尺寸与约束……"></textarea>
        </label>
        <footer>
          <button class="product-btn product-btn-ghost" type="button" @click="editVisible = false">取消</button>
          <button class="product-btn product-btn-primary" type="button" :disabled="saving" @click="saveEdit">
            {{ saving ? "保存中…" : "保存" }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.product-page {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}

.product-main {
  max-width: 1120px;
  margin: 0 auto;
  padding: 28px 28px 80px;
}

.product-breadcrumb {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 16px;
  color: var(--text-muted);
  font-size: 12px;
}

.product-breadcrumb a {
  color: var(--text-muted);
  text-decoration: none;
}

.product-breadcrumb a:hover {
  color: var(--accent);
}

.product-tabs-row {
  margin-bottom: 16px;
}

#overview,
#hardware,
#artifacts {
  scroll-margin-top: 84px;
}

.product-hero {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 28px;
  padding: 26px 28px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background:
    radial-gradient(ellipse at 90% 0%, var(--accent-light), transparent 55%),
    var(--bg-secondary);
  margin-bottom: 16px;
}

.product-hero-main {
  flex: 1;
  min-width: 0;
}

.product-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.product-title-row h1 {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.2;
}

.product-status-badge {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--warning-light);
  color: var(--warning);
  font-size: 11px;
  font-weight: 600;
}

.product-stage-badge {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.product-lineage {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-top: 16px;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg-secondary);
}

.product-lineage-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.product-lineage-kicker {
  color: var(--text-muted);
  font-size: 10.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.product-lineage-main strong {
  color: var(--text);
  font-size: 14px;
  font-weight: 650;
}

.product-lineage-main p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.product-lineage-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.product-lineage-tags span {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 11px;
}

.product-lineage-meta {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 6px 14px;
  color: var(--text-muted);
  font-size: 11.5px;
}

.product-archived-hint {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.product-brief {
  max-width: 720px;
  margin: 12px 0 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.75;
  white-space: pre-wrap;
}

.product-meta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin-top: 18px;
  color: var(--text-muted);
  font-size: 11.5px;
}

.product-hero-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.product-hero-media {
  flex-shrink: 0;
  width: 230px;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg);
}

.product-hero-media img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.product-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 15px;
  border: 1px solid transparent;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.18s, border-color 0.18s, color 0.18s;
}

.product-btn svg {
  width: 15px;
  height: 15px;
}

.product-btn-primary {
  background: var(--text);
  color: var(--bg);
}

.product-btn-primary:hover {
  opacity: 0.88;
}

.product-btn-ghost {
  border-color: var(--border);
  background: var(--bg);
  color: var(--text-secondary);
}

.product-btn-ghost:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.product-btn-danger {
  border-color: #dc2626;
  background: #dc2626;
  color: #fff;
}

.product-btn-danger:hover {
  border-color: #b91c1c;
  background: #b91c1c;
  color: #fff;
}

.product-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.product-alert {
  margin-top: 16px;
  padding: 10px 14px;
  border-radius: 9px;
  background: var(--danger-light);
  color: var(--danger);
  font-size: 12.5px;
}

.product-state {
  padding: 80px 20px;
  color: var(--text-muted);
  font-size: 14px;
  text-align: center;
}

.product-state.is-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  color: var(--danger);
}

.product-next {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin: 18px 0 18px;
  padding: 14px 18px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.product-next-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.product-next-kicker {
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--accent);
}

.product-next-main strong {
  font-size: 14px;
  color: var(--text);
}

.product-next-main p {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.product-next .product-btn {
  flex-shrink: 0;
}

.product-columns {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}

.product-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg-secondary);
}

.product-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.product-hardware-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.product-hardware-actions .product-panel-action {
  text-decoration: none;
}

.product-panel-head h2 {
  margin: 0;
  color: var(--text);
  font-size: 16px;
  font-weight: 650;
}

.product-panel-head p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.55;
}

.product-panel-action {
  flex-shrink: 0;
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.product-panel-action:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.product-panel-count {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.product-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.product-list-item {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  padding: 11px 12px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--bg);
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.product-list-item:hover {
  border-color: var(--border);
  background: var(--bg-secondary);
}

.product-archive {
  margin-top: 10px;
  font-size: 12px;
}

.product-archive summary {
  cursor: pointer;
  color: var(--text-muted);
  padding: 4px 2px;
}

.product-archive .product-list-item.is-archived {
  opacity: 0.72;
}

.product-archive .product-list-item.is-archived:hover {
  opacity: 1;
}

.product-list-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
  min-width: 0;
}

.product-list-main strong {
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.product-list-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: 11px;
}

.product-cat {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 10px;
}

.product-list-tag {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 10.5px;
}

.product-list-arrow {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 13px;
}

.product-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 5px;
  padding: 28px 18px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  color: var(--text-muted);
  font-size: 12px;
}

.product-empty p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
}

.product-empty .product-btn {
  margin-top: 8px;
}

.product-empty-hint {
  margin-top: 10px !important;
  font-size: 12px !important;
  font-weight: 400 !important;
  color: var(--text-muted) !important;
}

.product-empty-hint a {
  color: var(--accent);
  text-decoration: none;
}

.product-empty-hint a:hover {
  text-decoration: underline;
}

.product-empty.is-inline {
  padding: 20px 18px;
}

.product-artifacts {
  margin-top: 16px;
}

.product-deliverables {
  margin: 18px 0 18px;
}

.deliverable-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.deliverable-col {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.deliverable-col h3 {
  margin: 0 0 8px;
  font-size: 13px;
}

.deliverable-col.is-soon {
  opacity: 0.75;
}

.soon-badge {
  margin-left: 4px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 400;
}

.deliverable-hw {
  padding: 8px 0;
  border-top: 1px solid var(--border);
}

.deliverable-hw:first-of-type {
  border-top: none;
  padding-top: 0;
}

.deliverable-hw-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.deliverable-hw-head strong {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.deliverable-rev {
  color: var(--text-muted);
  font-size: 11px;
}

.deliverable-link {
  color: var(--accent);
  font-size: 11px;
  text-decoration: none;
  white-space: nowrap;
}

.deliverable-file {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  font-size: 11px;
}

.deliverable-file .mono {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
}

.deliverable-size {
  color: var(--text-muted);
  white-space: nowrap;
}

.deliverable-empty {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--text-muted);
  line-height: 1.6;
}

@media (max-width: 900px) {
  .deliverable-grid {
    grid-template-columns: 1fr;
  }
}

.product-local {
  margin-top: 16px;
}

.product-local-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.product-local-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
}

.product-local-name {
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.product-local-name:hover {
  color: var(--accent);
}

.product-local-meta {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}

.product-text-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
}

.product-text-btn:hover {
  color: var(--danger);
}

.product-local-link {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

.product-select {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 12px;
}

.product-artifact-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.product-artifact {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.product-artifact-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.product-artifact-main strong {
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.product-artifact-main span {
  color: var(--text-muted);
  font-size: 11px;
}

.product-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 23, 42, 0.42);
  backdrop-filter: blur(4px);
}

.product-modal {
  width: min(560px, 100%);
  max-height: 86vh;
  overflow-y: auto;
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--bg);
  box-shadow: 0 30px 80px rgba(15, 23, 42, 0.25);
}

.product-modal h3 {
  margin: 0 0 18px;
  font-size: 18px;
  font-weight: 650;
}

.product-modal label {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
}

.product-modal input,
.product-modal textarea,
.product-modal select {
  width: 100%;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  outline: none;
  resize: vertical;
}

.product-modal input:focus,
.product-modal textarea:focus,
.product-modal select:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-light);
}

.product-modal footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}

.product-confirm {
  width: min(460px, 100%);
  max-height: none;
}

.product-confirm-icon {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  margin-bottom: 14px;
  border-radius: 14px;
  background: var(--warning-light);
  color: var(--warning);
}

.product-confirm-icon.is-danger {
  background: var(--danger-light);
  color: var(--danger);
}

.product-confirm-icon svg {
  width: 22px;
  height: 22px;
}

.product-confirm h3 {
  margin: 0 0 8px;
}

.product-confirm-text {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13.5px;
  line-height: 1.7;
}

.product-confirm-list {
  margin: 12px 0 0;
  padding-left: 18px;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.8;
}

@media (max-width: 860px) {
  .product-main {
    padding: 20px 18px 60px;
  }
  .product-hero {
    flex-direction: column;
    padding: 20px;
  }
  .product-hero-actions {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .product-hero-media {
    width: min(100%, 340px);
    aspect-ratio: 16 / 9;
  }
  .product-columns {
    grid-template-columns: 1fr;
  }
  .product-lineage {
    flex-direction: column;
    gap: 10px;
  }
  .product-lineage-meta {
    justify-content: flex-start;
  }
}

@media (max-width: 520px) {
  .product-title-row h1 {
    font-size: 23px;
  }
  .product-panel {
    padding: 16px;
  }
}
</style>
