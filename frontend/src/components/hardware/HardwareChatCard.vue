<script setup lang="ts">
import RequirementChecks from "./RequirementChecks.vue";
import SchematicHint from "@/components/hardware/SchematicHint.vue";
import HardwareQualityReport from "@/components/hardware/HardwareQualityReport.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import {
  cancelHardwareJob,
  downloadJobAttemptArtifact,
  getHardwareCard,
  getHardwareJobLogs,
  type HardwareCardData,
  type HardwareJobAttemptKind,
  type HardwareJobLog,
  type HardwareJobView,
} from "@/api/hardware";
import { errMsg } from "@/api/client";
import { briefHardwareState, type BriefHardwareState, formatLogTime, isPendingDraft, mergeJobLogs, pendingNotes } from "@/utils/hardwareJob";

const props = defineProps<{
  projectId: number;
  name: string;
  jobId?: number;
}>();

const emit = defineEmits<{
  briefState: [state: BriefHardwareState];
  activity: [projectId: number, running: boolean];
  supplement: [name: string, questions: string[]];
  completed: [projectId: number];
  failed: [projectId: number, justFailed: boolean];
}>();

const POLL_MS = 2000;

const card = ref<HardwareCardData | null>(null);
/** 生成过程日志：任务行落库，轮询时增量拉取 */
const logs = ref<HardwareJobLog[]>([]);
const logCursor = ref(0);
const logJobId = ref(0);
const logOpen = ref(true);
const logBox = ref<HTMLElement | null>(null);
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const tab = ref<"schematic" | "pcb">("pcb");

let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
const emittedDone = ref(false);
const emittedFail = ref(false);

const project = computed(() => card.value?.project ?? null);
const job = computed<HardwareJobView | null>(() => card.value?.job ?? null);
const design = computed(() => card.value?.design ?? null);
const running = computed(
  () => job.value?.status === "queued" || job.value?.status === "running",
);

const PHASE_LABELS: Record<string, string> = {
  queued: "排队中",
  spec: "解析需求，生成 design.yaml",
  compile: "编译 KiCad 工程，跑 ERC/DRC",
  repair: "AI 修复 design.yaml",
  save: "保存版本",
  done: "已完成",
  failed: "失败",
  cancelled: "已停止",
};

const phaseText = computed(() => {
  const item = job.value;
  if (!item) return "";
  const key = item.phase || item.status;
  return PHASE_LABELS[key] || key;
});

const quality = computed(() =>
  (design.value?.spec as { quality?: import("@/api/kicadPreview").KicadPreviewResult["quality"] } | null)?.quality,
);

const metrics = computed(() => {
  const spec = design.value?.spec as
    | { metrics?: Record<string, unknown> }
    | null
    | undefined;
  const raw = spec?.metrics;
  if (!raw) return [];
  const value = raw as {
    parts?: number;
    board?: { width?: number; height?: number };
    ercErrors?: number;
    drcErrors?: number;
    unconnected?: number;
    gerberFiles?: number;
  };
  const board = value.board;
  return [
    { label: "器件", value: String(value.parts ?? 0) },
    {
      label: "板框",
      value: board ? `${board.width ?? 0}×${board.height ?? 0}` : "—",
    },
    { label: "ERC", value: `${value.ercErrors ?? 0} error` },
    { label: "DRC", value: `${value.drcErrors ?? 0} error` },
    { label: "未连接", value: `${value.unconnected ?? 0}` },
    { label: "Gerber", value: `${value.gerberFiles ?? 0} 个` },
  ];
});

const attempts = computed(() => job.value?.result?.attempts ?? []);

const statusText = computed(() => {
  const item = job.value;
  if (!item) return design.value ? "已完成" : "待生成";
  if (item.status === "queued" || item.status === "running") return phaseText.value;
  if (reviewDraft.value) return "草稿待确认";
  if (item.status === "succeeded") return "已完成";
  if (item.status === "cancelled") return "已停止";
  if (item.status === "failed") return "失败";
  return item.status;
});

