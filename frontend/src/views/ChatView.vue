<script setup lang="ts">
import { needsFirmwarePins } from "@/utils/firmwarePins";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import { useConversationsStore } from "@/stores/conversations";
import { useChatStore } from "@/stores/chat";
import { useTasksStore } from "@/stores/tasks";
import { useBrandingStore } from "@/stores/branding";
import { dedupePhases } from "@/utils/taskPhases";
import MessageItem from "@/components/MessageItem.vue";
import TaskCard from "@/components/TaskCard.vue";
import RequirementBriefCard from "@/components/RequirementBriefCard.vue";
import HardwareChatCard from "@/components/hardware/HardwareChatCard.vue";
import ModelSwitcher from "@/components/ModelSwitcher.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import VoiceConfigDialog from "@/components/VoiceConfigDialog.vue";
import { getProduct } from "@/api/products";
import { startHardwareChatDesign } from "@/api/hardware";
import { cancelRequirementBrief } from "@/api/requirementBriefs";
import ChatAttachmentList from "@/components/chat/ChatAttachmentList.vue";
import ConversationSidebar from "@/components/chat/ConversationSidebar.vue";
import ChatFeedbackDialog from "@/components/chat/ChatFeedbackDialog.vue";
import { MAX_ATTACHMENTS, useChatAttachments } from "@/composables/useChatAttachments";
import { useChatScroll } from "@/composables/useChatScroll";
import { previousBriefIntros } from "@/utils/brief";
import { firmwareReplies, hardwareNextStep } from "@/utils/firmwareReplies";
import type { BriefHardwareState } from "@/utils/hardwareJob";
import { useVoicePreference } from "@/composables/useVoicePreference";
import { stopConversation } from "@/api/conversations";
import { errMsg } from "@/api/client";
import {
  saveProductDraft,
  takeProductDraft,
  type PendingProductDraft,
} from "@/utils/productDraft";
import {
  listRecommendedQuestions,
  type RecommendedQuestion,
} from "@/api/recommendedQuestions";
import type {
  Product,
  RequirementBrief,
  RequirementBriefAnswer,
  TaskPhase,
} from "@/types";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const theme = useThemeStore();
void theme;
const conversations = useConversationsStore();
const chat = useChatStore();
const tasks = useTasksStore();
const branding = useBrandingStore();

/** 管理后台是否允许在对话里生成硬件（关闭后只跑软件生成，方便测试软件链路） */
const conversationHardwareEnabled = computed(
  () => branding.conversationHardwareEnabled !== false,
);

const props = defineProps<{
  workspaceProductId?: number;
  initialProduct?: Product;
}>();

const input = ref("");
const {
  messagesEl, outlineEl, stickToBottom, outlineEntries, outlineActiveIndex,
  onMessagesScroll, scrollToBottom, scrollToOutline,
} = useChatScroll();
const inputEl = ref<HTMLTextAreaElement | null>(null);
const recommendedQuestions = ref<RecommendedQuestion[]>([]);
const productId = ref<number | null>(null);
const product = ref<Product | null>(null);
const cancellingBrief = ref(false);
const pendingDeleteConv = ref<{ id: number; title: string } | null>(null);
const startingDraft = ref(false);
const startingHardware = ref(false);
void onHardwareCompleted;
void onHardwareFailed;
/** 已点击“确认并开始”的简报，等待后端状态回写期间锁定确认/取消操作 */
const lockedBriefIds = ref<Set<string>>(new Set());

const { voiceDialog, collectVoicePreference, submitVoice, cancelVoice } =
  useVoicePreference(showToast);

function lockBrief(id: string) {
  lockedBriefIds.value = new Set(lockedBriefIds.value).add(id);
}

interface SoftwareRecoveryState {
  conversationId: number;
  brief: RequirementBrief;
  phase: "failed" | "hardwareDone";
  hardwareProjectId?: number;
  hardwareStarted: boolean;
  hardwareFailed: boolean;
  message: string;
  detail?: string;
}
/** 软件任务失败后的兜底：先做硬件，硬件完成后再提醒重试软件 */
const softwareRecovery = ref<SoftwareRecoveryState | null>(null);
const retryingSoftware = ref(false);
/** 硬件可能先于软件失败完成，记录一下状态，避免错过完成提醒 */
const completedHardwareProjects = new Set<number>();
const failedHardwareProjects = new Set<number>();
const hardwareByBrief = ref(new Map<string, BriefHardwareState>());
watch(() => conversations.currentId, () => hardwareByBrief.value.clear());

function updateBriefHardware(state: BriefHardwareState) {
  hardwareByBrief.value.set(state.briefId, state);
}

function openBriefHardware(brief: RequirementBrief) {
  const state = hardwareByBrief.value.get(brief.id);
  if (state?.status === "running") return;
  if (state?.status === "ready" || state?.status === "draft") {
    return router.push({ name: "product-hardware", params: { id: state.productId ?? activeProductId.value },
      query: { project: String(state.projectId) } });
  }
  return startHardwareInChat(brief);
}

const routeProductId = computed(() => {
  const id = Number(route.params.id);
  return Number.isFinite(id) && id > 0 ? id : null;
});
const activeProductId = computed(
  () => props.workspaceProductId ?? productId.value ?? routeProductId.value,
);

