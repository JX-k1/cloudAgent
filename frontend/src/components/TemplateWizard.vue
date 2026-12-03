<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createProductTemplate,
  generateTemplateDraft,
  updateProductTemplate,
  uploadTemplateImage,
  type ProductTemplateInput,
  type TemplateCheck,
} from "@/api/productTemplates";
import { listModuleChips } from "@/api/moduleChips";
import { errMsg } from "@/api/client";
import { templateCategoryLabel } from "@/utils/templateLabels";
import { prepareImageUpload } from "@/utils/imageUpload";
import type { ModuleChip, ProductTemplate } from "@/types";

const props = defineProps<{
  modelValue: boolean;
  initial?: ProductTemplate | null;
  prefill?: ProductTemplateInput | null;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "saved", item: ProductTemplate): void;
}>();

const DELIVERABLE_PRESETS = [
  "固件",
  "原理图",
  "PCB",
  "BOM",
  "Gerber",
  "3D 模型",
  "结构件",
  "测试报告",
  "接线说明",
  "Web 控制端",
];

const CAPABILITY_PRESETS = [
  "wifi",
  "ble",
  "mqtt",
  "i2c",
  "spi",
  "uart",
  "display",
  "battery",
  "usb",
  "motor",
  "sensor",
  "ota",
  "camera",
  "audio",
  "语音",
];

const CATEGORY_OPTIONS = [
  { value: "sensor", label: "传感器" },
  { value: "power", label: "电源" },
  { value: "robot", label: "机器人" },
  { value: "ai_toy", label: "AI 玩具" },
  { value: "motor_driver", label: "电机驱动" },
  { value: "display", label: "显示" },
  { value: "iot", label: "物联网" },
  { value: "from-product", label: "产品提炼" },
  { value: "custom", label: "其他" },
];

interface FaqItem {
  q: string;
  a: string;
}

interface GalleryItem {
  url: string;
  caption: string;
}

const step = ref(0);
const saving = ref(false);
const chips = ref<ModuleChip[]>([]);
const editingId = ref<number | null>(null);
const originalStatus = ref<"draft" | "published" | "deprecated">("draft");
const aiIdea = ref("");
const aiBusy = ref(false);
const serverChecks = ref<TemplateCheck[]>([]);
const coverInput = ref<HTMLInputElement | null>(null);
const galleryInput = ref<HTMLInputElement | null>(null);
const uploadingCover = ref(false);
const uploadingGallery = ref(false);
const MAX_GALLERY = 8;

const form = reactive({
  name: "",
  icon: "🧩",
  tag: "",
  category: "sensor",
  categoryLabel: "传感器",
  description: "",
  coverUrl: "",
  author: "",
  scope: "both" as "software" | "hardware" | "both",
  difficulty: "beginner" as "beginner" | "intermediate" | "advanced",
  estimatedMinutes: 120 as number | null,
  productFamily: "",
  moduleChipId: null as number | null,
  referenceMode: "ai" as "ai" | "kicad_project",
  prompt: "",
  highlights: ["", "", ""],
  acceptance: [] as string[],
  deliverables: [] as string[],
  capabilities: [] as string[],
  questions: [] as string[],
  faq: [] as FaqItem[],
  gallery: [] as GalleryItem[],
  demoProductId: null as number | null,
  tagsText: "",
  constraintsText: "",
  hardwareSpecText: "",
  version: 1,
  status: "published" as "draft" | "published" | "deprecated",
  statusTouched: false,
  sortOrder: 0,
  enabled: true,
});

const customDeliverable = ref("");
const customCapability = ref("");
const customTag = ref("");

const isEditing = computed(() => editingId.value != null);

const jsonErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  const check = (key: string, text: string, label: string) => {
    if (!text.trim()) return;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        errors[key] = `${label}必须是 JSON 对象`;
      }
    } catch {
      errors[key] = `${label}不是合法 JSON`;
    }
  };
  check("constraints", form.constraintsText, "约束");
  check("spec", form.hardwareSpecText, "硬件 spec");
  return errors;
});

const localChecks = computed<TemplateCheck[]>(() => {
  const list: TemplateCheck[] = [];
  const push = (
    key: string,
    label: string,
    level: "blocking" | "warning",
    passed: boolean,
    hint?: string,
  ) => list.push({ key, label, level, passed, hint });

  push("name", "名称 2–40 字", "blocking", form.name.trim().length >= 2, "先填写模板名称");
  push(
    "prompt",
    "需求描述 ≥ 60 字",
    "blocking",
    form.prompt.trim().length >= 60,
    "需求描述太短，至少写清目标与交付",
  );
  push(
    "scope",
    "范围与交付物一致",
    "blocking",
    !(
      form.scope === "software" &&
      form.deliverables.some((item) => ["PCB", "Gerber", "原理图", "BOM"].includes(item))
    ),
    "仅软件模板不应包含硬件交付物",
  );
  push(
    "description",
    "一句话描述 10–60 字",
    "warning",
    form.description.trim().length >= 10,
    "首页卡片会显示这句话",
  );
  push("deliverables", "至少 2 项交付物", "warning", form.deliverables.length >= 2);
  push("capabilities", "能力标签非空", "warning", form.capabilities.length > 0);
  push("questions", "至少 2 条引导问题", "warning", form.questions.length >= 2);
  push("chip", "推荐芯片（可留空）", "warning", form.moduleChipId != null);
  push("cover", "封面图（缺失用图标）", "warning", Boolean(form.coverUrl.trim()));
  return [...list, ...serverChecks.value.filter((item) => item.key === "duplicate")];
});

