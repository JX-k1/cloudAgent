<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import TopNav from "@/components/TopNav.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import { errMsg } from "@/api/client";
import {
  applyProjectPlan,
  completeBom,
  deleteEdaProject,
  getEdaProject,
  getEdaModelOptions,
  getProjectGrants,
  importEdaProject,
  listDeviceProjects,
  listEdaDevices,
  listEdaProjects,
  listProjectBackups,
  listProjectMessages,
  refreshEdaProject,
  openEdaProjectInKicad,
  restoreProjectBackup,
  runEdaCheck,
  searchEdaParts,
  setEdaProjectAutoApply,
  streamProjectChat,
  updateProjectGrants,
  type EdaBomSuggestion,
  type EdaChatMessage,
  type EdaChatPlan,
  type EdaCheckResult,
  type EdaDevice,
  type EdaLocalProject,
  type EdaModelOption,
  type EdaPart,
  type EdaProjectSummary,
  type EdaProjection,
} from "@/api/eda";

const route = useRoute();
const props = defineProps<{
  deviceId?: string;
  initialProjectId?: string;
  embedded?: boolean;
  detailOnly?: boolean;
}>();
const deviceId = props.deviceId || String(route.params.id || "");
const initialProjectId =
  props.initialProjectId || String(route.query.project || "");

const device = ref<EdaDevice | null>(null);
const localProjects = ref<EdaLocalProject[]>([]);
const projects = ref<EdaProjectSummary[]>([]);
const loadingLocal = ref(false);
const loadingProjects = ref(false);
const openedFromQuery = ref(false);
const busy = ref("");
const error = ref("");

const selected = ref<EdaProjectSummary | null>(null);
const projection = ref<EdaProjection | null>(null);
const detailTab = ref<
  "overview" | "components" | "nets" | "bom" | "chat" | "backups"
>("chat");
const TABS = [
  { key: "chat", label: "AI 修改" },
  { key: "overview", label: "概览" },
  { key: "components", label: "器件" },
  { key: "nets", label: "网络" },
  { key: "bom", label: "BOM" },
  { key: "backups", label: "备份" },
] as const;

function selectDetailTab(key: (typeof TABS)[number]["key"]): void {
  detailTab.value = key;
  if (key === "backups") void loadBackups();
  if (key === "chat") void scrollChat();
}
const check = ref<EdaCheckResult | null>(null);
const checkKind = ref<"erc" | "drc" | "">("");

const messages = ref<EdaChatMessage[]>([]);
const chatInput = ref("");
const chatting = ref(false);
const chatError = ref("");
const toolHint = ref("");
const modelOptions = ref<EdaModelOption[]>([]);
const selectedModelId = ref<number | null>(null);
const modelsLoading = ref(false);
const chatBody = ref<HTMLElement | null>(null);
const chatContent = ref<HTMLElement | null>(null);
let chatAbort: AbortController | null = null;
let chatScrollRaf = 0;
let chatResizeObserver: ResizeObserver | null = null;

const scopes = ref<string[]>([]);
const writeMessage = ref("");
const confirmState = ref<{
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "default" | "danger";
} | null>(null);
let confirmResolve: ((value: boolean) => void) | null = null;

function askConfirm(options: {
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "default" | "danger";
}): Promise<boolean> {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    confirmState.value = options;
  });
}

function closeConfirm(value: boolean): void {
  confirmResolve?.(value);
  confirmResolve = null;
  confirmState.value = null;
}

const chatPlans = ref<EdaChatPlan[]>([]);
const chatPlanResults = ref<Record<string, string>>({});
type ChatPlanState = "running" | "applied" | "failed" | "rolled_back";
const chatPlanStates = ref<Record<string, ChatPlanState>>({});
const chatPlanRollbacks = ref<Record<string, { backupId: string; channel: "schematic" | "pcb" }>>(
  {},
);
const backups = ref<
  Array<{
    id: string;
    channel?: "schematic" | "pcb";
    createdAt: string;
    files: Array<{ name: string }>;
  }>
>([]);
const backupsLoading = ref(false);

const partQuery = ref("");
const partResults = ref<EdaPart[]>([]);
const partSearching = ref(false);
const partError = ref("");
const bomSuggestions = ref<EdaBomSuggestion[]>([]);
const bomBusy = ref(false);
const bomTruncated = ref(false);

const online = computed(() => Boolean(device.value?.online));
const checkBusy = computed(() => {
  if (busy.value.startsWith("erc:")) return "ERC";
  if (busy.value.startsWith("drc:")) return "DRC";
  return "";
});
let deviceTimer: ReturnType<typeof setInterval> | null = null;
let devicePolling = false;

async function loadDevice(): Promise<void> {
  try {
    const devices = await listEdaDevices();
    device.value = devices.find((item) => item.id === deviceId) ?? null;
    if (!device.value) error.value = "设备不存在或已吊销";
  } catch (err) {
    error.value = errMsg(err);
  }
}

async function refreshDeviceStatus(): Promise<void> {
  if (devicePolling) return;
  devicePolling = true;
  try {
    const devices = await listEdaDevices();
    const next = devices.find((item) => item.id === deviceId) ?? null;
    if (!next) {
      device.value = null;
      error.value = "设备不存在或已吊销";
      return;
    }
    const wasOnline = online.value;
    device.value = next;
    if (!wasOnline && online.value) {
      if (error.value === "设备离线，请先启动连接器") error.value = "";
      // 设备重新上线后，补拉一次本地工程和已导入工程
      void loadLocal();
      void loadProjects();
    }
  } catch {
    // 轮询失败不覆盖页面当前错误提示
  } finally {
    devicePolling = false;
  }
}