async function startHardwareInChat(
  brief: RequirementBrief,
  force = false,
): Promise<number | null> {
  if (readOnly.value) {
    showToast("产品已归档，仅支持查看，不能新增硬件设计");
    return null;
  }
  if (!conversationHardwareEnabled.value) {
    showToast("管理后台已关闭「对话中的硬件生成」，可在 硬件工作台 → 运行配置 开启");
    return null;
  }
  if (startingHardware.value || isStopping.value) return null;
  const version = stopVersion;
  if (!activeProductId.value) {
    showToast("当前对话未关联产品，无法进行硬件设计");
    return null;
  }
  const convId = conversations.currentId;
  if (!convId) {
    showToast("请先在对话里确认需求，再开始硬件设计");
    return null;
  }
  const before = chat.streamingMsg;
  startingHardware.value = true;
  try {
    const result = await startHardwareChatDesign(convId, brief.id, { force });
    if (version !== stopVersion || conversations.currentId !== convId) return null;
    updateBriefHardware({ briefId: brief.id, projectId: result.project.id, productId: result.project.productId,
      status: result.reusedDesign ? "ready" : "running" });
    chat.upsertHardware(
      result.project.id,
      result.project.name,
      result.job?.id,
      before ? { before } : undefined,
    );
    showToast(
      result.reusedDesign
        ? "这个需求已经有硬件版本了，可在下方卡片或「硬件设计」里查看"
        : "已开始生成硬件设计，完成后会在对话里显示原理图和 PCB",
    );
    return result.project.id;
  } catch (err) {
    showToast(errMsg(err));
    return null;
  } finally {
    startingHardware.value = false;
  }
}

/**
 * 软件任务没有成功时给出兜底：
 * 有硬件范围就可以先生成硬件，硬件完成后再引导用户重试软件。 */
function handleSoftwareFailure(
  brief: RequirementBrief,
  outcome: { taskStarted: boolean; error?: string },
  hardwareProjectId: number | null,
) {
  const convId = conversations.currentId;
  if (!convId) return;
  const latest = [...chat.items]
    .reverse()
    .find((item) => item.kind === "brief" && item.brief.id === brief.id);
  const currentBrief = latest?.kind === "brief" ? latest.brief : brief;
  const hasHardware = !needsFirmwarePins(currentBrief) && currentBrief.feasibility?.softwareOnly === false;
  const hardwareStarted = hardwareProjectId != null;
  const hardwareDone =
    hardwareProjectId != null && completedHardwareProjects.has(hardwareProjectId);
  const hardwareFailed =
    hardwareProjectId != null && failedHardwareProjects.has(hardwareProjectId);
  softwareRecovery.value = {
    conversationId: convId,
    brief: currentBrief,
    phase: hardwareDone ? "hardwareDone" : "failed",
    hardwareProjectId: hardwareProjectId ?? undefined,
    hardwareStarted,
    hardwareFailed,
    message: needsFirmwarePins(currentBrief) ? "请先重试软件生成，完成后硬件设计才能读取本版引脚表。" : hardwareDone
      ? "硬件设计已完成，现在可以重试软件生成了。"
      : hardwareFailed
        ? "软件部分没有成功，硬件设计也失败了。你可以重试软件，或到硬件工作台重新生成。"
        : hardwareStarted
          ? "软件部分没有成功，硬件设计正在生成。你可以单独重试软件。"
          : hasHardware
            ? "软件部分没有成功开始。你可以先生成硬件设计，硬件完成后再回来重试软件。"
            : "软件部分没有成功，可以重试生成。",
    detail: outcome.error ? outcome.error.slice(0, 220) : undefined,
  };
  stickToBottom.value = true;
  scrollToBottom(true);
}

async function continueHardwareDesign() {
  const recovery = softwareRecovery.value;
  if (!recovery || recovery.hardwareStarted || startingHardware.value) return;
  const projectId = await startHardwareInChat(recovery.brief);
  if (!projectId) return;
  const done = completedHardwareProjects.has(projectId);
  const failed = failedHardwareProjects.has(projectId);
  softwareRecovery.value = {
    ...recovery,
    phase: done ? "hardwareDone" : "failed",
    hardwareStarted: true,
    hardwareProjectId: projectId,
    hardwareFailed: failed,
    message: done
      ? "硬件设计已完成，现在可以重试软件生成了。"
      : failed
        ? "硬件设计生成失败。你可以重试软件，或到硬件工作台重新生成。"
        : "硬件设计正在生成，完成后会提醒你重试软件。",
  };
  stickToBottom.value = true;
  scrollToBottom(true);
}

async function retryRecoveredSoftware() {
  const recovery = softwareRecovery.value;
  if (!recovery || retryingSoftware.value || chat.streaming || voiceDialog.value) return;
  const version = stopVersion;
  retryingSoftware.value = true;
  try {
    const gate = await collectVoicePreference(recovery.brief);
    if (!gate.proceed) return;
    const outcome = await chat.retrySoftware(
      recovery.brief.id,
      conversations.currentId,
      gate.voice,
    );
    if (version !== stopVersion) return;
    if (outcome.taskStarted && !outcome.failed) {
      softwareRecovery.value = null;
      showToast("已重新提交软件任务");
      return;
    }
    showToast(outcome.error || "软件任务重试失败，请稍后再试");
    const latest = [...chat.items]
      .reverse()
      .find((item) => item.kind === "brief" && item.brief.id === recovery.brief.id);
    if (latest?.kind === "brief") {
      softwareRecovery.value = { ...recovery, brief: latest.brief };
    }
  } finally {
    retryingSoftware.value = false;
    stickToBottom.value = true;
    scrollToBottom(true);
  }
}

