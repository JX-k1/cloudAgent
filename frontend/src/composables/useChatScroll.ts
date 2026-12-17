import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useChatStore } from "@/stores/chat";

interface ChatOutlineEntry {
  key: string;
  itemIndex: number;
  label: string;
  full: string;
}

export function useChatScroll() {
  const chat = useChatStore();
  const messagesEl = ref<HTMLElement | null>(null);
  const outlineEl = ref<HTMLElement | null>(null);
  /**
   * 消息区是否跟随“最新消息”。
   * 切换会话、发送消息时强制定位到最后一条；用户主动上滚查看历史后，
   * 流式输出不再把视口拽回底部。 */
  const stickToBottom = ref(true);
  const SCROLL_BOTTOM_THRESHOLD = 48;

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

  let messagesResizeObserver: ResizeObserver | null = null;
  onMounted(() => {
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
    if (outlineRaf) cancelAnimationFrame(outlineRaf);
    messagesResizeObserver?.disconnect();
  });

  return {
    messagesEl, outlineEl, stickToBottom, outlineEntries, outlineActiveIndex,
    onMessagesScroll, scrollToBottom, scrollToOutline,
  };
}
