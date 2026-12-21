<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useConversationsStore } from "@/stores/conversations";

const props = defineProps<{ productId: number | null; readOnly: boolean }>();
const emit = defineEmits<{ create: []; select: [id: number]; remove: [id: number] }>();
const conversations = useConversationsStore();
const searchOpen = ref(false);
const searchKeyword = ref("");
const searchInputEl = ref<HTMLInputElement | null>(null);
const searchBtnEl = ref<HTMLButtonElement | null>(null);
const scopedConversations = computed(() => {
  const pid = props.productId;
  return pid
    ? conversations.list.filter((conversation) => conversation.product_id === pid)
    : conversations.list;
});
const filteredConversations = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase();
  if (!keyword) return scopedConversations.value;
  return scopedConversations.value.filter((conversation) => {
    const haystack = [conversation.title, conversation.category]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(keyword);
  });
});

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

function openFirstMatch() {
  if (!searchKeyword.value.trim()) return;
  const first = filteredConversations.value[0];
  if (first) switchConv(first.id);
}

function onSearchEnter(event: KeyboardEvent) {
  // 中文输入法确认候选词时也会触发 Enter，此时不执行跳转
  if (event.isComposing) return;
  event.preventDefault();
  openFirstMatch();
}

function onSearchEscape(event: KeyboardEvent) {
  if (event.isComposing) return;
  event.preventDefault();
  closeSearch();
}

function switchConv(id: number) {
  if (searchOpen.value) closeSearch(false);
  emit("select", id);
}
</script>

<template>
  <div id="sidebar">
    <button v-if="!readOnly" id="new-conv-btn" @click="emit('create')">+ 新建对话</button>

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
          <span class="conv-cat" :class="`cat-${c.category || 'none'}`">{{ c.category === "code" ? "开发" : c.category === "chat" ? "问答" : "对话" }}</span>
          {{ c.message_count }} 条消息
        </div>
        <button
          class="delete-btn"
          type="button"
          title="删除会话"
          aria-label="删除会话"
          @click.stop="emit('remove', c.id)"
        >
          &times;
        </button>
      </div>
    </div>
  </div>
</template>