function onHardwareCompleted(projectId: number) {
  // const firstTime = !completedHardwareProjects.has(projectId);
  completedHardwareProjects.add(projectId);
  failedHardwareProjects.delete(projectId);
  const recovery = softwareRecovery.value;
  if (!recovery || recovery.hardwareProjectId !== projectId) return;
  softwareRecovery.value = {
    ...recovery,
    phase: "hardwareDone",
    hardwareFailed: false,
    message: "硬件设计已完成，现在可以重试软件生成了。",
  };
  stickToBottom.value = true;
  scrollToBottom(true);
}

function onHardwareFailed(projectId: number, justFailed: boolean) {
  if (disposed || !chat.items.some(item => item.kind === "hardware" && item.projectId === projectId)) return;
  if (justFailed) showToast("硬件设计生成失败，可在卡片里查看原因并重试");
  failedHardwareProjects.add(projectId);
  completedHardwareProjects.delete(projectId);
  const recovery = softwareRecovery.value;
  if (!recovery || recovery.hardwareProjectId !== projectId) return;
  softwareRecovery.value = {
    ...recovery,
    hardwareFailed: true,
    message: "硬件设计生成失败。你可以重试软件，或到硬件工作台重新生成硬件。",
  };
}

async function loadRecommendedQuestions() {
  try {
    recommendedQuestions.value = await listRecommendedQuestions();
  } catch {
    // 推荐问题只做增强展示，加载失败不影响正常对话
    recommendedQuestions.value = [];
  }
}

function pickRecommendation(text: string) {
  input.value = text;
  nextTick(() => {
    inputEl.value?.focus();
    resizeInput();
  });
}

function resizeInput() {
  const el = inputEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 150) + "px";
}

watch(input, () => nextTick(resizeInput));

const feedbackDialog = ref<InstanceType<typeof ChatFeedbackDialog> | null>(null);
const toastVisible = ref(false);
const toastText = ref("");
let toastTimer: ReturnType<typeof setTimeout> | null = null;

const readOnly = computed(() => product.value?.status === "archived");
const activeHardware = ref(new Set<number>());
const stopping = ref(new Set<number>());
let stopVersion = 0;
const isStopping = computed(() => stopping.value.has(conversations.currentId ?? 0));
const canStop = computed(() => conversations.currentId && (
  chat.streaming || hasRunningTask.value || startingHardware.value || activeHardware.value.size || isStopping.value
));

function hardwareActivity(id: number, running: boolean) {
  if (running) activeHardware.value.add(id);
  else activeHardware.value.delete(id);
}

async function stopExecution() {
  const id = conversations.currentId;
  if (!id || isStopping.value) return;
  stopping.value.add(id);
  stopVersion++;
  try {
    const result = await stopConversation(id);
    if (result.ok) chat.finishStoppedConversation(id);
    if (disposed || conversations.currentId !== id) return;
    if (result.ok) activeHardware.value.clear();
    softwareRecovery.value = null;
    showToast(result.ok ? "已停止当前对话执行" : result.errors.join("；"));
    await chat.loadMessages(id);
    if (conversations.currentId === id) await attachRunning();
  } catch (err) {
    if (conversations.currentId === id) showToast(errMsg(err));
  } finally {
    stopping.value.delete(id);
  }
}

const hasRunningTask = computed(() => chat.runningTaskIds().length > 0);
/** 当前产品是否允许在对话里创建硬件设计 */
const canUseHardware = computed(() => {
  if (!conversationHardwareEnabled.value) return false;
  const value = product.value;
  if (!value) return true;
  return (
    value.product_scope !== "software" &&
    value.reference_mode !== "kicad_project"
  );
});

const {
  drafts, fileInputEl, dragActive, uploadingCount, readyAttachments,
  pickFiles, onFileInputChange, retryDraft, removeDraft, clearDrafts, restoreDrafts,
  onDragEnter, onDragOver, onDragLeave, onDrop, onPaste,
} = useChatAttachments(readOnly, computed(() => chat.streaming), showToast);
const canSend = computed(
  () =>
    !readOnly.value &&
    !chat.streaming &&
    !canStop.value &&
    !startingDraft.value &&
    uploadingCount.value === 0 &&
    (input.value.trim().length > 0 || readyAttachments.value.length > 0),
);

/** 空助手气泡的阶段提示：需求简报由服务端单独生成，耗时会明显长于普通回答 */
const waitingSeconds = ref(0);
// 仅在原连接已断开、服务端仍在生成简报时补查。切换会话或离开页面即停止。
watch(() => chat.recoveringBriefId === conversations.currentId ? chat.recoveringBriefId : null, (id, _, cleanup) => {
  if (!id) return;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const refresh = async () => {
    if (stopped || conversations.currentId !== id) return;
    try {
      await chat.loadMessages(id);
    } catch {
      // 网络短暂中断时继续等待下一次刷新。
    }
    if (!stopped && chat.recoveringBriefId === id) timer = setTimeout(refresh, 3000);
  };
  timer = setTimeout(refresh, 3000);
  cleanup(() => {
    stopped = true;
    clearTimeout(timer);
  });
}, { immediate: true });
watch(() => chat.streaming && !!chat.streamingMsg && !chat.streamingMsg.content, (waiting, _, cleanup) => {
  waitingSeconds.value = 0;
  if (!waiting) return;
  const started = Date.now();
  const timer = setInterval(() => { waitingSeconds.value = Math.floor((Date.now() - started) / 1000); }, 1000);
  cleanup(() => clearInterval(timer));
}, { immediate: true });