const blockingCount = computed(
  () => localChecks.value.filter((item) => item.level === "blocking" && !item.passed).length,
);
const checkedPassed = computed(
  () => localChecks.value.filter((item) => item.passed).length,
);

const previewIcon = computed(() => (form.coverUrl.trim() ? "" : form.icon || "📦"));
const scopeLabel = computed(() =>
  form.scope === "software" ? "仅软件" : form.scope === "hardware" ? "仅硬件" : "软硬结合",
);
const difficultyLabel = computed(() =>
  form.difficulty === "advanced" ? "专业" : form.difficulty === "intermediate" ? "进阶" : "入门",
);
const timeLabel = computed(() => {
  const minutes = form.estimatedMinutes;
  if (!minutes) return "";
  return minutes < 60 ? `${minutes} 分钟` : `${Math.round((minutes / 60) * 10) / 10} 小时`;
});
const visibleDeliverables = computed(() => form.deliverables.slice(0, 5));
const categoryDisplay = computed(
  () => form.categoryLabel || templateCategoryLabel(form.category),
);

function resetForm(): void {
  const source = props.initial;
  if (source) {
    editingId.value = source.id;
    originalStatus.value = source.status || "published";
    form.name = source.name;
    form.icon = source.icon || "🧩";
    form.tag = source.tag || "";
    form.category = source.category || "custom";
    form.categoryLabel = source.category_label || templateCategoryLabel(source.category);
    form.description = source.description || "";
    form.coverUrl = source.cover_url || "";
    form.author = source.author || "";
    form.scope = source.scope || "both";
    form.difficulty = source.difficulty || "beginner";
    form.estimatedMinutes = source.estimated_minutes ?? 120;
    form.productFamily = source.product_family || "";
    form.moduleChipId = source.module_chip_id ?? null;
    form.referenceMode = source.reference_mode || "ai";
    form.prompt = source.prompt || "";
    form.highlights = normalizeHighlights(source.highlights_json);
    form.acceptance = toStringArray(source.acceptance_json);
    form.deliverables = toStringArray(source.deliverables_json);
    form.capabilities = toStringArray(source.capabilities_json);
    form.questions = toStringArray(source.questions_json);
    form.faq = normalizeFaq(source.faq_json);
    form.gallery = normalizeGallery(source.gallery_json);
    form.demoProductId = source.demo_product_id ?? null;
    form.tagsText = toStringArray(source.tags_json).join(", ");
    form.constraintsText = stringifyObject(source.constraints_json);
    form.hardwareSpecText = stringifyObject(source.hardware_spec_json);
    form.version = source.version || 1;
    form.status = source.status || "published";
    form.statusTouched = true;
    form.sortOrder = source.sort_order ?? 0;
    form.enabled = source.enabled === 1;
  } else {
    editingId.value = null;
    form.name = "";
    form.icon = "🧩";
    form.tag = "";
    form.category = "sensor";
    form.categoryLabel = "传感器";
    form.description = "";
    form.coverUrl = "";
    form.author = "";
    form.scope = "both";
    form.difficulty = "beginner";
    form.estimatedMinutes = 120;
    form.productFamily = "";
    form.moduleChipId = null;
    form.referenceMode = "ai";
    form.prompt = "";
    form.highlights = ["", "", ""];
    form.acceptance = [];
    form.deliverables = [];
    form.capabilities = [];
    form.questions = [];
    form.faq = [];
    form.gallery = [];
    form.demoProductId = null;
    form.tagsText = "";
    form.constraintsText = "";
    form.hardwareSpecText = "";
    form.version = 1;
    form.status = "published";
    form.statusTouched = false;
    form.sortOrder = 0;
    form.enabled = true;
    originalStatus.value = "draft";
  }
  if (props.prefill) applyDraft(props.prefill);
  step.value = 0;
  aiIdea.value = "";
  serverChecks.value = [];
}

