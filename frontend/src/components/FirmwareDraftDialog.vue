<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import { ElMessageBox } from "element-plus";
import { errMsg } from "@/api/client";
import {
  fieldLabels, previewFirmwareTemplate, saveFirmwareDraft,
  type EditableFirmwareField, type FirmwarePreview, type FirmwareTemplateRow, type FirmwareVersionRow,
} from "@/api/firmwareTemplates";
import FirmwareSummaryPanel from "./FirmwareSummaryPanel.vue";

const props = defineProps<{ target?: FirmwareTemplateRow; source?: FirmwareVersionRow }>();
const emit = defineEmits<{ close: []; saved: [row: FirmwareTemplateRow] }>();
const name = ref(props.source?.name ?? props.target?.name ?? "");
const description = ref(props.source?.description ?? props.target?.description ?? "");
const editable = ref<EditableFirmwareField[]>([...(props.source?.editable ?? [])]);
const fieldKeys = Object.keys(fieldLabels) as EditableFirmwareField[];
const doc = shallowRef<Record<string, unknown>>();
const fileInput = ref<HTMLInputElement>();
const filename = ref("");
const versions = ref<string[]>([]);
const versionIndex = ref(0);
const preview = shallowRef<FirmwarePreview>();
const checking = ref(false);
const dragging = ref(false);
const readingImage = ref("");
const saving = ref(false);
const error = ref("");
const images = ref(new Map<string, string>());
const details = computed(() => props.source ?? preview.value);
const slots = computed(() => details.value?.summary.images ?? []);
const bindings = computed(() => [...new Set([...(props.source?.boundImages ?? []), ...images.value.keys()])]);
const missing = computed(() => slots.value.filter((s) => !bindings.value.includes(s.title)).length);
const configErrors = computed(() => details.value?.errors.filter((e) => !e.startsWith("待绑定图片：")) ?? []);
const mismatch = computed(() => props.target && details.value && props.target.module !== details.value.summary.module);
const busy = computed(() => saving.value || !!readingImage.value || checking.value);
const canSave = computed(() => !busy.value && !!name.value.trim() && !!details.value && !mismatch.value && slots.value.length <= 20);
const title = computed(() => props.source ? `基于 V${props.source.version} 新建版本` : props.target ? `上传新版本 · ${props.target.name}` : "上传固件模板");
let activeRequest: AbortController | undefined;
let disposed = false;
onBeforeUnmount(() => { disposed = true; activeRequest?.abort(); });

function available(key: EditableFirmwareField) {
  const s = details.value?.summary;
  if (key === "images") return !!s?.images.length;
  if (key === "pins") return s?.module === "JL-17T" && !!s.pins.length;
  if (key === "commands") return !!s?.commands.length;
  return true;
}

async function confirmDiscard(message: string) {
  try {
    await ElMessageBox.confirm(message, "放弃本次修改？", { type: "warning", confirmButtonText: "放弃修改", cancelButtonText: "继续编辑" });
    return true;
  } catch { return false; }
}

async function close() {
  if (saving.value) return;
  const dirty = doc.value || images.value.size || readingImage.value || name.value !== (props.source?.name ?? props.target?.name ?? "") ||
    description.value !== (props.source?.description ?? props.target?.description ?? "") || editable.value.join() !== (props.source?.editable ?? []).join();
  if (!dirty || await confirmDiscard("尚未保存的文件和本次设置将会丢失。")) emit("close");
}

async function parseFile(file?: File) {
  if (!file || busy.value || props.source) return;
  if (images.value.size && !await confirmDiscard("更换 JSON 将清空已选的替换图片。")) return;
  checking.value = true;
  error.value = "";
  filename.value = file.name;
  doc.value = undefined;
  versions.value = [];
  preview.value = undefined;
  images.value.clear();
  try {
    if (!/\.json$/i.test(file.name)) throw Error("请选择从智能公元导出的产品版本 JSON 文件。");
    if (file.size > 4 * 1024 * 1024) throw Error("JSON 文件超过 4 MiB，请减少导出的版本数量。");
    const raw = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
    if (disposed) return;
    if (!Array.isArray(raw?._ver_list) || !raw._ver_list.length) throw Error("找不到产品版本列表，请确认这是智能公元导出的产品版本 JSON。");
    doc.value = raw;
    versions.value = raw._ver_list.map((v: { version?: unknown }, i: number) => String(v?.version || `第 ${i + 1} 项`));
    await selectVersion(0);
  } catch (e) {
    error.value = e instanceof SyntaxError ? "JSON 格式错误，请重新选择完整的导出文件。" : errMsg(e);
  } finally { checking.value = false; }
}

function chooseFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  void parseFile(file);
}

