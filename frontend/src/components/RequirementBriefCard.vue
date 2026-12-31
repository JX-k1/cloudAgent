<script setup lang="ts">
import { needsFirmwarePins } from "@/utils/firmwarePins";
import { computed, ref, watch } from "vue";
import type { BriefHardwareState } from "@/utils/hardwareJob";
import type {
  RequirementBrief,
  RequirementBriefAnswer,
  RequirementBriefOption,
} from "@/types";

const props = defineProps<{
  brief: RequirementBrief;
  busy?: boolean;
  hardwareBusy?: boolean;
  hardwareStatus?: BriefHardwareState["status"];
  /** 用户已点击“确认并开始”，后端状态回写前先锁定操作 */
  locked?: boolean;
  /** 管理后台是否允许在对话里生成硬件；false 时卡片只按软件范围展示 */
  hardwareEnabled?: boolean;
}>();

const emit = defineEmits<{
  confirm: [mode: "software" | "hardware"];
  supplement: [];
  cancel: [];
  design: [];
  answers: [answers: RequirementBriefAnswer[]];
}>();

const step = ref(0);
const selections = ref<Record<string, string>>({});
/** 已取消的简报默认折叠成一条历史记录，避免整张大卡片占满旧对话 */
const expanded = ref(false);

const statusLabel = computed(() => {
  if (props.brief.status === "confirmed") return "已确认";
  if (props.brief.status === "awaiting_confirmation") {
    return props.locked ? "已提交" : "待确认";
  }
  if (props.brief.status === "cancelled") return "已取消";
  return "待澄清";
});

const voiceModeLabel = computed(() => {
  if (props.brief.voiceMode === "offline") return "离线语音";
  if (props.brief.voiceMode === "online") return "在线语音";
  if (props.brief.voiceMode === "hybrid") return "离在线混合";
  return "";
});

const firmwareFirst = computed(() => needsFirmwarePins(props.brief));
const isCancelled = computed(() => props.brief.status === "cancelled");

const feasibility = computed(() => props.brief.feasibility);
const isBlocked = computed(() => feasibility.value?.level === "blocked");
/** 管理后台关闭「对话中的硬件生成」时，卡片不再展示任何硬件入口 */
const hardwareAllowed = computed(() => props.hardwareEnabled !== false);
const hasHardware = computed(
  () => hardwareAllowed.value && feasibility.value?.softwareOnly === false,
);
const hardwareOnly = computed(
  () => hardwareAllowed.value && feasibility.value?.hardwareOnly === true,
);
/** 简报本来有硬件范围，但对话硬件生成被后台关闭：只执行软件部分 */
const hardwareSuppressed = computed(
  () =>
    !hardwareAllowed.value && feasibility.value?.softwareOnly === false,
);

const questions = computed(() => props.brief.questions || []);
const currentQuestion = computed(() => questions.value[step.value] || null);
const currentAnswer = computed(() =>
  currentQuestion.value ? selections.value[currentQuestion.value.id] || "" : "",
);
const isLastQuestion = computed(() => step.value >= questions.value.length - 1);

function recommendedValue(question: typeof questions.value[number]): string {
  return (
    question.recommended ||
    question.options.find((option) => option.recommended)?.value ||
    question.options[0]?.value ||
    ""
  );
}

function resetWizard() {
  step.value = 0;
  const next: Record<string, string> = {};
  for (const question of questions.value) {
    next[question.id] = recommendedValue(question);
  }
  selections.value = next;
}

watch(
  () => [props.brief.id, props.brief.updatedAt, props.brief.status],
  resetWizard,
  { immediate: true },
);

// 组件实例被复用到另一份简报时，收起上一份简报的详情状态
watch(
  () => props.brief.id,
  () => {
    expanded.value = false;
  },
);

function selectOption(option: RequirementBriefOption) {
  if (!currentQuestion.value) return;
  if (!option.value) {
    emit("supplement");
    return;
  }
  selections.value = {
    ...selections.value,
    [currentQuestion.value.id]: option.value,
  };
}

function nextStep() {
  if (!currentAnswer.value) return;
  if (step.value < questions.value.length - 1) step.value += 1;
}

function previousStep() {
  if (step.value > 0) step.value -= 1;
}