function applyDraft(draft: ProductTemplateInput): void {
  if (draft.name !== undefined) form.name = String(draft.name).slice(0, 40);
  if (draft.icon !== undefined) form.icon = String(draft.icon);
  if (draft.tag !== undefined) form.tag = String(draft.tag ?? "").slice(0, 20);
  if (draft.category !== undefined) {
    form.category = String(draft.category ?? "custom");
  }
  if (draft.categoryLabel !== undefined) {
    form.categoryLabel = String(
      draft.categoryLabel ?? templateCategoryLabel(form.category),
    );
  }
  if (draft.description !== undefined) {
    form.description = String(draft.description ?? "").slice(0, 60);
  }
  if (draft.coverUrl !== undefined) form.coverUrl = String(draft.coverUrl ?? "");
  if (draft.author !== undefined) form.author = String(draft.author ?? "");
  if (draft.scope !== undefined) form.scope = draft.scope;
  if (draft.difficulty !== undefined) form.difficulty = draft.difficulty;
  if (draft.estimatedMinutes !== undefined) {
    form.estimatedMinutes = draft.estimatedMinutes ?? 120;
  }
  if (draft.productFamily !== undefined) {
    form.productFamily = String(draft.productFamily ?? "");
  }
  if (draft.moduleChipId !== undefined) {
    form.moduleChipId = draft.moduleChipId ?? null;
  }
  if (draft.referenceMode !== undefined) form.referenceMode = draft.referenceMode;
  if (draft.prompt !== undefined) form.prompt = String(draft.prompt ?? "");
  if (draft.highlights !== undefined) {
    form.highlights = normalizeHighlights(draft.highlights);
  }
  if (draft.acceptance !== undefined) {
    form.acceptance = toStringArray(draft.acceptance);
  }
  if (draft.deliverables !== undefined) {
    form.deliverables = toStringArray(draft.deliverables);
  }
  if (draft.capabilities !== undefined) {
    form.capabilities = toStringArray(draft.capabilities);
  }
  if (draft.questions !== undefined) {
    form.questions = toStringArray(draft.questions);
  }
  if (draft.faq !== undefined) form.faq = normalizeFaq(draft.faq);
  if (draft.gallery !== undefined) form.gallery = normalizeGallery(draft.gallery);
  if (draft.demoProductId !== undefined) {
    form.demoProductId = draft.demoProductId ?? null;
  }
  if (draft.tags !== undefined) form.tagsText = toStringArray(draft.tags).join(", ");
  if (draft.constraints !== undefined) {
    form.constraintsText = stringifyObject(draft.constraints);
  }
  if (draft.hardwareSpec !== undefined) {
    form.hardwareSpecText = stringifyObject(draft.hardwareSpec);
  }
  form.status = "published";
  form.statusTouched = false;
  form.enabled = true;
  if (draft.sortOrder !== undefined && draft.sortOrder !== null) {
    form.sortOrder = draft.sortOrder;
  }
  if (draft.version !== undefined && draft.version !== null) {
    form.version = draft.version;
  }
}

function normalizeHighlights(value: unknown): string[] {
  const list = toStringArray(value).slice(0, 3);
  return [list[0] || "", list[1] || "", list[2] || ""];
}

function normalizeFaq(value: unknown): FaqItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      const record = (item || {}) as Record<string, unknown>;
      return {
        q: String(record.q ?? record.question ?? ""),
        a: String(record.a ?? record.answer ?? ""),
      };
    })
    .filter((item) => item.q || item.a);
}

function normalizeGallery(value: unknown): GalleryItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return { url: item, caption: "" };
      const record = (item || {}) as Record<string, unknown>;
      return { url: String(record.url ?? ""), caption: String(record.caption ?? "") };
    })
    .filter((item) => item.url);
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
}

function stringifyObject(value: unknown): string {
  if (!value || (typeof value === "object" && !Object.keys(value).length)) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function selectCategory(value: string): void {
  form.category = value;
  const found = CATEGORY_OPTIONS.find((item) => item.value === value);
  form.categoryLabel = found && value !== "custom" ? found.label : form.categoryLabel;
}

function toggleDeliverable(item: string): void {
  const index = form.deliverables.indexOf(item);
  if (index >= 0) form.deliverables.splice(index, 1);
  else form.deliverables.push(item);
}

function addCustomDeliverable(): void {
  const value = customDeliverable.value.trim();
  if (!value) return;
  if (!form.deliverables.includes(value)) form.deliverables.push(value);
  customDeliverable.value = "";
}

function toggleCapability(item: string): void {
  const index = form.capabilities.indexOf(item);
  if (index >= 0) form.capabilities.splice(index, 1);
  else form.capabilities.push(item);
}

function addCustomCapability(): void {
  const value = customCapability.value.trim();
  if (!value) return;
  if (!form.capabilities.includes(value)) form.capabilities.push(value);
  customCapability.value = "";
}

function addTag(): void {
  const value = customTag.value.trim();
  if (!value) return;
  const tags = form.tagsText
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!tags.includes(value)) tags.push(value);
  form.tagsText = tags.join(", ");
  customTag.value = "";
}

function removeFrom(list: string[], item: string): void {
  const index = list.indexOf(item);
  if (index >= 0) list.splice(index, 1);
}

function addAcceptance(): void {
  form.acceptance.push("");
}

function addQuestion(): void {
  form.questions.push("");
}

function addFaq(): void {
  form.faq.push({ q: "", a: "" });
}

function chooseCover(): void {
  if (!uploadingCover.value) coverInput.value?.click();
}

function chooseGallery(): void {
  if (!uploadingGallery.value && form.gallery.length < MAX_GALLERY) {
    galleryInput.value?.click();
  }
}

async function onCoverFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || uploadingCover.value) return;
  uploadingCover.value = true;
  try {
    const prepared = await prepareImageUpload(file);
    form.coverUrl = await uploadTemplateImage(prepared.dataUrl);
    ElMessage.success("封面图已上传，保存模板后生效");
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    uploadingCover.value = false;
  }
}

