<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type AdminProductCoverPreset } from "@/api/admin";
import { errMsg } from "@/api/client";
import { prepareImageUpload } from "@/utils/imageUpload";

const list = ref<AdminProductCoverPreset[]>([]);
const loading = ref(false);
const uploading = ref(false);
const backfilling = ref(false);
const savingId = ref<number | null>(null);
const labelDrafts = ref<Record<number, string>>({});
const fileInput = ref<HTMLInputElement | null>(null);
const previewUrl = ref("");
const previewVisible = ref(false);

const enabledCount = computed(() => list.value.filter((item) => item.enabled).length);
const builtinCount = computed(() => list.value.filter((item) => item.builtin).length);
const customCount = computed(() => list.value.filter((item) => !item.builtin).length);

watch(
  list,
  (items) => {
    const drafts: Record<number, string> = {};
    for (const item of items) drafts[item.id] = item.label;
    labelDrafts.value = drafts;
  },
  { immediate: true },
);

function formatBytes(value: number | null | undefined): string {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    list.value = await adminApi.productCovers();
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    loading.value = false;
  }
}

function pickFile(): void {
  if (uploading.value) return;
  fileInput.value?.click();
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || uploading.value) return;
  uploading.value = true;
  try {
    const prepared = await prepareImageUpload(file);
    await adminApi.uploadProductCover(prepared.dataUrl);
    ElMessage.success("封面已上传，会参与新产品的随机分配");
    await load();
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    uploading.value = false;
  }
}

async function saveLabel(preset: AdminProductCoverPreset): Promise<void> {
  const next = String(labelDrafts.value[preset.id] ?? "").trim();
  if (!next || next === preset.label) {
    labelDrafts.value[preset.id] = preset.label;
    return;
  }
  savingId.value = preset.id;
  try {
    const updated = await adminApi.updateProductCover(preset.id, { label: next });
    preset.label = updated.label;
    ElMessage.success("已保存");
  } catch (err) {
    labelDrafts.value[preset.id] = preset.label;
    ElMessage.error(errMsg(err));
  } finally {
    savingId.value = null;
  }
}

async function toggleEnabled(preset: AdminProductCoverPreset): Promise<void> {
  const next = preset.enabled;
  try {
    const updated = await adminApi.updateProductCover(preset.id, { enabled: next });
    preset.enabled = updated.enabled;
    ElMessage.success(next ? "已启用" : "已停用");
  } catch (err) {
    preset.enabled = !next;
    ElMessage.error(errMsg(err));
  }
}

async function move(preset: AdminProductCoverPreset, delta: number): Promise<void> {
  const index = list.value.findIndex((item) => item.id === preset.id);
  const targetIndex = index + delta;
  const target = list.value[targetIndex];
  if (index < 0 || !target) return;
  const currentOrder = preset.sortOrder;
  const targetOrder = target.sortOrder;
  try {
    await adminApi.updateProductCover(preset.id, { sortOrder: targetOrder });
    await adminApi.updateProductCover(target.id, { sortOrder: currentOrder });
    await load();
  } catch (err) {
    ElMessage.error(errMsg(err));
    await load();
  }
}