function answerText(question: typeof questions.value[number]): string {
  const value = selections.value[question.id] || recommendedValue(question);
  const option = question.options.find((item) => item.value === value);
  return option?.label || value || "按你的推荐方案处理";
}

function answersWithDefaults(): RequirementBriefAnswer[] {
  return questions.value.map((question) => ({
    question: question.question,
    answer: answerText(question),
  }));
}

function submitAnswers() {
  if (!questions.value.length) return;
  emit("answers", answersWithDefaults());
}

function recommendationKindLabel(kind: string): string {
  if (kind === "chip") return "芯片";
  if (kind === "module") return "模组";
  if (kind === "cloud") return "云服务";
  if (kind === "template") return "产品模板";
  if (kind === "component") return "物料";
  return "配置";
}
</script>

<template>
  <article
    class="brief-card"
    :class="[`is-${brief.status}`, { 'is-collapsed': isCancelled && !expanded }]"
  >
    <header class="brief-head">
      <div class="brief-title">
        <span class="brief-kicker">需求简报</span>
        <strong>{{ brief.summary || "待梳理的产品需求" }}</strong>
      </div>
      <div class="brief-head-actions">
        <span v-if="voiceModeLabel" class="brief-voice-mode">{{ voiceModeLabel }}</span>
        <span class="brief-status">{{ statusLabel }}</span>
        <button
          v-if="isCancelled"
          class="brief-toggle"
          type="button"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ expanded ? "收起" : "查看详情" }}
        </button>
      </div>
    </header>

    <div v-if="isCancelled && !expanded" class="brief-archived">
      <p class="brief-archived-hint">
        需求已取消，不会创建执行任务；这条记录保留在对话历史里，你可以继续补充需求或重新发起。
      </p>
    </div>

    <template v-else>

    <div
      v-if="feasibility && feasibility.level !== 'ok'"
      class="brief-feasibility"
      :class="`is-${feasibility.level}`"
    >
      <strong>
        {{ isBlocked ? "分阶段执行提示" : "执行前请留意" }}
      </strong>
      <ul>
        <li v-for="(reason, index) in feasibility.reasons" :key="`reason-${index}`">
          {{ reason }}
        </li>
        <li v-for="(risk, index) in feasibility.risks" :key="`risk-${index}`">
          {{ risk }}
        </li>
      </ul>
      <span v-if="feasibility.requiredCapabilities.length" class="brief-feasibility-caps">
        需要能力：{{ feasibility.requiredCapabilities.join(" · ") }}
      </span>
    </div>

    <div
      v-if="brief.recommendations.length"
      class="brief-capabilities"
    >
      <section class="brief-cap-section">
        <span class="brief-section-label">平台推荐配置</span>
        <ul class="brief-cap-list">
          <li v-for="(item, index) in brief.recommendations" :key="`rec-${index}`">
            <span class="brief-cap-kind">{{ recommendationKindLabel(item.kind) }}</span>
            <strong class="brief-cap-name">{{ item.name }}</strong>
            <span class="brief-cap-source" :class="`is-${item.source}`">
              {{ item.source === "catalog" ? "平台已配置" : "AI 补充" }}
            </span>
            <small v-if="item.reason" class="brief-cap-note">{{ item.reason }}</small>
          </li>
        </ul>
      </section>
    </div>

    <details v-if="brief.pinPlan?.pins.length" class="brief-pins">
      <summary>产品接线表 · {{ brief.pinPlan.module }} · {{ brief.pinPlan.pins.length }} 个信号</summary>
      <p>{{ brief.pinPlan.template ? '基于关联的固件模板' : '按当前产品需求分配' }}。平台编号仅用于配置，接线请核对模组焊盘。</p>
      <div class="brief-pins-scroll">
        <table>
          <thead><tr><th>用途</th><th>端口</th><th>焊盘</th><th>功能</th><th>频率</th></tr></thead>
          <tbody><tr v-for="pin in brief.pinPlan.pins" :key="pin.id">
            <td>{{ pin.label }}</td><td>{{ pin.port || `平台 ${pin.pin}` }}</td><td>{{ pin.pad || '待核对' }}</td><td>{{ pin.fn }}</td>
            <td>{{ pin.frequency ? `${pin.frequency} Hz` : '—' }}</td>
          </tr></tbody>
        </table>
      </div>
    </details>

    <template v-if="brief.status === 'clarifying' && questions.length">
      <div class="brief-wizard">
        <div class="brief-wizard-head">
          <span class="brief-step">第 {{ step + 1 }} / {{ questions.length }} 个问题</span>
          <div class="brief-progress" aria-hidden="true">
            <span
              v-for="(_, index) in questions"
              :key="index"
              :class="{ done: index <= step }"
            ></span>
          </div>
        </div>

        <template v-if="currentQuestion">
          <h3 class="brief-question">{{ currentQuestion.question }}</h3>
          <p v-if="currentQuestion.why" class="brief-why">{{ currentQuestion.why }}</p>

          <div class="brief-options">
            <button
              v-for="option in currentQuestion.options"
              :key="option.label"
              class="brief-option"
              :class="{
                selected: currentAnswer === option.value,
                recommended: option.recommended,
              }"
              type="button"
              :disabled="busy"
              @click="selectOption(option)"
            >
              <span class="brief-option-mark" aria-hidden="true"></span>
              <span class="brief-option-copy">
                <strong>{{ option.recommended ? option.label.replace(/\s*[（(]\s*推荐\s*[）)]\s*$/, "") || option.label : option.label }}</strong>
                <small v-if="option.description">{{ option.description }}</small>
              </span>
              <span v-if="option.recommended" class="brief-recommend">推荐</span>
            </button>
          </div>

          <div class="brief-wizard-actions">
            <button
              v-if="step > 0"
              class="brief-btn brief-btn-ghost"
              type="button"
              :disabled="busy"
              @click="previousStep"
            >
              上一步
            </button>
            <span class="brief-wizard-spacer"></span>
            <button
              v-if="!isLastQuestion"
              class="brief-btn brief-btn-primary"
              type="button"
              :disabled="busy || !currentAnswer"
              @click="nextStep"
            >
              下一步
            </button>
            <button
              v-else
              class="brief-btn brief-btn-primary"
              type="button"
              :disabled="busy || !currentAnswer"
              @click="submitAnswers"
            >
              生成计划
            </button>
          </div>
        </template>
      </div>

      <details class="brief-preview">
        <summary>查看当前方案预览</summary>
        <ol>
          <li v-for="(item, index) in brief.plan" :key="index">{{ item }}</li>
        </ol>
      </details>

      <footer class="brief-foot">
        <span class="brief-hint">{{ isLastQuestion ? "确认选择后即可生成计划。" : "保留已选答案，其余问题按推荐选项生成计划。" }}</span>
        <div class="brief-actions">
          <button
            class="brief-btn brief-btn-cancel"
            type="button"
            :disabled="busy"
            @click="emit('cancel')"
          >
            取消
          </button>
          <button
            class="brief-btn brief-btn-ghost"
            type="button"
            :disabled="busy"
            @click="emit('supplement')"
          >
            自己补充
          </button>
          <button
            v-if="!isLastQuestion"
            class="brief-btn brief-btn-primary"
            type="button"
            :disabled="busy"
            @click="submitAnswers"
          >
            后续选项用推荐
          </button>
        </div>
      </footer>
    </template>

    <template v-else>
      <div class="brief-plan-summary">
        <div class="brief-plan-summary-main">
          <span class="brief-section-label">
            {{ brief.status === "cancelled" ? "需求已取消" : "执行计划已生成" }}
          </span>
          <template v-if="brief.status === 'cancelled'">
            <strong>这份需求不会创建执行任务</strong>
            <p class="brief-plan-first">你可以继续补充需求，或重新发起一个需求。</p>
          </template>
          <template v-else>
            <strong>{{ brief.plan.length }} 个步骤 · {{ brief.deliverables.length }} 项交付物</strong>
            <p v-if="brief.plan[0]" class="brief-plan-first">从「{{ brief.plan[0] }}」开始</p>
          </template>
        </div>
        <span v-if="brief.status === 'awaiting_confirmation'" class="brief-ready-badge">
          {{
            hardwareSuppressed
              ? "仅软件"
              : hardwareOnly
                ? "可直接开始硬件设计"
                : hasHardware
                  ? "软件 + 硬件"
                  : "可以确认"
          }}
        </span>
      </div>

      <details class="brief-details">
        <summary>查看完整计划、约束与验收标准</summary>
        <div class="brief-detail-body">
          <section v-if="brief.plan.length">
            <span class="brief-section-label">完整计划</span>
            <ol>
              <li v-for="(item, index) in brief.plan" :key="index">{{ item }}</li>
            </ol>
          </section>
          <div class="brief-grid">
            <section v-if="brief.goals.length">
              <span class="brief-section-label">目标</span>
              <ul>
                <li v-for="(item, index) in brief.goals" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="brief.constraints.length">
              <span class="brief-section-label">约束</span>
              <ul>
                <li v-for="(item, index) in brief.constraints" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="brief.assumptions.length">
              <span class="brief-section-label">假设</span>
              <ul>
                <li v-for="(item, index) in brief.assumptions" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="brief.deliverables.length">
              <span class="brief-section-label">交付物</span>
              <ul>
                <li v-for="(item, index) in brief.deliverables" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="brief.acceptance.length">
              <span class="brief-section-label">验收标准</span>
              <ul>
                <li v-for="(item, index) in brief.acceptance" :key="index">{{ item }}</li>
              </ul>
            </section>
          </div>
        </div>
      </details>

      <footer class="brief-foot">
        <div class="brief-foot-main">
          <template v-if="brief.status === 'awaiting_confirmation'">
            <span v-if="locked" class="brief-hint">已确认，正在启动执行…</span>
            <span v-else-if="hardwareSuppressed" class="brief-hint">
              管理后台已关闭「对话中的硬件生成」，确认后只执行软件部分。
            </span>
            <span v-else-if="hardwareOnly" class="brief-hint">
              确认后会直接在对话中生成硬件设计，不创建软件任务。
            </span>
            <span v-else-if="hasHardware" class="brief-hint">
              {{ firmwareFirst ? "请先生成软件，硬件设计将沿用固件引脚表。" : "软件和硬件可分别启动，先做哪一项都可以。" }}
            </span>
            <span v-else class="brief-hint">
              确认后才会开始执行，不会自动创建任务。
            </span>
          </template>
          <template v-else-if="brief.status === 'confirmed'">
            <span v-if="hardwareStatus === 'ready'" class="brief-hint">
              硬件设计已生成，可查看原理图和 PCB。
            </span>
            <span v-else-if="hardwareStatus === 'running'" class="brief-hint">硬件设计生成中，可在下方卡片查看进度。</span>
            <span v-else-if="hardwareStatus === 'draft'" class="brief-hint">硬件草稿已生成，仍有需求待确认。</span>
            <span v-else-if="hardwareStatus === 'failed'" class="brief-hint">硬件设计生成失败，请查看下方卡片中的原因。</span>
            <span v-else-if="brief.hardwareConfirmedFirst && !hardwareOnly" class="brief-hint">
              已确认硬件设计，软件任务尚未启动。
            </span>
            <span v-else-if="hardwareOnly" class="brief-hint">
              已确认硬件设计，请查看下方硬件卡片。
            </span>
            <span v-else-if="hasHardware" class="brief-hint">
              {{ firmwareFirst ? "软件任务完成后，可按固件引脚表开始硬件设计。" : "软件部分已提交执行，可继续在对话中推进硬件设计。" }}
            </span>
            <span v-else class="brief-hint">已按这份计划开始执行。</span>
          </template>
        </div>

        <div
          v-if="brief.status === 'awaiting_confirmation' && !locked"
          class="brief-actions"
        >
          <button
            class="brief-btn brief-btn-cancel"
            type="button"
            :disabled="busy"
            @click="emit('cancel')"
          >
            取消需求
          </button>
          <button
            class="brief-btn brief-btn-ghost"
            type="button"
            :disabled="busy"
            @click="emit('supplement')"
          >
            继续调整
          </button>
          <button
            v-if="!hardwareOnly"
            class="brief-btn brief-btn-primary"
            type="button"
            :disabled="busy"
            @click="emit('confirm', 'software')"
          >
            {{ hasHardware ? "开始软件开发" : hardwareSuppressed ? "确认并开始（仅软件）" : "确认并开始" }}
          </button>
          <button
            v-if="hasHardware && !firmwareFirst"
            class="brief-btn brief-btn-primary"
            type="button"
            :disabled="busy || hardwareBusy"
            @click="emit('confirm', 'hardware')"
          >
            {{ hardwareOnly ? "确认并开始硬件设计" : "开始硬件设计" }}
          </button>
        </div>

        <div
          v-else-if="brief.status === 'confirmed' && (hasHardware || brief.hardwareConfirmedFirst)"
          class="brief-actions"
        >
          <button
            v-if="brief.hardwareConfirmedFirst && !hardwareOnly"
            class="brief-btn brief-btn-primary"
            type="button"
            :disabled="busy"
            @click="emit('confirm', 'software')"
          >
            开始软件开发
          </button>
          <button
            v-if="hasHardware"
            class="brief-btn brief-btn-primary"
            type="button"
            :disabled="hardwareStatus === 'running' || (hardwareBusy && hardwareStatus !== 'ready' && hardwareStatus !== 'draft')"
            @click="emit('design')"
          >
            {{ hardwareStatus === "ready" ? "查看硬件设计" :
               hardwareStatus === "running" ? "硬件设计生成中…" :
               hardwareStatus === "draft" ? "查看硬件草稿" :
               hardwareStatus === "failed" ? "重试硬件设计" :
               hardwareOnly || brief.hardwareConfirmedFirst ? "继续硬件设计" : "开始硬件设计" }}
          </button>
        </div>
      </footer>
    </template>
    </template>
  </article>