const streamingHint = computed(() => {
  if (!chat.streaming || !chat.streamingMsg || chat.streamingMsg.content) return "";
  const label = chat.streamingStatus === "brief" ? "正在生成需求简报"
    : chat.streamingStatus === "brief_update" ? "正在更新需求简报" : "正在分析需求";
  return waitingSeconds.value ? label + " · 已等待 " + waitingSeconds.value + " 秒" : label + "…";
});
const outdatedBriefMessages = computed(() => previousBriefIntros(chat.items));

const firmwareByMessage = computed(() => firmwareReplies(chat.items));
const nextHardware = computed(() => {
  if (!canUseHardware.value || !product.value || product.value.id !== activeProductId.value ||
      readOnly.value || softwareRecovery.value || chat.streaming || hasRunningTask.value) return null;
  const next = hardwareNextStep(chat.items);
  return next && !hardwareByBrief.value.has(next.brief.id) ? next : null;
});

async function startNextHardware() {
  const next = nextHardware.value;
  if (!next) return;
  stickToBottom.value = true;
  if (await startHardwareInChat(next.brief)) scrollToBottom(true);
}

function showToast(msg: string) {
  if (disposed) return;
  toastText.value = msg;
  toastVisible.value = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastVisible.value = false), 2000);
}

async function attachRunning() {
  for (const taskId of chat.runningTaskIds()) {
    tasks.attach(taskId, async () => {
      await conversations.load();
      if (conversations.currentId) {
        await chat.loadMessages(conversations.currentId);
        restoreSoftwareRecovery();
      }
      if (activeProductId.value) void loadProduct(activeProductId.value);
    });
  }
}

/**
 * 任务先通过“别的通道”拿到终态时（重连回来的任务流、服务端兜底判超时、SF 轮询器落库），
 * 正在等这条流的 /api/chat 请求可能永远不会返回：立刻结束等待，
 * 否则 streaming 会一直为真，对话输入框锁死、简报一直显示「软件执行中…」。
 */
function onStreamedTaskSettled(taskId: string) {
  if (!chat.finishStreamingForTask(taskId)) return;
  if (conversations.currentId) {
    void chat.loadMessages(conversations.currentId).catch(() => {});
  }
}

watch(
  () => tasks.terminal,
  (terminal) => {
    const pending = chat.streamingTaskId;
    if (pending && terminal[pending]) onStreamedTaskSettled(pending);
  },
  { deep: true },
);

/**
 * 标签页重新可见时补一次重连：页面在后台期间任务可能早已终态，
 * 而重连预算可能已经用完——不复位的话任务卡会一直停在“运行中”，输入框也被“执行中”占着。
 */
function onVisibilityChange() {
  if (document.visibilityState !== "visible") return;
  tasks.resetAttachState();
  void attachRunning();
}

/**
 * 任务卡展示的阶段：消息里存的（历史）+ 任务流里的（重连回放已按 seq 去重）合并，
 * 两边都有各自缺失的部分（如服务重启后没来得及回放），合并后既不丢历史也不重复。
 */
function phasesOf(item: { taskId: string; phases: TaskPhase[] }): TaskPhase[] {
  const live = tasks.tasks[item.taskId]?.phases;
  return live?.length ? dedupePhases([...item.phases, ...live]) : item.phases;
}

async function loadConversation(id?: number) {
  if (id) await conversations.select(id);
  if (disposed) return;
  await chat.loadMessages(conversations.currentId!);
  await attachRunning();
  restoreSoftwareRecovery();
  stickToBottom.value = true;
  scrollToBottom(true);
}

function restoreSoftwareRecovery() {
  softwareRecovery.value = null;
  for (const item of chat.items) {
    if (item.kind !== "brief" || !item.recovery) continue;
    handleSoftwareFailure(item.brief, {
      taskStarted: true,
      error: item.recovery.status === "timeout" ? "软件任务超时" : undefined,
    }, item.recovery.projectId);
  }
}

function syncChatRoute() {
  // 已经离开对话页（或组件正在卸载）时不再改写 URL，否则初始化慢的时候
  // 用户点「软件固件」「硬件设计」会被异步收尾的这一步弹回对话页。
  if (disposed) return;
  if (route.name !== "product-chat") return;
  const pid =
    props.workspaceProductId ??
    conversations.current?.product_id ??
    activeProductId.value;
  if (!pid) return;
  const conversationId = conversations.currentId
    ? String(conversations.currentId)
    : undefined;
  void router.replace({
    name: "product-chat",
    params: { id: pid },
    query: conversationId ? { conversationId } : undefined,
  });
}

async function loadProduct(id: number | null) {
  productId.value = id;
  if (!id) {
    product.value = null;
    return;
  }
  try {
    const detail = await getProduct(id);
    if (!disposed && productId.value === id) product.value = detail.product;
  } catch {
    // 刷新失败时保留已有产品上下文
    if (!product.value) product.value = null;
  }
}

