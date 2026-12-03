<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createProductTemplate,
  deleteProductTemplate,
  dryRunProductTemplate,
  exportProductTemplate,
  getProductTemplateTrend,
  importProductTemplate,
  listAllProductTemplates,
  listProductTemplateVersions,
  previewTemplateFromProduct,
  updateProductTemplate,
  type ProductTemplateInput,
} from "@/api/productTemplates";
import { listModuleChips } from "@/api/moduleChips";
import { errMsg } from "@/api/client";
import TemplateWizard from "@/components/TemplateWizard.vue";
import type { ModuleChip, ProductTemplate } from "@/types";

interface TemplateForm {
  name: string;
  icon: string;
  tag: string;
  category: string;
  scope: "software" | "hardware" | "both";
  productFamily: string;
  capabilitiesText: string;
  constraintsText: string;
  briefText: string;
  hardwareSpecText: string;
  deliverablesText: string;
  questionsText: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  estimatedMinutes: number | null;
  version: number;
  status: "draft" | "published" | "deprecated";
  referenceMode: "ai" | "kicad_project";
  description: string;
  prompt: string;
  moduleChipId: number | null;
  sortOrder: number;
  enabled: boolean;
}

const list = ref<ProductTemplate[]>([]);
const chips = ref<ModuleChip[]>([]);
const loading = ref(false);
const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const form = ref<TemplateForm>(emptyForm());
const fromProductVisible = ref(false);
const fromProductId = ref<number | null>(null);
const fromProductLoading = ref(false);
const fromProductUpdate = ref(true);
const dryRunVisible = ref(false);
const dryRunLoading = ref(false);
const dryRunResult = ref<any>(null);
const versionsVisible = ref(false);
const versionsLoading = ref(false);
const versions = ref<any[]>([]);
const versionsTemplateName = ref("");
const templateTrend = ref<Array<{ day: string; source: string; count: number }>>([]);
const wizardVisible = ref(false);
const wizardPrefill = ref<ProductTemplateInput | null>(null);
const wizardInitial = ref<ProductTemplate | null>(null);
const importInput = ref<HTMLInputElement | null>(null);
const importing = ref(false);
const versionsTemplateId = ref<number | null>(null);
const diffRows = ref<Array<{ field: string; before: string; after: string }>>([]);
const diffVersionLabel = ref("");

