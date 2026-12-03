<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { errMsg } from "@/api/client";
import {
  deleteProductImage,
  updateProductImageCaption,
  uploadProductImage,
} from "@/api/products";
import type { ProductImage } from "@/types";
import { prepareImageUpload } from "@/utils/imageUpload";

const MAX_GALLERY_IMAGES = 8;

const props = defineProps<{
  productId: number;
  images: ProductImage[];
  readOnly?: boolean;
}>();

const emit = defineEmits<{
  (e: "changed", images: ProductImage[]): void;
  (e: "error", message: string): void;
}>();

const coverInput = ref<HTMLInputElement | null>(null);
const galleryInput = ref<HTMLInputElement | null>(null);
const uploading = ref<"cover" | "gallery" | null>(null);
const deleting = ref(false);
const savingCaptionId = ref<number | null>(null);
const captionDrafts = ref<Record<number, string>>({});
const preview = ref<ProductImage | null>(null);
const deleteTarget = ref<ProductImage | null>(null);

const cover = computed(() => props.images.find((image) => image.role === "cover") || null);
const gallery = computed(() => props.images.filter((image) => image.role === "gallery"));
const canAddGallery = computed(() => gallery.value.length < MAX_GALLERY_IMAGES);

watch(
  () => props.images,
  (list) => {
    const drafts: Record<number, string> = {};
    for (const image of list) drafts[image.id] = image.caption || "";
    captionDrafts.value = drafts;
    if (preview.value && !list.some((image) => image.id === preview.value?.id)) {
      preview.value = null;
    }
    if (deleteTarget.value && !list.some((image) => image.id === deleteTarget.value?.id)) {
      deleteTarget.value = null;
    }
  },
  { immediate: true },
);

function chooseFile(kind: "cover" | "gallery"): void {
  if (props.readOnly || uploading.value) return;
  if (kind === "cover") coverInput.value?.click();
  else galleryInput.value?.click();
}

async function onFileChange(kind: "cover" | "gallery", event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || uploading.value || props.readOnly) return;
  if (kind === "gallery" && !canAddGallery.value) {
    emit("error", `产品图最多添加 ${MAX_GALLERY_IMAGES} 张`);
    return;
  }
  uploading.value = kind;
  try {
    const prepared = await prepareImageUpload(file);
    const result = await uploadProductImage(props.productId, {
      dataUrl: prepared.dataUrl,
      role: kind,
    });
    emit("changed", result.images);
  } catch (err) {
    emit("error", errMsg(err));
  } finally {
    uploading.value = null;
  }
}

function askDelete(image: ProductImage): void {
  if (props.readOnly) return;
  deleteTarget.value = image;
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || deleting.value) return;
  deleting.value = true;
  try {
    const images = await deleteProductImage(props.productId, target.id);
    emit("changed", images);
    deleteTarget.value = null;
  } catch (err) {
    emit("error", errMsg(err));
  } finally {
    deleting.value = false;
  }
}

async function saveCaption(image: ProductImage, raw: string): Promise<void> {
  if (props.readOnly) return;
  const caption = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if ((image.caption || "") === caption) return;
  savingCaptionId.value = image.id;
  try {
    const images = await updateProductImageCaption(
      props.productId,
      image.id,
      caption || null,
    );
    emit("changed", images);
  } catch (err) {
    emit("error", errMsg(err));
  } finally {
    savingCaptionId.value = null;
  }
}

function openPreview(image: ProductImage): void {
  preview.value = image;
}

function onCaptionChange(image: ProductImage, event: Event): void {
  void saveCaption(image, (event.target as HTMLInputElement).value);
}

function blurTarget(event: Event): void {
  (event.target as HTMLInputElement).blur();
}