async function selectVersion(index: number) {
  if (props.source || !doc.value || saving.value || readingImage.value) return;
  if (images.value.size && !await confirmDiscard("切换源版本将清空已选的替换图片。")) return;
  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  versionIndex.value = index;
  checking.value = true;
  preview.value = undefined;
  images.value.clear();
  error.value = "";
  try {
    const result = await previewFirmwareTemplate({ doc: doc.value, versionIndex: index }, controller.signal);
    if (controller.signal.aborted) return;
    preview.value = result;
    if (result.versions?.length) versions.value = result.versions;
    if (!name.value.trim()) name.value = result.summary.productName.slice(0, 80);
    editable.value = editable.value.filter(available);
  } catch (e) {
    if (!controller.signal.aborted) error.value = errMsg(e);
  } finally {
    if (!controller.signal.aborted) checking.value = false;
  }
}

async function bindImage(event: Event, title: string) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || busy.value) return;
  readingImage.value = title;
  error.value = "";
  try {
    if (!/\.png$/i.test(file.name) || file.type !== "image/png" || file.size > 400000)
      throw Error("请选择不超过 400 KB 的 PNG 文件。");
    const header = new DataView(await file.slice(0, 29).arrayBuffer());
    if (header.byteLength < 29 || header.getUint32(0) !== 0x89504e47 || header.getUint32(16) !== 320 || header.getUint32(20) !== 240)
      throw Error("需要 320 × 240 像素的 PNG 图片。");
    if (header.getUint8(24) !== 8 || ![2, 6].includes(header.getUint8(25)) || header.getUint8(28) !== 0)
      throw Error("请选择 8 位 RGB 或 RGBA 的非交错 PNG 图片。");
    const url = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(Error("读取图片失败，请重新选择。"));
      reader.readAsDataURL(file);
    });
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw Error("PNG 图片损坏，请重新选择。"); });
    if ([...images.value.entries()].some(([key, value]) => key !== title && value === url))
      throw Error("该图片已用于另一个位置，请选择不同的图片。");
    if (!disposed) images.value.set(title, url);
  } catch (e) { error.value = `「${title}」${errMsg(e)}`; }
  finally { readingImage.value = ""; }
}

async function save() {
  if (!canSave.value || (!props.source && !doc.value)) return;
  saving.value = true;
  error.value = "";
  try {
    const source = props.source ? { sourceVersion: props.source.version } : { doc: doc.value!, versionIndex: versionIndex.value };
    const row = await saveFirmwareDraft(props.target?.id, {
      ...source, name: name.value.trim(), description: description.value.trim(),
      editable: editable.value.filter(available), images: Object.fromEntries(images.value),
    });
    if (!disposed) emit("saved", row);
  } catch (e) { error.value = errMsg(e); }
  finally { saving.value = false; }
}
</script>