const statusClass = computed(() => {
  if (reviewDraft.value) return "is-muted";
  const status = job.value?.status;
  if (status === "succeeded") return "is-done";
  if (status === "failed") return "is-failed";
  if (status === "cancelled") return "is-muted";
  if (!status) return design.value ? "is-done" : "is-muted";
  return "is-running";
});

const workspaceLink = computed(() => {
  const productId = project.value?.productId;
  if (!productId) return null;
  return {
    name: "product-hardware" as const,
    params: { id: productId },
    query: { project: String(props.projectId) },
  };
});

const reviewDraft = computed(() => isPendingDraft(job.value));
const reviewNotes = computed(() => {
  const result = job.value?.result;
  const notes = pendingNotes(result?.requirementIR?.reviewPolicy?.notes);
  return notes?.length ? notes : [result?.warning || "请核实需求参数，禁止投板。"];
});
const diagnosticBase = computed(() => {
  const result = job.value?.result;
  return result?.degraded && result.previewId
    ? "/api/kicad-preview/previews/" + encodeURIComponent(result.previewId)
    : "";
});
const kicadFiles = computed(() => {
  const files = design.value?.kicadFiles;
  if (files) return files;
  // 老版本可能没存 kicad_files_json，但有预览 ID 就能拼出资源地址
  const previewId = design.value?.kicadPreviewId;
  if (!previewId) return null;
  const base = `/api/kicad-preview/previews/${previewId}`;
  return {
    schematic: `${base}/schematic.svg`,
    pcb: `${base}/pcb.png`,
    project: `${base}/project.zip`,
    gerber: `${base}/gerber.zip`,
    netlist: `${base}/netlist.net`,
    erc: `${base}/erc.rpt`,
    drc: `${base}/drc.rpt`,
  };
});
const schematicSrc = computed(() => kicadFiles.value?.schematic || "");
const pcbSrc = computed(() => kicadFiles.value?.pcb || "");
const hasPreview = computed(() => Boolean(schematicSrc.value || pcbSrc.value));
const doneSummary = computed(() => {
  if (!design.value) return "";
  const pick = (label: string) =>
    metrics.value.find((metric) => metric.label === label)?.value || "";
  const parts = pick("器件");
  const board = pick("板框");
  const drc = pick("DRC");
  const bits = [
    parts ? `${parts} 个器件` : "",
    board ? `板框 ${board} mm` : "",
    drc ? `DRC ${drc}` : "",
  ].filter(Boolean);
  return bits.join(" · ") || "生成结果已保存为正式版本";
});

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function schedule() {
  clearTimer();
  if (stopped) return;
  if (running.value) {
    timer = setTimeout(() => void load(), POLL_MS);
  }
}

function settle(jobView: HardwareJobView | null, hasDesign: boolean, wasRunning: boolean) {
  // 有版本且没有正在跑的任务（含复用已有版本、历史版本没留下 job 的情况）就算完成
  const done = jobView
    ? jobView.status === "succeeded" && !jobView.result?.degraded
    : hasDesign;
  if (done && !emittedDone.value) {
    emittedDone.value = true;
    emit("completed", props.projectId);
  }
  if (jobView?.status === "failed" && !reviewDraft.value && !emittedFail.value) {
    emittedFail.value = true;
    emit("failed", props.projectId, wasRunning);
  }
}

async function load(initial = false) {
  if (initial) loading.value = true;
  try {
    const next = await getHardwareCard(props.projectId);
    if (stopped) return;
    const wasRunning = running.value && next.job?.id === job.value?.id;
    card.value = next;
    const state = briefHardwareState(next);
    if (state) emit("briefState", state);
    emit("activity", props.projectId, running.value);
    error.value = "";
    const active = next.job;
    if (active) {
      if (logJobId.value !== active.id) {
        logJobId.value = active.id;
        logs.value = [];
        logCursor.value = 0;
        logOpen.value = active.status === "queued" || active.status === "running";
      }
      void loadLogs(active.id);
    }
    settle(next.job, Boolean(next.design), wasRunning);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loading.value = false;
    schedule();
  }
}