function startDevicePolling(): void {
  if (deviceTimer) return;
  deviceTimer = setInterval(() => {
    if (!document.hidden) void refreshDeviceStatus();
  }, 8000);
}

function stopDevicePolling(): void {
  if (!deviceTimer) return;
  clearInterval(deviceTimer);
  deviceTimer = null;
}

function onVisibilityChange(): void {
  if (!document.hidden) void refreshDeviceStatus();
}

async function loadLocal(): Promise<void> {
  loadingLocal.value = true;
  try {
    const result = await listDeviceProjects(deviceId);
    localProjects.value = result.projects;
    error.value = "";
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loadingLocal.value = false;
  }
}

async function loadProjects(): Promise<void> {
  loadingProjects.value = true;
  try {
    projects.value = await listEdaProjects(deviceId);

    const wanted = String(route.query.project || "");
    if (!openedFromQuery.value && wanted) {
      const target = projects.value.find((item) => item.id === wanted);
      if (target) {
        openedFromQuery.value = true;
        await openProject(target);
      }
    }
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loadingProjects.value = false;
  }
}

async function importProject(item: EdaLocalProject): Promise<void> {
  busy.value = `import:${item.pathHash}`;
  try {
    const { project } = await importEdaProject(deviceId, item.pathHash);
    await loadProjects();
    await openProject(project);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busy.value = "";
  }
}

async function loadModelOptions(): Promise<void> {
  modelsLoading.value = true;
  try {
    const result = await getEdaModelOptions();
    modelOptions.value = result.models;
    if (!modelOptions.value.length) {
      selectedModelId.value = null;
      return;
    }
    if (selected.value) {
      restoreModelForProject(selected.value.id);
    } else if (selectedModelId.value == null) {
      selectedModelId.value = result.defaultModelId ?? result.models[0].id;
    }
  } catch {
    // 模型列表加载失败时保持当前选择，后端仍会回退到默认模型
  } finally {
    modelsLoading.value = false;
  }
}

function restoreModelForProject(projectId: string): void {
  const saved = Number(window.localStorage.getItem(`eda-model:${projectId}`));
  if (Number.isInteger(saved) && modelOptions.value.some((item) => item.id === saved)) {
    selectedModelId.value = saved;
    return;
  }
  const fallback = modelOptions.value.find((item) => item.isDefault) ?? modelOptions.value[0];
  selectedModelId.value = fallback?.id ?? null;
}

function onModelChange(): void {
  if (!selected.value || selectedModelId.value == null) return;
  window.localStorage.setItem(
    `eda-model:${selected.value.id}`,
    String(selectedModelId.value),
  );
}

async function openProject(project: EdaProjectSummary): Promise<void> {
  busy.value = `open:${project.id}`;
  check.value = null;
  checkKind.value = "";
  chatError.value = "";
  toolHint.value = "";
  try {
    const detail = await getEdaProject(project.id);
    window.localStorage.setItem("eda-first-project-opened", "1");
    selected.value = detail.project;
    projection.value = detail.projection;
    detailTab.value = "chat";
    restoreModelForProject(project.id);
    messages.value = await listProjectMessages(project.id);
    scopes.value = await getProjectGrants(project.id).catch(() => []);
    writeMessage.value = "";
    chatPlans.value = [];
    chatPlanResults.value = {};
    chatPlanStates.value = {};
    backups.value = [];
    partResults.value = [];
    partError.value = "";
    bomSuggestions.value = [];
    bomTruncated.value = false;
    await scrollChat();
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busy.value = "";
  }
}

