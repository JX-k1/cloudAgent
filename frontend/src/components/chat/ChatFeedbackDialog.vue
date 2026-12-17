<script setup lang="ts">
import { ref } from "vue";
import { useChatStore } from "@/stores/chat";
import { errMsg } from "@/api/client";

const emit = defineEmits<{ toast: [message: string] }>();
const chat = useChatStore();
const fbVisible = ref(false);
const fbMessageId = ref<number | null>(null);
const fbComment = ref("");
const fbSubmitting = ref(false);

function open(messageId: number) {
  fbMessageId.value = messageId;
  fbComment.value = "";
  fbVisible.value = true;
}
defineExpose({ open });

async function submitFeedback() {
  if (fbSubmitting.value || fbMessageId.value == null) return;
  fbSubmitting.value = true;
  try {
    await chat.rate(fbMessageId.value, -1, fbComment.value.trim());
    fbVisible.value = false;
    fbMessageId.value = null;
    emit("toast", "感谢你的反馈！");
  } catch (err) {
    emit("toast", errMsg(err));
  } finally {
    fbSubmitting.value = false;
  }
}
</script>

<template>
  <div class="fb-overlay" :class="{ show: fbVisible }" @click.self="!fbSubmitting && (fbVisible = false)">
    <div class="fb-modal">
      <h3>反馈意见</h3>
      <textarea v-model="fbComment" placeholder="请告诉我们哪里可以改进..."></textarea>
      <div class="fb-footer">
        <button class="fb-cancel" @click="!fbSubmitting && (fbVisible = false)">取消</button>
        <button class="fb-submit" :disabled="fbSubmitting" @click="submitFeedback">提交</button>
      </div>
    </div>
  </div>
</template>
