<script setup lang="ts">
import { computed, ref } from "vue";
import type { EdaDevice } from "@/api/eda";

const props = defineProps<{
  devices: EdaDevice[];
  projectCount: number;
  projectOpened: boolean;
  loading?: boolean;
}>();

const emit = defineEmits<{ "add-device": []; }>();

const dismissed = ref(
  typeof window !== "undefined" &&
    window.localStorage.getItem("eda-getting-started-dismissed") === "1",
);

const steps = computed(() => [
  {
    title: "打开小助手，和这台电脑配对",
    hint: "小助手是装在你电脑上的小程序，负责让网页和 KiCad 对话。",
    done: props.devices.length > 0,
  },
  {
    title: "导入一个 KiCad 工程",
    hint: "在设备页点「重新扫描」，找到 .kicad_pro 后点「导入」。",
    done: props.projectCount > 0,
  },
  {
    title: "让 AI 看一次你的工程",
    hint: "打开工程，问一句“这个板子用了哪些芯片”，或跑一次检查。",
    done: props.projectOpened,
  },
]);

const doneCount = computed(() => steps.value.filter((step) => step.done).length);
const allDone = computed(() => doneCount.value === steps.value.length);
const visible = computed(() => !props.loading && !dismissed.value);

function dismiss(): void {
  dismissed.value = true;
  window.localStorage.setItem("eda-getting-started-dismissed", "1");
}
</script>

<template>
  <section v-if="visible" class="gs-card">
    <div class="gs-head">
      <div>
        <span class="gs-kicker">新手清单</span>
        <h2>三步把 AI 接到你的 KiCad</h2>
      </div>
      <button class="gs-dismiss" type="button" @click="dismiss">以后再说</button>
    </div>

    <div class="gs-progress" role="progressbar" :aria-valuenow="doneCount" aria-valuemin="0" aria-valuemax="3">
      <span :style="{ width: `${(doneCount / steps.length) * 100}%` }"></span>
    </div>

    <ol class="gs-steps">
      <li v-for="(step, index) in steps" :key="step.title" :class="{ done: step.done }">
        <span class="gs-check" aria-hidden="true">{{ step.done ? "✓" : index + 1 }}</span>
        <div class="gs-step-main">
          <strong>{{ step.title }}</strong>
          <p>{{ step.hint }}</p>
          <button
            v-if="index === 0 && !step.done"
            class="gs-action"
            type="button"
            @click="emit('add-device')"
          >
            添加设备
          </button>
        </div>
      </li>
    </ol>

    <p v-if="allDone" class="gs-done">都完成了，接下来可以直接向 AI 提问。</p>
  </section>
</template>

<style scoped>
.gs-card {
  margin: 0 0 22px;
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.gs-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.gs-kicker {
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--accent);
}

.gs-head h2 {
  margin: 2px 0 0;
  font-size: 16px;
}

.gs-dismiss {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.gs-progress {
  height: 5px;
  margin: 12px 0 14px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  overflow: hidden;
}

.gs-progress span {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.25s ease;
}

.gs-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.gs-steps li {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.gs-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 1px solid var(--border);
  color: var(--text-muted);
  font-size: 12px;
}

.gs-steps li.done .gs-check {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.gs-step-main strong {
  display: block;
  font-size: 13px;
  color: var(--text);
}

.gs-step-main p {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.gs-action {
  margin-top: 6px;
  padding: 5px 12px;
  border: 1px solid var(--accent);
  border-radius: 7px;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}

.gs-done {
  margin: 12px 0 0;
  font-size: 12px;
  color: var(--accent);
}
</style>