watch(
  () => conversations.current,
  (conv) => {
    const pid = props.workspaceProductId ?? conv?.product_id ?? null;
    if (props.initialProduct && props.initialProduct.id === pid && !product.value) {
      product.value = props.initialProduct;
      productId.value = pid;
    }
    if (pid !== productId.value) void loadProduct(pid);
  },
  { immediate: true },
);

async function startFromDraft(draft: PendingProductDraft) {
  startingDraft.value = true;
  const text = draft.prompt.trim();
  try {
    const pid = draft.productId ?? activeProductId.value;
    if (!pid) throw new Error("missing product");
    if (product.value?.id !== pid) await loadProduct(pid);
    if (draft.conversationId) {
      await conversations.select(draft.conversationId);
    } else {
      await conversations.create(pid);
    }
    chat.reset();
    softwareRecovery.value = null;
    lockedBriefIds.value = new Set();
    // 首页输入框里上传过的附件直接带进对话（已上传完成，随首条消息发送）
    restoreDrafts(draft.attachments ?? []);
    input.value = text;
    await router.replace({
      name: "product-chat",
      params: { id: pid },
      query: {
        conversationId: conversations.currentId
          ? String(conversations.currentId)
          : undefined,
      },
    });
    startingDraft.value = false;
    if (draft.autoSend !== false) {
      await sendMessage();
    } else {
      nextTick(() => {
        inputEl.value?.focus();
        resizeInput();
      });
    }
  } catch {
    saveProductDraft(draft);
    input.value = text;
    nextTick(() => {
      inputEl.value?.focus();
      resizeInput();
    });
    showToast("开始构建失败，已保留你的描述");
  } finally {
    startingDraft.value = false;
  }
}

async function bootstrap() {
  try {
    await auth.loadMe();
  } catch {
    auth.clear();
    router.replace({ name: "login", query: { redirect: route.fullPath } });
    return;
  }

  if (disposed) return;
  const draft = takeProductDraft();
  if (draft?.productId && props.workspaceProductId && draft.productId !== props.workspaceProductId) {
    saveProductDraft(draft);
  } else if (draft) {
    await startFromDraft(draft);
    return;
  }

  void loadRecommendedQuestions();

  const queryProductId = Number(props.workspaceProductId ?? route.params.id);
  const productFilter =
    Number.isFinite(queryProductId) && queryProductId > 0 ? queryProductId : null;
  if (productFilter && product.value?.id !== productFilter) await loadProduct(productFilter);

  const queryConversationId = Number(route.query.conversationId);
  const conversationFilter =
    Number.isFinite(queryConversationId) && queryConversationId > 0
      ? queryConversationId
      : null;

  const active = await conversations.load();
  if (disposed) return;
  const queryConv = conversationFilter
    ? conversations.list.find((c) => c.id === conversationFilter)
    : null;
  const queryConvMatchesProduct =
    queryConv && (!productFilter || queryConv.product_id === productFilter);

  if (conversationFilter && queryConvMatchesProduct) {
    await loadConversation(conversationFilter);
  } else if (productFilter) {
    // 列表按创建时间排序后，优先沿用当前活跃会话，避免进入产品时跳到最新创建的空白会话
    const inProduct =
      conversations.list.find((c) => c.isCurrent && c.product_id === productFilter) ||
      conversations.list.find((c) => c.product_id === productFilter);
    if (inProduct) {
      await loadConversation(inProduct.id);
    } else {
      // 进入一个还没有对话的产品时，清掉全局会话的选中状态，
      // 避免首条消息发到其他产品的会话里。
      conversations.setCurrent(null);
      chat.reset();
    }
  } else if (active) {
    await loadConversation();
  } else if (conversations.currentId) {
    await loadConversation(conversations.currentId);
  } else {
    chat.reset();
  }

  syncChatRoute();
  scrollToBottom(true);
}

async function switchConv(id: number) {
  if (id === conversations.currentId) return;
  chat.reset();
  lockedBriefIds.value = new Set();
  await loadConversation(id);
  syncChatRoute();
}

async function deleteConv(id: number) {
  const target = conversations.list.find((item) => item.id === id);
  pendingDeleteConv.value = {
    id,
    title: target?.title?.trim() || "未命名会话",
  };
}

async function confirmDeleteConv() {
  const pending = pendingDeleteConv.value;
  if (!pending) return;
  pendingDeleteConv.value = null;

  const wasCurrent = pending.id === conversations.currentId;
  try {
    await conversations.remove(pending.id);
  } catch (e) {
    showToast(errMsg(e) || "删除会话失败，请稍后重试");
    return;
  }
  if (wasCurrent) {
    chat.reset();
    softwareRecovery.value = null;
    lockedBriefIds.value = new Set();
    if (conversations.currentId) await loadConversation(conversations.currentId);
  }
}

async function newConversation() {
  if (readOnly.value) {
    showToast("产品已归档，仅支持查看，不能新建对话");
    return;
  }
  try {
    await conversations.create(activeProductId.value ?? undefined);
    chat.reset();
    softwareRecovery.value = null;
    lockedBriefIds.value = new Set();
    input.value = "";
    syncChatRoute();
    nextTick(() => {
      inputEl.value?.focus();
      resizeInput();
    });
  } catch {
    showToast("新建对话失败，请稍后重试");
  }
}

async function refreshAfterConfirm() {
  try {
    await conversations.load();
  } catch {
    // 刷新失败不影响对话
  }
  if (activeProductId.value) await loadProduct(activeProductId.value);
}

