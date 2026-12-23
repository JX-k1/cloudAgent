<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { copyText } from "@/utils/clipboard";
import {
  downloadTaskArtifact,
  getTaskArtifacts,
  submitTaskAction,
  type TaskActionKind,
  type TaskArtifact,
} from "@/api/tasks";
import type { TaskPhase, TaskReviewOption, TaskStatus } from "@/types";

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

/** 执行中默认展开；结束后自动收起（用户手动展开过的终态卡片保持原样） */
function phaseText(value?: string) {
  return (value || "").replace(/Foreman\s*[（(]项目总指挥[）)]|Foreman|项目总指挥/gi, "任务规划")
    .replace(/https:\/\/demoapi\.aimachip\.com\/home(?=\s|$)/gi, "语音平台");
}

const isRunning = computed(() => props.status === "running" || props.status === "pending");
open.value = isRunning.value;

watch(
  () => props.status,
  (status, prev) => {
    if (!prev) return;
    const nowRunning = status === "running" || status === "pending";
    const wasRunning = prev === "running" || prev === "pending";
    if (wasRunning && !nowRunning) {
      open.value = false;
    } else if (!wasRunning && nowRunning) {
      open.value = true;
    }
  },
);

const statusText = computed(() => {
  if (props.result === "用户已停止执行") return "已停止";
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

/**
 * 远端总指挥拆解前会反问客户（phase 文案带「等待客户回答」）。
 * 之前只提示「用提交计划反馈回答」，界面上却没有输入口，任务会一直卡住。
 */
const waitingPhase = computed(() => {
  if (isTerminal.value) return null;
  for (let i = props.phases.length - 1; i >= 0; i -= 1) {
    if (String(props.phases[i]?.step || "") === "manual_action_cleared") return null;
    const detail = String(props.phases[i]?.detail || "");
    if (/等待客户回答|等你回答|等待回答|待客户回复/.test(detail)) return props.phases[i];
  }
  return null;
});
const waitingQuestions = computed(() => waitingPhase.value?.questions ?? []);

const feedback = ref("");
const feedbackState = ref<"idle" | "sending" | "sent">("idle");
const feedbackError = ref("");
const feedbackKey = computed(() =>
  waitingQuestions.value.length
    ? waitingQuestions.value.map((item) => item.questionMessageId || item.excerpt).join("|")
    : waitingPhase.value?.detail || "",
);
watch(feedbackKey, () => {
  // 清零/进入下一轮提问后重置“已提交”状态，否则同一条任务的新问题会一直禁用输入框。
  if (feedbackState.value === "sent") {
    feedbackState.value = "idle";
    feedback.value = "";
  }
  if (feedbackState.value !== "sending") feedbackError.value = "";
});

/**
 * 最近一条“待人工”动作（poller 推的 `action_<kind>` 阶段）。
 * 不同动作渲染不同入口：plan_ready→验收、plan_hil→授权、plan_review→裁决、plan_blocked→重派。
 */
const pendingAction = computed(() => {
  if (isTerminal.value) return null;
  for (let i = props.phases.length - 1; i >= 0; i -= 1) {
    const step = String(props.phases[i]?.step || "");
    // 后端在人工待办真正清零后补一条普通阶段；它比旧 action_* 更新时，旧面板不再显示。
    if (step === "manual_action_cleared") return null;
    if (step.startsWith("action_")) {
      return { kind: step.slice("action_".length), phase: props.phases[i] };
    }
  }
  return null;
});
const pendingKind = computed(() => pendingAction.value?.kind ?? "");

/** 计划内审查的裁决项：告诉用户到底在裁决什么（summary / 影响 / 建议 / 文件） */
const reviewItems = computed(() =>
  pendingKind.value === "plan_review" ? pendingAction.value?.phase.review ?? [] : [],
);
const reviewGuide = computed(() =>
  pendingKind.value === "plan_review" ? pendingAction.value?.phase.reviewGuide ?? null : null,
);

/** 通用人工动作调用：每个 kind 各自维护 状态/错误，避免互相串台 */
const actionStates = ref<Record<string, "idle" | "sending" | "sent">>({});
const actionErrors = ref<Record<string, string>>({});
const reviewDecision = ref("");
const selectedReviewOptionId = ref("");
const pendingActionKey = computed(() => {
  const phase = pendingAction.value?.phase;
  if (!phase) return "";
  return [
    pendingKind.value,
    phase.reviewGuide?.title || "",
    (phase.reviewGuide?.options ?? []).map((option) => option.id).join(","),
    (phase.questions ?? []).map((item) => item.questionMessageId || item.excerpt).join("|"),
  ].join("::");
});
watch(pendingActionKey, () => {
  // 旧待办已清除或同一任务进入下一轮待办时，复位上一轮的发送态选中态。
  actionStates.value = {};
  actionErrors.value = {};
  selectedReviewOptionId.value = "";
});

function actionState(kind: string): "idle" | "sending" | "sent" {
  return actionStates.value[kind] ?? "idle";
}
function actionError(kind: string): string {
  return actionErrors.value[kind] ?? "";
}

async function runAction(kind: TaskActionKind, payload: Record<string, unknown> = {}) {
  if (actionState(kind) !== "idle") return;
  actionStates.value = { ...actionStates.value, [kind]: "sending" };
  actionErrors.value = { ...actionErrors.value, [kind]: "" };
  try {
    const result = await submitTaskAction(props.taskId, kind, payload);
    if (result?.ok) {
      actionStates.value = { ...actionStates.value, [kind]: "sent" };
      if (kind === "plan_feedback" || kind === "plan_review") reviewDecision.value = "";
      // 通知外层刷新会话（poller 通常 5s 内落终态，6s 后重载消息即可看到结果）
      window.dispatchEvent(new CustomEvent("dsh:task-action-done", { detail: { taskId: props.taskId, kind } }));
    } else {
      actionStates.value = { ...actionStates.value, [kind]: "idle" };
      actionErrors.value = {
        ...actionErrors.value,
        [kind]: result?.detail || result?.error || "操作失败，请稍后重试",
      };
    }
  } catch (err: any) {
    actionStates.value = { ...actionStates.value, [kind]: "idle" };
    actionErrors.value = {
      ...actionErrors.value,
      [kind]: err?.response?.data?.error || err?.message || "操作失败，请稍后重试",
    };
  }
}

/** 点选智能体整理好的选项即可；不需要用户理解代码路径或手写审查裁决。 */
async function chooseReviewOption(option: TaskReviewOption) {
  if (actionState("plan_review") !== "idle") return;
  selectedReviewOptionId.value = option.id;
  await runAction("plan_review", { choiceId: option.id });
  if (actionState("plan_review") === "sent") selectedReviewOptionId.value = "";
}

/** 真机 HIL 授权门禁（v0.7.24+）：poller 推 `action_plan_hil` 阶段 */
const hilPhase = computed(() => (pendingKind.value === "plan_hil" ? pendingAction.value?.phase ?? null : null));

async function submitFeedback() {
  if (feedbackState.value === "sending" || feedbackState.value === "sent") return;
  const text = feedback.value.trim();
  if (!text) {
    feedbackError.value = "请先填写回答内容";
    return;
  }
  feedbackState.value = "sending";
  feedbackError.value = "";
  try {
    const result = await submitTaskAction(props.taskId, "plan_feedback", { text });
    if (result?.ok) {
      feedbackState.value = "sent";
      feedback.value = "";
    } else {
      feedbackState.value = "idle";
      feedbackError.value = result?.detail || result?.error || "提交失败，请稍后重试";
    }
  } catch (err: any) {
    feedbackState.value = "idle";
    feedbackError.value =
      err?.response?.data?.error || err?.message || "提交失败，请稍后重试";
  }
}

/** 收起时也能看到当前在做什么；结束后回退为任务名称 */
const headline = computed(() => {
  if (!isTerminal.value) {
    const last = props.phases[props.phases.length - 1];
    return phaseText(last?.detail) || props.name;
  }
  return props.name;
});

const resultText = computed(
  () => props.result || (props.status === "timeout" ? "任务未在规定时间内完成" : "未知错误"),
);

/** 结果文本按 URL 切段，链接可点（后端已把内网深链重写成公网基址） */
const resultParts = computed(() => {
  const text = resultText.value;
  const parts: Array<{ text: string; href?: string }> = [];
  const re = /https?:\/\/[^\s()（）"'，。；、]+/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index) });
    parts.push({ text: match[0], href: match[0] });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
});

const resultLabel = computed(() => {
  if (props.result === "用户已停止执行") return "停止说明";
  if (props.status === "completed") return "执行结果";
  if (props.status === "timeout") return "超时说明";
  return "失败原因";
});

/* ── 交付产物：平台未开公网镜像时由后端代下载 ── */
const artifacts = ref<TaskArtifact[]>([]);
const artifactError = ref("");

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

async function loadArtifacts() {
  if (props.status !== "completed" || !props.taskId) return;
  try {
    artifacts.value = await getTaskArtifacts(props.taskId);
  } catch {
    artifactError.value = "产物清单读取失败（可稍后刷新重试）";
  }
}

const downloadingId = ref("");

async function downloadArtifact(item: TaskArtifact) {
  if (downloadingId.value) return;
  downloadingId.value = item.id;
  artifactError.value = "";
  try {
    await downloadTaskArtifact(props.taskId, item);
  } catch (err: any) {
    const detail = err?.response?.data?.error;
    artifactError.value = typeof detail === "string" ? detail : "下载失败，请稍后重试";
  } finally {
    downloadingId.value = "";
  }
}

onMounted(loadArtifacts);
watch(
  () => props.status,
  (status) => {
    if (status === "completed") void loadArtifacts();
  },
);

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
            <span class="thinking-step-text">{{ phaseText(p.detail) }}</span>
            <span v-if="p.phase_name" class="thinking-step-name">{{ phaseText(p.phase_name) }}</span>
          </li>
        </ol>
        <p v-else class="thinking-empty">等待任务开始…</p>

        <!-- 计划待验收（v0.7.25：仅 status=active 且 displayStatus=ready 才出现） -->
        <div v-if="pendingKind === 'plan_ready'" class="thinking-ask">
          <div class="thinking-ask-title">交付计划待验收</div>
          <p class="thinking-ask-detail">{{ pendingAction?.phase.detail }}</p>
          <div class="thinking-ask-actions">
            <span v-if="actionError('plan_accept')" class="thinking-ask-error">
              {{ actionError("plan_accept") }}
            </span>
            <span v-else-if="actionState('plan_accept') === 'sent'" class="thinking-ask-ok">
              已提交验收，正在同步终态…
            </span>
            <button type="button" :disabled="actionState('plan_accept') !== 'idle'" @click="runAction('plan_accept')">
              {{ actionState("plan_accept") === "sending" ? "验收中…" : actionState("plan_accept") === "sent" ? "已验收" : "确认验收" }}
            </button>
          </div>
        </div>

        <!-- 真机 HIL 授权门禁（v0.7.24+） -->
        <div v-if="hilPhase" class="thinking-ask">
          <div class="thinking-ask-title">真机验证待授权</div>
          <p class="thinking-ask-detail">{{ hilPhase.detail }}</p>
          <div class="thinking-ask-actions">
            <span v-if="actionError('plan_hil_authorize')" class="thinking-ask-error">
              {{ actionError("plan_hil_authorize") }}
            </span>
            <span v-else-if="actionState('plan_hil_authorize') === 'sent'" class="thinking-ask-ok">
              已授权，计划会继续烧录与硬件验证…
            </span>
            <button
              type="button"
              :disabled="actionState('plan_hil_authorize') !== 'idle'"
              @click="runAction('plan_hil_authorize')"
            >
              {{
                actionState("plan_hil_authorize") === "sending"
                  ? "授权中…"
                  : actionState("plan_hil_authorize") === "sent"
                    ? "已授权"
                    : "授权真机验证"
              }}
            </button>
          </div>
        </div>

        <!-- 计划内审查裁决 -->
        <div v-if="pendingKind === 'plan_review'" class="thinking-ask">
          <template v-if="reviewGuide">
            <div class="thinking-ask-title">{{ reviewGuide.title }}</div>
            <p class="thinking-ask-detail">{{ reviewGuide.summary }}</p>
            <div class="thinking-review-options" role="group" :aria-label="reviewGuide.title">
              <button
                v-for="option in reviewGuide.options"
                :key="option.id"
                type="button"
                class="thinking-review-option"
                :class="{
                  'is-recommended': option.recommended,
                  'is-selected': selectedReviewOptionId === option.id,
                }"
                :disabled="actionState('plan_review') !== 'idle'"
                @click="chooseReviewOption(option)"
              >
                <span class="thinking-review-option-label">
                  {{ option.label }}
                  <span v-if="option.recommended" class="thinking-review-recommended">推荐</span>
                </span>
                <span v-if="option.description" class="thinking-review-option-desc">
                  {{ option.description }}
                </span>
              </button>
            </div>
            <div class="thinking-ask-actions">
              <span v-if="actionError('plan_review')" class="thinking-ask-error">
                {{ actionError("plan_review") }}
              </span>
              <span v-else-if="actionState('plan_review') === 'sent'" class="thinking-ask-ok">
                已按你的选择提交，等待平台继续…
              </span>
              <span v-else-if="actionState('plan_review') === 'sending'" class="thinking-ask-ok">
                正在提交你的选择…
              </span>
            </div>
            <details v-if="reviewItems.length" class="thinking-review-details">
              <summary>查看技术细节（给工程师看）</summary>
              <div class="thinking-review">
                <article v-for="(item, i) in reviewItems" :key="i" class="thinking-review-item">
                  <p class="thinking-review-head">
                    <span class="thinking-review-index">{{ i + 1 }}</span>
                    <span>{{ item.summary }}</span>
                    <span v-if="item.category" class="thinking-review-tag">{{ item.category }}</span>
                  </p>
                  <p v-if="item.impact" class="thinking-review-line"><b>影响：</b>{{ item.impact }}</p>
                  <p v-if="item.suggestion" class="thinking-review-line"><b>建议：</b>{{ item.suggestion }}</p>
                  <p v-if="item.path" class="thinking-review-path">
                    {{ item.path }}<template v-if="item.line">:{{ item.line }}</template>
                  </p>
                </article>
              </div>
            </details>
          </template>
          <template v-else>
            <div class="thinking-ask-title">计划内审查需要你裁决</div>
            <p class="thinking-ask-detail">{{ pendingAction?.phase.detail }}</p>
            <div v-if="reviewItems.length" class="thinking-review">
              <article v-for="(item, i) in reviewItems" :key="i" class="thinking-review-item">
                <p class="thinking-review-head">
                  <span class="thinking-review-index">{{ i + 1 }}</span>
                  <span>{{ item.summary }}</span>
                  <span v-if="item.category" class="thinking-review-tag">{{ item.category }}</span>
                </p>
                <p v-if="item.impact" class="thinking-review-line"><b>影响：</b>{{ item.impact }}</p>
                <p v-if="item.suggestion" class="thinking-review-line"><b>建议：</b>{{ item.suggestion }}</p>
                <p v-if="item.path" class="thinking-review-path">
                  {{ item.path }}<template v-if="item.line">:{{ item.line }}</template>
                </p>
              </article>
            </div>
            <textarea
              v-model="reviewDecision"
              :disabled="actionState('plan_review') !== 'idle'"
              rows="3"
              placeholder="按上面的审查项填写裁决（接受 / 驳回 + 理由），提交后平台会派发修复与独立复核…"
            ></textarea>
            <div class="thinking-ask-actions">
              <span v-if="actionError('plan_review')" class="thinking-ask-error">
                {{ actionError("plan_review") }}
              </span>
              <span v-else-if="actionState('plan_review') === 'sent'" class="thinking-ask-ok">
                已提交裁决，等待平台继续…
              </span>
              <button
                type="button"
                :disabled="!reviewDecision.trim() || actionState('plan_review') !== 'idle'"
                @click="runAction('plan_review', { decision: reviewDecision })"
              >
                {{
                  actionState("plan_review") === "sending"
                    ? "提交中…"
                    : actionState("plan_review") === "sent"
                      ? "已提交"
                      : "提交裁决"
                }}
              </button>
            </div>
          </template>
        </div>

        <!-- 真受阻：重派总指挥（等待回答时走下方的反馈输入） -->
        <div v-if="pendingKind === 'plan_blocked' && !waitingPhase" class="thinking-ask">
          <div class="thinking-ask-title">交付计划受阻</div>
          <p class="thinking-ask-detail">{{ pendingAction?.phase.detail }}</p>
          <div class="thinking-ask-actions">
            <span v-if="actionError('plan_resume')" class="thinking-ask-error">
              {{ actionError("plan_resume") }}
            </span>
            <span v-else-if="actionState('plan_resume') === 'sent'" class="thinking-ask-ok">
              已重派，等待总指挥继续…
            </span>
            <button type="button" :disabled="actionState('plan_resume') !== 'idle'" @click="runAction('plan_resume')">
              {{ actionState("plan_resume") === "sending" ? "重派中…" : actionState("plan_resume") === "sent" ? "已重派" : "重派" }}
            </button>
          </div>
        </div>

        <div v-if="waitingPhase && !isTerminal" class="thinking-ask">
          <div class="thinking-ask-title">总指挥在等你回答</div>
          <template v-if="waitingQuestions.length">
            <p class="thinking-ask-detail">请先看下面的问题，填写你的回答或处理意见后提交。</p>
            <div class="thinking-feedback-questions">
              <article
                v-for="(question, index) in waitingQuestions"
                :key="question.questionMessageId || index"
                class="thinking-feedback-question"
              >
                <div v-if="question.agentName || waitingQuestions.length > 1" class="thinking-feedback-question-meta">
                  <span>{{ question.agentName || "总指挥" }} 的提问</span>
                  <span v-if="waitingQuestions.length > 1">{{ index + 1 }} / {{ waitingQuestions.length }}</span>
                </div>
                <p class="thinking-feedback-question-text">{{ question.fullText || question.excerpt }}</p>
              </article>
            </div>
          </template>
          <p v-else class="thinking-ask-detail">{{ waitingPhase.detail }}</p>
          <textarea
            v-model="feedback"
            :disabled="feedbackState !== 'idle'"
            rows="3"
            placeholder="填写你的回答或处理意见，提交后总指挥会继续…"
          ></textarea>
          <div class="thinking-ask-actions">
            <span v-if="feedbackError" class="thinking-ask-error">{{ feedbackError }}</span>
            <span v-else-if="feedbackState === 'sent'" class="thinking-ask-ok">
              已提交，等待总指挥继续…
            </span>
            <button
              type="button"
              :disabled="feedbackState !== 'idle'"
              @click="submitFeedback"
            >
              {{ feedbackState === "sending" ? "提交中…" : feedbackState === "sent" ? "已提交" : "提交计划反馈" }}
            </button>
          </div>
        </div>

        <div v-if="isTerminal" class="thinking-result" :class="{ 'is-error': status !== 'completed' }">
          <div class="thinking-result-label">{{ resultLabel }}</div>
          <div
            class="thinking-result-text"
            :class="{ expanded: resultExpanded || !needResultToggle }"
          >
            <template v-for="(part, index) in resultParts" :key="index">
              <a
                v-if="part.href"
                :href="part.href"
                target="_blank"
                rel="noopener noreferrer"
                class="thinking-result-link"
                >{{ part.text }}</a
              >
              <template v-else>{{ part.text }}</template>
            </template>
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

        <div v-if="artifacts.length" class="thinking-artifacts">
          <div class="thinking-result-label">交付产物（{{ artifacts.length }}）</div>
          <ul class="thinking-artifact-list">
            <li v-for="item in artifacts" :key="item.id">
              <button
                type="button"
                class="thinking-artifact-link"
                :disabled="downloadingId === item.id"
                @click="downloadArtifact(item)"
              >
                {{ downloadingId === item.id ? "下载中…" : item.name }}
              </button>
              <span class="thinking-artifact-meta">
                {{ formatBytes(item.sizeBytes) }}<template v-if="item.primary"> · ★主件</template
                ><template v-if="item.taskIdentifier"> · {{ item.taskIdentifier }}</template>
              </span>
            </li>
          </ul>
        </div>
        <p v-else-if="artifactError" class="thinking-ask-error">{{ artifactError }}</p>

        <details v-if="taskId" class="task-details">
          <summary>技术详情</summary>
          <div class="thinking-taskid">
            <span>任务 ID · {{ taskId }}</span>
            <button type="button" @click="copyId">{{ copied ? "已复制" : "复制" }}</button>
          </div>
        </details>
      </div>
    </div>
  </section>
</template>

<style scoped>
.task-details { margin-top: 10px; color: var(--text-secondary); font-size: 12px; }
.task-details summary { cursor: pointer; }
.thinking-artifacts {
  margin-top: 12px;
}
.thinking-artifact-list {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 14px;
  line-height: 1.9;
}
.thinking-artifact-link {
  background: none;
  border: 0;
  padding: 0;
  font: inherit;
  cursor: pointer;
  color: #2563eb;
  text-decoration: underline;
  word-break: break-all;
}
.thinking-artifact-link:disabled {
  color: #909399;
  cursor: default;
}
.thinking-artifact-meta {
  margin-left: 8px;
  color: #909399;
  font-size: 12px;
}
.thinking-result-link {
  color: #2563eb;
  text-decoration: underline;
  word-break: break-all;
}
</style>