async function onGalleryFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = "";
  if (!files.length || uploadingGallery.value) return;
  const capacity = MAX_GALLERY - form.gallery.length;
  if (capacity <= 0) {
    ElMessage.warning(`样例图最多 ${MAX_GALLERY} 张`);
    return;
  }
  uploadingGallery.value = true;
  try {
    for (const file of files.slice(0, capacity)) {
      const prepared = await prepareImageUpload(file);
      const url = await uploadTemplateImage(prepared.dataUrl);
      form.gallery.push({ url, caption: "" });
    }
    if (files.length > capacity) {
      ElMessage.warning(`样例图最多 ${MAX_GALLERY} 张，多余的已忽略`);
    }
    ElMessage.success("样例图已上传，保存模板后生效");
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    uploadingGallery.value = false;
  }
}

function clearCover(): void {
  form.coverUrl = "";
}

function removeGallery(index: number): void {
  form.gallery.splice(index, 1);
}

function removeAt<T>(list: T[], index: number): void {
  list.splice(index, 1);
}

function canNext(current: number): boolean {
  if (current === 0) return form.name.trim().length >= 2;
  if (current === 2) return form.prompt.trim().length >= 20;
  return true;
}

function next(): void {
  if (!canNext(step.value)) {
    ElMessage.warning(step.value === 0 ? "请先填写模板名称" : "请先填写需求描述");
    return;
  }
  serverChecks.value = [];
  step.value = Math.min(4, step.value + 1);
}

function prev(): void {
  step.value = Math.max(0, step.value - 1);
}