function closePreview(): void {
  preview.value = null;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  if (deleteTarget.value) {
    deleteTarget.value = null;
    return;
  }
  closePreview();
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <section class="pimg-panel">
    <header class="pimg-head">
      <div>
        <h2>产品图片</h2>
        <p>
          封面图用于首页卡片和产品页头图，产品图用于展示外观、接口与使用场景。
          <template v-if="!readOnly">
            支持 PNG / JPEG / WebP，单张不超过 20MB，超过 2MB 会自动压缩。
          </template>
        </p>
      </div>
      <span class="pimg-count">{{ gallery.length }} 张产品图</span>
    </header>

    <div class="pimg-cover">
      <button
        v-if="cover"
        class="pimg-cover-frame"
        type="button"
        aria-label="查看封面图"
        @click="openPreview(cover)"
      >
        <img :src="cover.url" alt="产品封面图" loading="lazy" />
        <span class="pimg-cover-badge">封面</span>
      </button>
      <div v-else class="pimg-cover-frame is-empty">
        <span>还没有封面图</span>
        <small>上传后首页产品卡片会直接显示这张图</small>
      </div>

      <div class="pimg-cover-side">
        <strong>封面图</strong>
        <p>建议使用 16:9 或 4:3 的产品渲染图、成品照片，避免文字过多。</p>
        <div v-if="!readOnly" class="pimg-actions">
          <button
            class="pimg-btn pimg-btn-primary"
            type="button"
            :disabled="uploading !== null"
            @click="chooseFile('cover')"
          >
            {{ uploading === "cover" ? "上传中…" : cover ? "更换封面" : "上传封面" }}
          </button>
          <button
            v-if="cover"
            class="pimg-btn"
            type="button"
            :disabled="uploading !== null || deleting"
            @click="askDelete(cover)"
          >
            移除
          </button>
        </div>
        <p v-else class="pimg-readonly">产品已归档，图片为只读状态。</p>
      </div>
    </div>

    <div class="pimg-gallery-head">
      <strong>产品图</strong>
      <span v-if="!readOnly">最多 {{ MAX_GALLERY_IMAGES }} 张，可添加图片说明</span>
      <span v-else>归档产品的图片仅可查看</span>
    </div>

    <div v-if="gallery.length || (!readOnly && canAddGallery)" class="pimg-grid">
      <figure v-for="image in gallery" :key="image.id" class="pimg-card">
        <button
          class="pimg-thumb"
          type="button"
          :aria-label="image.caption ? `查看：${image.caption}` : '查看产品图'"
          @click="openPreview(image)"
        >
          <img :src="image.url" :alt="image.caption || '产品图'" loading="lazy" />
        </button>
        <input
          v-if="!readOnly"
          class="pimg-caption"
          :value="captionDrafts[image.id] || ''"
          maxlength="200"
          placeholder="图片说明（可选）"
          :disabled="savingCaptionId === image.id"
          @change="onCaptionChange(image, $event)"
          @keyup.enter="blurTarget($event)"
        />
        <p v-else-if="image.caption" class="pimg-caption-text">{{ image.caption }}</p>
        <button
          v-if="!readOnly"
          class="pimg-remove"
          type="button"
          :disabled="deleting"
          aria-label="删除这张产品图"
          @click="askDelete(image)"
        >
          删除
        </button>
      </figure>

      <button
        v-if="!readOnly && canAddGallery"
        class="pimg-add"
        type="button"
        :disabled="uploading !== null"
        @click="chooseFile('gallery')"
      >
        <span class="pimg-add-plus" aria-hidden="true">+</span>
        <span>{{ uploading === "gallery" ? "上传中…" : "添加产品图" }}</span>
        <small>{{ gallery.length }} / {{ MAX_GALLERY_IMAGES }}</small>
      </button>
    </div>
    <p v-else class="pimg-empty">
      {{ readOnly ? "该产品还没有上传产品图。" : "还没有产品图，点击「添加产品图」上传外观、接口或使用场景照片。" }}
    </p>

    <input
      ref="coverInput"
      class="pimg-file"
      data-role="cover"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      @change="onFileChange('cover', $event)"
    />
    <input
      ref="galleryInput"
      class="pimg-file"
      data-role="gallery"
      type="file"
      accept="image/png,image/jpeg,image/webp"
      @change="onFileChange('gallery', $event)"
    />

    <div
      v-if="deleteTarget"
      class="pimg-mask"
      role="presentation"
      @click.self="deleteTarget = null"
    >
      <div class="pimg-dialog" role="dialog" aria-modal="true" aria-label="删除图片">
        <h3>{{ deleteTarget.role === "cover" ? "移除封面图？" : "删除这张产品图？" }}</h3>
        <p>
          {{
            deleteTarget.role === "cover"
              ? "移除后首页产品卡片将不再显示封面，可随时重新上传。"
              : "删除后不可恢复，需要的话可以重新上传。"
          }}
        </p>
        <footer>
          <button
            class="pimg-btn"
            type="button"
            :disabled="deleting"
            @click="deleteTarget = null"
          >
            取消
          </button>
          <button
            class="pimg-btn pimg-btn-danger"
            type="button"
            :disabled="deleting"
            @click="confirmDelete"
          >
            {{ deleting ? "处理中…" : "确认删除" }}
          </button>
        </footer>
      </div>
    </div>

    <div
      v-if="preview"
      class="pimg-mask is-preview"
      role="presentation"
      @click.self="closePreview"
    >
      <figure class="pimg-preview" role="dialog" aria-modal="true" aria-label="图片预览">
        <img :src="preview.url" :alt="preview.caption || '产品图片'" />
        <figcaption v-if="preview.caption">{{ preview.caption }}</figcaption>
        <button class="pimg-preview-close" type="button" aria-label="关闭预览" @click="closePreview">
          ×
        </button>
      </figure>
    </div>
  </section>
</template>

<style scoped>
.pimg-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 0 0 16px;
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--bg-secondary);
}