async function confirmBrief(brief: RequirementBrief, mode: "software" | "hardware") {
  if (chat.streaming || isStopping.value || readOnly.value || voiceDialog.value) return;
  const version = stopVersion;
  stickToBottom.value = true;
  if (mode === "hardware") {
    if (!conversationHardwareEnabled.value || startingHardware.value) return;
    if (!activeProductId.value) {
      showToast("当前对话缺少产品信息，无法开始硬件设计，请从产品空间重新发起对话");
      return;
    }
    lockBrief(brief.id);
    try {
      const outcome = await chat.confirmBrief(brief.id, conversations.currentId, "hardware");
      if (version !== stopVersion) return;
      if (!outcome.failed) await startHardwareInChat(brief);
      else showToast(outcome.error || "硬件设计确认失败，请重试");
    } finally {
      lockedBriefIds.value.delete(brief.id);
    }
    await refreshAfterConfirm();
    return;
  }

  const gate = await collectVoicePreference(brief);
  if (!gate.proceed) return;
  lockBrief(brief.id);
  try {
    const outcome = await chat.confirmBrief(
      brief.id,
      conversations.currentId,
      "software",
      undefined,
      { voice: gate.voice },
    );
    await refreshAfterConfirm();
    if (version === stopVersion && outcome.failed) handleSoftwareFailure(brief, outcome, null);
  } finally {
    lockedBriefIds.value.delete(brief.id);
  }
}

function supplementHardware(name: string, questions: string[]) {
  const lines = questions.map((q, i) => (i + 1) + ". " + q + "\n答：");
  pickRecommendation([input.value.trimEnd(), "补充《" + name + "》的硬件需求", ...lines].filter(Boolean).join("\n"));
  nextTick(focusBriefInput);
}

function focusBriefInput() {
  inputEl.value?.focus();
  inputEl.value?.scrollIntoView({ behavior: "smooth", block: "center" });
}

async function cancelBrief(briefId: string) {
  if (cancellingBrief.value) return;
  cancellingBrief.value = true;
  try {
    const result = await cancelRequirementBrief(briefId);
    // 原地折叠为“已取消”并追加取消说明，不重新加载会话，
    // 避免卡片从末尾消失后又在历史位置出现。
    chat.applyBriefCancellation(result.brief, result.text);
    stickToBottom.value = true;
    scrollToBottom(true);
    void conversations.load();
  } catch (e) {
    showToast(errMsg(e));
  } finally {
    cancellingBrief.value = false;
  }
}

async function submitBriefAnswers(answers: RequirementBriefAnswer[]) {
  if (chat.streaming || !answers.length) return;
  const text = [
    "请根据下面的选择更新需求简报：",
    ...answers.map(
      (answer, index) => `${index + 1}. ${answer.question}\n   我的选择：${answer.answer}`,
    ),
    "请据此更新计划。",
  ].join("\n");
  input.value = text;
  await sendMessage();
}

async function sendMessage() {
  if (canStop.value) return;
  if (readOnly.value) {
    showToast("产品已归档，仅支持查看，不能继续对话");
    return;
  }
  const msg = input.value.trim();
  const attachments = readyAttachments.value;
  if (uploadingCount.value > 0) {
    showToast("附件还在上传，请稍候");
    return;
  }
  // 允许“只发附件、不写字”
  if ((!msg && attachments.length === 0) || chat.streaming) return;
  stickToBottom.value = true;

  if (!conversations.currentId) {
    try {
      await conversations.create(activeProductId.value ?? undefined);
      chat.reset();
    } catch {
      showToast("创建对话失败，请稍后重试");
      return;
    }
  }

  input.value = "";
  clearDrafts();
  const sentTo = conversations.currentId;
  await chat.send(msg, () => sentTo, attachments);
  if (disposed || conversations.currentId !== sentTo) return;
  await conversations.load();
  if (disposed || conversations.currentId !== sentTo) return;
  if (sentTo) await chat.loadMessages(sentTo);
  if (activeProductId.value) await loadProduct(activeProductId.value);
  await attachRunning();
  syncChatRoute();
  nextTick(() => inputEl.value?.focus());
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
}

async function onRate(item: { id?: number }, rating: number) {
  if (!item.id) return;
  if (rating === -1) {
    feedbackDialog.value?.open(item.id);
    return;
  }
  try {
    await chat.rate(item.id, rating);
    if (rating === 1) showToast("感谢你的反馈！");
  } catch {
    /* ignore */
  }
}

let taskActionTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * bootstrap 是 mount 后 fire-and-forget 的异步流程（要等产品/会话/消息），
 * 用户可能在它结束前切到「软件固件」「硬件设计」。这些 await 无法中途取消，
 * 只能用 disposed 标记阻止它把路由抢回对话页。
 */
let disposed = false;

/** 任务卡上的待办动作（验收/授权/裁决/重派）成功后，等 poller 落终态再重载消息 */
function onTaskActionDone() {
  if (taskActionTimer) clearTimeout(taskActionTimer);
  taskActionTimer = setTimeout(async () => {
    taskActionTimer = null;
    if (!conversations.currentId) return;
    await chat.loadMessages(conversations.currentId);
    await attachRunning();
  }, 6000);
}

onMounted(() => {
  void bootstrap();
  window.addEventListener("dsh:task-action-done", onTaskActionDone);
  document.addEventListener("visibilitychange", onVisibilityChange);
});

