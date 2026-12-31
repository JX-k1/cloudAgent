<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { errMsg } from "@/api/client";
import {
  deleteFirmwareTemplate, disableFirmwareTemplate, fieldLabels, getFirmwareTemplate, listFirmwareTemplates, runFirmwareAction,
  type FirmwareDetail, type FirmwareTemplateRow, type FirmwareVersionRow,
} from "@/api/firmwareTemplates";
import FirmwareDraftDialog from "@/components/FirmwareDraftDialog.vue";
import FirmwareSummaryPanel from "@/components/FirmwareSummaryPanel.vue";

const statusNames = { draft: "草稿", published: "已发布", disabled: "已停用" } as const;
const buildNames = { untested: "未测试", running: "构建中", success: "构建成功", failed: "构建失败" } as const;
const buildTypes = { untested: "info", running: "warning", success: "success", failed: "danger" } as const;
type Action = "validate" | "build" | "publish" | "disable";
const rows = shallowRef<FirmwareTemplateRow[]>([]);
const keyword = ref("");
const status = ref<"" | FirmwareTemplateRow["status"]>("");
const filtered = computed(() => {
  const search = keyword.value.trim().toLowerCase();
  return rows.value.filter((row) => (!status.value || status.value === row.status) &&
    [row.name, row.module, row.description].join(" ").toLowerCase().includes(search));
});
const loading = ref(false);
const listError = ref("");
const editing = shallowRef<{ target?: FirmwareTemplateRow; source?: FirmwareVersionRow }>();
const detail = shallowRef<FirmwareDetail>();
const openId = ref<number>();
const selected = ref<number>();
const version = computed(() => detail.value?.versions.find((item) => item.version === selected.value));
const running = computed(() => detail.value?.versions.find((item) => item.buildStatus === "running"));
const published = computed(() => detail.value?.template.status === "published" && detail.value.template.publishedVersion === selected.value);
const missing = computed(() => version.value?.summary.images.filter((image) => !version.value!.boundImages.includes(image.title)) ?? []);
const ready = computed(() => version.value?.valid && !version.value.errors.length && !missing.value.length);
const detailError = ref("");
const detailLoading = ref(false);
const pending = ref<Action>();
const deletingId = ref<number>();
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let listRequest = 0;
let detailRequest = 0;

async function load() {
  const seq = ++listRequest;
  listError.value = "";
  loading.value = true;
  try {
    const result = await listFirmwareTemplates();
    if (seq === listRequest) rows.value = result;
  } catch (e) {
    if (seq === listRequest) listError.value = errMsg(e);
  } finally {
    if (seq === listRequest) loading.value = false;
  }
}

function closeDetails() {
  clearTimeout(pollTimer);
  detailRequest++;
  openId.value = undefined;
  detail.value = undefined;
  selected.value = undefined;
  detailLoading.value = false;
  detailError.value = "";
}

async function refreshDetails(background = false) {
  const id = openId.value;
  if (!id) return;
  const seq = ++detailRequest;
  clearTimeout(pollTimer);
  detailLoading.value = !background;
  try {
    const result = await getFirmwareTemplate(id);
    if (seq !== detailRequest) return;
    detail.value = result;
    detailError.value = "";
    if (!version.value) selected.value = result.versions[0]?.version;
  } catch (e) {
    if (seq === detailRequest) detailError.value = errMsg(e);
  } finally {
    if (seq === detailRequest) {
      detailLoading.value = false;
      if (running.value && !detailError.value) pollTimer = setTimeout(() => void refreshDetails(true), 5000);
    }
  }
}

function showDetails(row: FirmwareTemplateRow, choose = row.latestVersion) {
  closeDetails();
  openId.value = row.id;
  selected.value = choose;
  void refreshDetails();
}

function saved(row: FirmwareTemplateRow) {
  editing.value = undefined;
  keyword.value = "";
  status.value = "";
  ElMessage.success(`已保存草稿 V${row.latestVersion}`);
  showDetails(row);
  void load();
}