.pimg-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.pimg-head h2 {
  margin: 0;
  color: var(--text);
  font-size: 16px;
  font-weight: 650;
}

.pimg-head p {
  margin: 4px 0 0;
  max-width: 640px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.pimg-count {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.pimg-cover {
  display: grid;
  grid-template-columns: minmax(0, 280px) minmax(0, 1fr);
  gap: 16px;
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg);
}

.pimg-cover-frame {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  aspect-ratio: 16 / 9;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-tertiary);
  color: var(--text-muted);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.pimg-cover-frame img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.pimg-cover-frame.is-empty {
  cursor: default;
  border-style: dashed;
}

.pimg-cover-frame.is-empty span {
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 600;
}

.pimg-cover-frame.is-empty small {
  color: var(--text-muted);
  font-size: 11px;
}

.pimg-cover-badge {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.62);
  color: #fff;
  font-size: 10.5px;
  letter-spacing: 0.06em;
}

.pimg-cover-side {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.pimg-cover-side strong,
.pimg-gallery-head strong {
  color: var(--text);
  font-size: 13px;
  font-weight: 650;
}

.pimg-cover-side p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.pimg-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}

.pimg-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 0 13px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.16s, color 0.16s, background 0.16s;
}

.pimg-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.pimg-btn-primary {
  border-color: transparent;
  background: var(--text);
  color: var(--bg);
}

.pimg-btn-primary:hover {
  opacity: 0.88;
  color: var(--bg);
}

.pimg-btn-danger {
  border-color: transparent;
  background: var(--danger);
  color: #fff;
}

.pimg-btn-danger:hover {
  opacity: 0.9;
  color: #fff;
}

.pimg-btn:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.pimg-readonly {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.pimg-gallery-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.pimg-gallery-head span {
  color: var(--text-muted);
  font-size: 11.5px;
}

.pimg-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.pimg-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.pimg-thumb {
  display: block;
  width: 100%;
  padding: 0;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border: 0;
  border-radius: 8px;
  background: var(--bg-tertiary);
  cursor: zoom-in;
}

.pimg-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.2s;
}

.pimg-thumb:hover img {
  transform: scale(1.03);
}

.pimg-caption {
  width: 100%;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: var(--bg-secondary);
  color: var(--text);
  font-family: inherit;
  font-size: 11.5px;
  outline: none;
}

.pimg-caption:focus {
  border-color: var(--accent);
  background: var(--bg);
}

.pimg-caption::placeholder {
  color: var(--text-muted);
}

.pimg-caption-text {
  margin: 0;
  padding: 0 2px;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.5;
}

.pimg-remove {
  align-self: flex-end;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.pimg-remove:hover {
  border-color: var(--border);
  color: var(--danger);
}

.pimg-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 164px;
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  background: transparent;
  color: var(--text-muted);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.16s, color 0.16s;
}

.pimg-add:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.pimg-add:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.pimg-add-plus {
  font-size: 22px;
  line-height: 1;
}

.pimg-add small {
  color: var(--text-muted);
  font-size: 10.5px;
}

.pimg-empty {
  margin: 0;
  padding: 18px 14px;
  border: 1px dashed var(--border);
  border-radius: 12px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.pimg-file {
  display: none;
}

.pimg-mask {
  position: fixed;
  inset: 0;
  z-index: 210;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 23, 42, 0.5);
  backdrop-filter: blur(4px);
}

.pimg-dialog {
  width: min(420px, 100%);
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg);
  box-shadow: 0 30px 80px rgba(15, 23, 42, 0.25);
}

.pimg-dialog h3 {
  margin: 0 0 8px;
  color: var(--text);
  font-size: 15px;
  font-weight: 650;
}

.pimg-dialog p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.7;
}

.pimg-dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 18px;
}

.pimg-mask.is-preview {
  background: rgba(8, 11, 18, 0.82);
  cursor: zoom-out;
}

.pimg-preview {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: min(1100px, 92vw);
  max-height: 88vh;
  margin: 0;
  cursor: default;
}

.pimg-preview img {
  max-width: 100%;
  max-height: 80vh;
  border-radius: 12px;
  background: var(--bg);
  object-fit: contain;
}

.pimg-preview figcaption {
  max-width: 720px;
  color: rgba(255, 255, 255, 0.82);
  font-size: 12.5px;
  line-height: 1.6;
  text-align: center;
}

.pimg-preview-close {
  position: absolute;
  top: -34px;
  right: 0;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.16);
  color: #fff;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.pimg-preview-close:hover {
  background: rgba(255, 255, 255, 0.28);
}

@media (max-width: 860px) {
  .pimg-panel {
    padding: 16px;
  }
  .pimg-cover {
    grid-template-columns: 1fr;
  }
  .pimg-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 520px) {
  .pimg-grid {
    grid-template-columns: 1fr;
  }
  .pimg-head {
    flex-direction: column;
    gap: 6px;
  }
}
</style>