async function scrollChat(): Promise<void> {
  await nextTick();
  if (chatScrollRaf) cancelAnimationFrame(chatScrollRaf);
  // 等一帧，确保流式文本换行后 scrollHeight 已经更新，再贴到底部
  chatScrollRaf = window.requestAnimationFrame(() => {
    chatScrollRaf = 0;
    const el = chatBody.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

// 流式输出时 onText 可能在同一帧内触发多次，统一由 watch 在 DOM 更新后贴底
watch(
  messages,
  () => {
    void scrollChat();
  },
  { deep: true, flush: "post" },
);

// 消息内容撑高时（尤其是流式文本换行）ResizeObserver 再兜底一次
watch(
  chatContent,
  (el) => {
    chatResizeObserver?.disconnect();
    chatResizeObserver = null;
    if (el && typeof ResizeObserver !== "undefined") {
      chatResizeObserver = new ResizeObserver(() => {
        void scrollChat();
      });
      chatResizeObserver.observe(el);
    }
  },
  { flush: "post" },
);

async function sendMessage(): Promise<void> {
  const content = chatInput.value.trim();
  if (!content || chatting.value || !selected.value) return;

  chatInput.value = "";
  chatError.value = "";
  toolHint.value = "";
  messages.value.push({ role: "human", content });
  const index = messages.value.length;
  messages.value.push({ role: "ai", content: "" });
  chatting.value = true;
  chatAbort = new AbortController();

  try {
    await streamProjectChat(
      selected.value.id,
      content,
      {
        onText: (text) => {
          messages.value[index].content += text;
          void scrollChat();
        },
        onTool: (names) => {
          toolHint.value = `读取工程数据：${names.join(", ")}`;
        },
        onPlan: (incoming) => {
          chatPlans.value.push(incoming);
          if (selected.value?.autoApply) {
            void confirmChatPlan(incoming, true);
          }
        },
        onError: (message) => {
          chatError.value = message;
        },
      },
      {
        signal: chatAbort.signal,
        modelConfigId: selectedModelId.value,
      },
    );
  } catch (err) {
    if ((err as Error)?.name !== "AbortError") chatError.value = errMsg(err);
  } finally {
    chatting.value = false;
    chatAbort = null;
    if (!messages.value[index]?.content) messages.value.splice(index, 1);
    await scrollChat();
  }
}

onBeforeUnmount(() => {
  chatAbort?.abort();
  stopDevicePolling();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  chatResizeObserver?.disconnect();
  chatResizeObserver = null;
  if (chatScrollRaf) {
    cancelAnimationFrame(chatScrollRaf);
    chatScrollRaf = 0;
  }
});

const canWrite = computed(() => scopes.value.includes("write"));

function hasDeleteOp(plan: EdaChatPlan): boolean {
  return plan.diff.some(
    (item) => item.kind === "delete" || item.action === "delete",
  );
}

async function toggleAutoApply(enabled: boolean): Promise<void> {
  if (!selected.value) return;
  try {
    await setEdaProjectAutoApply(selected.value.id, enabled);
    selected.value.autoApply = enabled;
    writeMessage.value = enabled
      ? "已开启自动执行：修改计划将直接写入，请确认已了解风险"
      : "已关闭自动执行：每次修改仍需确认";
  } catch (err) {
    writeMessage.value = errMsg(err);
  }
}

function onAutoApplyChange(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  void toggleAutoApply(checked);
}

async function enableWrite(): Promise<void> {  if (!selected.value) return;
  const confirmed = await askConfirm({
    title: "启用修改权限",
    message:
      "启用后，平台才能按确认的计划修改这个工程。每次修改前会自动备份，改完用 kicad-cli 校验，可随时回滚。",
    confirmLabel: "启用修改",
  });
  if (!confirmed) return;
  try {
    scopes.value = await updateProjectGrants(selected.value.id, { write: true });
    writeMessage.value = "已启用修改权限";
  } catch (err) {
    writeMessage.value = errMsg(err);
  }
}

async function openInKicad(): Promise<void> {
  if (!selected.value) return;
  try {
    await openEdaProjectInKicad(selected.value.id);
    writeMessage.value = "已在本机 KiCad 中打开工程";
  } catch (err) {
    writeMessage.value = errMsg(err);
  }
}

function planButtonLabel(plan: EdaChatPlan): string {
  const state = chatPlanStates.value[plan.planId];
  if (state === "running") return "执行中…";
  if (state === "applied") return "已执行";
  if (state === "rolled_back") return "已回滚";
  if (state === "failed") return "重试";
  return "确认执行";
}

function planButtonDisabled(plan: EdaChatPlan): boolean {
  const state = chatPlanStates.value[plan.planId];
  return state === "running" || state === "applied" || state === "rolled_back";
}

async function confirmChatPlan(planItem: EdaChatPlan, auto = false): Promise<void> {
  if (!selected.value) return;
  const current = chatPlanStates.value[planItem.planId];
  if (current === "running" || current === "applied" || current === "rolled_back") {
    return;
  }
  // 失败重试时清掉上一次的错误提示
  if (current === "failed") {
    delete chatPlanResults.value[planItem.planId];
  }
  chatPlanStates.value[planItem.planId] = "running";
  try {
    const result = await applyProjectPlan(selected.value.id, planItem.planId);
    const summary = result.summary;
    const changed = summary?.changed ?? result.diff.length;
    const drcText =
      summary?.drcAdded != null
        ? ` · DRC 新增 ${summary.drcAdded} / 消除 ${summary.drcRemoved ?? 0}`
        : result.verification?.drcError
          ? " · DRC 未执行"
          : "";
    const prefix = auto ? "自动执行：" : "";
    const channelLabel = planItem.channel === "pcb" ? "PCB" : "原理图";
    chatPlanResults.value[planItem.planId] = result.backupId
      ? `${prefix}${channelLabel}修改 ${changed} 处${drcText} · 备份 ${result.backupId}`
      : `${prefix}${channelLabel}没有实际变化${drcText}`;
    chatPlanStates.value[planItem.planId] = "applied";
    if (result.backupId) {
      chatPlanRollbacks.value[planItem.planId] = {
        backupId: result.backupId,
        channel: result.channel ?? planItem.channel ?? "schematic",
      };
    }
    try {
      const detail = await getEdaProject(selected.value.id);
      projection.value = detail.projection;
      await loadProjects();
    } catch {
      // 写入已经成功，刷新投影失败不应把计划重新标成失败
    }
  } catch (err) {
    chatPlanStates.value[planItem.planId] = "failed";
    chatPlanResults.value[planItem.planId] = errMsg(err);
  }
}

async function rollbackChatPlan(planId: string): Promise<void> {
  if (!selected.value) return;
  const entry = chatPlanRollbacks.value[planId];
  if (!entry) return;
  if (
    !(await askConfirm({
      title: "从备份恢复",
      message: "用这份备份覆盖当前工程文件？PCB 修改会同时让编辑器重新加载。",
      confirmLabel: "恢复",
      tone: "danger",
    }))
  ) {
    return;
  }
  try {
    await restoreProjectBackup(selected.value.id, entry.backupId, entry.channel);
    chatPlanResults.value[planId] = "已回滚";
    chatPlanStates.value[planId] = "rolled_back";
    delete chatPlanRollbacks.value[planId];
    const detail = await getEdaProject(selected.value.id);
    projection.value = detail.projection;
    await loadProjects();
  } catch (err) {
    chatPlanResults.value[planId] = errMsg(err);
  }
}

function ignoreChatPlan(planId: string): void {
  chatPlans.value = chatPlans.value.filter((item) => item.planId !== planId);
  delete chatPlanResults.value[planId];
  delete chatPlanStates.value[planId];
}

async function loadBackups(): Promise<void> {
  if (!selected.value) return;
  backupsLoading.value = true;
  try {
    backups.value = await listProjectBackups(selected.value.id);
  } catch (err) {
    writeMessage.value = errMsg(err);
  } finally {
    backupsLoading.value = false;
  }
}

async function restoreBackupItem(id: string): Promise<void> {
  if (!selected.value) return;
  if (
    !(await askConfirm({
      title: "从备份恢复",
      message: "用这份备份覆盖当前工程文件？",
      confirmLabel: "恢复",
      tone: "danger",
    }))
  ) {
    return;
  }
  const item = backups.value.find((entry) => entry.id === id);
  try {
    await restoreProjectBackup(selected.value.id, id, item?.channel ?? "schematic");
    writeMessage.value = `已从备份 ${id} 恢复`;
    const detail = await getEdaProject(selected.value.id);
    projection.value = detail.projection;
    await loadProjects();
  } catch (err) {
    writeMessage.value = errMsg(err);
  }
}

async function runPartSearch(): Promise<void> {
  const query = partQuery.value.trim();
  if (!query) return;
  partSearching.value = true;
  partError.value = "";
  try {
    const result = await searchEdaParts(query, 10);
    partResults.value = result.parts;
    if (!result.parts.length) partError.value = "没有找到匹配的器件";
  } catch (err) {
    partResults.value = [];
    partError.value = errMsg(err);
  } finally {
    partSearching.value = false;
  }
}

async function runBomComplete(): Promise<void> {
  if (!selected.value) return;
  bomBusy.value = true;
  try {
    const result = await completeBom(selected.value.id);
    bomSuggestions.value = result.lines;
    bomTruncated.value = result.truncated;
  } catch (err) {
    writeMessage.value = errMsg(err);
  } finally {
    bomBusy.value = false;
  }
}

async function refreshProject(project: EdaProjectSummary): Promise<void> {
  busy.value = `refresh:${project.id}`;
  try {
    const detail = await refreshEdaProject(project.id);
    selected.value = detail.project;
    projection.value = detail.projection;
    await loadProjects();
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busy.value = "";
  }
}

async function runCheck(project: EdaProjectSummary, kind: "erc" | "drc"): Promise<void> {
  // 检查结果在“概览”里展示，点击后直接切过去
  detailTab.value = "overview";
  busy.value = `${kind}:${project.id}`;
  check.value = null;
  checkKind.value = kind;
  try {
    check.value = await runEdaCheck(project.id, kind);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busy.value = "";
  }
}

async function removeProject(project: EdaProjectSummary): Promise<void> {
  if (
    !(await askConfirm({
      title: "移除工程",
      message: `从平台移除「${project.name}」？本地工程文件不会被删除。`,
      confirmLabel: "移除",
      tone: "danger",
    }))
  ) {
    return;
  }
  try {
    await deleteEdaProject(project.id);
    if (selected.value?.id === project.id) {
      selected.value = null;
      projection.value = null;
      check.value = null;
    }
    await loadProjects();
  } catch (err) {
    error.value = errMsg(err);
  }
}

function formatTime(value: string | null): string {
  if (!value) return "—";
  return value.replace("T", " ").slice(0, 19);
}

onMounted(async () => {
  void loadModelOptions();
  await loadDevice();
  if (!online.value) {
    error.value = "设备离线，请先启动连接器";
  } else {
    await Promise.all([loadLocal(), loadProjects()]);
    if (initialProjectId) {
      const target = projects.value.find((item) => item.id === initialProjectId);
      if (target) await openProject(target);
    }
  }
  startDevicePolling();
  document.addEventListener("visibilitychange", onVisibilityChange);
});
</script>

<template>
  <div class="projects-layout" :class="{ 'detail-only': detailOnly }">
    <TopNav
      v-if="!embedded"
      :back-to="{ name: 'devices' }"
      back-label="我的设备"
      :title="device?.name || '设备工程'"
    />
    <main class="projects-page">
      <div class="page-head">
        <p class="lead">
          <span class="dot" :class="{ online }"></span>
          {{ online ? "在线" : "离线" }}
          <span v-if="device?.kicadVersion"> · KiCad {{ device.kicadVersion }}</span>
        </p>
        <button class="btn ghost" type="button" :disabled="loadingLocal" @click="loadLocal">
          {{ loadingLocal ? "扫描中…" : "重新扫描本地工程" }}
        </button>
      </div>

      <p v-if="error" class="alert">{{ error }}</p>

    <div class="project-layout">
      <aside v-if="!detailOnly" class="project-side">
    <section class="block">
      <h2>本地工程</h2>
      <p class="hint">只上报工程名称与路径哈希；导入时才读取原理图投影，不上传原始文件。</p>

      <p v-if="!localProjects.length" class="empty">
        {{ loadingLocal ? "正在扫描…" : "没有找到 .kicad_pro 工程" }}
      </p>

      <ul v-else class="local-list">
        <li v-for="item in localProjects" :key="item.pathHash">
          <span class="name">{{ item.name }}</span>
          <span class="muted">{{ formatTime(item.mtime) }}</span>
          <button
            class="btn primary small"
            type="button"
            :disabled="busy === `import:${item.pathHash}`"
            @click="importProject(item)"
          >
            {{ busy === `import:${item.pathHash}` ? "导入中…" : "导入" }}
          </button>
        </li>
      </ul>
    </section>

    <section class="block">
      <h2>已导入工程</h2>
      <p v-if="!projects.length" class="empty">还没有导入工程。</p>

      <div v-else class="project-list">
        <article
          v-for="project in projects"
          :key="project.id"
          class="project"
          :class="{ active: selected?.id === project.id }"
        >
          <div class="project-main">
            <strong>{{ project.name }}</strong>
            <span class="muted">
              {{ project.counts.sheets }} 页 · {{ project.counts.components }} 器件 ·
              {{ project.counts.nets }} 网络
            </span>
            <span class="muted">最近打开 {{ formatTime(project.lastOpenedAt) }}</span>
          </div>
          <div class="project-actions">
            <button class="btn ghost small" type="button" @click="openProject(project)">
              打开
            </button>
          </div>
        </article>
      </div>
    </section>
      </aside>

    <section v-if="selected && projection" class="block detail">
      <div class="detail-head">
        <router-link
          v-if="selected.productId"
          class="detail-product-link"
          :to="{ name: 'product', params: { id: selected.productId } }"
        >
          ← 所属产品
        </router-link>
        <h2>{{ selected.name }}</h2>
        <span class="muted">
          {{ projection.counts?.components ?? 0 }} 器件 ·
          {{ projection.counts?.nets ?? 0 }} 网络 ·
          {{ projection.counts?.bomLines ?? 0 }} 个 BOM 行
        </span>
        <div class="detail-actions">
          <button class="btn primary small" type="button" @click="openInKicad">
            在 KiCad 打开
          </button>
          <button
            class="btn ghost small"
            type="button"
            :disabled="busy === `refresh:${selected.id}`"
            @click="refreshProject(selected)"
          >
            刷新
          </button>
          <button
            class="btn ghost small"
            type="button"
            :disabled="busy === `erc:${selected.id}`"
            @click="runCheck(selected, 'erc')"
          >
            ERC
          </button>
          <button
            class="btn ghost small"
            type="button"
            :disabled="busy === `drc:${selected.id}`"
            @click="runCheck(selected, 'drc')"
          >
            DRC
          </button>
          <button class="btn danger small" type="button" @click="removeProject(selected)">
            移除
          </button>
        </div>
      </div>

      <div class="tabs">
        <button
          v-for="tab in TABS"
          :key="tab.key"
          class="tab"
          :class="{ on: detailTab === tab.key }"
          type="button"
          @click="selectDetailTab(tab.key)"
        >
          {{ tab.label }}
        </button>
      </div>

      <div v-if="detailTab === 'components'" class="table-wrap">
        <table>
          <thead><tr><th>位号</th><th>值</th><th>封装</th><th>库</th></tr></thead>
          <tbody>
            <tr v-for="item in projection.components?.slice(0, 300)" :key="item.ref">
              <td>{{ item.ref }}</td>
              <td>{{ item.value }}</td>
              <td class="mono">{{ item.footprint }}</td>
              <td class="mono">{{ item.lib }}{{ item.part ? `:${item.part}` : "" }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="detailTab === 'nets'" class="table-wrap">
        <table>
          <thead><tr><th>网络</th><th>节点数</th><th>连接</th></tr></thead>
          <tbody>
            <tr v-for="net in projection.nets?.slice(0, 200)" :key="net.code">
              <td class="mono">{{ net.name || "(未命名)" }}</td>
              <td>{{ net.nodeCount ?? net.nodes.length }}</td>
              <td class="mono">
                {{ net.nodes.slice(0, 8).map((n) => `${n.ref}.${n.pin}`).join(", ") }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-else-if="detailTab === 'bom'" class="bom-panel">
        <div class="bom-head">
          <button class="btn small" type="button" :disabled="bomBusy" @click="runBomComplete">
            {{ bomBusy ? "查询中…" : "用华秋器件库补全" }}
          </button>
          <span class="muted">只给建议，不改工程{{ bomTruncated ? " · 仅前 8 行" : "" }}</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead><tr><th>值</th><th>封装</th><th>数量</th><th>位号</th></tr></thead>
            <tbody>
              <tr v-for="(line, index) in projection.bom?.slice(0, 200)" :key="index">
                <td>{{ line.value }}</td>
                <td class="mono">{{ line.footprint }}</td>
                <td>{{ line.qty }}</td>
                <td>{{ line.refs.join(", ") }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="bomSuggestions.length" class="bom-suggest">
          <div v-for="(line, index) in bomSuggestions" :key="index" class="bom-suggest-row">
            <div class="bom-suggest-title">
              {{ line.value }} · {{ line.footprint }} · x{{ line.qty }}
            </div>
            <div v-if="line.candidates.length" class="bom-candidates">
              <div v-for="part in line.candidates.slice(0, 2)" :key="part.mpn" class="bom-candidate">
                <strong>{{ part.mpn }}</strong>
                <span>{{ part.manufacturer }}</span>
                <span class="mono">{{ part.package || "-" }}</span>
              </div>
            </div>
            <div v-else class="muted">{{ line.error || "没有匹配结果" }}</div>
          </div>
        </div>
      </div>

      <ul v-else-if="detailTab === 'overview'" class="sheet-list">
        <li v-for="sheet in projection.sheets" :key="sheet.number">
          <strong>{{ sheet.name }}</strong>
          <span class="muted">{{ sheet.title || "—" }} · rev {{ sheet.revision || "—" }}</span>
        </li>
      </ul>

      <div v-if="detailTab === 'bom'" class="parts">
        <div class="parts-head">
          <strong>器件搜索（华秋公共库）</strong>
          <span class="muted">无需登录 · 只读</span>
        </div>
        <form class="parts-form" @submit.prevent="runPartSearch">
          <input v-model="partQuery" placeholder="型号或描述，例如 STM32F103" />
          <button class="btn primary small" type="submit" :disabled="partSearching">
            {{ partSearching ? "搜索中…" : "搜索" }}
          </button>
        </form>
        <p v-if="partError" class="chat-error">{{ partError }}</p>
        <div v-if="partResults.length" class="table-wrap parts-results">
          <table>
            <thead>
              <tr><th>MPN</th><th>厂商</th><th>封装</th><th>描述</th><th>EDA</th></tr>
            </thead>
            <tbody>
              <tr v-for="part in partResults" :key="`${part.manufacturerId}-${part.mpn}`">
                <td class="mono">{{ part.mpn }}</td>
                <td>{{ part.manufacturer }}</td>
                <td class="mono">{{ part.package || "-" }}</td>
                <td>{{ part.description || "-" }}</td>
                <td>
                  {{ [part.hasSymbol ? "符号" : "", part.hasFootprint ? "封装" : ""].filter(Boolean).join("/") || "-" }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="checkBusy && detailTab === 'overview'" class="check-result">
        <div class="check-head">
          <strong>{{ checkBusy }} 检查中…</strong>
          <span class="muted">正在读取工程并运行检查</span>
        </div>
      </div>

      <div v-if="check && detailTab === 'overview'" class="check-result">
        <div class="check-head">
          <strong>{{ checkKind.toUpperCase() }} 结果</strong>
          <span class="muted">{{ check.durationMs }} ms</span>
        </div>
        <div class="check-summary">
          <span>错误 {{ check.summary.error }}</span>
          <span>警告 {{ check.summary.warning }}</span>
          <span v-if="typeof check.summary.unconnected === 'number'">
            未连接 {{ check.summary.unconnected }}
          </span>
        </div>
        <ul v-if="check.advice?.length" class="advice">
          <li v-for="(group, index) in check.advice" :key="index">
            <strong>{{ group.type }} ×{{ group.count }}</strong>
            <span>{{ group.advice }}</span>
          </li>
        </ul>

        <ul v-if="check.violations.length" class="violations">
          <li v-for="(item, index) in check.violations.slice(0, 20)" :key="index">
            <span class="sev" :class="item.severity">{{ item.severity }}</span>
            <span>{{ item.description }}</span>
            <span v-if="item.sheet" class="muted">{{ item.sheet }}</span>
          </li>
        </ul>
        <p v-else class="muted">没有发现违规项。</p>
      </div>

      <div v-if="detailTab === 'chat'" class="chat">
        <div class="chat-head">
          <strong>围绕工程提问</strong>
          <label class="chat-model">
            <span>模型</span>
            <select
              v-model.number="selectedModelId"
              :disabled="chatting || modelsLoading || !modelOptions.length"
              @change="onModelChange"
            >
              <option v-for="model in modelOptions" :key="model.id" :value="model.id">
                {{ model.displayName }} · {{ model.modelName }}
              </option>
            </select>
          </label>
          <span class="muted">
            {{ canWrite ? (selected.autoApply ? "可改图 · 自动执行" : "可改图 · 每次确认") : "只读 · 先启用修改权限" }}
          </span>
        </div>

        <p v-if="!canWrite" class="chat-locked">
          当前只能回答问题、跑检查。启用后可让 AI 按计划修改工程，每次修改前自动备份。
          <button class="btn primary small" type="button" @click="enableWrite">启用修改</button>
        </p>
        <label v-else class="auto-apply">
          <input
            type="checkbox"
            :checked="!!selected.autoApply"
            @change="onAutoApplyChange"
          />
          <span>
            <strong>自动执行</strong>
            <small>勾选后所有修改计划直接写入，不再逐次确认；取消勾选则每次确认</small>
          </span>
        </label>

        <div ref="chatBody" class="chat-body">
          <div ref="chatContent" class="chat-content">
            <p v-if="!messages.length" class="muted chat-empty">
              可以问：这个工程的电源树是怎样的？U1 周围有哪些去耦电容？<br />
              要改图直接说：把 R1 改成 10k、把 V3_3 网络加宽到 0.3mm、把 U2 旋转 90 度。
              我会先生成修改计划；勾选“自动执行”时直接写入，否则确认后写入并自动备份。
            </p>
            <div v-for="(item, index) in messages" :key="index" class="msg" :class="item.role">
              <div class="bubble">
                <span
                  v-if="chatting && index === messages.length - 1 && !item.content"
                  class="typing-indicator"
                  role="status"
                  aria-label="AI 正在输入"
                >
                  <span></span>
                  <span></span>
                  <span></span>
                </span>
                <template v-else>{{ item.content }}</template>
              </div>
            </div>
          </div>
        </div>

        <p v-if="toolHint" class="tool-hint">{{ toolHint }}</p>
        <p v-if="chatError" class="chat-error">{{ chatError }}</p>

        <div v-for="item in chatPlans" :key="item.planId" class="chat-plan">
          <div class="chat-plan-head">
            <strong>
              {{ item.channel === "pcb" ? "PCB 修改计划" : "原理图修改计划" }}
              <span class="badge" :class="item.channel === 'pcb' ? 'pcb' : 'schematic'">
                {{ item.channel === "pcb" ? "PCB" : "原理图" }}
              </span>
              <span class="badge">共 {{ item.diff.length }} 处</span>
            </strong>
            <span class="muted">确认前不会写入文件</span>
          </div>

          <div v-if="item.channel === 'pcb'" class="pcb-diff">
            <div v-for="(diff, index) in item.diff" :key="index" class="pcb-diff-row">
              <template v-if="diff.kind === 'track'">
                {{ diff.net || "(无网络)" }}：{{ diff.beforeMm }} → {{ diff.afterMm }} mm
              </template>
              <template v-else-if="diff.kind === 'delete'">
                删除 {{ diff.type }} {{ diff.ref || diff.net || diff.id }}
              </template>
              <template v-else-if="diff.kind === 'zone_refill'">
                重灌 {{ diff.zones }} 个覆铜区
              </template>
              <template v-else-if="typeof diff.afterX === 'number'">
                {{ diff.ref }}：位置 ({{ diff.beforeX }}, {{ diff.beforeY }}) →
                ({{ diff.afterX }}, {{ diff.afterY }})
              </template>
              <template v-else>
                {{ diff.ref }}：{{ diff.beforeDeg }}° → {{ diff.afterDeg }}°
              </template>
            </div>
          </div>

          <div v-else class="plan-table-wrap">
            <table>
              <thead>
                <tr><th>位号</th><th>字段</th><th>修改前</th><th>修改后</th></tr>
              </thead>
              <tbody>
                <tr v-for="(diff, index) in item.diff" :key="index">
                  <td>{{ diff.ref }}</td>
                  <td>{{ diff.field }}</td>
                  <td class="mono">{{ diff.before ?? "（空）" }}</td>
                  <td class="mono">{{ diff.after }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <p v-if="hasDeleteOp(item)" class="plan-warning">
            包含删除操作（走线/过孔/器件/焊盘）。执行前会自动备份，可回滚；请确认删除对象不会破坏连接。
          </p>
          <p
            v-for="(warning, warningIndex) in item.warnings"
            :key="`${warning.ref || ''}-${warningIndex}`"
            class="plan-warning"
          >
            {{ warning.ref ? `${warning.ref}：` : "" }}{{ warning.message }}
          </p>

          <div class="ops-actions">
            <button
              class="btn primary small"
              type="button"
              :disabled="planButtonDisabled(item)"
              @click="confirmChatPlan(item)"
            >
              {{ planButtonLabel(item) }}
            </button>
            <button class="btn small" type="button" @click="ignoreChatPlan(item.planId)">忽略</button>
            <button
              v-if="chatPlanRollbacks[item.planId]"
              class="btn small"
              type="button"
              @click="rollbackChatPlan(item.planId)"
            >
              回滚
            </button>
          </div>
          <p v-if="chatPlanResults[item.planId]" class="ops-message">
            {{ chatPlanResults[item.planId] }}
          </p>
        </div>

        <form class="chat-input" @submit.prevent="sendMessage">
          <textarea
            v-model="chatInput"
            rows="3"
            placeholder="围绕当前工程提问…"
            @keydown.enter.exact.prevent="sendMessage"
          ></textarea>
          <button class="btn primary" type="submit" :disabled="chatting || !chatInput.trim()">
            {{ chatting ? "思考中…" : "发送" }}
          </button>
        </form>
      </div>

      <div v-if="detailTab === 'backups'" class="backups-panel">
        <div class="backups-head">
          <strong>历史备份</strong>
          <span class="muted">本机，最近 20 份</span>
        </div>
        <p v-if="backupsLoading" class="muted">加载中…</p>
        <p v-else-if="!backups.length" class="muted">还没有备份。</p>
        <ul v-else>
          <li v-for="item in backups" :key="item.id">
            <span class="mono">{{ item.id }}</span>
            <span class="muted">
              {{ item.channel === "pcb" ? "PCB" : "原理图" }} ·
              {{ formatTime(item.createdAt) }} · {{ item.files.length }} 个文件
            </span>
            <button class="btn small" type="button" @click="restoreBackupItem(item.id)">恢复</button>
          </li>
        </ul>
      </div>
    </section>
    </div>
    </main>

    <ConfirmDialog
      :open="!!confirmState"
      :title="confirmState?.title || ''"
      :message="confirmState?.message || ''"
      :confirm-label="confirmState?.confirmLabel"
      :tone="confirmState?.tone"
      @confirm="closeConfirm(true)"
      @cancel="closeConfirm(false)"
    />
  </div>
</template>

<style scoped>
.projects-layout {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  background: var(--bg);
}

.projects-page {
  flex: 1;
  width: 100%;
  min-width: 0;
  max-width: 1120px;
  margin: 0 auto;
  padding: 10px 28px 28px;
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 20px;
  margin-bottom: 24px;
}

.back {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  cursor: pointer;
  padding: 0 0 8px;
}

.back:hover {
  color: var(--accent);
}

h1 {
  margin: 0 0 6px;
  font-size: 26px;
  color: var(--text);
}

h2 {
  margin: 0 0 4px;
  font-size: 16px;
  color: var(--text);
}

.lead {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 6px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
  display: inline-block;
}

.dot.online {
  background: var(--success);
}

.alert {
  margin: 0 0 16px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  background: var(--danger-light);
  color: var(--danger);
  font-size: 13px;
}

.block {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px;
  margin-bottom: 18px;
  background: var(--bg-secondary);
}

.hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-muted);
}

.empty {
  padding: 20px 0;
  font-size: 13px;
  color: var(--text-muted);
}

.project-layout {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.projects-layout.detail-only .project-layout {
  grid-template-columns: minmax(0, 1fr);
}

.projects-layout.detail-only .projects-page {
  max-width: none;
}

.project-side {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
}

.detail-product-link {
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
  white-space: nowrap;
}

@media (max-width: 960px) {
  .project-layout {
    grid-template-columns: 1fr;
  }
}

.local-list {
  list-style: none;
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--border);
}

.local-list li {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
}

.local-list .name {
  font-size: 14px;
  color: var(--text);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.btn {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: var(--radius-sm);
  padding: 8px 14px;
  font-size: 13px;
  cursor: pointer;
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.btn.danger {
  color: var(--danger);
}

.btn.small {
  padding: 5px 10px;
  font-size: 12px;
}

.project-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.project {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.project.active {
  border-color: var(--accent);
}

.project-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.project-main strong {
  font-size: 14px;
  color: var(--text);
}

.project-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.detail-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.tabs {
  display: flex;
  gap: 6px;
  margin: 10px 0 14px;
}

.tab {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-secondary);
  border-radius: 999px;
  padding: 5px 12px;
  font-size: 12px;
  cursor: pointer;
}

.tab.on {
  background: var(--accent-light);
  border-color: var(--accent);
  color: var(--accent);
}

.table-wrap {
  max-height: 360px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

th,
td {
  padding: 7px 10px;
  text-align: left;
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}

th {
  position: sticky;
  top: 0;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-weight: 500;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: var(--text-secondary);
}

.sheet-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.sheet-list li {
  display: flex;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.parts,
.bom-panel {
  margin-top: 16px;
}

.parts-head,
.bom-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.parts-form {
  display: flex;
  gap: 8px;
}

.parts-form input {
  flex: 1;
  border: 1px solid var(--border);
  background: var(--bg-secondary);
  color: var(--text);
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 12px;
  outline: none;
}

.parts-form input:focus {
  border-color: var(--accent);
}

.parts-results {
  margin-top: 10px;
  max-height: 260px;
}

.bom-suggest {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.bom-suggest-row {
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--bg);
  font-size: 12px;
}

.bom-suggest-title {
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.bom-candidates {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bom-candidate {
  display: flex;
  gap: 10px;
  align-items: baseline;
}

.auto-apply {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 4px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-secondary);
  cursor: pointer;
}

.auto-apply input {
  margin-top: 2px;
}

.auto-apply strong {
  display: block;
  font-size: 13px;
}

.auto-apply small {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-muted);
}

.ops {
  margin-top: 18px;
  padding: 14px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.ops-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.ops-locked {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.ops-form {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.ops-form select,
.ops-form input {
  border: 1px solid var(--border);
  background: var(--bg-secondary);
  color: var(--text);
  border-radius: 6px;
  padding: 7px 9px;
  font-size: 12px;
}

.ops-form input {
  flex: 1;
  min-width: 120px;
}

.diff {
  margin-top: 10px;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
}

.ops-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

.ops-message {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
}

.check-result {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.check-head {
  display: flex;
  justify-content: space-between;
  margin-bottom: 8px;
}

.check-summary {
  display: flex;
  gap: 14px;
  font-size: 13px;
  color: var(--text);
  margin-bottom: 10px;
}

.advice {
  list-style: none;
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--bg-tertiary);
  font-size: 12px;
  line-height: 1.7;
}

.advice li {
  display: flex;
  gap: 8px;
  padding: 3px 0;
}

.advice strong {
  flex-shrink: 0;
  color: var(--text);
}

.violations {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 260px;
  overflow: auto;
}

.violations li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
}

.sev {
  padding: 1px 6px;
  border-radius: 999px;
  text-transform: uppercase;
  font-size: 10px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
}

.sev.error {
  background: var(--danger-light);
  color: var(--danger);
}

.sev.warning {
  background: var(--warning-light);
  color: var(--warning);
}

.chat {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}

.chat-locked {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 10px 0;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-secondary);
  font-size: 12px;
  color: var(--text-secondary);
}

.chat-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 8px;
}

.chat-model {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--muted);
}

.chat-model select {
  max-width: 260px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
}

.chat-body {
  max-height: 400px;
  overflow: auto;
  /* 关闭浏览器滚动锚定，避免新文本撑高时把自动贴底的位置又拉回去 */
  overflow-anchor: none;
  padding: 4px 0;
}

.chat-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chat-empty {
  font-size: 12px;
  line-height: 1.7;
}

.msg {
  display: flex;
}

.msg.human {
  justify-content: flex-end;
}

.bubble {
  max-width: 82%;
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--bg-tertiary);
  color: var(--text);
}

.msg.human .bubble {
  background: var(--accent);
  color: #fff;
}

.tool-hint {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.chat-error {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--danger);
}

.chat-plan {
  margin-top: 10px;
  padding: 10px 12px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-light);
}

.chat-plan-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.chat-plan-head .badge {
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 500;
}

.chat-plan-head .badge.schematic {
  background: var(--accent-light);
  color: var(--accent);
}

.chat-plan-head .badge.pcb {
  background: var(--warning-light);
  color: var(--warning);
}

.plan-warning {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--warning-light);
  color: var(--warning);
  font-size: 12px;
  line-height: 1.6;
}

.plan-warning.danger {
  background: var(--danger-light);
  color: var(--danger);
}

.pcb-diff {
  max-height: 200px;
  overflow: auto;
  font-size: 12px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 6px;
  padding: 6px 8px;
}

.pcb-diff-row {
  padding: 4px 0;
  border-bottom: 1px solid var(--border);
}

.pcb-diff-row:last-child {
  border-bottom: none;
}

.plan-table-wrap {
  max-height: 320px;
  overflow: auto;
}

.plan-table-wrap thead th {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg);
}

.chat-plan table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  background: var(--bg);
}

.chat-plan th,
.chat-plan td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border);
  text-align: left;
}

.chat-plan th {
  color: var(--text-secondary);
  font-weight: 500;
}

.backups-panel {
  margin-top: 16px;
  font-size: 12px;
}

.backups-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.backups-panel ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

.backups-panel li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}

.backups-panel li .mono {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.backups {
  margin-top: 16px;
  border-top: 1px solid var(--border);
  padding-top: 12px;
  font-size: 12px;
}

.backups summary {
  cursor: pointer;
  color: var(--text-secondary);
}

.backups ul {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}

.backups li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px solid var(--border);
}

.backups li .mono {
  flex: 1;
}

.chat-input {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  align-items: flex-end;
}

.chat-input textarea {
  flex: 1;
  resize: vertical;
  min-height: 44px;
  max-height: 120px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  padding: 8px 10px;
  font-size: 13px;
  font-family: inherit;
  outline: none;
}

.chat-input textarea:focus {
  border-color: var(--accent);
}

@media (max-width: 760px) {
  .projects-page {
    padding: 20px 14px 56px;
  }

  .page-head,
  .project {
    flex-direction: column;
    align-items: flex-start;
  }

  .project-actions {
    justify-content: flex-start;
  }
}
</style>
