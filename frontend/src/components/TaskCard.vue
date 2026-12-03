<script setup lang="ts">
import { computed, onUnmounted, ref } from "vue";
import { copyText } from "@/utils/clipboard";
import type { TaskPhase, TaskStatus } from "@/types";

const props = withDefaults(
  defineProps<{
    taskId: string;
    name: string;
    description?: string;
    phases: TaskPhase[];
    status: TaskStatus;
    result?: string;
  }>(),
  { description: "", result: "" },
);

const open = ref(false);
const resultExpanded = ref(false);
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const statusText = computed(() => {
  switch (props.status) {
    case "pending":
      return "准备中";
    case "running":
      return "正在思考";
    case "completed":
      return "已完成思考";
    case "timeout":
      return "思考超时";
    default:
      return "思考中断";
  }
});

const isTerminal = computed(() => ["completed", "failed", "timeout"].includes(props.status));

/** 收起时也能看到当前在做什么；结束后回退为任务名称 */
const headline = computed(() => {
  if (!isTerminal.value) {
    const last = props.phases[props.phases.length - 1];
    return last?.detail || props.name;
  }
  return props.name;
});

const resultText = computed(
  () => props.result || (props.status === "timeout" ? "任务未在规定时间内完成" : "未知错误"),
);

const resultLabel = computed(() => {
  if (props.status === "completed") return "执行结果";
  if (props.status === "timeout") return "超时说明";
  return "失败原因";
});

const needResultToggle = computed(
  () => resultText.value.length > 200 || resultText.value.includes("\n"),
);

function phaseState(index: number): string {
  const last = props.phases.length - 1;
  if (index === last) {
    if (props.status === "running") return "current";
    if (props.status === "failed" || props.status === "timeout") return "error";
  }
  return "done";
}

async function copyId() {
  if (!(await copyText(props.taskId))) return;
  copied.value = true;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(() => (copied.value = false), 1500);
}

onUnmounted(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<template>
  <section class="thinking-block" :class="[status, { open }]" :data-taskid="taskId">
    <button class="thinking-head" type="button" :aria-expanded="open" @click="open = !open">
      <svg
        class="thinking-chevron"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <polyline points="9 6 15 12 9 18"></polyline>
      </svg>
      <span v-if="status === 'running'" class="thinking-pulse" aria-hidden="true"></span>
      <span class="thinking-label">{{ statusText }}</span>
      <span v-if="headline" class="thinking-headline">{{ headline }}</span>
      <span v-if="phases.length" class="thinking-count">{{ phases.length }} 步</span>
    </button>

    <div class="thinking-body">
      <div class="thinking-body-inner">
        <p v-if="description" class="thinking-desc">{{ description }}</p>

        <ol v-if="phases.length" class="thinking-steps">
          <li v-for="(p, i) in phases" :key="i" class="thinking-step" :class="phaseState(i)">
            <span class="thinking-dot" aria-hidden="true"></span>
            <span class="thinking-step-text">{{ p.detail }}</span>
            <span v-if="p.phase_name" class="thinking-step-name">{{ p.phase_name }}</span>
          </li>
        </ol>
        <p v-else class="thinking-empty">等待任务开始…</p>

        <div v-if="isTerminal" class="thinking-result" :class="{ 'is-error': status !== 'completed' }">
          <div class="thinking-result-label">{{ resultLabel }}</div>
          <div
            class="thinking-result-text"
            :class="{ expanded: resultExpanded || !needResultToggle }"
          >
            {{ resultText }}
          </div>
          <button
            v-if="needResultToggle"
            class="thinking-result-toggle"
            type="button"
            @click="resultExpanded = !resultExpanded"
          >
            {{ resultExpanded ? "收起" : "展开" }}
          </button>
        </div>

        <div v-if="taskId" class="thinking-taskid">
          <span>任务 ID · {{ taskId }}</span>
          <button type="button" @click="copyId">{{ copied ? "已复制" : "复制" }}</button>
        </div>
      </div>
    </div>
  </section>
</template>