</template>

<style scoped>
.brief-card {
  width: min(860px, 100%);
  margin: 0 auto 18px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg-secondary);
}

.brief-card.is-awaiting_confirmation {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-light);
}

.brief-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding: 20px 22px 16px;
  border-bottom: 1px solid var(--border);
}

.brief-title {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.brief-kicker {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.brief-title strong {
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.55;
}

.brief-card.is-collapsed .brief-title strong {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.brief-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.brief-toggle {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.brief-toggle:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.brief-archived {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 22px 16px;
  background: var(--bg);
}

.brief-archived-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.brief-status {
  flex-shrink: 0;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
}

.brief-voice-mode {
  flex-shrink: 0;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
}

.is-awaiting_confirmation .brief-status {
  background: var(--accent-light);
  color: var(--accent);
}

.is-confirmed .brief-status {
  background: rgba(16, 185, 129, 0.12);
  color: #059669;
}

.brief-feasibility {
  padding: 12px 22px;
  border-bottom: 1px solid var(--border);
  background: rgba(245, 158, 11, 0.07);
}

.brief-feasibility.is-blocked {
  background: rgba(79, 70, 229, 0.06);
}

.brief-feasibility strong {
  display: block;
  margin-bottom: 5px;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.brief-feasibility.is-blocked strong {
  color: var(--accent);
}

.brief-feasibility ul {
  margin: 0;
  padding-left: 17px;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.7;
}

.brief-feasibility-caps {
  display: inline-block;
  margin-top: 6px;
  color: var(--text-muted);
  font-size: 11.5px;
}

.brief-pins { padding: 12px 22px; border-bottom: 1px solid var(--border); font-size: 13px; }
.brief-pins summary { cursor: pointer; font-weight: 600; }
.brief-pins p { color: var(--text-muted); margin: 10px 0; }
.brief-pins-scroll { overflow-x: auto; }
.brief-pins table { width: 100%; border-collapse: collapse; text-align: left; white-space: nowrap; }
.brief-pins th, .brief-pins td { border-bottom: 1px solid var(--border); padding: 5px 10px 5px 0; }
.brief-capabilities {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 22px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
}

.brief-cap-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.brief-cap-section .brief-section-label {
  margin-bottom: 0;
}

.brief-cap-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.brief-cap-list li {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  line-height: 1.5;
}

.brief-cap-kind {
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 600;
}

.brief-cap-name {
  color: var(--text);
  font-size: 12.5px;
  font-weight: 600;
}

.brief-cap-source {
  flex-shrink: 0;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
}

.brief-cap-source.is-catalog {
  background: rgba(16, 185, 129, 0.12);
  color: #059669;
}

.brief-cap-source.is-ai {
  background: var(--bg-tertiary);
  color: var(--text-muted);
}

.brief-cap-note {
  width: 100%;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.55;
}


.brief-hint.is-blocked {
  color: var(--danger);
}

.brief-wizard {
  padding: 18px 22px 16px;
}

.brief-wizard-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-bottom: 14px;
}

.brief-step {
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.03em;
}

.brief-progress {
  display: flex;
  gap: 4px;
  flex: 1;
  max-width: 180px;
}

.brief-progress span {
  flex: 1;
  height: 4px;
  border-radius: 999px;
  background: var(--border);
}

.brief-progress span.done {
  background: var(--accent);
}

.brief-question {
  margin: 0;
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.6;
}

.brief-why {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.brief-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 14px;
}

.brief-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 11px 13px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
}

.brief-option:hover:not(:disabled) {
  border-color: var(--accent);
}

.brief-option:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.brief-option.selected {
  border-color: var(--accent);
  background: var(--accent-light);
  box-shadow: 0 0 0 1px var(--accent);
}

.brief-option-mark {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  border: 1.5px solid var(--border);
  border-radius: 50%;
  background: var(--bg);
}

.brief-option.selected .brief-option-mark {
  border: 4px solid var(--accent);
}

.brief-option-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.brief-option-copy strong {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.45;
}

.brief-option-copy small {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.45;
}

.brief-recommend {
  flex-shrink: 0;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 600;
}

.brief-wizard-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
}

.brief-wizard-spacer {
  flex: 1;
}

.brief-preview {
  padding: 0 22px 14px;
}

.brief-preview summary {
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.brief-preview summary:hover {
  color: var(--accent);
}

.brief-preview ol {
  margin: 10px 0 0;
  padding-left: 20px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.7;
}

.brief-plan-summary {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 22px;
  background: var(--bg);
}

.brief-plan-summary-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.brief-plan-summary-main strong {
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
}

.brief-plan-first {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  color: var(--text-muted);
  font-size: 12.5px;
  line-height: 1.55;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.brief-ready-badge {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.brief-details {
  border-top: 1px solid var(--border);
}

.brief-details summary {
  padding: 11px 22px;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  user-select: none;
}

.brief-details ol {
  margin: 0;
  padding-left: 20px;
  color: var(--text-secondary);
  font-size: 13.5px;
  line-height: 1.75;
}

.brief-details li::marker {
  color: var(--accent);
  font-weight: 600;
}

.brief-details summary:hover {
  color: var(--accent);
}

.brief-detail-body {
  padding: 2px 22px 16px;
}

.brief-detail-body > section {
  margin-bottom: 14px;
}

.brief-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--border);
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}

.brief-grid section {
  padding: 12px 14px;
  background: var(--bg-secondary);
}

.brief-grid ul {
  margin: 0;
  padding-left: 17px;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.7;
}

.brief-grid li::marker {
  color: var(--text-muted);
}

.brief-section-label {
  display: block;
  margin-bottom: 7px;
  color: var(--text-muted);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.05em;
}

.brief-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 22px;
  border-top: 1px solid var(--border);
}

.brief-foot-main {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.brief-hint {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.brief-actions {
  max-width: 100%;
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.brief-btn {
  padding: 8px 14px;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, opacity 0.15s;
}

.brief-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.brief-btn-ghost {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text-secondary);
}

.brief-btn-ghost:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.brief-btn-cancel {
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
}

.brief-btn-cancel:hover:not(:disabled) {
  color: var(--danger);
}

.brief-btn-primary {
  border: 1px solid var(--text);
  background: var(--text);
  color: var(--bg);
}

.brief-btn-primary:hover:not(:disabled) {
  opacity: 0.86;
}

.brief-btn-danger {
  border: 1px solid var(--danger);
  background: var(--danger);
  color: #fff;
}

.brief-btn-danger:hover:not(:disabled) {
  opacity: 0.86;
}

@media (max-width: 640px) {
  .brief-grid {
    grid-template-columns: 1fr;
  }

  .brief-foot {
    align-items: flex-start;
    flex-direction: column;
  }

  .brief-foot-main {
    width: 100%;
  }

  .brief-actions {
    width: 100%;
    justify-content: stretch;
  }

  .brief-btn {
    flex: 1;
  }
}
</style>
