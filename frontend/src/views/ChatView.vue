<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import { useConversationsStore } from "@/stores/conversations";
import { useChatStore } from "@/stores/chat";
import { useTasksStore } from "@/stores/tasks";
import { useBrandingStore } from "@/stores/branding";
import MessageItem from "@/components/MessageItem.vue";
import TaskCard from "@/components/TaskCard.vue";
import RequirementBriefCard from "@/components/RequirementBriefCard.vue";
import HardwareChatCard from "@/components/hardware/HardwareChatCard.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import { getProduct } from "@/api/products";
import { startHardwareChatDesign } from "@/api/hardware";
import { cancelRequirementBrief } from "@/api/requirementBriefs";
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
}>();

const input = ref("");
const messagesEl = ref<HTMLElement | null>(null);
const outlineEl = ref<HTMLElement | null>(null);
const inputEl = ref<HTMLTextAreaElement | null>(null);
const recommendedQuestions = ref<RecommendedQuestion[]>([]);
const searchOpen = ref(false);
const searchKeyword = ref("");
const searchInputEl = ref<HTMLInputElement | null>(null);
const searchBtnEl = ref<HTMLButtonElement | null>(null);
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
  if (startingHardware.value) return null;
  if (!activeProductId.value) {
    showToast("当前对话未关联产品，无法进行硬件设计");
    return null;
  }
  const convId = conversations.currentId;
  if (!convId) {
    showToast("请先在对话里确认需求，再开始硬件设计");
    return null;
  }
  startingHardware.value = true;
  try {
    const result = await startHardwareChatDesign(convId, brief.id, { force });
    chat.upsertHardware(result.project.id, result.project.name, result.job?.id);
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
  const hasHardware = currentBrief.feasibility?.softwareOnly === false;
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
    message: hardwareDone
      ? "硬件设计已完成，现在可以重试软件生成了。"
      : hardwareFailed
        ? "软件部分没有成功，硬件设计也失败了。你可以重试软件，或到硬件工作台重新生成。"
        : hardwareStarted
          ? "软件部分没有成功，硬件设计正在生成；完成后会提醒你重试软件。"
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
  if (!recovery || retryingSoftware.value || chat.streaming) return;
  retryingSoftware.value = true;
  try {
    const outcome = await chat.retrySoftware(recovery.brief.id, conversations.currentId);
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
  const firstTime = !completedHardwareProjects.has(projectId);
  completedHardwareProjects.add(projectId);
  failedHardwareProjects.delete(projectId);
  if (firstTime) {
    showToast("硬件设计已完成，可在对话卡片查看，或去硬件设计继续");
  }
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

function onHardwareFailed(projectId: number) {
  failedHardwareProjects.add(projectId);
  completedHardwareProjects.delete(projectId);
  showToast("硬件设计生成失败，可在卡片里查看原因并重试");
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

const fbVisible = ref(false);
const fbMessageId = ref<number | null>(null);
const fbComment = ref("");
const fbSubmitting = ref(false);

const toastVisible = ref(false);
const toastText = ref("");
let toastTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * 消息区是否跟随“最新消息”。
 * 切换会话、发送消息时强制定位到最后一条；用户主动上滚查看历史后，
 * 流式输出不再把视口拽回底部。 */
const stickToBottom = ref(true);
const SCROLL_BOTTOM_THRESHOLD = 48;

const title = computed(() => conversations.current?.title || "新对话");
void title;
const readOnly = computed(() => product.value?.status === "archived");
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

/** 空助手气泡的阶段提示：需求简报由服务端单独生成，耗时会明显长于普通回答 */
const streamingHint = computed(() => {
  if (!chat.streaming || !chat.streamingMsg || chat.streamingMsg.content) return "";
  if (chat.streamingStatus === "brief") return "正在生成需求简报…";
  if (chat.streamingStatus === "brief_update") return "正在更新需求简报…";
  return "";
});
const scopedConversations = computed(() => {
  const pid = activeProductId.value;
  return pid
    ? conversations.list.filter((conversation) => conversation.product_id === pid)
    : conversations.list;
});
const filteredConversations = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase();
  if (!keyword) return scopedConversations.value;
  return scopedConversations.value.filter((conversation) => {
    const haystack = [
      conversation.title,
      conversation.module_chip_name,
      conversation.category,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(keyword);
  });
});
const headerChip = computed(() => {
  const c = conversations.current;
  if (!c || !c.module_chip_name) return null;
  return {
    text: `${c.module_chip_type === "chip" ? "💾" : "📦"} ${c.module_chip_name}`,
    type: c.module_chip_type === "chip" ? "chip" : "module",
  };
});
void headerChip;

/**
 * 把任务产出的固件挂到紧随其后的助手回复上。
 * 下载入口因此出现在正文底部，而不是“思考”面板里。 */
const firmwareByMessage = computed(() => {
  const map = new Map<number, string>();
  let pending = "";
  chat.items.forEach((item, idx) => {
    if (item.kind === "task") {
      pending = item.firmwareLink || "";
    } else if (item.kind === "message" && item.role === "assistant" && pending) {
      map.set(idx, pending);
      pending = "";
    }
  });
  return map;
});

interface ChatOutlineEntry {
  key: string;
  itemIndex: number;
  label: string;
  full: string;
}

/** 右侧“对话定位”只收录用户提问；自动生成的选择题回答会跳过，避免重复标签 */
const outlineEntries = computed<ChatOutlineEntry[]>(() => {
  const entries: ChatOutlineEntry[] = [];
  chat.items.forEach((item, index) => {
    if (item.kind !== "message" || item.role !== "user") return;
    const text = item.content.trim();
    if (!text || text.startsWith("请根据下面的选择更新需求简报")) return;
    entries.push({
      key: item.id ? `message-${item.id}` : `item-${index}`,
      itemIndex: index,
      label: outlineLabel(text),
      full: text.length > 180 ? `${text.slice(0, 180)}…` : text,
    });
  });
  return entries;
});

const outlineActiveIndex = ref<number | null>(null);
let outlineRaf = 0;

function outlineLabel(content: string): string {
  const firstLine =
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || "";
  const cleaned = firstLine
    .replace(/^#{1,6}\s*/, "")
    .replace(/^[-*]\s+/, "")
    .replace(/`{1,3}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "未命名提问";
  return cleaned.length > 46 ? `${cleaned.slice(0, 46)}…` : cleaned;
}

function updateOutlineActive() {
  const container = messagesEl.value;
  if (!container || !outlineEntries.value.length) {
    outlineActiveIndex.value = null;
    return;
  }
  // 已经滚到会话底部时，当前问题就是最后一个提问
  const atBottom =
    container.scrollHeight - container.scrollTop - container.clientHeight <= 2;
  if (atBottom) {
    outlineActiveIndex.value =
      outlineEntries.value[outlineEntries.value.length - 1].itemIndex;
    return;
  }
  // 以消息区顶部下方一点作为判定线：视口内最靠下的用户提问就是当前定位
  const referenceTop = container.getBoundingClientRect().top + 28;
  let active = outlineEntries.value[0].itemIndex;
  for (const entry of outlineEntries.value) {
    const target = container.querySelector<HTMLElement>(
      `[data-scroll-index="${entry.itemIndex}"]`,
    );
    if (!target) continue;
    if (target.getBoundingClientRect().top <= referenceTop) {
      active = entry.itemIndex;
    } else {
      break;
    }
  }
  outlineActiveIndex.value = active;
}

function scheduleOutlineUpdate() {
  if (outlineRaf) return;
  outlineRaf = requestAnimationFrame(() => {
    outlineRaf = 0;
    updateOutlineActive();
  });
}

function keepActiveOutlineVisible() {
  const panel = outlineEl.value;
  if (!panel) return;
  const active = panel.querySelector<HTMLElement>(".outline-item.is-active");
  if (!active) return;
  const itemTop = active.offsetTop;
  const itemBottom = itemTop + active.offsetHeight;
  if (itemTop < panel.scrollTop) {
    panel.scrollTop = Math.max(0, itemTop - 6);
  } else if (itemBottom > panel.scrollTop + panel.clientHeight) {
    panel.scrollTop = itemBottom - panel.clientHeight + 6;
  }
}

function scrollToOutline(itemIndex: number) {
  const container = messagesEl.value;
  if (!container) return;
  const target = container.querySelector<HTMLElement>(
    `[data-scroll-index="${itemIndex}"]`,
  );
  if (!target) return;
  stickToBottom.value = false;
  outlineActiveIndex.value = itemIndex;
  const top =
    container.scrollTop +
    target.getBoundingClientRect().top -
    container.getBoundingClientRect().top -
    16;
  container.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  scheduleOutlineUpdate();
}

watch(outlineEntries, () => {
  nextTick(() => {
    updateOutlineActive();
    keepActiveOutlineVisible();
  });
});
watch(outlineActiveIndex, () => nextTick(keepActiveOutlineVisible));

function showToast(msg: string) {
  toastText.value = msg;
  toastVisible.value = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastVisible.value = false), 2000);
}

function onMessagesScroll() {
  const el = messagesEl.value;
  if (!el) return;
  stickToBottom.value =
    el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_BOTTOM_THRESHOLD;
  scheduleOutlineUpdate();
}

function scrollToBottom(force = false) {
  if (!force && !stickToBottom.value) return;
  nextTick(() => {
    const el = messagesEl.value;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    stickToBottom.value = true;
    scheduleOutlineUpdate();
  });
}

watch(() => chat.items, () => scrollToBottom(), { deep: true });

async function attachRunning() {
  for (const taskId of chat.runningTaskIds()) {
    tasks.attach(taskId, async () => {
      await conversations.load();
      if (conversations.currentId) await chat.loadMessages(conversations.currentId);
      if (activeProductId.value) void loadProduct(activeProductId.value);
    });
  }
}

async function loadConversation(id?: number) {
  if (id) await conversations.select(id);
  await chat.loadMessages(conversations.currentId!);
  await attachRunning();
  if (
    softwareRecovery.value &&
    softwareRecovery.value.conversationId !== conversations.currentId
  ) {
    softwareRecovery.value = null;
  }
  // 切换会话后始终定位到最后一条消息，不再锚定历史里的需求简报
  stickToBottom.value = true;
  scrollToBottom(true);
}

function syncChatRoute() {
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
    product.value = detail.product;
  } catch {
    // 刷新失败时保留已有产品上下文
    if (!product.value) product.value = null;
  }
}

watch(
  () => conversations.current,
  (conv) => {
    const pid = conv?.product_id ?? null;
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
    await loadProduct(pid);
    if (draft.conversationId) {
      await conversations.select(draft.conversationId);
    } else {
      await conversations.create(draft.chipId ?? undefined, pid);
    }
    chat.reset();
    softwareRecovery.value = null;
    lockedBriefIds.value = new Set();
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

  const draft = takeProductDraft();
  if (draft) {
    await startFromDraft(draft);
    return;
  }

  void loadRecommendedQuestions();

  const queryProductId = Number(props.workspaceProductId ?? route.params.id);
  const productFilter =
    Number.isFinite(queryProductId) && queryProductId > 0 ? queryProductId : null;
  if (productFilter) await loadProduct(productFilter);

  const queryConversationId = Number(route.query.conversationId);
  const conversationFilter =
    Number.isFinite(queryConversationId) && queryConversationId > 0
      ? queryConversationId
      : null;

  const active = await conversations.load();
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

async function openSearch() {
  searchOpen.value = true;
  await nextTick();
  searchInputEl.value?.focus();
}

function closeSearch(restoreFocus = true) {
  searchOpen.value = false;
  searchKeyword.value = "";
  if (restoreFocus) nextTick(() => searchBtnEl.value?.focus());
}

function clearSearch() {
  searchKeyword.value = "";
  nextTick(() => searchInputEl.value?.focus());
}

async function openFirstMatch() {
  if (!searchKeyword.value.trim()) return;
  const first = filteredConversations.value[0];
  if (first) await switchConv(first.id);
}

function onSearchEnter(event: KeyboardEvent) {
  // 中文输入法确认候选词时也会触发 Enter，此时不执行跳转
  if (event.isComposing) return;
  event.preventDefault();
  void openFirstMatch();
}

function onSearchEscape(event: KeyboardEvent) {
  if (event.isComposing) return;
  event.preventDefault();
  closeSearch();
}

async function switchConv(id: number) {
  if (searchOpen.value) closeSearch(false);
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
    await conversations.create(undefined, activeProductId.value ?? undefined);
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
    // 确认后后端会把 AI 自主选定的目标芯片写回会话，这里同步刷新顶部芯片标签
    await conversations.load();
  } catch {
    // 刷新失败不影响对话
  }
  if (activeProductId.value) await loadProduct(activeProductId.value);
}

async function confirmBrief(brief: RequirementBrief) {
  if (chat.streaming || readOnly.value) return;
  // 管理后台关闭「对话中的硬件生成」后，即使简报里有硬件范围也只确认软件任务
  const hasHardware =
    conversationHardwareEnabled.value &&
    brief.feasibility?.softwareOnly === false;
  stickToBottom.value = true;

  if (!hasHardware) {
    lockBrief(brief.id);
    const outcome = await chat.confirmBrief(brief.id, conversations.currentId);
    await refreshAfterConfirm();
    if (outcome.failed) handleSoftwareFailure(brief, outcome, null);
    return;
  }

  if (!activeProductId.value) {
    showToast("当前对话缺少产品信息，无法开始硬件设计，请从产品空间重新发起对话");
    return;
  }

  // 纯硬件需求：只确认简报并生成硬件，不创建软件任务
  if (
    conversationHardwareEnabled.value &&
    brief.feasibility?.hardwareOnly === true
  ) {
    lockBrief(brief.id);
    await chat.confirmBrief(brief.id, conversations.currentId, "hardware");
    await startHardwareInChat(brief);
    await refreshAfterConfirm();
    return;
  }

  // 软硬结合：软件任务走原有执行器，硬件在对话里异步生成
  lockBrief(brief.id);
  let hardwareStart: Promise<number | null> | null = null;
  const outcome = await chat.confirmBrief(
    brief.id,
    conversations.currentId,
    "software",
    () => {
      // 不强制重生成：已有硬件版本时复用，避免重复烧 token
      hardwareStart = startHardwareInChat(brief);
    },
  );
  const hardwareProjectId = hardwareStart ? await hardwareStart : null;
  await refreshAfterConfirm();
  if (outcome.failed) {
    handleSoftwareFailure(brief, outcome, hardwareProjectId);
  }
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
  if (readOnly.value) {
    showToast("产品已归档，仅支持查看，不能继续对话");
    return;
  }
  const msg = input.value.trim();
  if (!msg || chat.streaming) return;
  stickToBottom.value = true;

  if (!conversations.currentId) {
    try {
      await conversations.create(undefined, activeProductId.value ?? undefined);
      chat.reset();
    } catch {
      showToast("创建对话失败，请稍后重试");
      return;
    }
  }

  input.value = "";
  await chat.send(msg, () => conversations.currentId);
  await conversations.load();
  if (conversations.currentId) await chat.loadMessages(conversations.currentId);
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
    fbMessageId.value = item.id;
    fbComment.value = "";
    fbVisible.value = true;
    return;
  }
  try {
    await chat.rate(item.id, rating);
    if (rating === 1) showToast("感谢你的反馈！");
  } catch {
    /* ignore */
  }
}

async function submitFeedback() {
  if (fbMessageId.value == null) return;
  fbSubmitting.value = true;
  try {
    await chat.rate(fbMessageId.value, -1, fbComment.value.trim());
    fbVisible.value = false;
    showToast("感谢你的反馈！");
  } finally {
    fbSubmitting.value = false;
    fbMessageId.value = null;
  }
}

let messagesResizeObserver: ResizeObserver | null = null;

onMounted(() => {
  void bootstrap();
  const inner = messagesEl.value?.querySelector<HTMLElement>(".messages-inner");
  if (inner && typeof ResizeObserver !== "undefined") {
    // 硬件卡片、预览等内容异步撑高时，仍保持“贴住最新消息”
    messagesResizeObserver = new ResizeObserver(() => {
      if (!stickToBottom.value) return;
      const el = messagesEl.value;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      scheduleOutlineUpdate();
    });
    messagesResizeObserver.observe(inner);
  }
});

onBeforeUnmount(() => {
  messagesResizeObserver?.disconnect();
  messagesResizeObserver = null;
});
</script>

<template>
  <div class="chat-layout">
    <!-- Sidebar -->
    <div id="sidebar">
      <button v-if="!readOnly" id="new-conv-btn" @click="newConversation">+ 新建对话</button>

      <div class="conv-search">
        <button
          v-if="!searchOpen"
          id="conv-search-btn"
          ref="searchBtnEl"
          type="button"
          aria-label="搜索会话"
          @click="openSearch"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7"></circle>
            <path d="m20 20-3.6-3.6"></path>
          </svg>
          <span>搜索会话</span>
        </button>

        <div v-else class="conv-search-row">
          <div class="conv-search-box">
            <svg class="conv-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="7"></circle>
              <path d="m20 20-3.6-3.6"></path>
            </svg>
            <input
              ref="searchInputEl"
              v-model="searchKeyword"
              type="text"
              placeholder="搜索会话..."
              aria-label="搜索会话"
              @keydown.esc="onSearchEscape"
              @keydown.enter="onSearchEnter"
            />
            <button
              v-if="searchKeyword"
              class="conv-search-clear"
              type="button"
              aria-label="清除搜索"
              @click="clearSearch"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12"></path>
              </svg>
            </button>
          </div>
          <button class="conv-search-cancel" type="button" @click="closeSearch()">取消</button>
        </div>
      </div>

      <div id="conv-list">

        <div
          v-if="!filteredConversations.length && !(searchOpen && searchKeyword.trim())"
          class="conv-scope-empty"
        >
          <p>{{ productId ? "这个产品还没有对话" : "还没有对话" }}</p>
        <p v-if="readOnly" class="empty-readonly-hint">产品已归档，仅支持查看已有对话。</p>
        </div>

        <div
          v-if="searchOpen && searchKeyword.trim() && filteredConversations.length"
          class="conv-search-summary"
        >
          找到 {{ filteredConversations.length }} 个会话
        </div>

        <div
          v-if="searchOpen && searchKeyword.trim() && !filteredConversations.length"
          class="conv-search-empty"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7"></circle>
            <path d="m20 20-3.6-3.6"></path>
          </svg>
          <p>没有找到匹配的会话</p>
          <span>试试其他关键词</span>
        </div>

        <div
          v-for="c in filteredConversations"
          :key="c.id"
          class="conv-item"
          :class="{ active: c.id === conversations.currentId }"
          @click="switchConv(c.id)"
        >
          <div class="title">{{ c.title }}</div>
          <div class="meta">
            <span class="conv-cat" :class="`cat-${c.category || 'none'}`">{{ c.category || "none" }}</span>
            {{ c.message_count }} 条消息
          </div>
          <!-- <div v-if="c.module_chip_name" class="meta" style="color: var(--accent); font-weight: 500">
            {{ c.module_chip_type === "chip" ? "💾" : "📦" }} {{ c.module_chip_name }}
          </div> -->
          <button
            class="delete-btn"
            type="button"
            title="删除会话"
            aria-label="删除会话"
            @click.stop="deleteConv(c.id)"
          >
            &times;
          </button>
        </div>
      </div>
    </div>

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
                v-if="item.kind === 'message'"
                :data-scroll-index="idx"
                :role="item.role"
                :content="item.content"
                :message-id="item.id"
                :feedback="item.id ? chat.feedback[item.id] : undefined"
                :streaming="item === chat.streamingMsg"
                :pending-text="item === chat.streamingMsg ? streamingHint : ''"
                :firmware-link="firmwareByMessage.get(idx)"
                @rate="(r) => onRate(item, r)"
              />
              <RequirementBriefCard
                v-else-if="item.kind === 'brief'"
                :brief="item.brief"
                :hardware-enabled="conversationHardwareEnabled"
                :busy="chat.streaming || hasRunningTask || cancellingBrief || readOnly"
                :locked="lockedBriefIds.has(item.brief.id)"
                @confirm="confirmBrief(item.brief)"
                @design="startHardwareInChat(item.brief)"
                @supplement="focusBriefInput"
                @cancel="cancelBrief(item.brief.id)"
                @answers="submitBriefAnswers"
              />
              <HardwareChatCard
                v-else-if="item.kind === 'hardware'"
                :key="`hardware-${item.projectId}`"
                :project-id="item.projectId"
                :name="item.name"
                :job-id="item.jobId"
                @completed="onHardwareCompleted"
                @failed="onHardwareFailed"
              />
              <TaskCard
                v-else
                :task-id="item.taskId"
                :name="item.name"
                :description="item.description"
                :phases="item.phases"
                :status="item.status"
                :result="item.result"
              />
            </template>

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
                  v-if="
                    softwareRecovery.phase === 'hardwareDone' ||
                    !softwareRecovery.hardwareStarted ||
                    softwareRecovery.hardwareFailed
                  "
                  class="software-recovery-btn"
                  type="button"
                  :disabled="retryingSoftware || chat.streaming || readOnly"
                  @click="retryRecoveredSoftware"
                >
                  {{ retryingSoftware ? "重试中…" : "重试软件" }}
                </button>
                <span
                  v-else-if="softwareRecovery.hardwareStarted"
                  class="software-recovery-hint"
                >
                  硬件设计完成后可重试软件
                </span>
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

        <div id="input-area">
          <div v-if="readOnly" class="chat-readonly-banner">
            该产品已归档，当前对话为只读状态；恢复产品后可继续对话。
          </div>
          <div v-if="startingDraft" class="composer-context">
            <span class="composer-status">正在创建产品与对话…</span>
          </div>
          <div id="input-wrapper">
            <textarea
              id="chat-input"
              ref="inputEl"
              v-model="input"
              :placeholder="readOnly ? '产品已归档，仅支持查看' : conversations.currentId ? '输入消息...' : '描述你想做的产品...'"
              rows="3"
              :disabled="chat.streaming || startingDraft || readOnly"
              @keydown="onKeydown"
            ></textarea>
            <button id="send-btn" :disabled="chat.streaming || readOnly || !input.trim()" @click="sendMessage">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="19" x2="12" y2="5"></line>
                <polyline points="5 12 12 5 19 12"></polyline>
              </svg>
            </button>
          </div>
        </div>
        <div id="footer">
          <span>内容由 AI 生成，请注意核实</span>
        </div>
      </div>

    </div>

    <!-- Feedback modal -->
    <div class="fb-overlay" :class="{ show: fbVisible }" @click.self="fbVisible = false">
      <div class="fb-modal">
        <h3>反馈意见</h3>
        <textarea v-model="fbComment" placeholder="请告诉我们哪里可以改进..."></textarea>
        <div class="fb-footer">
          <button class="fb-cancel" @click="fbVisible = false">取消</button>
          <button class="fb-submit" :disabled="fbSubmitting" @click="submitFeedback">提交</button>
        </div>
      </div>
    </div>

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
  </div>
</template>