function confirmation(action: Action, item: FirmwareVersionRow) {
  const target = `「${item.name}」V${item.version}`;
  if (action === "build") return {
    title: "发起云端构建测试？", button: "提交并构建",
    text: `将把${target}的产品配置和已绑定图片提交给已配置的智能公元账号，启动实际训练和固件构建，可能产生费用并创建云端产品记录。构建通过后仍需真机验证。` +
      (item.summary.mcp ? "本版本已启用 MCP，构建时将同时发布该版本配置的 MCP 工具。" : ""),
  };
  if (action === "publish") return {
    title: "发布这个版本？", button: "确认发布",
    text: `发布后可在产品模板中选择${target}。` +
      (item.buildStatus === "success" ? "" : "此版本尚未通过云端构建测试。") +
      (item.summary.mcp ? "本版本已启用 MCP，关联产品将按此配置执行，构建时会发布对应的 MCP 工具。" : ""),
  };
  if (action === "disable") return {
    title: "停用固件模板？", button: "确认停用",
    text: `停用后，「${detail.value?.template.name}」将不再出现在新关联的选项中，版本记录会保留。`,
  };
  if (published.value) return {
    title: "重新校验已发布版本？", button: "重新校验",
    text: `若${target}未通过本地校验，系统将停用此模板。`,
  };
}

async function act(action: Action) {
  const current = version.value;
  if (!current || pending.value || detailLoading.value || detailError.value) return;
  if ((action === "publish" || action === "build") && !ready.value) return;
  if (action === "build" && running.value) return;
  const id = current.templateId;
  pending.value = action;
  try {
    const prompt = confirmation(action, current);
    if (prompt) {
      const confirmed = await ElMessageBox.confirm(prompt.text, prompt.title, {
        confirmButtonText: prompt.button, cancelButtonText: "取消", type: "warning",
      }).then(() => true, () => false);
      if (!confirmed || openId.value !== id || selected.value !== current.version) return;
    }
    const result = action === "disable" ? await disableFirmwareTemplate(id) : await runFirmwareAction(current, action);
    if (openId.value !== id) return;
    const messages = { build: "已提交云端构建测试", publish: "版本已发布", disable: "模板已停用", validate: "已完成本地校验" };
    if (action === "validate" && result?.valid === false) ElMessage.warning("校验未通过，请查看问题列表。");
    else ElMessage.success(messages[action]);
    await Promise.all([refreshDetails(), load()]);
  } catch (e) {
    ElMessage.error(errMsg(e));
    if (openId.value === id) await Promise.all([refreshDetails(), load()]);
  } finally { pending.value = undefined; }
}

