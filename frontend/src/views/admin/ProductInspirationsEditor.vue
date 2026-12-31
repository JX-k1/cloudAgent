<script setup lang="ts">
import { ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import ShowcaseArt from "@/components/ShowcaseArt.vue";
import {
  INSPIRATION_ART,
  INSPIRATION_LIMITS as limits,
  isInspirationCover,
  normalizeProductInspiration,
  type ProductInspiration,
} from "../../../../src/productInspirations";

defineProps<{ saving: boolean }>();
const items = defineModel<ProductInspiration[]>({ required: true });
const draft = ref<ProductInspiration | null>(null);
const editingIndex = ref(0);
const previewCover = ref("");
const failedCover = ref("");

function edit(index: number) {
  editingIndex.value = index;
  failedCover.value = "";
  draft.value = items.value[index]
    ? { ...items.value[index] }
    : { title: "", tag: "", description: "", prompt: "", cover: "", art: "robot", enabled: true };
  previewCover.value = draft.value.cover;
}

function hideBrokenImage(event: Event) {
  if (event.target instanceof HTMLImageElement) event.target.hidden = true;
}

function confirmEdit() {
  try {
    const next = [...items.value];
    next[editingIndex.value] = normalizeProductInspiration(draft.value);
    items.value = next;
    draft.value = null;
  } catch (err) {
    ElMessage.warning(err instanceof Error ? err.message : "请检查填写内容");
  }
}

function move(index: number, delta: -1 | 1) {
  const target = index + delta;
  const next = [...items.value];
  if (!next[target]) return;
  [next[index], next[target]] = [next[target], next[index]];
  items.value = next;
}

async function remove(index: number) {
  try {
    await ElMessageBox.confirm(
      `确定删除「${items.value[index].title}」吗？保存后将从首页移除。`,
      "删除产品灵感",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  items.value = items.value.filter((_, i) => i !== index);
}
</script>

<template>
  <div v-loading="saving">
    <div class="inspiration-toolbar">
      <span>
        按下方顺序展示在非精选模板之后。清空或全部停用后，仅保留
        <router-link :to="{ name: 'admin-product-templates' }">产品模板</router-link>。
      </span>
      <el-button size="small" :disabled="items.length >= limits.maxItems" @click="edit(items.length)">
        + 添加灵感（{{ items.length }}/{{ limits.maxItems }}）
      </el-button>
    </div>
    <el-table :data="items" border size="small" empty-text="还没有配置产品灵感">
      <el-table-column type="index" label="#" width="48" />
      <el-table-column label="封面" width="96">
        <template #default="{ row }">
          <div class="cover">
            <ShowcaseArt :variant="row.art" />
            <img v-if="row.cover" :key="row.cover" :src="row.cover" alt="" @error="hideBrokenImage" />
          </div>
        </template>
      </el-table-column>
      <el-table-column label="标题与标签" min-width="158">
        <template #default="{ row }">
          <strong>{{ row.title }}</strong>
          <div>{{ row.tag }}</div>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="简介" min-width="155" show-overflow-tooltip />
      <el-table-column prop="prompt" label="点击后填入的需求描述" min-width="185" show-overflow-tooltip />
      <el-table-column label="启用" width="70" align="center">
        <template #default="{ row }">
          <el-switch v-model="row.enabled" :aria-label="`启用${row.title}`" />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="220" fixed="right">
        <template #default="{ $index }">
          <el-button link :disabled="$index === 0" @click="move($index, -1)">上移</el-button>
          <el-button link :disabled="$index === items.length - 1" @click="move($index, 1)">下移</el-button>
          <el-button link type="primary" @click="edit($index)">编辑</el-button>
          <el-button link type="danger" @click="remove($index)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      :model-value="!!draft"
      :title="editingIndex === items.length ? '添加产品灵感' : '编辑产品灵感'"
      width="min(600px, 94vw)"
      align-center
      @close="draft = null"
    >
      <el-form v-if="draft" label-width="96px" class="inspiration-form" @submit.prevent="confirmEdit">
        <el-form-item label="标题" required>
          <el-input v-model="draft.title" :maxlength="limits.title" show-word-limit />
        </el-form-item>
        <el-form-item label="标签" required>
          <el-input v-model="draft.tag" :maxlength="limits.tag" show-word-limit placeholder="例如：智能家居" />
        </el-form-item>
        <el-form-item label="简介" required>
          <el-input v-model="draft.description" type="textarea" :rows="2" :maxlength="limits.description" show-word-limit />
        </el-form-item>
        <el-form-item label="需求描述" required>
          <el-input v-model="draft.prompt" type="textarea" :rows="4" :maxlength="limits.prompt" show-word-limit placeholder="用户点击卡片后填入首页输入框的内容" />
        </el-form-item>
        <el-form-item label="内置插画" required>
          <el-select v-model="draft.art" style="width: 55%">
            <el-option v-for="(label, key) in INSPIRATION_ART" :key="key" :label="label" :value="key" />
          </el-select>
          <div class="cover preview">
            <ShowcaseArt :variant="draft.art" />
            <img
              v-if="previewCover && previewCover !== failedCover"
              :key="previewCover"
              :src="previewCover"
              alt=""
              @error="failedCover = previewCover"
            />
          </div>
        </el-form-item>
        <el-form-item label="封面地址">
          <el-input
            v-model.trim="draft.cover"
            :maxlength="limits.cover"
            clearable
            placeholder="HTTPS 链接或以 / 开头的站内路径"
            @change="previewCover = isInspirationCover(draft.cover) ? draft.cover : ''"
          />
          <span class="hint">
            {{ draft.cover && failedCover === draft.cover ? "封面加载失败，将使用内置插画。" : "选填。留空时使用内置插画，建议封面比例为 16:10。" }}
          </span>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="draft.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="draft = null">取消</el-button>
        <el-button type="primary" @click="confirmEdit">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.inspiration-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 10px;
}
.inspiration-form {
  max-height: 65vh;
  overflow-y: auto;
  padding-right: 8px;
}
.inspiration-toolbar, .hint {
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.6;
}
.inspiration-toolbar a {
  color: var(--el-color-primary);
}
.cover {
  position: relative;
  width: 76px;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border-radius: 6px;
}
.cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.preview {
  width: 100px;
  margin-left: 12px;
}
</style>