async function loadLogs(jobId: number) {
  try {
    const { logs: fresh } = await getHardwareJobLogs(jobId, logCursor.value);
    if (!fresh.length) return;
    const merged = mergeJobLogs(logs.value, fresh);
    logs.value = merged.logs;
    logCursor.value = merged.cursor;
    void nextTick(() => {
      const box = logBox.value;
      if (box) box.scrollTop = box.scrollHeight;
    });
  } catch {
    // 日志读取失败不影响卡片状态
  }
}

async function cancel() {
  const item = job.value;
  if (!item || busy.value) return;
  busy.value = true;
  try {
    await cancelHardwareJob(item.id);
    await load();
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busy.value = false;
  }
}

/** 校验失败时服务端留下的设计草稿（不可下单，只供查看/接续） */
const failedArtifact = computed(() => job.value?.result?.failedArtifact ?? null);
const downloadingAttempt = ref<"" | HardwareJobAttemptKind>("");

async function downloadAttempt(kind: HardwareJobAttemptKind) {
  const item = job.value;
  if (!item || downloadingAttempt.value) return;
  downloadingAttempt.value = kind;
  try {
    await downloadJobAttemptArtifact(item.id, kind);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    downloadingAttempt.value = "";
  }
}

onMounted(() => {
  void load(true);
});

onBeforeUnmount(() => {
  stopped = true;
  emit("activity", props.projectId, false);
  clearTimer();
});
</script>