<template>
  <el-dialog :model-value="true" :title="title" width="min(890px, 96vw)" top="4vh" append-to-body
    :close-on-click-modal="false" :before-close="close" :show-close="!saving" class="fw-editor">
    <div class="editor-body">
      <template v-if="!source">
        <input ref="fileInput" hidden type="file" accept=".json,application/json" @change="chooseFile" />
        <button type="button" class="file-zone" :class="{ dragging, compact: filename }" :disabled="busy"
          @dragover.prevent="dragging = true" @dragleave.prevent="dragging = false"
          @drop.prevent="dragging = false; parseFile($event.dataTransfer?.files[0])" @click="fileInput?.click()">
          <strong>{{ filename || '点击选择或拖入智能公元产品版本 JSON' }}</strong>
          <span>{{ filename ? '重新选择文件' : '最多 4 MiB。导出文件含多个版本时，每次选择其中一个。' }}</span>
        </button>
        <div v-if="versions.length" class="version-picker">
          <span>选择源版本</span>
          <el-select style="width: 240px" :model-value="versionIndex" :disabled="busy" @change="selectVersion">
            <el-option v-for="(version, i) of versions" :key="i" :value="i" :label="`${i + 1} · ${version}`" />
          </el-select>
          <span v-if="checking" role="status">正在解析和校验…</span>
          <el-button v-if="error && !preview" link type="primary" :disabled="busy" @click="selectVersion(versionIndex)">重新解析</el-button>
        </div>
      </template>
      <el-alert v-else type="info" :closable="false" show-icon title="将沿用这个版本的配置和已绑定图片，修改后生成独立草稿。" />
      <template v-if="details">
        <FirmwareSummaryPanel :key="versionIndex" :summary="details.summary" :errors="configErrors" :warnings="details.warnings" :bound-images="bindings" />
        <el-alert v-if="mismatch" type="error" :closable="false" :title="`当前模板只接受 ${target?.module}，其他模组请单独创建模板。`" />
        <el-form label-position="top" :disabled="saving">
          <el-form-item label="模板名称" required>
            <el-input v-model="name" maxlength="80" show-word-limit placeholder="便于在产品模板中识别的名称" />
          </el-form-item>
          <el-form-item label="版本说明">
            <el-input v-model="description" type="textarea" :rows="2" maxlength="500" show-word-limit placeholder="适用场景、接线要求或本次变更" />
          </el-form-item>
          <el-form-item label="允许生成产品时调整的参数">
            <el-checkbox-group v-model="editable">
              <el-checkbox v-for="key in fieldKeys" :key="key" :value="key" :disabled="!available(key)">{{ fieldLabels[key] }}</el-checkbox>
            </el-checkbox-group>
            <p class="hint">勾选“唤醒词”后，用户可以增删和修改多条唤醒词。唤醒灵敏度和唤醒回复可分别授权。未勾选的参数沿用模板。</p>
            <p class="hint">引脚分配仅支持 JL-17T，屏幕图片需要源版本含图片。</p>
          </el-form-item>
        </el-form>
        <section v-if="slots.length" class="bindings">
          <h3>绑定图片 · 已就绪 {{ slots.length - missing }} / {{ slots.length }}</h3>
          <p class="hint">按源图片名分别选择 320 × 240 像素的 8 位 RGB 或 RGBA PNG，每张最多 400 KB。缺图时可先保存草稿，发布前需补齐。</p>
          <el-alert v-if="slots.length > 20" type="error" :closable="false" title="每个版本最多支持 20 张图片。" />
          <div class="image-grid">
            <div v-for="slot of slots" :key="slot.title" class="asset">
              <img v-if="images.has(slot.title)" :src="images.get(slot.title)" :alt="slot.title" />
              <div v-else class="asset-state">{{ bindings.includes(slot.title) ? '已绑定' : '待绑定' }}</div>
              <div class="asset-text">
                <strong>{{ slot.title }}</strong>
                <div class="asset-actions">
                  <label class="picker" :class="{ disabled: busy }">
                    {{ readingImage === slot.title ? '读取中…' : bindings.includes(slot.title) ? '替换图片' : '选择图片' }}
                    <input type="file" accept=".png,image/png" :disabled="busy" @change="bindImage($event, slot.title)" />
                  </label>
                  <el-button v-if="images.has(slot.title)" link size="small" :disabled="busy" @click="images.delete(slot.title)">撤销</el-button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </template>
    </div>
    <template #footer>
      <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" style="margin-bottom: 12px; text-align: left" />
      <div class="buttons">
        <span>{{ configErrors.length ? '当前配置有问题，可先保存草稿。' : missing ? `还需绑定 ${missing} 张图片，当前可保存草稿。` : '保存草稿不会发布或发起云端构建。' }}</span>
        <el-button :disabled="saving" @click="close">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="!canSave" @click="save">保存草稿</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.editor-body { display: flex; flex-direction: column; gap: 18px; max-height: 65vh; overflow-y: auto; padding: 2px 6px 6px; }
.editor-body > * { flex: 0 0 auto; }
.file-zone { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; min-height: 164px; color: var(--el-text-color-regular); background: var(--el-fill-color-lighter); border: 1px dashed var(--el-border-color-darker); padding: 16px; border-radius: 8px; cursor: pointer; font: inherit; overflow-wrap: anywhere; }
.file-zone:hover, .file-zone.dragging { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.file-zone.compact { min-height: 0; flex-direction: row; justify-content: space-between; }
.file-zone span, .picker { flex: none; color: var(--el-color-primary); font-size: 13px; }
.version-picker, .buttons, .asset-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.buttons span { margin-right: auto; font-size: 12px; color: var(--el-text-color-secondary); }
.buttons :deep(.el-button) { margin: 0; }
.hint { width: 100%; color: var(--el-text-color-secondary); font-size: 12px; margin: 3px 0; line-height: 1.65; }
.editor-body :deep(.el-form-item:last-child) { margin-bottom: 0; }
.bindings h3 { margin: 0 0 4px; font-size: 14px; }
.image-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); gap: 10px; margin-top: 10px; }
.asset { display: flex; align-items: center; gap: 12px; padding: 10px; border: 1px solid var(--el-border-color); border-radius: 8px; font-size: 13px; }
.asset img, .asset-state { display: grid; place-items: center; flex: none; width: 80px; height: 60px; border-radius: 5px; background: var(--el-fill-color-light); color: var(--el-text-color-secondary); font-size: 12px; }
.asset-text { overflow-wrap: anywhere; min-width: 0; }
.asset-actions { margin-top: 6px; }
.picker { position: relative; cursor: pointer; }
.picker input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.picker:focus-within { outline: 2px solid currentColor; }
.picker.disabled, .file-zone:disabled { opacity: .6; cursor: wait; }
</style>