const enabledCount = computed(() => list.value.filter((item) => item.enabled === 1).length);
const jsonErrors = computed<Record<string, string>>(() => {
  const errors: Record<string, string> = {};
  const check = (
    key: string,
    text: string,
    kind: "object" | "array",
    label: string,
  ) => {
    const value = text.trim();
    if (!value) return;
    try {
      const parsed = JSON.parse(value);
      if (
        kind === "object" &&
        (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      ) {
        errors[key] = `${label}必须是 JSON 对象`;
        return;
      }
      if (kind === "array" && !Array.isArray(parsed)) {
        errors[key] = `${label}必须是 JSON 数组`;
      }
    } catch {
      errors[key] = `${label}不是合法 JSON`;
    }
  };
  check("constraintsText", form.value.constraintsText, "object", "约束");
  check("briefText", form.value.briefText, "object", "简报默认值");
  check("hardwareSpecText", form.value.hardwareSpecText, "object", "硬件 spec");
  check("deliverablesText", form.value.deliverablesText, "array", "交付物");
  check("questionsText", form.value.questionsText, "array", "引导问题");
  return errors;
});
const hasJsonError = computed(() => Object.keys(jsonErrors.value).length > 0);
const advancedFilled = computed(
  () =>
    [
      form.value.capabilitiesText,
      form.value.constraintsText,
      form.value.briefText,
      form.value.hardwareSpecText,
      form.value.deliverablesText,
      form.value.questionsText,
    ].filter((value) => value.trim()).length,
);
const templateStats = computed(() => {
  const totalProducts = list.value.reduce(
    (sum, item) => sum + Number(item.product_count || 0),
    0,
  );
  const totalSuccess = list.value.reduce(
    (sum, item) => sum + Number(item.success_count || 0),
    0,
  );
  const successRate = totalProducts
    ? Math.round((totalSuccess / totalProducts) * 100)
    : 0;
  const topTemplate = [...list.value]
    .filter((item) => Number(item.product_count || 0) > 0)
    .sort(
      (a, b) =>
        Number(b.success_count || 0) - Number(a.success_count || 0) ||
        Number(b.product_count || 0) - Number(a.product_count || 0),
    )[0];
  const sourceStats = list.value.reduce(
    (acc, item) => {
      const source = item.success_by_source_json || {};
      acc.product += Number(source.product || 0);
      acc.hardware += Number(source.hardware || 0);
      acc.software += Number(source.software || 0);
      acc.export += Number(source.export || 0);
      acc.kicad += Number(source.kicad || 0);
      return acc;
    },
    { product: 0, hardware: 0, software: 0, export: 0, kicad: 0 },
  );
  return { totalProducts, totalSuccess, successRate, topTemplate, sourceStats };
});

function parseJsonObject(value: string, label: string): Record<string, unknown> {
  if (!value.trim()) return {};
  const parsed = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label}必须是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

function parseJsonArray(
  value: string,
  label: string,
): Array<string | Record<string, unknown>> {
  if (!value.trim()) return [];
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error(`${label}必须是 JSON 数组`);
  return parsed as Array<string | Record<string, unknown>>;
}

function splitList(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function emptyForm(): TemplateForm {
  const maxSort = list.value.reduce(
    (max, item) => Math.max(max, item.sort_order ?? 0),
    -10,
  );
  return {
    name: "",
    icon: "🧩",
    tag: "",
    category: "",
    scope: "both",
    productFamily: "",
    capabilitiesText: "",
    constraintsText: "",
    briefText: "",
    hardwareSpecText: "",
    deliverablesText: "",
    questionsText: "",
    difficulty: "beginner",
    estimatedMinutes: null,
    version: 1,
    status: "published",
    referenceMode: "ai",
    description: "",
    prompt: "",
    moduleChipId: null,
    sortOrder: maxSort + 10,
    enabled: true,
  };
}

async function load() {
  loading.value = true;
  try {
    const [templates, chipList] = await Promise.all([
      listAllProductTemplates(),
      listModuleChips(),
    ]);
    list.value = templates;
    chips.value = chipList;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = emptyForm();
  dialogVisible.value = true;
}

function nextSortOrder(): number {
  return (
    list.value.reduce((max, item) => Math.max(max, item.sort_order ?? 0), -10) +
    10
  );
}

function openWizardCreate() {
  wizardInitial.value = null;
  wizardPrefill.value = { sortOrder: nextSortOrder() } as ProductTemplateInput;
  wizardVisible.value = true;
}

function onWizardSaved() {
  void load();
}

function openWizardEdit(item: ProductTemplate) {
  wizardInitial.value = item;
  wizardPrefill.value = null;
  wizardVisible.value = true;
}

function toStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry)))
    : [];
}

function toTemplateInput(item: ProductTemplate): ProductTemplateInput {
  return {
    name: item.name,
    icon: item.icon,
    tag: item.tag,
    category: item.category,
    categoryLabel: item.category_label ?? null,
    scope: item.scope,
    productFamily: item.product_family,
    capabilities: toStringList(item.capabilities_json),
    constraints: item.constraints_json ?? {},
    brief: item.brief_json ?? {},
    hardwareSpec: item.hardware_spec_json ?? {},
    deliverables: item.deliverables_json ?? [],
    questions: item.questions_json ?? [],
    difficulty: item.difficulty,
    estimatedMinutes: item.estimated_minutes,
    version: item.version,
    status: "draft",
    referenceMode: item.reference_mode,
    description: item.description,
    coverUrl: item.cover_url ?? null,
    highlights: item.highlights_json ?? [],
    gallery: item.gallery_json ?? [],
    acceptance: item.acceptance_json ?? [],
    faq: item.faq_json ?? [],
    tags: item.tags_json ?? [],
    author: item.author ?? null,
    demoProductId: item.demo_product_id ?? null,
    prompt: item.prompt,
    moduleChipId: item.module_chip_id,
    sortOrder: nextSortOrder(),
    enabled: false,
  };
}