onBeforeUnmount(() => {
  disposed = true;
  if (toastTimer) clearTimeout(toastTimer);
  window.removeEventListener("dsh:task-action-done", onTaskActionDone);
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (taskActionTimer) clearTimeout(taskActionTimer);
  taskActionTimer = null;
});
</script>

<template>
  <div class="chat-layout">
    <ConversationSidebar
      :product-id="activeProductId"
      :read-only="readOnly"
      @create="newConversation"
      @select="switchConv"
      @remove="deleteConv"
    />

    <!-- Chat -->
    <div id="chat">
      <div id="chat-main">
        

        <div ref="messagesEl" id="messages" @scroll.passive="onMessagesScroll">
          <div class="messages-inner">
            <div
              v-if="!chat.items.length"
              class="empty-state"
              :class="{ 'has-recommendations': recommendedQuestions.length }"
            >
              <h1 v-if="product">继续构建「{{ product.name }}」</h1>
              <h1 v-else>今天能帮你做什么？</h1>

              <div v-if="recommendedQuestions.length" class="recommendations">
                <div class="recommendation-list">
                  <button
                    v-for="question in recommendedQuestions"
                    :key="question.id"
                    class="recommendation-card"
                    type="button"
                    @click="pickRecommendation(question.content)"
                  >
                    <span class="recommendation-text">{{ question.content }}</span>
                    <span class="recommendation-arrow" aria-hidden="true">↗</span>
                  </button>
                </div>
              </div>
            </div>

            <template v-for="(item, idx) in chat.items" :key="idx">
              <MessageItem
                v-if="item.kind === 'message' && !outdatedBriefMessages.has(idx)"
                :data-scroll-index="idx"
                :role="item.role"
                :content="item.content"
                :message-id="item.id"
                :feedback="item.id ? chat.feedback[item.id] : undefined"
                :streaming="item === chat.streamingMsg"
                :pending-text="item === chat.streamingMsg ? streamingHint : ''"
                :attachments="item.attachments"
                :thinking="item.thinking"
                :thinking-active="item.thinkingActive"
                v-bind="firmwareByMessage.get(idx) || {}"
                @rate="(r) => onRate(item, r)"
              />
              <RequirementBriefCard
                :hardware-status="hardwareByBrief.get(item.brief.id)?.status"
                v-else-if="item.kind === 'brief'"
                :brief="item.brief"
                :hardware-enabled="canUseHardware"
                :busy="chat.streaming || hasRunningTask || cancellingBrief || readOnly"
                :locked="lockedBriefIds.has(item.brief.id)"
                :hardware-busy="startingHardware || cancellingBrief || readOnly || (lockedBriefIds.has(item.brief.id) && item.brief.hardwareConfirmedFirst)"
                @confirm="confirmBrief(item.brief, $event)"
                @design="openBriefHardware(item.brief)"
                @supplement="focusBriefInput"
                @cancel="cancelBrief(item.brief.id)"
                @answers="submitBriefAnswers"
              />
              <HardwareChatCard
                v-else-if="item.kind === 'hardware'"
                :key="`hardware-${item.projectId}-${item.jobId ?? 0}`"
                :project-id="item.projectId"
                :name="item.name"
                :job-id="item.jobId"
                @activity="hardwareActivity"
                @brief-state="updateBriefHardware"
                @completed="onHardwareCompleted"
                @failed="onHardwareFailed"
                @supplement="supplementHardware"
              />
              <TaskCard
                v-else-if="item.kind === 'task'"
                :task-id="item.taskId"
                :name="item.name"
                :description="item.description"
                :phases="phasesOf(item)"
                :status="item.status"
                :result="item.result"
              />
            </template>

            <section v-if="nextHardware" class="software-recovery is-done" aria-label="下一步硬件设计">
              <div class="software-recovery-main">
                <span class="software-recovery-kicker">软件已完成 · 下一步</span>
                <strong>{{ nextHardware.brief.taskName || "硬件设计" }}</strong>
                <p>{{ needsFirmwarePins(nextHardware.brief)
                  ? "沿用本版固件的引脚表，生成原理图和 PCB。"
                  : "沿用已确认的硬件需求，生成原理图和 PCB。" }}</p>
                <p v-if="nextHardware.hasDraft">仅使用原简报，后续草稿中的改动不会合并。</p>
              </div>
              <div class="software-recovery-actions">
                <button class="software-recovery-btn primary" type="button"
                  :disabled="startingHardware || isStopping || cancellingBrief || !!voiceDialog"
                  @click="startNextHardware">
                  {{ startingHardware ? "正在开始硬件设计…" : nextHardware.hasDraft ? "按原简报开始硬件设计" : "开始硬件设计" }}
                </button>
              </div>
            </section>

            <section
              v-if="softwareRecovery"
              class="software-recovery"
              :class="{ 'is-done': softwareRecovery.phase === 'hardwareDone' }"
            >
              <div class="software-recovery-main">
                <span class="software-recovery-kicker">软件生成</span>
                <strong>
                  {{
                    softwareRecovery.phase === "hardwareDone"
                      ? "硬件设计已完成"
                      : "软件部分没有成功"
                  }}
                </strong>
                <p>{{ softwareRecovery.message }}</p>
                <p v-if="softwareRecovery.detail" class="software-recovery-detail">
                  {{ softwareRecovery.detail }}
                </p>
              </div>
              <div class="software-recovery-actions">
                <button
                  v-if="
                    !needsFirmwarePins(softwareRecovery.brief) &&
                    !softwareRecovery.hardwareStarted &&
                    canUseHardware &&
                    softwareRecovery.brief.feasibility?.softwareOnly === false
                  "
                  class="software-recovery-btn primary"
                  type="button"
                  :disabled="startingHardware || chat.streaming || readOnly"
                  @click="continueHardwareDesign"
                >
                  {{ startingHardware ? "正在开始硬件设计…" : "继续生成硬件设计" }}
                </button>
                <button
                  class="software-recovery-btn"
                  type="button"
                  :disabled="retryingSoftware || chat.streaming || readOnly"
                  @click="retryRecoveredSoftware"
                >
                  {{ retryingSoftware ? "重试中…" : "重试软件" }}
                </button>
              </div>
            </section>
          </div>
        </div>

        <nav
          v-if="outlineEntries.length >= 2"
          ref="outlineEl"
          class="chat-outline"
          aria-label="对话定位"
          tabindex="0"
        >
          <button
            v-for="entry in outlineEntries"
            :key="entry.key"
            class="outline-item"
            :class="{ 'is-active': entry.itemIndex === outlineActiveIndex }"
            type="button"
            :aria-label="entry.full"
            :aria-current="entry.itemIndex === outlineActiveIndex ? 'true' : undefined"
            @click="scrollToOutline(entry.itemIndex)"
          >
            <span class="outline-mark" aria-hidden="true"></span>
            <span class="outline-label">{{ entry.label }}</span>
          </button>
        </nav>

        <div
          id="input-area"
          :class="{ 'is-drag-over': dragActive }"
          @dragenter="onDragEnter"
          @dragover="onDragOver"
          @dragleave="onDragLeave"
          @drop.prevent="onDrop"
        >
          <div v-if="readOnly" class="chat-readonly-banner">
            该产品已归档，当前对话为只读状态；恢复产品后可继续对话。
          </div>
          <div v-if="startingDraft" class="composer-context">
            <span class="composer-status">正在创建产品与对话…</span>
          </div>
          <ChatAttachmentList :drafts="drafts" @retry="retryDraft" @remove="removeDraft" />

          <div id="input-wrapper">
            <!-- 文本区固定占 3 行；上传与发送放在最后一行的操作栏 -->
            <textarea
              id="chat-input"
              ref="inputEl"
              v-model="input"
              :placeholder="readOnly ? '产品已归档，仅支持查看' : conversations.currentId ? '输入消息，可粘贴或拖入图片/文件…' : '描述你想做的产品...'"
              rows="3"
              :disabled="chat.streaming || startingDraft || readOnly"
              @paste="onPaste"
              @keydown="onKeydown"
            ></textarea>
            <div class="composer-actions">
              <button
                v-if="!readOnly"
                class="composer-attach"
                type="button"
                title="上传图片或文件"
                aria-label="上传图片或文件"
                :disabled="chat.streaming || startingDraft || drafts.length >= MAX_ATTACHMENTS"
                @click="pickFiles"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14"></path>
                </svg>
              </button>
              <input
                ref="fileInputEl"
                type="file"
                multiple
                hidden
                @change="onFileInputChange"
              />
              <!-- 模型选择放在输入框底部操作栏；选择按账号保存在服务端 -->
              <div v-if="!readOnly" class="composer-models">
                <ModelSwitcher
                  scope="chat"
                  label="对话模型"
                  compact
                  :disabled="chat.streaming"
                />
                <ModelSwitcher
                  v-if="conversationHardwareEnabled"
                  scope="hardware"
                  label="硬件设计模型"
                  compact
                />
              </div>
              <button
                v-if="canStop"
                class="stop-execution"
                type="button"
                title="停止当前对话及关联的软件、硬件任务"
                :disabled="isStopping"
                @click="stopExecution"
              >
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <rect x="1" y="1" width="12" height="12" rx="2" fill="currentColor" />
                </svg>
                <!-- {{ isStopping ? "停止中…" : "停止" }} -->
              </button>
              <button v-else id="send-btn" aria-label="发送" :disabled="!canSend" @click="sendMessage">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <line x1="12" y1="19" x2="12" y2="5"></line>
                  <polyline points="5 12 12 5 19 12"></polyline>
                </svg>
              </button>
            </div>
          </div>
          <div v-if="dragActive" class="composer-drop-hint" aria-hidden="true">
            松开即可上传图片或文件
          </div>
        </div>
        <div id="footer">
          <span>内容由 AI 生成，请注意核实</span>
        </div>
      </div>

    </div>

    <ChatFeedbackDialog ref="feedbackDialog" @toast="showToast" />

    <div class="toast" :class="{ show: toastVisible }">{{ toastText }}</div>

    <ConfirmDialog
      :open="!!pendingDeleteConv"
      title="删除会话"
      :message="pendingDeleteConv ? `确定删除会话「${pendingDeleteConv.title}」吗？删除后聊天记录将无法恢复。` : ''"
      confirm-label="删除"
      cancel-label="取消"
      tone="danger"
      @confirm="confirmDeleteConv"
      @cancel="pendingDeleteConv = null"
    />

    <VoiceConfigDialog
      :open="!!voiceDialog"
      :options="voiceDialog?.options ?? null"
      @submit="submitVoice"
      @cancel="cancelVoice"
    />
  </div>
</template>