async function removeTemplate(row: FirmwareTemplateRow) {
  if (deletingId.value || pending.value) return;
  deletingId.value = row.id;
  try {
    const confirmed = await ElMessageBox.confirm(
      `将从管理库删除「${row.name}」及其全部 ${row.latestVersion} 个版本。已有产品和简报引用的版本及图片会保留，其他版本及图片将永久删除。此操作无法撤销。`,
      "删除整个固件模板？",
      { type: "warning", confirmButtonText: "确认删除", cancelButtonText: "取消", confirmButtonClass: "el-button--danger", closeOnClickModal: false },
    ).then(() => true, () => false);
    if (!confirmed) return;
    const result = await deleteFirmwareTemplate(row);
    if (openId.value === row.id) closeDetails();
    ElMessage.success(result.retainedVersions ? `已删除模板，保留了 ${result.retainedVersions} 个历史产品或简报引用的版本` : "固件模板已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
    await load();
  } finally {
    deletingId.value = undefined;
  }
}

function resetFilter() {
  keyword.value = "";
  status.value = "";
}

function dateText(value: string) {
  return value?.replace("T", " ").slice(0, 16) || "—";
}

onMounted(load);
onBeforeUnmount(() => { listRequest++; closeDetails(); });
</script>

<template>
  <section class="firmware-library">
    <header class="toolbar">
      <div>
        <h2 class="page-h2">固件模板管理</h2>
        <p class="muted">导入智能公元产品版本 JSON，配置可调整的参数并发布到产品模板。</p>
      </div>
      <div class="actions">
        <el-button :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" @click="editing = {}">上传固件模板</el-button>
      </div>
    </header>

    <div class="built-in">
      <el-tag type="info" size="small">产品关联</el-tag>
      <span>只有在这里发布的固件模板才会出现在产品模板的关联列表中。</span>
      <router-link :to="{ name: 'admin-product-templates' }">前往产品模板 →</router-link>
    </div>
    <div class="panel">
      <div class="toolbar">
        <strong>已上传模板 <span class="muted">{{ filtered.length }} / {{ rows.length }}</span></strong>
        <div class="filters">
          <el-input v-model="keyword" clearable placeholder="搜索名称、模组或说明" aria-label="搜索固件模板" />
          <el-select v-model="status" clearable value-on-clear="" placeholder="全部状态" aria-label="模板状态">
            <el-option v-for="(label, value) in statusNames" :key="value" :label="label" :value="value" />
          </el-select>
        </div>
      </div>
      <el-alert v-if="listError" :title="`无法读取固件模板。${listError}`" show-icon type="error" :closable="false">
        <el-button link type="primary" @click="load">重试</el-button>
      </el-alert>
      <el-table v-else v-loading="loading" :data="filtered" row-key="id" class="catalog-table">
        <el-table-column label="名称与说明" min-width="218">
          <template #default="{row}">
            <button type="button" class="name-link" @click="showDetails(row)">{{ row.name }}</button>
            <p v-if="row.description" class="muted description">{{ row.description }}</p>
          </template>
        </el-table-column>
        <el-table-column prop="module" label="模组" min-width="100" />
        <el-table-column label="状态" width="94"><template #default="{row}: {row: FirmwareTemplateRow}">
          <el-tag :type="row.status === 'published' ? 'success' : row.status === 'disabled' ? 'info' : 'warning'" size="small">{{ statusNames[row.status] }}</el-tag>
        </template></el-table-column>
        <el-table-column label="发布版本" width="92"><template #default="{row}">{{ row.status === 'published' ? `V${row.publishedVersion}` : '—' }}</template></el-table-column>
        <el-table-column label="最新版本" width="92"><template #default="{row}">V{{ row.latestVersion }}</template></el-table-column>
        <el-table-column label="更新时间" width="155"><template #default="{row}">{{ dateText(row.updatedAt) }}</template></el-table-column>
        <el-table-column label="操作" width="245" fixed="right"><template #default="{row}">
          <el-button link type="primary" @click="showDetails(row)">版本管理</el-button>
          <el-button link type="primary" @click="editing = { target: row }">上传新版本</el-button>
          <el-button link type="danger" :loading="deletingId === row.id" :disabled="!!deletingId || !!pending" @click="removeTemplate(row)">删除</el-button>
        </template></el-table-column>
        <template #empty>
          <el-empty v-if="!loading" :image-size="88" :description="rows.length ? '没有符合条件的模板' : '还没有上传固件模板'">
            <el-button v-if="rows.length" @click="resetFilter">清除筛选</el-button>
            <el-button v-else type="primary" plain @click="editing = {}">上传第一个模板</el-button>
          </el-empty>
        </template>
      </el-table>
    </div>

    <el-drawer :model-value="openId != null" :title="detail?.template.name || '版本管理'" size="min(870px, 100vw)"
      :close-on-click-modal="!pending" :close-on-press-escape="!pending" :show-close="!pending" @close="closeDetails">
      <div v-loading="detailLoading" class="version-content">
        <el-alert v-if="detailError" :title="`刷新版本失败。${detailError}`" show-icon type="error" :closable="false">
          <el-button link type="primary" @click="refreshDetails()">重新加载</el-button>
        </el-alert>
        <template v-if="detail && version">
          <div class="toolbar">
            <el-select v-model="selected" :disabled="!!pending" aria-label="选择历史版本" style="width: min(320px, 100%)">
              <el-option v-for="v in detail.versions" :key="v.version" :value="v.version"
                :label="`V${v.version} · ${dateText(v.createdAt)}${detail.template.publishedVersion === v.version ? (detail.template.status === 'published' ? ' · 已发布' : ' · 已停用') : ''}${v.buildStatus === 'running' ? ' · 构建中' : ''}`" />
            </el-select>
            <div class="actions">
              <el-button :disabled="!!pending" @click="refreshDetails()">刷新</el-button>
              <el-button :disabled="!!pending" @click="editing = { target: detail.template }">上传新版本</el-button>
            </div>
          </div>
          <h3>V{{ version.version }} · {{ version.name }}</h3>
          <p v-if="version.description" class="muted">{{ version.description }}</p>
          <div class="checks">
            <span>本地校验 <el-tag :type="version.valid ? 'success' : 'danger'" size="small">{{ version.valid ? '通过' : '未通过' }}</el-tag></span>
            <span>云端构建 <el-tag :type="buildTypes[version.buildStatus]" size="small">{{ buildNames[version.buildStatus] }}</el-tag></span>
            <span v-if="version.summary.images.length">图片绑定 {{ version.summary.images.length - missing.length }} / {{ version.summary.images.length }}</span>
            <el-tag v-if="published" size="small" type="success">当前发布版本</el-tag>
          </div>
          <p v-if="version.buildMessage" class="build-message" role="status">{{ version.buildMessage }}</p>
          <p v-if="running" class="muted" role="status">V{{ running.version }} 正在构建，每 5 秒自动刷新。关闭此面板后，任务仍将在后台运行。</p>
          <p class="muted">本地校验检查配置，云端构建测试检查生成结果，真机功能需单独验证。</p>
          <div class="version-section">
            <h4>允许调整的参数</h4>
            <div class="tags">
              <el-tag v-for="key in version.editable" :key="key" size="small" type="info">{{ fieldLabels[key] }}</el-tag>
              <span v-if="!version.editable.length" class="muted">全部参数沿用模板</span>
            </div>
            <template v-if="version.summary.images.length">
              <p>已绑定图片 · {{ version.boundImages.join('、') || '无' }}</p>
              <p v-if="missing.length" class="missing">待绑定图片 · {{ missing.map((image) => image.title).join('、') }}</p>
            </template>
            <el-button link type="primary" :disabled="!!pending" @click="editing = { target: detail.template, source: version }">
              {{ missing.length ? '以此版本新建并补齐图片' : '以此版本新建' }} →
            </el-button>
          </div>
          <FirmwareSummaryPanel :key="version.version" :summary="version.summary" :warnings="version.warnings" :errors="version.errors" :bound-images="version.boundImages" />
        </template>
        <el-empty v-else-if="!detailLoading && !detailError" description="没有可用版本" />
      </div>
      <template #footer>
        <div v-if="detail && version" class="footer-tools">
          <el-button v-if="detail.template.status === 'published'" type="danger" link :loading="pending === 'disable'" :disabled="!!pending || !!detailError" @click="act('disable')">停用模板</el-button>
          <div class="actions">
            <el-button :loading="pending === 'validate'" :disabled="!!pending || !!detailError || version.buildStatus === 'running'" @click="act('validate')">本地校验</el-button>
            <el-button :loading="pending === 'build'" :disabled="!!pending || !!detailError || !ready || !!running" @click="act('build')">构建测试</el-button>
            <el-button type="primary" :loading="pending === 'publish'" :disabled="!!pending || !!detailError || !ready || published || version.buildStatus === 'running'" @click="act('publish')">
              {{ published ? '已发布' : detail.template.status === 'disabled' ? '重新发布' : '发布此版本' }}
            </el-button>
          </div>
        </div>
      </template>
    </el-drawer>
    <FirmwareDraftDialog v-if="editing" :target="editing.target" :source="editing.source" @close="editing = undefined" @saved="saved" />
  </section>
</template>

<style scoped>
.muted, .built-in, .version-content p { font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; }
.muted { color: var(--el-text-color-secondary); font-weight: normal; }
.firmware-library p { margin: 4px 0; }
.built-in, .panel, .version-section { border-radius: 12px; border: 1px solid var(--el-border-color-light); }
.built-in, .actions, .filters, .checks, .tags, .footer-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.actions :deep(.el-button + .el-button) { margin-left: 0; }
.built-in { padding: 14px 18px; margin-bottom: 18px; background: var(--el-color-primary-light-9); color: var(--el-text-color-regular); }
.built-in a { margin-left: auto; color: var(--el-color-primary); text-decoration: none; font-weight: 500; }
.built-in a:hover, .name-link:hover { text-decoration: underline; }
.panel { padding: 18px; background: var(--el-bg-color); }
.panel strong { font-size: 15px; }
.panel strong span { margin-left: 7px; }
.filters { max-width: 100%; }
.filters :deep(.el-input) { width: 240px; max-width: 100%; }
.filters :deep(.el-select) { width: 122px; }
.name-link { padding: 0; border: 0; background: transparent; color: var(--el-color-primary); font-size: 14px; font-weight: 600; text-align: left; cursor: pointer; }
.description { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.version-content { min-height: 200px; color: var(--el-text-color-regular); }
.version-content h3 { margin: 24px 0 4px; font-size: 18px; overflow-wrap: anywhere; }
.version-content h4 { margin: 0; font-size: 14px; }
.version-content .checks { gap: 10px 24px; font-size: 13px; margin: 16px 0 8px; }
.build-message { background: var(--el-fill-color-light); padding: 10px; border-radius: 6px; white-space: pre-wrap; }
.version-section { padding: 14px; margin: 20px 0; }
.version-section .tags { margin: 8px 0; }
.missing { color: var(--el-color-warning-dark-2); }
.footer-tools { justify-content: space-between; }
.footer-tools .actions { margin-left: auto; }
@media (max-width: 660px) {
  .panel { padding: 12px; }
  .filters { width: 100%; }
  .filters :deep(.el-input) { flex: 1; min-width: 126px; }
  .built-in a { margin-left: 0; }
}
</style>