async function cloneTemplate(item: ProductTemplate) {
  try {
    await createProductTemplate({
      ...toTemplateInput(item),
      name: `${item.name} 副本`.slice(0, 40),
    });
    ElMessage.success("已复制为草稿");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function openEdit(item: ProductTemplate) {
  openWizardEdit(item);
}

function triggerImport() {
  importInput.value?.click();
}

async function onImportFile(event: Event) {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  importing.value = true;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const template = parsed?.template ?? parsed;
    const item = await importProductTemplate(template);
    ElMessage.success(`已导入「${item.name}」草稿`);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    importing.value = false;
  }
}

async function exportTemplate(item: ProductTemplate) {
  try {
    const blob = await exportProductTemplate(item.id);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `template-${item.id}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function formatSnapshotValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) {
    const text = value
      .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
      .join("、");
    return text || "—";
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function compareWithCurrent(version: { version: number; snapshot_json: string }) {
  const current = list.value.find((item) => item.id === versionsTemplateId.value);
  if (!current) return;
  let snapshot: Record<string, any> = {};
  try {
    snapshot = JSON.parse(String(version.snapshot_json || "{}"));
  } catch {
    snapshot = {};
  }
  const fields: Array<{ label: string; oldKey: string; current: unknown }> = [
    { label: "名称", oldKey: "name", current: current.name },
    { label: "描述", oldKey: "description", current: current.description },
    { label: "需求描述", oldKey: "prompt", current: current.prompt },
    { label: "范围", oldKey: "scope", current: current.scope },
    { label: "难度", oldKey: "difficulty", current: current.difficulty },
    { label: "预计时长", oldKey: "estimatedMinutes", current: current.estimated_minutes },
    { label: "分类", oldKey: "category", current: current.category },
    { label: "分类中文", oldKey: "categoryLabel", current: current.category_label },
    { label: "产品族", oldKey: "productFamily", current: current.product_family },
    { label: "参考模式", oldKey: "referenceMode", current: current.reference_mode },
    { label: "能力", oldKey: "capabilities", current: current.capabilities_json },
    { label: "交付物", oldKey: "deliverables", current: current.deliverables_json },
    { label: "引导问题", oldKey: "questions", current: current.questions_json },
    { label: "验收标准", oldKey: "acceptance", current: current.acceptance_json },
    { label: "亮点", oldKey: "highlights", current: current.highlights_json },
    { label: "标签", oldKey: "tags", current: current.tags_json },
    { label: "封面", oldKey: "coverUrl", current: current.cover_url },
  ];
  const rows = fields
    .filter(
      (field) =>
        JSON.stringify(field.current ?? null) !==
        JSON.stringify(snapshot[field.oldKey] ?? null),
    )
    .map((field) => ({
      field: field.label,
      before: formatSnapshotValue(snapshot[field.oldKey]),
      after: formatSnapshotValue(field.current),
    }));
  diffRows.value = rows;
  diffVersionLabel.value = `v${version.version} → 当前 v${current.version}`;
  if (!rows.length) ElMessage.info("该版本与当前版本一致");
}

async function save() {
  const name = form.value.name.trim();
  const prompt = form.value.prompt.trim();
  if (!name) {
    ElMessage.warning("请填写模板名称");
    return;
  }
  if (!prompt) {
    ElMessage.warning("请填写模板需求描述");
    return;
  }
  let constraints: Record<string, unknown>;
  let brief: Record<string, unknown>;
  let hardwareSpec: Record<string, unknown>;
  let deliverables: Array<string | Record<string, unknown>>;
  let questions: Array<string | Record<string, unknown>>;
  try {
    constraints = parseJsonObject(form.value.constraintsText, "约束");
    brief = parseJsonObject(form.value.briefText, "需求简报默认值");
    hardwareSpec = parseJsonObject(form.value.hardwareSpecText, "硬件 spec");
    deliverables = parseJsonArray(form.value.deliverablesText, "交付物");
    questions = parseJsonArray(form.value.questionsText, "引导问题");
  } catch (e) {
    ElMessage.warning(errMsg(e));
    return;
  }
  saving.value = true;
  try {
    const payload = {
      name,
      icon: form.value.icon.trim() || "📦",
      tag: form.value.tag.trim() || null,
      category: form.value.category.trim() || null,
      scope: form.value.scope,
      productFamily: form.value.productFamily.trim() || null,
      capabilities: splitList(form.value.capabilitiesText),
      constraints,
      brief,
      hardwareSpec,
      deliverables,
      questions,
      difficulty: form.value.difficulty,
      estimatedMinutes: form.value.estimatedMinutes,
      version: form.value.version,
      status: form.value.status,
      referenceMode: form.value.referenceMode,
      description: form.value.description.trim() || null,
      prompt,
      moduleChipId: form.value.moduleChipId,
      sortOrder: form.value.sortOrder,
      enabled: form.value.enabled,
    };
    if (editingId.value == null) {
      await createProductTemplate(payload);
      ElMessage.success("产品模板已创建");
    } else {
      await updateProductTemplate(editingId.value, payload);
      ElMessage.success("产品模板已保存");
    }
    dialogVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function del(item: ProductTemplate) {
  try {
    await ElMessageBox.confirm(
      `确定删除模板「${item.name}」吗？首页将不再展示该模板。`,
      "删除产品模板",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await deleteProductTemplate(item.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function move(item: ProductTemplate, index: number, delta: -1 | 1) {
  const targetIndex = index + delta;
  const target = list.value[targetIndex];
  if (!target) return;
  try {
    await Promise.all([
      updateProductTemplate(item.id, { sortOrder: target.sort_order }),
      updateProductTemplate(target.id, { sortOrder: item.sort_order }),
    ]);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function chipLabel(item: ProductTemplate): string {
  if (item.module_chip_name) return item.module_chip_name;
  return "让 AI 推荐";
}

function scopeLabel(value: string | null | undefined): string {
  if (value === "software") return "软件";
  if (value === "hardware") return "硬件";
  return "软硬结合";
}

function difficultyLabel(value: string | null | undefined): string {
  if (value === "advanced") return "专业";
  if (value === "intermediate") return "进阶";
  return "入门";
}

async function importFromProduct() {
  if (!fromProductId.value) {
    ElMessage.warning("请填写产品 ID");
    return;
  }
  fromProductLoading.value = true;
  try {
    const result = await previewTemplateFromProduct(fromProductId.value);
    const draft = result.draft;
    draft.sortOrder = nextSortOrder();
    const original =
      fromProductUpdate.value && result.sourceTemplate
        ? list.value.find((item) => item.id === result.sourceTemplate?.id) || null
        : null;
    fromProductVisible.value = false;
    fromProductId.value = null;
    wizardInitial.value = original;
    wizardPrefill.value = draft;
    wizardVisible.value = true;
    const notes = [...result.warnings];
    if (original) {
      notes.unshift(`将回写原模板「${original.name}」并 +1 版本`);
    }
    if (notes.length) {
      ElMessage.warning(notes.join("；"));
    } else {
      ElMessage.success("已提炼模板草稿，请检查后发布");
    }
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    fromProductLoading.value = false;
  }
}

async function runDryRun(item: ProductTemplate) {
  dryRunLoading.value = true;
  dryRunVisible.value = true;
  dryRunResult.value = null;
  try {
    dryRunResult.value = await dryRunProductTemplate(item.id);
  } catch (e) {
    ElMessage.error(errMsg(e));
    dryRunVisible.value = false;
  } finally {
    dryRunLoading.value = false;
  }
}

async function openVersions(item: ProductTemplate) {
  versionsVisible.value = true;
  versionsLoading.value = true;
  versionsTemplateName.value = item.name;
  versionsTemplateId.value = item.id;
  diffRows.value = [];
  diffVersionLabel.value = "";
  try {
    const [versionRows, trendRows] = await Promise.all([
      listProductTemplateVersions(item.id),
      getProductTemplateTrend(item.id, 14).catch(() => []),
    ]);
    versions.value = versionRows;
    templateTrend.value = trendRows;
  } catch (e) {
    ElMessage.error(errMsg(e));
    versions.value = [];
    templateTrend.value = [];
  } finally {
    versionsLoading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">产品模板</h2>
      <div style="display: flex; align-items: center; gap: 8px">
        <el-tag type="info" effect="plain">
          共 {{ list.length }} 个 · 启用 {{ enabledCount }} 个
        </el-tag>
        <el-button :loading="importing" @click="triggerImport">导入</el-button>
        <el-button @click="fromProductVisible = true">从产品导入</el-button>
        <el-button @click="openCreate">高级新建</el-button>
        <el-button type="primary" @click="openWizardCreate">向导创建</el-button>
        <input
          ref="importInput"
          type="file"
          accept="application/json,.json"
          style="display: none"
          @change="onImportFile"
        />
      </div>
    </div>

    <el-alert
      type="info"
      :closable="false"
      show-icon
      style="margin-bottom: 14px"
      title="首页「从模板开始」区域会展示这里启用的模板；模板中的需求描述和推荐芯片会带入产品输入框。排序值越小越靠前。"
    />

    <div class="template-stats">
      <div class="template-stat">
        <span>模板总数</span>
        <strong>{{ list.length }}</strong>
      </div>
      <div class="template-stat">
        <span>创建产品</span>
        <strong>{{ templateStats.totalProducts }}</strong>
      </div>
      <div class="template-stat">
        <span>成功产品</span>
        <strong>{{ templateStats.totalSuccess }}</strong>
      </div>
      <div class="template-stat">
        <span>成功率</span>
        <strong>{{ templateStats.successRate }}%</strong>
      </div>
      <div class="template-stat is-wide">
        <span>推荐模板</span>
        <strong>{{ templateStats.topTemplate?.name || "暂无数据" }}</strong>
      </div>
    </div>
    <div class="template-source-stats">
      <span>创建 {{ templateStats.sourceStats.product }}</span>
      <span>DRC 通过 {{ templateStats.sourceStats.hardware }}</span>
      <span>软件完成 {{ templateStats.sourceStats.software }}</span>
      <span>导出 {{ templateStats.sourceStats.export }}</span>
      <span>发送 KiCad {{ templateStats.sourceStats.kicad }}</span>
    </div>

    <el-table
      :data="list"
      v-loading="loading"
      border
      style="width: 100%"
      empty-text="还没有配置产品模板"
    >
      <el-table-column label="排序" width="90">
        <template #default="{ row, $index }">
          <div class="template-sort">
            <el-button
              size="small"
              text
              :disabled="$index === 0"
              @click="move(row, $index, -1)"
            >
              ↑
            </el-button>
            <el-button
              size="small"
              text
              :disabled="$index === list.length - 1"
              @click="move(row, $index, 1)"
            >
              ↓
            </el-button>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="模板" min-width="260">
        <template #default="{ row }">
          <div class="template-main">
            <img
              v-if="row.cover_url"
              class="template-cover"
              :src="row.cover_url"
              alt="模板封面"
              loading="lazy"
            />
            <span v-else class="template-icon">{{ row.icon }}</span>
            <div class="template-copy">
              <strong>
                {{ row.name }}
                <el-tag
                  v-if="templateStats.topTemplate?.id === row.id"
                  type="success"
                  size="small"
                  effect="plain"
                >
                  推荐
                </el-tag>
              </strong>
              <span>{{ row.description || "暂无描述" }}</span>
            </div>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="标签" width="120">
        <template #default="{ row }">
          <el-tag v-if="row.tag" type="info" effect="plain">{{ row.tag }}</el-tag>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>

      <el-table-column label="范围" width="120">
        <template #default="{ row }">
          <el-tag size="small" effect="plain">{{ scopeLabel(row.scope) }}</el-tag>
          <span class="muted" style="margin-left: 6px; font-size: 11px">
            {{ difficultyLabel(row.difficulty) }}
          </span>
        </template>
      </el-table-column>

      <el-table-column label="参考模式" width="130">
        <template #default="{ row }">
          <el-tag size="small" :type="row.reference_mode === 'kicad_project' ? 'warning' : 'info'">
            {{ row.reference_mode === "kicad_project" ? "本地 KiCad" : "AI 生成" }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="推荐芯片" width="150">
        <template #default="{ row }">
          <span :class="{ muted: !row.module_chip_name }">{{ chipLabel(row) }}</span>
        </template>
      </el-table-column>

      <el-table-column label="状态" width="110">
        <template #default="{ row }">
          <el-tag
            :type="row.status === 'published' && row.enabled === 1 ? 'success' : 'info'"
            effect="light"
          >
            {{ row.status === "published" ? "已发布" : row.status === "draft" ? "草稿" : "已下架" }}
          </el-tag>
        </template>
      </el-table-column>

      <el-table-column label="使用" width="100">
        <template #default="{ row }">
          <span class="muted">{{ row.product_count || 0 }} 个产品</span>
        </template>
      </el-table-column>

      <el-table-column label="更新时间" width="170">
        <template #default="{ row }">{{ row.updated_at?.slice(0, 19) }}</template>
      </el-table-column>

      <el-table-column label="操作" width="430" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="runDryRun(row)">测试</el-button>
          <el-button size="small" @click="openVersions(row)">版本</el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" @click="cloneTemplate(row)">复制</el-button>
          <el-button size="small" @click="exportTemplate(row)">导出</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId == null ? '新增产品模板' : '编辑产品模板'"
      width="860px"
      top="5vh"
    >
      <div class="template-preview">
        <span class="template-preview-icon" aria-hidden="true">{{ form.icon || "📦" }}</span>
        <div class="template-preview-main">
          <strong>{{ form.name || "模板名称" }}</strong>
          <p>{{ form.description || "一句话说明会显示在首页模板卡片上" }}</p>
          <span class="template-preview-meta">
            {{ scopeLabel(form.scope) }} · {{ difficultyLabel(form.difficulty) }}
            <template v-if="form.estimatedMinutes"> · 约 {{ form.estimatedMinutes }} 分钟</template>
            <template v-if="form.tag"> · {{ form.tag }}</template>
          </span>
        </div>
      </div>

      <el-form label-width="100px">
        <el-form-item label="模板名称" required>
          <el-input
            v-model="form.name"
            maxlength="120"
            placeholder="例如：智能温控器"
          />
        </el-form-item>

        <el-form-item label="图标">
          <el-input
            v-model="form.icon"
            maxlength="20"
            placeholder="例如：🌡"
            style="width: 120px"
          />
          <span class="form-hint">支持 emoji 或 1~2 个汉字</span>
        </el-form-item>

        <el-form-item label="标签">
          <el-input
            v-model="form.tag"
            maxlength="60"
            placeholder="例如：固件 + 电路"
            style="width: 260px"
          />
        </el-form-item>

        <el-form-item label="分类">
          <el-input v-model="form.category" placeholder="例如：sensor / power / robot" style="width: 260px" />
        </el-form-item>

        <el-form-item label="产品范围">
          <el-select v-model="form.scope" style="width: 200px">
            <el-option label="软硬结合" value="both" />
            <el-option label="仅软件" value="software" />
            <el-option label="仅硬件" value="hardware" />
          </el-select>
        </el-form-item>

        <el-form-item label="产品族">
          <el-input
            v-model="form.productFamily"
            placeholder="sensor_node / motor_driver / ai_toy"
            style="width: 300px"
          />
          <span class="form-hint">用于匹配硬件参考设计</span>
        </el-form-item>

        <el-form-item label="参考模式">
          <el-select v-model="form.referenceMode" style="width: 260px">
            <el-option label="AI 生成 KiCad 工程" value="ai" />
            <el-option label="本地 KiCad 工程修改" value="kicad_project" />
          </el-select>
          <div class="form-hint">
            本地 KiCad 模式不经过 AI 生成，产品会走本地工程修改流程。
          </div>
        </el-form-item>

        <el-form-item label="模板描述">
          <el-input
            v-model="form.description"
            type="textarea"
            :rows="3"
            maxlength="500"
            show-word-limit
            placeholder="展示在模板卡片上的一句话说明"
          />
        </el-form-item>

        <el-form-item label="需求描述" required>
          <el-input
            v-model="form.prompt"
            type="textarea"
            :rows="8"
            maxlength="10000"
            show-word-limit
            placeholder="用户点击模板后填入产品输入框的完整需求，例如：做一个桌面智能温控器……"
          />
          <div class="form-hint">用户仍可编辑这段描述后再开始构建。</div>
        </el-form-item>

        <details class="template-advanced" :open="advancedFilled > 0">
          <summary>
            高级设置（可选）
            <span v-if="advancedFilled">· 已填 {{ advancedFilled }} 项</span>
            <span v-else>· 能力标签与结构化字段，不填也能创建</span>
          </summary>

          <el-form-item label="能力标签">
            <el-input
              v-model="form.capabilitiesText"
              placeholder="wifi, ble, i2c, display, battery"
            />
            <span class="form-hint">用于首页展示与能力匹配，逗号分隔</span>
          </el-form-item>

          <el-form-item label="约束 JSON">
            <el-input
              v-model="form.constraintsText"
              type="textarea"
              :rows="2"
              placeholder='{"layers":2,"maxBoardMm":100}'
            />
            <span v-if="jsonErrors.constraintsText" class="form-hint is-error">
              {{ jsonErrors.constraintsText }}
            </span>
          </el-form-item>

          <el-form-item label="简报默认值">
            <el-input
              v-model="form.briefText"
              type="textarea"
              :rows="3"
              placeholder='{"goal":"...","acceptance":["..."]}'
            />
            <span v-if="jsonErrors.briefText" class="form-hint is-error">
              {{ jsonErrors.briefText }}
            </span>
          </el-form-item>

          <el-form-item label="硬件 spec">
            <el-input
              v-model="form.hardwareSpecText"
              type="textarea"
              :rows="3"
              placeholder='{"board":{"widthMm":50,"heightMm":40,"layers":2}}'
            />
            <span v-if="jsonErrors.hardwareSpecText" class="form-hint is-error">
              {{ jsonErrors.hardwareSpecText }}
            </span>
          </el-form-item>

          <el-form-item label="交付物 JSON">
            <el-input
              v-model="form.deliverablesText"
              type="textarea"
              :rows="2"
              placeholder='["固件","原理图","PCB","BOM"]'
            />
            <span v-if="jsonErrors.deliverablesText" class="form-hint is-error">
              {{ jsonErrors.deliverablesText }}
            </span>
          </el-form-item>

          <el-form-item label="引导问题 JSON">
            <el-input
              v-model="form.questionsText"
              type="textarea"
              :rows="2"
              placeholder='["是否需要电池供电？"]'
            />
            <span v-if="jsonErrors.questionsText" class="form-hint is-error">
              {{ jsonErrors.questionsText }}
            </span>
          </el-form-item>
        </details>

        <el-form-item label="难度">
          <el-select v-model="form.difficulty" style="width: 160px">
            <el-option label="入门" value="beginner" />
            <el-option label="进阶" value="intermediate" />
            <el-option label="专业" value="advanced" />
          </el-select>
          <el-input-number
            v-model="form.estimatedMinutes"
            :min="0"
            :step="30"
            placeholder="预计分钟"
            style="margin-left: 12px"
          />
        </el-form-item>

        <el-form-item label="版本/状态">
          <el-input-number v-model="form.version" :min="1" />
          <el-select v-model="form.status" style="width: 150px; margin-left: 12px">
            <el-option label="已发布" value="published" />
            <el-option label="草稿" value="draft" />
            <el-option label="已下架" value="deprecated" />
          </el-select>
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
          <div class="form-hint">模板带入产品输入框时会同时选中该芯片。</div>
        </el-form-item>

        <el-form-item label="排序">
          <el-input-number v-model="form.sortOrder" :min="0" :step="10" />
          <span class="form-hint">数值越小越靠前</span>
        </el-form-item>

        <el-form-item label="启用">
          <el-switch v-model="form.enabled" />
          <span class="form-hint">停用后不会出现在首页</span>
        </el-form-item>

        <p v-if="hasJsonError" class="form-hint is-error" style="margin: 0 0 0 100px">
          高级设置里有 JSON 语法错误，修正后才能保存。
        </p>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="hasJsonError" @click="save">
          {{ editingId == null ? "创建" : "保存" }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="fromProductVisible" title="从产品提炼模板" width="520px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="先预览提炼结果，再进入向导确认"
        description="会读取需求简报、硬件设计、产物与校验结果，生成一个未发布的模板草稿。"
        style="margin-bottom: 14px"
      />
      <el-form label-width="90px">
        <el-form-item label="产品 ID" required>
          <el-input-number v-model="fromProductId" :min="1" />
        </el-form-item>
        <el-form-item label="回写原模板">
          <el-switch v-model="fromProductUpdate" />
          <span class="form-hint">产品由模板创建时，更新原模板并 +1 版本</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="fromProductVisible = false">取消</el-button>
        <el-button type="primary" :loading="fromProductLoading" @click="importFromProduct">
          预览并进入向导
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="dryRunVisible" title="模板测试运行" width="760px" top="5vh">
      <div v-loading="dryRunLoading">
        <template v-if="dryRunResult">
          <el-alert
            v-for="warning in dryRunResult.warnings"
            :key="warning"
            type="warning"
            :closable="false"
            :title="warning"
            style="margin-bottom: 8px"
          />
          <el-descriptions :column="2" border size="small">
            <el-descriptions-item label="产品名">
              {{ dryRunResult.productPreview.name }}
            </el-descriptions-item>
            <el-descriptions-item label="产品族">
              {{ dryRunResult.productPreview.productFamily || "未设置" }}
            </el-descriptions-item>
            <el-descriptions-item label="范围">
              {{ scopeLabel(dryRunResult.productPreview.scope) }}
            </el-descriptions-item>
            <el-descriptions-item label="包装快照">
              {{ dryRunResult.snapshot ? "是" : "否" }}
            </el-descriptions-item>
          </el-descriptions>
          <div class="form-hint" style="margin: 12px 0 4px">创建时使用的需求</div>
          <pre class="template-json">{{ dryRunResult.productPreview.brief }}</pre>
          <div class="form-hint" style="margin: 12px 0 4px">模板快照</div>
          <pre class="template-json">{{ JSON.stringify(dryRunResult.snapshot, null, 2) }}</pre>
        </template>
      </div>
    </el-dialog>

    <el-dialog
      v-model="versionsVisible"
      :title="`版本历史：${versionsTemplateName}`"
      width="720px"
      top="6vh"
    >
      <div v-loading="versionsLoading">
        <div v-if="templateTrend.length" class="template-trend">
          <strong>近 14 天事件</strong>
          <div class="template-trend-row">
            <span v-for="item in templateTrend" :key="`${item.day}-${item.source}`">
              {{ item.day }} · {{ item.source }} {{ item.count }}
            </span>
          </div>
        </div>
        <el-empty v-if="!versions.length" description="暂无版本记录" />
        <div v-if="diffRows.length" class="template-diff">
          <div class="template-diff-head">
            <strong>与当前版本对比</strong>
            <span>{{ diffVersionLabel }}</span>
            <el-button text size="small" @click="diffRows = []">关闭</el-button>
          </div>
          <el-table :data="diffRows" size="small" border>
            <el-table-column prop="field" label="字段" width="110" />
            <el-table-column prop="before" label="历史版本" />
            <el-table-column prop="after" label="当前" />
          </el-table>
        </div>
        <el-timeline v-if="versions.length">
          <el-timeline-item
            v-for="version in versions"
            :key="version.id"
            :timestamp="version.created_at"
          >
            <div class="template-version-head">
              <strong>v{{ version.version }}</strong>
              <el-button
                size="small"
                text
                type="primary"
                @click="compareWithCurrent(version)"
              >
                与当前对比
              </el-button>
            </div>
            <pre class="template-json">{{ version.snapshot_json }}</pre>
          </el-timeline-item>
        </el-timeline>
      </div>
    </el-dialog>

    <TemplateWizard
      v-model="wizardVisible"
      :initial="wizardInitial"
      :prefill="wizardPrefill"
      @saved="onWizardSaved"
    />
  </div>
</template>

<style scoped>
.template-main {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.template-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr)) minmax(180px, 1.6fr);
  gap: 12px;
  margin-bottom: 14px;
}

.template-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.template-stat span {
  color: var(--text-muted);
  font-size: 12px;
}

.template-stat strong {
  color: var(--text);
  font-size: 20px;
  font-weight: 700;
}

.template-stat.is-wide strong {
  overflow: hidden;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.template-source-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: -6px 0 14px;
}

.template-source-stats span {
  padding: 4px 9px;
  border-radius: 999px;
  background: var(--c-surface2);
  color: var(--c-text3);
  font-size: 12px;
}

.template-trend {
  margin-bottom: 14px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--c-surface2);
}

.template-trend-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}

.template-trend-row span {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--c-surface);
  color: var(--c-text3);
  font-size: 11px;
}

@media (max-width: 900px) {
  .template-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .template-stat.is-wide {
    grid-column: span 2;
  }
}

.template-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 9px;
  background: var(--c-surface2);
  font-size: 18px;
}

.template-cover {
  display: block;
  width: 52px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 8px;
  background: var(--c-surface2);
  object-fit: cover;
}

.template-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.template-copy strong {
  color: var(--c-text);
  font-size: 13px;
  font-weight: 600;
}

.template-copy span {
  overflow: hidden;
  color: var(--c-text3);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.template-sort {
  display: flex;
  align-items: center;
  gap: 0;
}

.form-hint {
  margin-left: 10px;
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.5;
}

.form-hint.is-error {
  color: var(--danger);
}

.template-preview {
  display: flex;
  gap: 12px;
  margin-bottom: 16px;
  padding: 14px 16px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.template-preview-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: 12px;
  background: var(--c-surface2);
  font-size: 22px;
}

.template-preview-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.template-preview-main strong {
  color: var(--c-text);
  font-size: 14px;
  font-weight: 650;
}

.template-preview-main p {
  margin: 0;
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.6;
}

.template-preview-meta {
  color: var(--c-text3);
  font-size: 11.5px;
}

.template-advanced {
  margin: 4px 0 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.template-advanced summary {
  color: var(--c-text2);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.template-advanced summary span {
  color: var(--c-text3);
  font-weight: 400;
}

.template-advanced[open] summary {
  margin-bottom: 10px;
}

.template-diff {
  margin-bottom: 14px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.template-diff-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}

.template-diff-head strong {
  color: var(--c-text);
  font-size: 12.5px;
}

.template-diff-head span {
  color: var(--c-text3);
  font-size: 11.5px;
}

.template-diff-head .el-button {
  margin-left: auto;
}

.template-version-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.template-json {
  max-height: 260px;
  overflow: auto;
  margin: 4px 0 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--c-surface2);
  color: var(--c-text2);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.muted {
  color: var(--c-text3);
}
</style>
