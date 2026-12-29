<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import HardwareKicadPanel from "@/components/hardware/HardwareKicadPanel.vue";
import SendToKicadDialog from "@/components/hardware/SendToKicadDialog.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import { errMsg } from "@/api/client";
import {
  deleteHardwareProject,
  getHardwareProject,
  listHardwareDesignVersions,
  restoreHardwareProject,
  updateHardwareDesignDescription,
  updateHardwareProject,
  type HardwareDesignVersion,
  type HardwareProject,
} from "@/api/hardware";

const props = defineProps<{
  projectId: number;
  embedded?: boolean;
}>();

const emit = defineEmits<{ updated: [project: HardwareProject] }>();

const project = ref<HardwareProject | null>(null);
const design = ref<{
  id: number;
  revision: number;
  kicad_preview_id?: string | null;
} | null>(null);
const versions = ref<HardwareDesignVersion[]>([]);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const notice = ref("");

const renaming = ref(false);
const nameDraft = ref("");
const nameError = ref("");

const historyVisible = ref(false);
const versionsLoading = ref(false);
const selectedVersion = ref<HardwareDesignVersion | null>(null);
const viewingVersion = ref<HardwareDesignVersion | null>(null);
const kicadDialogOpen = ref(false);
const confirmState = ref<null | "archive" | "restore">(null);

/** 版本备注编辑（任意历史版本都可改，归档后只读） */
const noteEditing = ref(false);
const noteDraft = ref("");
const noteError = ref("");
const noteSaving = ref(false);

const isArchived = computed(() => project.value?.status === "archived");
const projectPrompt = computed(
  () => project.value?.source_prompt?.trim() || project.value?.description?.trim() || "",
);

let loadId = 0;
async function load() {
  const request = ++loadId;
  loading.value = true;
  error.value = "";
  try {
    const detail = await getHardwareProject(props.projectId);
    if (request !== loadId) return;
    project.value = detail.project;
    design.value = detail.design
      ? {
          id: detail.design.id,
          revision: detail.design.revision,
          kicad_preview_id: detail.design.kicad_preview_id ?? null,
        }
      : null;
    const list = await listHardwareDesignVersions(props.projectId).catch(() => []);
    if (request !== loadId) return;
    versions.value = list;
    if (viewingVersion.value) {
      viewingVersion.value =
        list.find((item) => item.id === viewingVersion.value?.id) || null;
    }
    emit("updated", { ...detail.project, current_revision: detail.design?.revision ?? null });
  } catch (err) {
    if (request === loadId) error.value = errMsg(err);
  } finally {
    if (request === loadId) loading.value = false;
  }
}

function startRename() {
  if (!project.value || isArchived.value) return;
  nameDraft.value = project.value.name;
  nameError.value = "";
  renaming.value = true;
}

function cancelRename() {
  renaming.value = false;
  nameError.value = "";
}

async function saveName() {
  if (!project.value || busy.value) return;
  const name = nameDraft.value.trim();
  if (!name) {
    nameError.value = "名称不能为空";
    return;
  }
  busy.value = true;
  nameError.value = "";
  try {
    const updated = await updateHardwareProject(project.value.id, { name });
    project.value = updated;
    renaming.value = false;
    emit("updated", updated);
    notice.value = "名称已更新";
  } catch (err) {
    nameError.value = errMsg(err);
  } finally {
    busy.value = false;
  }
}

async function openHistory() {
  const request = loadId;
  historyVisible.value = true;
  versionsLoading.value = true;
  try {
    const list = await listHardwareDesignVersions(props.projectId);
    if (request !== loadId) return;
    versions.value = list;
    selectedVersion.value =
      versions.value.find((item) => item.id === design.value?.id) ||
      versions.value[0] ||
      null;
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    if (request === loadId) versionsLoading.value = false;
  }
}

function viewVersion(version: HardwareDesignVersion) {
  if (!version.kicad_preview_id) {
    notice.value = "该版本没有可预览的 KiCad 产物";
    return;
  }
  viewingVersion.value = version;
  historyVisible.value = false;
}