<template>
  <section class="hw-chat-card">
    <header class="hw-chat-card-head">
      <div class="hw-chat-card-title">
        <strong>{{ project?.name || name }}</strong>
        <span v-if="design?.revision" class="hw-chat-card-rev">v{{ design.revision }}</span>
      </div>
      <span class="hw-chat-card-status" :class="statusClass">{{ statusText }}</span>
    </header>

    <p class="hw-chat-card-warn">
      <span class="hw-chat-card-warn-icon" aria-hidden="true">⚠</span>
      AI 生成结果不可直接投产，投产前请工程师复核。
    </p>

    <p v-if="error" class="hw-chat-card-error">{{ error }}</p>

    <div v-if="running" class="hw-chat-card-progress">
      <span class="hw-chat-card-spinner" aria-hidden="true"></span>
      <div class="hw-chat-card-progress-copy">
        <strong>{{ phaseText }}</strong>
        <span>AI 生成中，通常 2–6 分钟（多轮修复会更久）；完成后会自动显示原理图和 PCB。</span>
      </div>
      <button class="hw-chat-card-btn is-ghost" type="button" :disabled="busy" @click="cancel">
        停止
      </button>
    </div>

    <details
      v-if="logs.length"
      class="hw-chat-card-logs"
      :open="logOpen"
      @toggle="logOpen = ($event.target as HTMLDetailsElement).open"
    >
      <summary class="hw-chat-card-logs-head">
        <span>生成日志</span>
        <em>{{ logs.length }} 行</em>
        <span v-if="running" class="hw-chat-card-logs-live">实时</span>
      </summary>
      <div ref="logBox" class="hw-chat-card-logs-body" role="log" aria-live="polite">
        <p
          v-for="line in logs"
          :key="line.id"
          :class="{ 'is-error': /失败|错误|异常|error/i.test(line.message) }"
        >
          <time>{{ formatLogTime(line.createdAt) }}</time>
          <span>{{ line.message }}</span>
        </p>
      </div>
    </details>

    <div v-if="reviewDraft" class="hw-chat-card-attachment">
      <strong>草稿已生成，请补充参数后重新生成正式版本</strong>
      <ul><li v-for="note in reviewNotes" :key="note">{{ note }}</li></ul>
      <button type="button" class="hw-chat-card-btn is-ghost"
        @click="emit('supplement', project?.name || name, reviewNotes)">在对话中补充参数</button>
    </div>
    <div v-else-if="job?.status === 'failed' && job.result?.review?.code === 'MISSING_PARAMETER'" class="hw-chat-card-attachment">
      <strong>生成前还需要确认以下参数</strong>
      <ul>
        <li v-for="(item, index) in job.result.review.inventory.unresolved" :key="index">{{ item }}</li>
      </ul>
      <button type="button" class="hw-chat-card-btn is-ghost"
        @click="emit('supplement', project?.name || name, job.result.review.inventory.unresolved)">
        在对话中补充参数
      </button>
    </div>
    <p v-else-if="job?.status === 'failed'" class="hw-chat-card-error">
      {{ design ? "最近一次重新生成失败：" : "生成失败：" }}{{ job.error || "请重试" }}
    </p>
    <p v-else-if="job?.status === 'cancelled'" class="hw-chat-card-muted">已停止生成。</p>

    <RequirementChecks v-if="job?.status === 'failed' && job.result?.acceptance" :report="job.result.acceptance" />
    <div
      v-if="failedArtifact && (failedArtifact.design || failedArtifact.issues)"
      class="hw-chat-card-attachment"
    >
      <p>已保留失败前的设计草稿（未通过器件/网络校验，不可直接下单）：</p>
      <div class="hw-chat-card-attachment-actions">
        <button
          v-if="failedArtifact.design"
          type="button"
          class="hw-chat-card-btn is-ghost"
          :disabled="Boolean(downloadingAttempt)"
          @click="downloadAttempt('design')"
        >
          {{
            downloadingAttempt === "design"
              ? "下载中…"
              : `下载 ${failedArtifact.design.filename}`
          }}
        </button>
        <button
          v-if="failedArtifact.issues"
          type="button"
          class="hw-chat-card-btn is-ghost"
          :disabled="Boolean(downloadingAttempt)"
          @click="downloadAttempt('issues')"
        >
          {{ downloadingAttempt === "issues" ? "下载中…" : "下载未解决清单" }}
        </button>
      </div>
    </div>

    <div v-if="diagnosticBase" class="hw-chat-card-attempts">
      <strong>{{ reviewDraft ? "草稿仅供核对，禁止投板。" : "最佳草稿未通过工程检查，仅供诊断，禁止投板。" }}</strong>
      <a :href="diagnosticBase + '/schematic.svg'" target="_blank" rel="noopener">查看原理图</a>
      <a :href="diagnosticBase + '/pcb.png'" target="_blank" rel="noopener">查看 PCB</a>
      <a :href="diagnosticBase + '/project.zip'" download>下载 KiCad 草稿</a>
      <a :href="diagnosticBase + '/drc.rpt'" download>下载 DRC 报告</a>
    </div>

    <template v-if="design">
      <div class="hw-chat-card-done">
        <span class="hw-chat-card-done-icon" aria-hidden="true">✓</span>
        <div class="hw-chat-card-done-copy">
          <strong>已生成 v{{ design.revision }}</strong>
          <span>
            {{ running ? "正在生成新版本，完成后会自动更新" : doneSummary }}
          </span>
        </div>
        <router-link
          v-if="workspaceLink"
          class="hw-chat-card-btn is-primary"
          :to="workspaceLink"
        >
          去硬件设计查看
        </router-link>
      </div>

      <div v-if="metrics.length" class="hw-chat-card-metrics">
        <span v-for="metric in metrics" :key="metric.label">
          <small>{{ metric.label }}</small>
          <strong>{{ metric.value }}</strong>
        </span>
      </div>

      <HardwareQualityReport v-if="quality" :quality="quality" />
      <template v-if="hasPreview">
        <div v-if="attempts.length" class="hw-chat-card-attempts">
          <span v-for="attempt in attempts" :key="attempt.round" class="hw-chat-card-attempt">
            第 {{ attempt.round }} 轮 · {{ attempt.action }}
            <template v-if="attempt.drcErrors !== undefined"> · DRC {{ attempt.drcErrors }}</template>
          </span>
        </div>

        <div class="hw-chat-card-tabs">
          <button type="button" :class="{ active: tab === 'pcb' }" @click="tab = 'pcb'">PCB</button>
          <button type="button" :class="{ active: tab === 'schematic' }" @click="tab = 'schematic'">
            原理图
          </button>
          <span class="hw-chat-card-tabs-meta">{{ design.description || "AI 生成草稿" }}</span>
        </div>

        <SchematicHint v-if="tab === 'schematic'" :sheets="quality?.schematic?.sheets" />
        <div class="hw-chat-card-stage" :class="{ schematic: tab === 'schematic' }">
          <img
            v-if="tab === 'pcb' && pcbSrc"
            :src="pcbSrc"
            alt="KiCad PCB 渲染图"
            loading="lazy"
          />
          <img
            v-else-if="tab === 'schematic' && schematicSrc"
            :src="schematicSrc"
            alt="KiCad 原理图"
            loading="lazy"
          />
        </div>
      </template>

      <p v-else class="hw-chat-card-muted">
        预览图暂不可用，可以在硬件设计里查看完整结果和产物。
      </p>

      <p class="hw-chat-card-hint">
        KiCad 工程、Gerber、DRC 报告和重新生成都在「硬件设计」里操作。
      </p>
    </template>

    <template v-else-if="!running && !loading">
      <p class="hw-chat-card-muted">
        还没有生成结果（上一轮可能是 ERC/DRC 未通过或被停止）。请到「硬件设计」里生成，或查看历史版本。
      </p>
      <footer class="hw-chat-card-actions">
        <router-link
          v-if="workspaceLink"
          class="hw-chat-card-btn is-primary"
          :to="workspaceLink"
        >
          去硬件设计
        </router-link>
      </footer>
    </template>
  </section>