async function remove(preset: AdminProductCoverPreset): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除封面「${preset.label}」？已经分配给产品的封面不受影响，之后不再参与随机分配。`,
      "删除封面",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteProductCover(preset.id);
    ElMessage.success("已删除");
    await load();
  } catch (err) {
    ElMessage.error(errMsg(err));
  }
}

async function backfill(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      "给所有还没有封面的产品各随机分配一张封面？已有封面的产品不会被改动。",
      "批量补封面",
      { type: "info", confirmButtonText: "开始补", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  backfilling.value = true;
  try {
    const result = await adminApi.backfillProductCovers();
    if (result.assigned > 0) {
      ElMessage.success(`已为 ${result.assigned} 个产品补上封面`);
    } else if (result.total === 0) {
      ElMessage.info("所有产品都已有封面");
    } else {
      ElMessage.warning(`没有可用的封面，已跳过 ${result.total} 个产品`);
    }
    await load();
  } catch (err) {
    ElMessage.error(errMsg(err));
  } finally {
    backfilling.value = false;
  }
}

function openPreview(preset: AdminProductCoverPreset): void {
  previewUrl.value = preset.url;
  previewVisible.value = true;
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar pc-toolbar">
      <h2 class="page-h2">产品封面</h2>
      <div class="pc-toolbar-actions">
        <el-button :loading="backfilling" @click="backfill">给缺封面的产品补图</el-button>
        <el-button type="primary" :loading="uploading" @click="pickFile">上传封面</el-button>
        <input
          ref="fileInput"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          @change="onFileChange"
        />
      </div>
    </div>

    <p class="pc-intro">
      新建产品时如果用户没有配置封面，会从下面<b>启用中</b>的封面里随机复制一张作为产品封面。
      内置封面可以停用、改排序，但不能删除；后台上传的封面可以随时删除。
    </p>

    <div class="stat-grid">
      <div class="stat-card">
        <div class="label">封面总数</div>
        <div class="value">{{ list.length }}</div>
      </div>
      <div class="stat-card">
        <div class="label">启用中（随机池）</div>
        <div class="value" style="color: var(--c-success)">{{ enabledCount }}</div>
      </div>
      <div class="stat-card">
        <div class="label">内置</div>
        <div class="value" style="color: var(--c-text2)">{{ builtinCount }}</div>
      </div>
      <div class="stat-card">
        <div class="label">自定义</div>
        <div class="value" style="color: var(--c-primary)">{{ customCount }}</div>
      </div>
    </div>

    <div v-loading="loading" class="pc-grid">
      <article
        v-for="(preset, index) in list"
        :key="preset.id"
        class="pc-card"
        :class="{ 'is-disabled': !preset.enabled }"
      >
        <button type="button" class="pc-preview" @click="openPreview(preset)">
          <img :src="preset.url" :alt="preset.label" loading="lazy" />
          <span class="pc-badge" :class="{ 'is-builtin': preset.builtin }">
            {{ preset.builtin ? "内置" : "自定义" }}
          </span>
        </button>
        <div class="pc-body">
          <el-input
            v-model="labelDrafts[preset.id]"
            size="small"
            maxlength="60"
            placeholder="封面名称"
            :disabled="savingId === preset.id"
            @change="saveLabel(preset)"
            @blur="saveLabel(preset)"
          />
          <div class="pc-meta">
            <span>{{ formatBytes(preset.sizeBytes) }}</span>
            <span class="pc-switch">
              <span>{{ preset.enabled ? "启用" : "停用" }}</span>
              <el-switch
                v-model="preset.enabled"
                size="small"
                @change="toggleEnabled(preset)"
              />
            </span>
          </div>
          <div class="pc-actions">
            <el-button size="small" text :disabled="index === 0" @click="move(preset, -1)">
              上移
            </el-button>
            <el-button
              size="small"
              text
              :disabled="index === list.length - 1"
              @click="move(preset, 1)"
            >
              下移
            </el-button>
            <el-button
              v-if="!preset.builtin"
              size="small"
              text
              type="danger"
              @click="remove(preset)"
            >
              删除
            </el-button>
            <span v-else class="pc-builtin-hint">内置仅可停用</span>
          </div>
        </div>
      </article>
    </div>

    <el-empty
      v-if="!loading && !list.length"
      description="还没有封面：可点右上角「上传封面」，或检查 assets/product-covers 是否存在"
    />

    <el-dialog v-model="previewVisible" title="封面预览" width="720px">
      <img v-if="previewUrl" :src="previewUrl" alt="封面预览" class="pc-preview-large" />
    </el-dialog>
  </div>
</template>

<style scoped>
.pc-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.pc-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pc-intro {
  margin: 0 0 16px;
  color: var(--c-text2);
  font-size: 13px;
  line-height: 1.7;
}

.pc-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 16px;
  min-height: 120px;
}

.pc-card {
  border: 1px solid var(--c-border);
  border-radius: var(--r-lg);
  background: var(--c-surface);
  box-shadow: var(--sh-sm);
  overflow: hidden;
  transition: box-shadow var(--t-sm), border-color var(--t-sm);
}

.pc-card:hover {
  box-shadow: var(--sh);
}

.pc-card.is-disabled {
  opacity: 0.62;
}

.pc-preview {
  position: relative;
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: var(--bg-tertiary);
  aspect-ratio: 16 / 9;
  cursor: zoom-in;
  overflow: hidden;
}

.pc-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.pc-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(10, 16, 30, 0.55);
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  backdrop-filter: blur(4px);
}

.pc-badge.is-builtin {
  background: rgba(20, 90, 160, 0.7);
}

.pc-body {
  padding: 10px 12px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pc-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--c-text3);
  font-size: 12px;
}

.pc-switch {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.pc-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.pc-builtin-hint {
  margin-left: auto;
  color: var(--c-text3);
  font-size: 11px;
}

.pc-preview-large {
  width: 100%;
  border-radius: 10px;
  display: block;
}
</style>