function viewRecordVersion(id: number) {
  const item = versions.value.find(v => v.id === id);
  if (item) viewVersion(item);
  else notice.value = "版本列表已变化，请重新打开版本历史";
}

function returnToCurrent() {
  viewingVersion.value = null;
}

function startEditNote() {
  const version = selectedVersion.value;
  if (!version || isArchived.value) return;
  noteDraft.value = version.description || "";
  noteError.value = "";
  noteEditing.value = true;
}

function cancelEditNote() {
  if (noteSaving.value) return;
  noteEditing.value = false;
  noteError.value = "";
}

async function saveNote() {
  const version = selectedVersion.value;
  if (!version || noteSaving.value) return;
  noteSaving.value = true;
  noteError.value = "";
  try {
    const updated = await updateHardwareDesignDescription(
      version.id,
      noteDraft.value.trim() || null,
    );
    // 直接改原对象：versions 列表、selectedVersion、viewingVersion 都会同步
    version.description = updated.description;
    noteEditing.value = false;
    notice.value = `已保存 v${version.revision} 的版本备注`;
  } catch (err) {
    noteError.value = errMsg(err);
  } finally {
    noteSaving.value = false;
  }
}

watch(selectedVersion, () => {
  noteEditing.value = false;
  noteError.value = "";
});

async function confirmAction() {
  const action = confirmState.value;
  if (!action || !project.value || busy.value) return;
  busy.value = true;
  try {
    if (action === "archive") {
      await deleteHardwareProject(project.value.id);
      notice.value = "硬件设计已归档，当前为只读状态";
    } else {
      await restoreHardwareProject(project.value.id);
      notice.value = "硬件设计已恢复";
    }
    confirmState.value = null;
    await load();
  } catch (err) {
    confirmState.value = null;
    error.value = errMsg(err);
  } finally {
    busy.value = false;
  }
}

function onKicadSaved(payload: { id: number; revision: number }) {
  notice.value = `已保存为 v${payload.revision}`;
  viewingVersion.value = null;
  void load();
}

function onKicadSent() {
  notice.value = "已发送到本地 KiCad，可在 KiCad 中打开该工程继续设计";
}