function parseJson(text: string, label: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${label}必须是 JSON 对象`);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new Error(errMsg(err) || `${label}格式不正确`);
  }
}

function buildPayload(status: "draft" | "published" | "deprecated"): ProductTemplateInput {
  return {
    name: form.name.trim(),
    icon: form.icon.trim() || "📦",
    tag: form.tag.trim() || null,
    category: form.category || null,
    categoryLabel: form.categoryLabel.trim() || null,
    scope: form.scope,
    productFamily: form.productFamily.trim() || null,
    capabilities: form.capabilities.map((item) => item.trim()).filter(Boolean),
    constraints: parseJson(form.constraintsText, "约束"),
    hardwareSpec: parseJson(form.hardwareSpecText, "硬件 spec"),
    deliverables: form.deliverables.map((item) => item.trim()).filter(Boolean),
    questions: form.questions.map((item) => item.trim()).filter(Boolean),
    difficulty: form.difficulty,
    estimatedMinutes: form.estimatedMinutes,
    version: form.version,
    status,
    referenceMode: form.referenceMode,
    description: form.description.trim() || null,
    coverUrl: form.coverUrl.trim() || null,
    highlights: form.highlights.map((item) => item.trim()).filter(Boolean),
    acceptance: form.acceptance.map((item) => item.trim()).filter(Boolean),
    faq: form.faq
      .map((item) => ({ q: item.q.trim(), a: item.a.trim() }))
      .filter((item) => item.q && item.a),
    gallery: form.gallery
      .map((item) => ({ url: item.url.trim(), caption: item.caption.trim() }))
      .filter((item) => item.url),
    tags: form.tagsText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    author: form.author.trim() || null,
    demoProductId: form.demoProductId,
    prompt: form.prompt.trim(),
    moduleChipId: form.moduleChipId,
    sortOrder: form.sortOrder,
    enabled: form.enabled,
  };
}

async function save(status: "draft" | "published"): Promise<void> {
  if (form.name.trim().length < 2) {
    step.value = 0;
    ElMessage.warning("请先填写模板名称");
    return;
  }
  if (status === "published" && blockingCount.value > 0) {
    const first = localChecks.value.find(
      (item) => item.level === "blocking" && !item.passed,
    );
    ElMessage.warning(first?.hint || "还有必填项未完成");
    return;
  }
  saving.value = true;
  try {
    const effectiveStatus =
      isEditing.value && originalStatus.value === "published" && status === "draft"
        ? "published"
        : status;
    const payload = buildPayload(effectiveStatus);
    const item = isEditing.value
      ? await updateProductTemplate(editingId.value as number, payload)
      : await createProductTemplate(payload);
    ElMessage.success(
      status === "published"
        ? "模板已发布"
        : effectiveStatus === "published"
          ? "已保存（保持发布状态）"
          : "已保存为草稿",
    );
    clearAutosave();
    emit("saved", item);
    close();
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    saving.value = false;
  }
}

async function runAi(): Promise<void> {
  const idea = aiIdea.value.trim();
  if (idea.length < 4) {
    ElMessage.warning("先写一句产品想法，比如「做一个 ESP32 温湿度计」");
    return;
  }
  aiBusy.value = true;
  try {
    const result = await generateTemplateDraft(idea);
    applyDraft(result.draft);
    serverChecks.value = result.checks.filter((item) => item.key === "duplicate");
    if (result.warnings.length) {
      ElMessage.warning(result.warnings.join("；"));
    } else {
      ElMessage.success("已生成模板草案，请检查后发布");
    }
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    aiBusy.value = false;
  }
}

function close(): void {
  emit("update:modelValue", false);
}

const AUTOSAVE_KEY = "template-wizard-autosave";
let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let hydrating = false;

function scheduleAutosave(): void {
  if (hydrating) return;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    if (!form.name.trim()) return;
    try {
      localStorage.setItem(
        AUTOSAVE_KEY,
        JSON.stringify({
          editingId: editingId.value,
          savedAt: Date.now(),
          step: step.value,
          form,
        }),
      );
    } catch {
      // 本地存储不可用时忽略
    }
  }, 800);
}

async function restoreAutosave(): Promise<void> {
  let stored: any = null;
  try {
    stored = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) || "null");
  } catch {
    return;
  }
  if (!stored?.form?.name) return;
  if ((stored.editingId ?? null) !== (editingId.value ?? null)) return;
  try {
    await ElMessageBox.confirm(
      `发现 ${new Date(stored.savedAt || Date.now()).toLocaleString()} 的本地草稿，是否恢复？`,
      "恢复未保存草稿",
      { confirmButtonText: "恢复", cancelButtonText: "忽略" },
    );
  } catch {
    return;
  }
  Object.assign(form, stored.form);
  if (typeof stored.step === "number") {
    step.value = Math.min(4, Math.max(0, stored.step));
  }
}

function clearAutosave(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    // ignore
  }
}

watch(form, scheduleAutosave, { deep: true });
watch(step, scheduleAutosave);

watch(
  () => props.modelValue,
  async (visible) => {
    if (!visible) return;
    hydrating = true;
    resetForm();
    if (!chips.value.length) {
      try {
        chips.value = await listModuleChips();
      } catch {
        chips.value = [];
      }
    }
    hydrating = false;
    await restoreAutosave();
  },
  { immediate: true },
);

watch(
  () => form.category,
  (value) => {
    if (value === "custom") return;
    const found = CATEGORY_OPTIONS.find((item) => item.value === value);
    if (found) form.categoryLabel = found.label;
  },
);
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="isEditing ? '编辑产品模板' : '新建产品模板'"
    width="1080px"
    top="4vh"
    :close-on-click-modal="false"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="tw-layout">
      <div class="tw-main">
        <el-steps :active="step" finish-status="success" simple class="tw-steps">
          <el-step title="基本信息" />
          <el-step title="场景与芯片" />
          <el-step title="需求描述" />
          <el-step title="交付物" />
          <el-step title="高级与发布" />
        </el-steps>

        <div v-show="step === 0" class="tw-step">
          <div class="tw-ai">
            <div class="tw-ai-head">
              <strong>用一句话生成模板草案</strong>
              <span>AI 会填好名称、需求、交付物与引导问题，你再微调</span>
            </div>
            <div class="tw-ai-row">
              <el-input
                v-model="aiIdea"
                placeholder="例如：做一个 ESP32-S3 的桌面温湿度计，带 OLED 和 Wi-Fi 上报"
                @keyup.enter="runAi"
              />
              <el-button type="primary" :loading="aiBusy" @click="runAi">AI 生成</el-button>
            </div>
          </div>

          <el-form label-width="96px">
            <el-form-item label="模板名称" required>
              <el-input v-model="form.name" maxlength="40" placeholder="例如：智能温控器" show-word-limit />
            </el-form-item>
            <el-form-item label="一句话描述" required>
              <el-input
                v-model="form.description"
                type="textarea"
                :rows="2"
                maxlength="60"
                show-word-limit
                placeholder="会显示在首页卡片上，20–60 字"
              />
            </el-form-item>
            <el-form-item label="图标">
              <el-input v-model="form.icon" maxlength="4" style="width: 100px" />
              <span class="tw-hint">emoji 或 1–2 个汉字</span>
            </el-form-item>
            <el-form-item label="分类">
              <el-select :model-value="form.category" style="width: 180px" @change="selectCategory">
                <el-option
                  v-for="option in CATEGORY_OPTIONS"
                  :key="option.value"
                  :label="option.label"
                  :value="option.value"
                />
              </el-select>
              <el-input v-model="form.categoryLabel" style="width: 180px; margin-left: 8px" placeholder="分类中文名" />
            </el-form-item>
            <el-form-item label="标签">
              <el-input v-model="form.tag" maxlength="20" placeholder="例如：固件 + 电路" />
            </el-form-item>
            <el-form-item label="封面图">
              <div class="tw-media-cover">
                <div class="tw-media-cover-preview" :class="{ 'is-empty': !form.coverUrl }">
                  <img v-if="form.coverUrl" :src="form.coverUrl" alt="模板封面预览" />
                  <span v-else>暂无封面</span>
                </div>
                <div class="tw-media-cover-side">
                  <div class="tw-row">
                    <el-button size="small" :loading="uploadingCover" @click="chooseCover">
                      上传封面
                    </el-button>
                    <el-button
                      v-if="form.coverUrl"
                      size="small"
                      text
                      type="danger"
                      @click="clearCover"
                    >
                      移除
                    </el-button>
                  </div>
                  <el-input v-model="form.coverUrl" placeholder="也可填写图片 URL（留空用图标 + 渐变兜底）" />
                  <span class="tw-hint">PNG / JPEG / WebP，≤20MB；超过 2MB 自动压缩</span>
                </div>
              </div>
              <input
                ref="coverInput"
                type="file"
                class="tw-file-input"
                data-role="cover"
                accept="image/png,image/jpeg,image/webp"
                @change="onCoverFile"
              />
            </el-form-item>
            <el-form-item label="作者">
              <el-input v-model="form.author" maxlength="40" placeholder="负责人/团队，可留空" />
            </el-form-item>
          </el-form>
        </div>

        <div v-show="step === 1" class="tw-step">
          <el-form label-width="96px">
            <el-form-item label="产品范围">
              <el-radio-group v-model="form.scope">
                <el-radio-button value="both">软硬结合</el-radio-button>
                <el-radio-button value="hardware">仅硬件</el-radio-button>
                <el-radio-button value="software">仅软件</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item label="难度">
              <el-radio-group v-model="form.difficulty">
                <el-radio-button value="beginner">入门</el-radio-button>
                <el-radio-button value="intermediate">进阶</el-radio-button>
                <el-radio-button value="advanced">专业</el-radio-button>
              </el-radio-group>
              <el-input-number v-model="form.estimatedMinutes" :min="0" :step="30" style="margin-left: 12px" />
              <span class="tw-hint">预计分钟，用于卡片上的时长</span>
            </el-form-item>
            <el-form-item label="推荐芯片">
              <el-select
                v-model="form.moduleChipId"
                clearable
                filterable
                placeholder="不指定，让 AI 推荐"
                style="width: 100%"
              >
                <el-option
                  v-for="chip in chips"
                  :key="chip.id"
                  :label="`${chip.type === 'chip' ? '💾' : '📦'} ${chip.name}`"
                  :value="chip.id"
                />
              </el-select>
            </el-form-item>
            <el-form-item label="产品族">
              <el-input v-model="form.productFamily" placeholder="sensor_node / motor_driver / ai_toy" />
              <span class="tw-hint">用于匹配硬件参考设计</span>
            </el-form-item>
            <el-form-item label="参考模式">
              <el-radio-group v-model="form.referenceMode">
                <el-radio-button value="ai">AI 生成 KiCad</el-radio-button>
                <el-radio-button value="kicad_project">本地 KiCad 工程</el-radio-button>
              </el-radio-group>
            </el-form-item>
          </el-form>
        </div>

        <div v-show="step === 2" class="tw-step">
          <el-form label-width="96px">
            <el-form-item label="需求描述" required>
              <el-input
                v-model="form.prompt"
                type="textarea"
                :rows="10"
                maxlength="4000"
                show-word-limit
                placeholder="写清目标、约束、交付物和验收标准。用户点击模板后会把这段内容填进产品输入框，仍可修改。"
              />
            </el-form-item>
            <el-form-item label="三条卖点">
              <div class="tw-column">
                <el-input
                  v-for="(_, index) in form.highlights"
                  :key="index"
                  v-model="form.highlights[index]"
                  maxlength="60"
                  :placeholder="`卖点 ${index + 1}（可留空）`"
                />
              </div>
            </el-form-item>
            <el-form-item label="验收标准">
              <div class="tw-column">
                <div v-for="(_, index) in form.acceptance" :key="index" class="tw-row">
                  <el-input v-model="form.acceptance[index]" maxlength="200" placeholder="例如：控温误差 ≤ 0.5℃" />
                  <el-button text type="danger" @click="removeAt(form.acceptance, index)">删除</el-button>
                </div>
                <el-button text type="primary" @click="addAcceptance">+ 添加验收标准</el-button>
              </div>
            </el-form-item>
          </el-form>
        </div>

        <div v-show="step === 3" class="tw-step">
          <el-form label-width="96px">
            <el-form-item label="交付物">
              <div class="tw-chip-grid">
                <button
                  v-for="item in DELIVERABLE_PRESETS"
                  :key="item"
                  type="button"
                  class="tw-chip"
                  :class="{ active: form.deliverables.includes(item) }"
                  @click="toggleDeliverable(item)"
                >
                  {{ item }}
                </button>
              </div>
              <div class="tw-row" style="margin-top: 8px">
                <el-input v-model="customDeliverable" placeholder="自定义交付物" style="width: 220px" />
                <el-button @click="addCustomDeliverable">添加</el-button>
              </div>
              <div v-if="form.deliverables.length" class="tw-tags">
                <el-tag
                  v-for="item in form.deliverables"
                  :key="item"
                  closable
                  @close="removeFrom(form.deliverables, item)"
                >
                  {{ item }}
                </el-tag>
              </div>
            </el-form-item>

            <el-form-item label="能力标签">
              <div class="tw-chip-grid">
                <button
                  v-for="item in CAPABILITY_PRESETS"
                  :key="item"
                  type="button"
                  class="tw-chip"
                  :class="{ active: form.capabilities.includes(item) }"
                  @click="toggleCapability(item)"
                >
                  {{ item }}
                </button>
              </div>
              <div class="tw-row" style="margin-top: 8px">
                <el-input v-model="customCapability" placeholder="自定义能力" style="width: 220px" />
                <el-button @click="addCustomCapability">添加</el-button>
              </div>
            </el-form-item>

            <el-form-item label="引导问题">
              <div class="tw-column">
                <div v-for="(_, index) in form.questions" :key="index" class="tw-row">
                  <el-input v-model="form.questions[index]" maxlength="200" placeholder="例如：是否需要电池供电？" />
                  <el-button text type="danger" @click="removeAt(form.questions, index)">删除</el-button>
                </div>
                <el-button text type="primary" @click="addQuestion">+ 添加问题</el-button>
              </div>
            </el-form-item>

            <el-form-item label="标签">
              <div class="tw-row">
                <el-input v-model="form.tagsText" placeholder="逗号分隔，例如：温控, OLED, 继电器" />
                <el-input v-model="customTag" placeholder="加一个标签" style="width: 160px" />
                <el-button @click="addTag">添加</el-button>
              </div>
            </el-form-item>
          </el-form>
        </div>

        <div v-show="step === 4" class="tw-step">
          <el-form label-width="96px">
            <el-form-item label="约束 JSON">
              <el-input
                v-model="form.constraintsText"
                type="textarea"
                :rows="3"
                placeholder='{"layers":2,"maxBoardMm":100}'
              />
              <span v-if="jsonErrors.constraints" class="tw-hint is-error">{{ jsonErrors.constraints }}</span>
            </el-form-item>
            <el-form-item label="硬件 spec">
              <el-input
                v-model="form.hardwareSpecText"
                type="textarea"
                :rows="3"
                placeholder='{"board":{"widthMm":50,"heightMm":40,"layers":2}}'
              />
              <span v-if="jsonErrors.spec" class="tw-hint is-error">{{ jsonErrors.spec }}</span>
            </el-form-item>

            <el-form-item label="常见问题">
              <div class="tw-column">
                <div v-for="(_, index) in form.faq" :key="index" class="tw-faq-row">
                  <el-input v-model="form.faq[index].q" placeholder="问题" />
                  <el-input v-model="form.faq[index].a" type="textarea" :rows="2" placeholder="回答" />
                  <el-button text type="danger" @click="removeAt(form.faq, index)">删除</el-button>
                </div>
                <el-button text type="primary" @click="addFaq">+ 添加问答</el-button>
              </div>
            </el-form-item>

            <el-form-item label="样例图">
              <div class="tw-gallery">
                <div
                  v-for="(item, index) in form.gallery"
                  :key="`${item.url}-${index}`"
                  class="tw-gallery-card"
                >
                  <div class="tw-gallery-thumb">
                    <img v-if="item.url" :src="item.url" alt="样例图" loading="lazy" />
                  </div>
                  <el-input
                    v-model="form.gallery[index].caption"
                    maxlength="120"
                    placeholder="说明（可选）"
                  />
                  <el-button text type="danger" @click="removeGallery(index)">删除</el-button>
                </div>
                <button
                  v-if="form.gallery.length < MAX_GALLERY"
                  type="button"
                  class="tw-gallery-add"
                  :disabled="uploadingGallery"
                  @click="chooseGallery"
                >
                  <span class="tw-gallery-add-plus">+</span>
                  <span>{{ uploadingGallery ? "上传中…" : "上传样例图" }}</span>
                  <small>{{ form.gallery.length }} / {{ MAX_GALLERY }}</small>
                </button>
              </div>
              <input
                ref="galleryInput"
                type="file"
                class="tw-file-input"
                data-role="gallery"
                multiple
                accept="image/png,image/jpeg,image/webp"
                @change="onGalleryFiles"
              />
            </el-form-item>

            <el-form-item label="示例产品">
              <el-input-number
                v-model="form.demoProductId"
                :min="1"
                placeholder="产品 ID（可留空）"
              />
              <span class="tw-hint">填写跑通的产品 ID 后，详情页会展示它的真实产物</span>
            </el-form-item>

            <el-form-item label="版本/排序">
              <el-input-number v-model="form.version" :min="1" />
              <el-input-number v-model="form.sortOrder" :min="0" :step="10" style="margin-left: 12px" />
              <el-switch v-model="form.enabled" style="margin-left: 12px" active-text="启用" />
            </el-form-item>
          </el-form>
        </div>
      </div>

      <aside class="tw-side">
        <div class="tw-preview-label">首页卡片预览</div>
        <div class="tw-preview-card">
          <div
            class="tw-preview-cover"
            :style="form.coverUrl ? { backgroundImage: `url(${form.coverUrl})` } : {}"
          >
            <span v-if="previewIcon">{{ previewIcon }}</span>
          </div>
          <div class="tw-preview-body">
            <strong>{{ form.name || "模板名称" }}</strong>
            <p>{{ form.description || "一句话描述会显示在这里" }}</p>
            <span class="tw-preview-meta">
              {{ scopeLabel }} · {{ difficultyLabel }}
              <template v-if="timeLabel"> · {{ timeLabel }}</template>
              <template v-if="categoryDisplay"> · {{ categoryDisplay }}</template>
            </span>
            <div v-if="visibleDeliverables.length" class="tw-preview-chips">
              <span v-for="item in visibleDeliverables" :key="item">{{ item }}</span>
            </div>
          </div>
        </div>

        <div class="tw-checks">
          <div class="tw-checks-head">
            <strong>发布体检</strong>
            <span>{{ checkedPassed }}/{{ localChecks.length }} 通过</span>
          </div>
          <ul>
            <li v-for="item in localChecks" :key="item.key" :class="{ 'is-pass': item.passed }">
              <span class="tw-check-icon">{{ item.passed ? "✓" : item.level === "blocking" ? "✕" : "!" }}</span>
              <span class="tw-check-main">
                {{ item.label }}
                <em v-if="!item.passed && item.hint">{{ item.hint }}</em>
              </span>
            </li>
          </ul>
          <p v-if="blockingCount" class="tw-checks-hint">
            修正 {{ blockingCount }} 个必填项后即可发布；也可以先保存为草稿。
          </p>
        </div>
      </aside>
    </div>

    <template #footer>
      <div class="tw-footer">
        <el-button v-if="step > 0" @click="prev">上一步</el-button>
        <span class="tw-footer-spacer" />
        <el-button @click="close">取消</el-button>
        <el-button :loading="saving" @click="save('draft')">保存草稿</el-button>
        <el-button v-if="step < 4" type="primary" @click="next">下一步</el-button>
        <el-button
          v-else
          type="primary"
          :loading="saving"
          :disabled="blockingCount > 0"
          @click="save('published')"
        >
          发布模板
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.tw-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 300px;
  gap: 18px;
}

.tw-steps {
  margin-bottom: 16px;
}

.tw-step {
  min-height: 360px;
}

.tw-hint {
  margin-left: 10px;
  color: var(--c-text3);
  font-size: 12px;
}

.tw-hint.is-error {
  color: var(--danger);
  margin-left: 0;
  display: block;
  margin-top: 4px;
}

.tw-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.tw-column {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.tw-file-input {
  display: none;
}

.tw-media-cover {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  align-items: start;
  gap: 14px;
  width: 100%;
}

.tw-media-cover-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
  color: var(--text-muted);
  font-size: 12px;
}

.tw-media-cover-preview img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tw-media-cover-side {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.tw-media-cover-side .tw-hint {
  margin-left: 0;
}

.tw-gallery {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  width: 100%;
}

.tw-gallery-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.tw-gallery-thumb {
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border-radius: 8px;
  background: var(--bg-tertiary);
}

.tw-gallery-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tw-gallery-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 150px;
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: 10px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.tw-gallery-add:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.tw-gallery-add:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.tw-gallery-add-plus {
  font-size: 22px;
  line-height: 1;
}

.tw-gallery-add small {
  color: var(--text-muted);
  font-size: 10.5px;
}

.tw-faq-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) auto;
  gap: 8px;
  align-items: start;
  margin-bottom: 4px;
}

.tw-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tw-chip {
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.tw-chip.active {
  border-color: var(--accent);
  background: var(--accent-light);
  color: var(--accent);
  font-weight: 600;
}

.tw-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.tw-ai {
  margin-bottom: 16px;
  padding: 12px 14px;
  border: 1px dashed color-mix(in srgb, var(--accent) 40%, var(--border));
  border-radius: 12px;
  background: var(--accent-light);
}

.tw-ai-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 8px;
}

.tw-ai-head strong {
  color: var(--accent);
  font-size: 13px;
}

.tw-ai-head span {
  color: var(--text-muted);
  font-size: 11.5px;
}

.tw-ai-row {
  display: flex;
  gap: 8px;
}

.tw-side {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tw-preview-label {
  color: var(--c-text3);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.tw-preview-card {
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg-secondary);
  overflow: hidden;
}

.tw-preview-cover {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 96px;
  background: linear-gradient(135deg, var(--accent-light), transparent 70%);
  background-size: cover;
  background-position: center;
  font-size: 34px;
}

.tw-preview-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
}

.tw-preview-body strong {
  color: var(--text);
  font-size: 14px;
}

.tw-preview-body p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.tw-preview-meta {
  color: var(--text-muted);
  font-size: 11px;
}

.tw-preview-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 2px;
}

.tw-preview-chips span {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-muted);
  font-size: 10.5px;
}

.tw-checks {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg-secondary);
}

.tw-checks-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.tw-checks-head strong {
  color: var(--text);
  font-size: 12.5px;
}

.tw-checks-head span {
  color: var(--text-muted);
  font-size: 11px;
}

.tw-checks ul {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.tw-checks li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.5;
}

.tw-check-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--warning-light);
  color: var(--warning);
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}

.tw-checks li.is-pass .tw-check-icon {
  background: var(--success-light, #dcfce7);
  color: var(--success, #16a34a);
}

.tw-check-main {
  display: flex;
  flex-direction: column;
}

.tw-check-main em {
  color: var(--text-muted);
  font-size: 10.5px;
  font-style: normal;
}

.tw-checks-hint {
  margin: 10px 0 0;
  color: var(--warning);
  font-size: 11px;
  line-height: 1.5;
}

.tw-footer {
  display: flex;
  align-items: center;
  width: 100%;
}

.tw-footer-spacer {
  flex: 1;
}

@media (max-width: 980px) {
  .tw-layout {
    grid-template-columns: 1fr;
  }
  .tw-side {
    order: -1;
  }
  .tw-faq-row {
    grid-template-columns: 1fr;
  }
}
</style>