</template>

<style scoped>
.hw-chat-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 10px 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
  color: var(--text);
}

.hw-chat-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.hw-chat-card-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.hw-chat-card-kicker {
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.hw-chat-card-title strong {
  font-size: 14px;
}

.hw-chat-card-rev {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-muted);
  font-size: 10px;
}

.hw-chat-card-status {
  flex: none;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-secondary);
}

.hw-chat-card-status.is-running {
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
  color: var(--accent);
}

.hw-chat-card-status.is-done {
  border-color: color-mix(in srgb, var(--success) 35%, var(--border));
  color: var(--success);
}

.hw-chat-card-status.is-failed {
  border-color: color-mix(in srgb, var(--danger) 35%, var(--border));
  color: var(--danger);
}

.hw-chat-card-status.is-muted {
  color: var(--text-muted);
}

.hw-chat-card-logs {
  flex: none;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  font-size: 12px;
}

.hw-chat-card-logs-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  color: var(--text-secondary);
  font-weight: 600;
  cursor: pointer;
  list-style: none;
}

.hw-chat-card-logs-head::-webkit-details-marker {
  display: none;
}

.hw-chat-card-logs-head::before {
  content: "▸";
  color: var(--text-muted);
  font-size: 10px;
  transition: transform 0.15s;
}

.hw-chat-card-logs[open] > .hw-chat-card-logs-head::before {
  transform: rotate(90deg);
}

.hw-chat-card-logs-head em {
  font-style: normal;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
}

.hw-chat-card-logs-live {
  margin-left: auto;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
  color: var(--accent);
  font-size: 10px;
  font-weight: 600;
}

.hw-chat-card-logs-body {
  max-height: 180px;
  overflow: auto;
  padding: 6px 10px 8px;
  border-top: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.55;
}

.hw-chat-card-logs-body p {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 1px 0;
}

