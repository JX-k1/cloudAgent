import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  createConversation,
  deleteConversation,
  listConversations,
  selectConversation,
  updateConversationChip,
} from "@/api/conversations";
import type { Conversation } from "@/types";

export const useConversationsStore = defineStore("conversations", () => {
  const list = ref<Conversation[]>([]);
  const currentId = ref<number | null>(null);

  const current = computed(() => list.value.find((c) => c.id === currentId.value) || null);

  /** 加载列表并（首次）定位到后端 session 的当前会话；返回当前会话 */
  async function load(): Promise<Conversation | null> {
    const data = await listConversations();
    // 会话列表始终按创建时间倒序；更新时间只影响内容，不改变列表位置
    list.value = [...data].sort((a, b) => {
      const at = Date.parse(a.created_at || "") || 0;
      const bt = Date.parse(b.created_at || "") || 0;
      return bt - at || b.id - a.id;
    });
    const active = data.find((c) => c.isCurrent);
    if (active) currentId.value = active.id;
    return active || null;
  }

  async function select(id: number): Promise<void> {
    await selectConversation(id);
    currentId.value = id;
    await load();
  }

  async function create(moduleChipId?: number, productId?: number): Promise<Conversation> {
    const conv = await createConversation(moduleChipId, productId);
    currentId.value = conv.id;
    await load();
    return conv;
  }

  async function setChip(moduleChipId: number | null): Promise<void> {
    if (!currentId.value) return;
    await updateConversationChip(currentId.value, moduleChipId);
    await load();
  }

  async function remove(id: number): Promise<boolean> {
    const deleted = await deleteConversation(id);
    if (deleted) {
      if (currentId.value === id) currentId.value = null;
      await load();
    }
    return deleted;
  }

  function setCurrent(id: number | null) {
    currentId.value = id;
  }

  return { list, currentId, current, load, select, create, remove, setChip, setCurrent };
});