function formatVersionDate(value: string): string {
  if (!value) return "";
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function versionStatusLabel(status: string): string {
  if (status === "checked") return "已检查";
  if (status === "failed") return "有错误";
  if (status === "compiled") return "已编译";
  return "草稿";
}

watch(() => props.projectId, () => {
  project.value = null;
  design.value = null;
  historyVisible.value = false;
  versionsLoading.value = false;
  versions.value = [];
  viewingVersion.value = null;
  selectedVersion.value = null;
  void load();
});

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="hw-workspace-page">
    <header class="hw-topbar hw-topbar-workspace">
      <div class="hw-workspace-title">
        <router-link
          v-if="!embedded && project?.product_id"
          class="hw-back-link"
          :to="{ name: 'product', params: { id: project.product_id } }"
        >
          ← 产品空间
        </router-link>
        <router-link v-else-if="!embedded" class="hw-back-link" :to="{ name: 'my-products' }">
          ← 我的产品
        </router-link>
        <span class="hw-divider"></span>
        <div class="hw-workspace-heading">
          <div class="hw-workspace-heading-main">
            <div v-if="renaming" class="hw-rename-row">
              <input
                v-model="nameDraft"
                class="hw-name-input"
                maxlength="200"
                aria-label="硬件设计名称"
                @keydown.enter.prevent="saveName"
                @keydown.esc.prevent="cancelRename"
              />
              <button
                class="hw-name-action is-primary"
                type="button"
                :disabled="busy || !nameDraft.trim()"
                @click="saveName"
              >
                保存
              </button>
              <button class="hw-name-action" type="button" @click="cancelRename">取消</button>
            </div>
            <template v-else>
              <strong>{{ project?.name || "硬件设计" }}</strong>
              <button
                v-if="!isArchived"
                class="hw-rename-btn"
                type="button"
                title="修改硬件设计名称"
                aria-label="修改硬件设计名称"
                @click="startRename"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 20h9"></path>
                  <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                </svg>
              </button>
            </template>
            <span v-if="viewingVersion" class="hw-rev hw-rev-history">
              查看 v{{ viewingVersion.revision }}
            </span>
            <span v-else-if="design" class="hw-rev">v{{ design.revision }}</span>
            <span v-if="isArchived" class="hw-rev hw-rev-history">已归档</span>
          </div>
          <span v-if="nameError" class="hw-name-error">{{ nameError }}</span>
        </div>
      </div>

      <div class="hw-topbar-actions">
        <span v-if="notice" class="hw-notice">{{ notice }}</span>
        <button
          v-if="design?.kicad_preview_id && !isArchived && !viewingVersion"
          class="hw-btn hw-btn-ghost"
          type="button"
          :disabled="busy"
          @click="kicadDialogOpen = true"
        >
          发送到本地 KiCad
        </button>
        <button
          class="hw-btn hw-btn-ghost"
          type="button"
          :disabled="busy || loading"
          @click="openHistory"
        >
          版本历史
        </button>
        <router-link v-if="project?.product_id && !viewingVersion" class="hw-btn hw-btn-ghost"
          :to="{ name: 'product-chat', params: { id: project.product_id },
            query: project.source_conversation_id ? { conversationId: project.source_conversation_id } : {} }">
          {{ project.source_conversation_id ? "打开关联对话" : "产品对话" }}
        </router-link>
        <button
          v-if="isArchived"
          class="hw-btn hw-btn-primary"
          type="button"
          :disabled="busy"
          @click="confirmState = 'restore'"
        >
          恢复硬件设计
        </button>
        <button
          v-else
          class="hw-btn hw-btn-ghost hw-btn-danger"
          type="button"
          :disabled="busy || loading"
          @click="confirmState = 'archive'"
        >
          归档
        </button>
      </div>
    </header>

    <div v-if="viewingVersion" class="hw-history-banner">
      <span>
        正在查看历史版本 v{{ viewingVersion.revision }}（{{ formatVersionDate(viewingVersion.created_at) }}）。
      </span>
      <button class="hw-btn hw-btn-ghost" type="button" @click="returnToCurrent">
        返回当前版本
      </button>
    </div>

    <div v-if="isArchived" class="hw-archived-banner">
      该硬件设计已归档，当前为只读状态。恢复后可继续生成、保存和发送。
    </div>

    <div v-if="error" class="hw-alert hw-ws-alert">{{ error }}</div>

    <main class="hw-workspace">
      <section class="hw-preview-panel">
        <div class="hw-preview-stage">
          <HardwareKicadPanel
            v-if="project?.id === projectId"
            :key="projectId + '-' + (viewingVersion?.id ?? 'current')"
            :project-id="projectId"
            :prompt="projectPrompt"
            :design-id="design?.id"
            :revision="viewingVersion?.revision ?? design?.revision"
            :readonly="isArchived || !!viewingVersion"
            @view-version="viewRecordVersion"
            :preview-id="viewingVersion?.kicad_preview_id ?? null"
            @saved="onKicadSaved"
          />
        </div>
      </section>
    </main>

    <SendToKicadDialog
      :open="kicadDialogOpen"
      :design-id="design?.id ?? 0"
      :design-name="project?.name || '硬件设计'"
      :kicad="true"
      @close="kicadDialogOpen = false"
      @sent="onKicadSent"
    />

    <div v-if="historyVisible" class="hw-modal-overlay" @click.self="historyVisible = false">
      <div class="hw-history-modal" role="dialog" aria-modal="true" aria-label="历史版本">
        <div class="hw-modal-head">
          <div>
            <h2>历史版本</h2>
          </div>
          <button
            class="hw-modal-close"
            type="button"
            aria-label="关闭"
            @click="historyVisible = false"
          >
            ×
          </button>
        </div>

        <div class="hw-history-body">
          <div class="hw-history-list">
            <div v-if="versionsLoading" class="hw-version-empty">正在加载版本...</div>
            <div v-else-if="!versions.length" class="hw-version-empty">暂无历史版本</div>
            <template v-else>
              <button
                v-for="version in versions"
                :key="version.id"
                class="hw-version-item"
                :class="{ active: selectedVersion?.id === version.id }"
                type="button"
                @click="selectedVersion = version"
              >
                <span class="hw-version-badge">v{{ version.revision }}</span>
                <span class="hw-version-meta">
                  <span>{{ formatVersionDate(version.created_at) }}</span>
                  <span>{{ versionStatusLabel(version.status) }}</span>
                  <span v-if="version.description" class="hw-version-desc">
                    {{ version.description }}
                  </span>
                </span>
                <span v-if="version.id === design?.id" class="hw-version-current">当前</span>
              </button>
            </template>
          </div>

          <div class="hw-version-detail">
            <template v-if="selectedVersion">
              <div class="hw-version-detail-head">
                <div>
                  <strong>v{{ selectedVersion.revision }}</strong>
                  <span class="hw-version-detail-meta">
                    {{ formatVersionDate(selectedVersion.created_at) }} ·
                    {{ versionStatusLabel(selectedVersion.status) }}
                  </span>
                  <p v-if="!noteEditing" class="hw-version-detail-desc">
                    {{ selectedVersion.description || "未填写版本描述" }}
                  </p>
                </div>
                <div class="hw-version-detail-actions">
                  <button
                    v-if="!isArchived"
                    class="hw-btn hw-btn-ghost"
                    type="button"
                    @click="startEditNote"
                  >
                    {{ selectedVersion.description ? "编辑备注" : "写备注" }}
                  </button>
                  <button
                    class="hw-btn hw-btn-primary"
                    type="button"
                    :disabled="!selectedVersion.kicad_preview_id"
                    @click="viewVersion(selectedVersion)"
                  >
                    查看该版本
                  </button>
                </div>
              </div>

              <div v-if="noteEditing" class="hw-note-editor">
                <textarea
                  v-model="noteDraft"
                  class="hw-version-description"
                  maxlength="500"
                  placeholder="例如：第二版把麦克风换成 ECM，补了 5V 供电端子"
                  @keydown.esc.prevent="cancelEditNote"
                ></textarea>
                <div class="hw-save-meta">
                  <span>{{ noteDraft.length }}/500</span>
                  <span>留空保存后显示为“未填写版本描述”</span>
                </div>
                <div v-if="noteError" class="hw-save-error">{{ noteError }}</div>
                <div class="hw-note-actions">
                  <button
                    class="hw-btn"
                    type="button"
                    :disabled="noteSaving"
                    @click="cancelEditNote"
                  >
                    取消
                  </button>
                  <button
                    class="hw-btn hw-btn-primary"
                    type="button"
                    :disabled="noteSaving"
                    @click="saveNote"
                  >
                    {{ noteSaving ? "保存中..." : "保存备注" }}
                  </button>
                </div>
              </div>
              <div class="hw-version-kicad">
                <strong>KiCad 版本</strong>
                <span>保存时已归档工程、Gerber 与检查报告，可在工作台继续导出或发送。</span>
              </div>
            </template>
            <div v-else class="hw-version-empty">选择左侧版本查看详情</div>
          </div>
        </div>
      </div>
    </div>

    <ConfirmDialog
      :open="confirmState !== null"
      :title="confirmState === 'archive' ? '归档硬件设计' : '恢复硬件设计'"
      :message="
        confirmState === 'archive'
          ? '归档后当前硬件设计变为只读，可随时恢复。'
          : '恢复后可继续生成、保存和发送到本地 KiCad。'
      "
      :confirm-label="confirmState === 'archive' ? '归档' : '恢复'"
      :tone="confirmState === 'archive' ? 'danger' : 'default'"
      @confirm="confirmAction"
      @cancel="confirmState = null"
    />
  </div>
</template>