.hw-chat-card-logs-body time {
  flex: none;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.hw-chat-card-logs-body p span {
  color: var(--text-secondary);
  word-break: break-word;
}

.hw-chat-card-logs-body p.is-error span {
  color: var(--danger);
}

.hw-chat-card-progress {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
}

.hw-chat-card-progress-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.hw-chat-card-progress-copy strong {
  font-size: 12px;
}

.hw-chat-card-progress-copy span {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.hw-chat-card-spinner {
  width: 14px;
  height: 14px;
  flex: none;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: hw-chat-spin 0.8s linear infinite;
}

@keyframes hw-chat-spin {
  to {
    transform: rotate(360deg);
  }
}

.hw-chat-card-error {
  margin: 0;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  border-radius: 8px;
  color: var(--danger);
  background: var(--danger-light);
  font-size: 12px;
  white-space: pre-wrap;
}

.hw-chat-card-attachment {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: var(--surface-2, transparent);
}

.hw-chat-card-attachment > strong {
  font-size: 13px;
  font-weight: 600;
}

.hw-chat-card-attachment > ul {
  margin: 0;
  padding-inline-start: 1.4em;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.hw-chat-card-attachment li + li {
  margin-top: 4px;
}

.hw-chat-card-attachment li::marker {
  color: var(--text-muted);
}

.hw-chat-card-attachment p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.hw-chat-card-attachment-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.hw-chat-card-muted {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.hw-chat-card-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 11px;
}

.hw-chat-card-warn {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 0;
  padding: 7px 9px;
  border: 1px solid color-mix(in srgb, var(--warning) 32%, var(--border));
  border-radius: 8px;
  background: var(--warning-light);
  color: color-mix(in srgb, var(--warning) 65%, var(--text));
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.5;
}

.hw-chat-card-warn-icon {
  flex: none;
  color: var(--warning);
  font-size: 12px;
  line-height: 1.5;
}

.hw-chat-card-done {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--success) 28%, var(--border));
  border-radius: 9px;
  background: var(--success-light);
}

.hw-chat-card-done-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 50%;
  background: var(--success);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
}

.hw-chat-card-done-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.hw-chat-card-done-copy strong {
  font-size: 12.5px;
}

.hw-chat-card-done-copy span {
  color: var(--text-secondary);
  font-size: 11px;
}

.hw-chat-card-done .hw-chat-card-btn {
  margin-left: auto;
}

.hw-chat-card-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.hw-chat-card-metrics span {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
}

.hw-chat-card-metrics small {
  color: var(--text-muted);
  font-size: 10px;
}

.hw-chat-card-metrics strong {
  font-size: 11.5px;
}

.hw-chat-card-attempts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.hw-chat-card-attempt {
  padding: 2px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-muted);
  font-size: 10px;
}

.hw-chat-card-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
}

.hw-chat-card-tabs button {
  min-height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}

.hw-chat-card-tabs button:hover {
  color: var(--accent);
}

.hw-chat-card-tabs button.active {
  background: var(--accent);
  color: #fff;
}

.hw-chat-card-tabs-meta {
  margin-left: auto;
  padding-right: 6px;
  color: var(--text-muted);
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hw-chat-card-stage {
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: #fff;
}

.hw-chat-card-stage.schematic {
  max-height: 360px;
  overflow: auto;
}

.hw-chat-card-stage.schematic img {
  max-height: none;
}

.hw-chat-card-stage img {
  display: block;
  width: 100%;
  height: auto;
  max-height: 360px;
  object-fit: contain;
  background: #fff;
}

.hw-chat-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  flex-direction: row-reverse;
}

.hw-chat-card-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s, color 0.2s, transform 0.15s;
}


.hw-chat-card-btn.is-primary {
  border: 1px solid var(--text);
  background: var(--text);
  color: var(--bg);
}

.hw-chat-card-btn.is-primary:hover:not(:disabled) {
  opacity: 0.86;
}

.hw-chat-card-btn.is-ghost {
  border-color: var(--border);
  background: transparent;
  color: var(--text-secondary);
}

.hw-chat-card-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
