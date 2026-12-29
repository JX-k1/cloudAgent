<script setup lang="ts">
import RequirementChecks from "./RequirementChecks.vue";
import { confirmAction } from "@/utils/confirm";
import SchematicHint from "@/components/hardware/SchematicHint.vue";
import HardwareQualityReport from "@/components/hardware/HardwareQualityReport.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  getKicadEnv,
  getKicadPreview,
  saveKicadPreview,
  type KicadAttempt,
  type KicadAutoResult,
  type KicadEnvReport,
} from "@/api/kicadPreview";
import {
  getDesignRecords, askDesignQuestion, type DesignRecord,
  cancelHardwareJob,
  createHardwareJob,
  downloadJobAttemptArtifact,
  getHardwareCard,
  getHardwareJobLogs,
  getHardwareUsage,
  getHardwareProject,
  type HardwareJobAttemptKind,
  type HardwareJobLog,
  type HardwareJobView,
  type HardwareUsage,
} from "@/api/hardware";
import { errMsg } from "@/api/client";
import ModelSwitcher from "@/components/ModelSwitcher.vue";
import { useModelStore } from "@/stores/models";
import {
  formatLogTime,
  isJobRunning,
  isPendingDraft,
  pendingNotes,
  jobTimestamp,
  mergeJobLogs,
  shouldRestorePreviewJob,
} from "@/utils/hardwareJob";

const props = defineProps<{
  projectId: number;
  prompt?: string | null;
  previewId?: string | null;
  designId?: number;
  revision?: number;
  readonly?: boolean;
}>();
const emit = defineEmits<{ viewVersion: [id: number]; saved: [design: { id: number; revision: number }] }>();

type Tab = "schematic" | "pcb" | "files";

const loading = ref(false);
const error = ref("");
const result = ref<KicadAutoResult | null>(null);
const tab = ref<Tab>("schematic");
const saving = ref(false);
const savedRevision = ref<number | null>(null);
const saveError = ref("");
/** 保存版本前先让用户填一句备注（选填），留空则回退到自动摘要 */
const saveDialogOpen = ref(false);
const noteDraft = ref("");
const localPrompt = ref("");
const promptText = ref("");
const components = ref<{ ref: string; value: string }[]>([]);
function readParts(raw: unknown) {
  try {
    const spec = typeof raw === "string" ? JSON.parse(raw) : raw;
    const parts = (spec as { summary?: { parts?: unknown } })?.summary?.parts;
    components.value = Array.isArray(parts) ? parts.filter(p => typeof p?.ref === "string") : [];
  } catch {
    components.value = [];
  }
}

function insertPart(event: Event) {
  const select = event.target as HTMLSelectElement;
  const part = components.value[Number(select.value)];
  if (part) command.value = (command.value + " " + part.ref + " " + (part.value || "") + " ").trimStart().slice(0, 2000);
  select.value = "";
}

const savedPreviewId = ref<string | null>(null);
const usage = ref<HardwareUsage | null>(null);
/** 用户选择的硬件设计模型（与对话页共用同一份服务端偏好） */
const modelStore = useModelStore();
/** 生成任务：状态落库，切换页面/刷新后可以恢复进度 */
const job = ref<HardwareJobView | null>(null);
const otherPreview = ref<HardwareJobView | null>(null);
/** 生成过程日志（阶段切换、每轮 ERC/DRC、Traceforge / kicad-cli 输出） */
const logs = ref<HardwareJobLog[]>([]);
const logCursor = ref(0);
const logOpen = ref(true);
const logBox = ref<HTMLElement | null>(null);
/** 「KiCad 设计」结果区：生成成功后把视野带到这里 */
const designSection = ref<HTMLElement | null>(null);

const POLL_MS = 2000;
const PHASE_LABELS: Record<string, string> = {
  queued: "排队中，等待执行",
  running: "正在生成…",
  spec: "正在解析需求，生成 design.yaml",
  compile: "正在编译 KiCad 工程，跑 ERC/DRC",
  repair: "ERC/DRC 未通过，正在自动修复",
  save: "正在保存版本",
  done: "已完成",
  failed: "生成失败",
  cancelled: "已停止",
};
const running = computed(() => isJobRunning(job.value));
/** 校验失败时服务端留下的设计草稿/未解决清单（不可下单，只供查看/接续） */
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

const phaseText = computed(() => {
  const item = job.value;
  if (!item) return "正在生成…";
  const key = item.phase || item.status;
  return PHASE_LABELS[key] || key;
});

let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
let pollFailures = 0;

function clearTimer() {
  if (timer) clearTimeout(timer);
  timer = null;
}

function schedule() {
  clearTimer();
  if (stopped) return;
  timer = setTimeout(() => void poll(), POLL_MS);
}

function resetLogs() {
  logs.value = [];
  logCursor.value = 0;
}

function scrollLogsToEnd() {
  void nextTick(() => {
    const box = logBox.value;
    if (box) box.scrollTop = box.scrollHeight;
  });
}

function scrollToDesign() {
  void nextTick(() => {
    const section = designSection.value;
    const canvas = section?.parentElement;
    if (canvas && section) {
      const offset = section.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
      canvas.scrollTo({ top: canvas.scrollTop + offset - 8, behavior: "smooth" });
    }
  });
}

function appendLogs(list: HardwareJobLog[]) {
  if (!list.length) return;
  // 去重 + 只保留最近 300 行，避免长时间停留页面把内存堆满
  const merged = mergeJobLogs(logs.value, list);
  logs.value = merged.logs;
  logCursor.value = merged.cursor;
  scrollLogsToEnd();
}

async function refreshSavedDesign(scroll: boolean) {
  // 对话卡片发起的正式生成/修改会自己保存版本，这里刷新到最新版本
  drawer.value = null;
  const detail = await loadProject();
  if (!detail?.design) error.value = "新版本已保存，请刷新页面加载";
  if (detail?.design) {
    savedRevision.value = detail.design.revision;
    effectiveRequirement.value = "";
    records.value = [];
    emit("saved", {
      id: detail.design.id,
      revision: detail.design.revision,
    });
  }
  tab.value = "schematic";
  void loadUsage();
  if (preview.value && scroll) scrollToDesign();
}

async function applyFinishedJob(
  next: HardwareJobView,
  options: { scroll?: boolean } = {},
) {
  if (next.status === "succeeded" || isPendingDraft(next)) {
    if (next.kind !== "preview" && !isPendingDraft(next)) {
      await refreshSavedDesign(options.scroll !== false);
      return;
    }
    const previewId = next.result?.previewId;
    if (previewId) {
      await loadPreview(previewId, {
        model: next.result?.model,
        attempts: next.result?.attempts,
        degraded: next.result?.degraded,
        warning: next.result?.warning ?? undefined,
        usage: next.result?.usage
          ? {
              inputTokens: Number(next.result.usage.inputTokens ?? 0),
              outputTokens: Number(next.result.usage.outputTokens ?? 0),
              totalTokens: Number(next.result.usage.totalTokens ?? 0),
            }
          : undefined,
      });
      tab.value = "schematic";
    } else {
      error.value = "生成完成但没有拿到预览结果，请重试";
    }
    savedRevision.value = null;
    // 没有预览就没有可看的设计，别把用户滚到一个空区块
    if (preview.value && options.scroll !== false) scrollToDesign();
  } else if (next.status === "failed") {
    if (next.instruction && !command.value) command.value = next.instruction;
    error.value = next.error || next.result?.error || "生成失败，请重试";
    if (next.result?.degraded && next.result.previewId) {
      await loadPreview(next.result.previewId, { attempts: next.result.attempts, degraded: true });
      tab.value = "schematic";
    }
  } else if (next.status === "cancelled") {
    // 取消后保留已有预览，不报错
  }
  void loadUsage();
}

async function poll() {
  const current = job.value;
  if (!current || stopped) return;
  if (current.status !== "queued" && current.status !== "running") return;
  try {
    // 一次请求同时拿任务状态与增量日志：日志会持续写入，页面跟着滚动
    const { job: next, logs: fresh } = await getHardwareJobLogs(
      current.id,
      logCursor.value,
    );
    pollFailures = 0;
    job.value = next;
    appendLogs(fresh);
    if (next.status === "queued" || next.status === "running") {
      schedule();
      return;
    }
    await applyFinishedJob(next, { scroll: true });
  } catch (err) {
    pollFailures += 1;
    error.value = errMsg(err);
    // 连续失败就停下，避免网络断开时无限轮询
    if (pollFailures < 5) schedule();
  }
}

/** 页面重新进入时恢复生成状态：任务还在跑就继续轮询，刚生成完就展示结果 */
async function resumeJob() {
  try {
    const card = await getHardwareCard(props.projectId);
    // 对话卡片发起的正式生成（generate/revise）和本页发起的预览（preview）
    // 都可能在后台跑，取最近的一条来判断要不要恢复
    const candidates = [card.previewJob, card.job]
      .filter((item): item is HardwareJobView => Boolean(item))
      .sort(
        (left, right) =>
          jobTimestamp(right.updatedAt || right.createdAt) -
          jobTimestamp(left.updatedAt || left.createdAt),
      );
    const latest = candidates[0];
    if (!latest || stopped || loading.value || job.value) return;
    if (!shouldRestorePreviewJob(latest, card.design)) return;
    if (!shouldRestorePreviewJob(latest, card.design, defaultPrompt.value)) {
      otherPreview.value = latest;
      return;
    }
    if (isJobRunning(latest) && latest.previewPrompt) promptText.value = latest.previewPrompt;
    job.value = latest;
    logOpen.value = isJobRunning(latest);
    // 恢复这个任务已经产生的日志（历史生成的日志也留在这里，方便回看失败原因）
    try {
      const { logs: history } = await getHardwareJobLogs(latest.id, 0);
      if (stopped || job.value?.id !== latest.id) return;
      resetLogs();
      appendLogs(history);
    } catch {
      // 日志读取失败不影响生成状态恢复
    }
    if (stopped || job.value?.id !== latest.id) return;
    if (isJobRunning(latest)) {
      schedule();
      return;
    }
    // 进页面时回放「已经完成」的任务不再自动滚动：用户刚打开页面，位置交给他自己
    if (latest.status === "succeeded" && latest.designId && latest.designId === props.designId) return;
    if (latest.status === "succeeded" || (latest.status === "failed" && latest.result?.degraded)) await applyFinishedJob(latest, { scroll: false });
    else if (latest.status === "failed") {
      if (latest.instruction && !command.value) command.value = latest.instruction;
      error.value = latest.error || "上一次生成失败，可以重新生成";
    }
  } catch {
    // 恢复失败不影响页面其他功能
  }
}

async function viewOtherPreview() {
  const previous = otherPreview.value;
  if (!previous || loading.value || running.value) return;
  loading.value = true;
  try {
    job.value = previous;
    otherPreview.value = null;
    await applyFinishedJob(previous, { scroll: false });
  } finally {
    loading.value = false;
  }
}

function formatTokens(value: number | null | undefined): string {
  return Number(value || 0).toLocaleString("zh-CN");
}

async function loadUsage(): Promise<void> {
  try {
    usage.value = await getHardwareUsage();
  } catch {
    // 用量读取失败不影响生成
  }
}

const preview = computed(() => result.value?.preview ?? null);
const alreadySaved = computed(() => result.value?.model === "saved");
const files = computed(() => {
  const item = preview.value;
  if (!item) return [];
  const manufacturing = item.ok && /\/gerber\.zip$/.test(item.files.gerber || "")
    ? item.files.gerber.slice(0, -"gerber.zip".length) : "";
  return [
    { label: "KiCad 工程", note: "包含原理图、PCB、工程文件", ext: "ZIP", href: item.files.project, primary: false },
    { label: "Gerber", note: "制造文件", ext: "ZIP", href: item.ok ? item.files.gerber : "", primary: false },
    { label: "物料清单 BOM", note: "元件型号、封装及数量", ext: "CSV", href: manufacturing && manufacturing + "bom.csv", primary: false },
    { label: "贴片坐标 CPL", note: "Pick & Place · 毫米", ext: "CSV", href: manufacturing && manufacturing + "positions.csv", primary: false },
    { label: "网表", note: "KiCad netlist", ext: "NET", href: item.files.netlist, primary: false },
    { label: "DRC 报告", note: "KiCad 设计规则检查", ext: "RPT", href: item.files.drc, primary: false },
    { label: "ERC 报告", note: "KiCad 电气规则检查", ext: "RPT", href: item.files.erc, primary: false },
    { label: "原理图", note: "矢量 SVG", ext: "SVG", href: item.files.schematic, primary: false },
    { label: "PCB 图片", note: "PNG 渲染图", ext: "PNG", href: item.files.pcb, primary: false },
  ].filter(file => file.href);
});
const defaultPrompt = computed(() =>
  (props.prompt || localPrompt.value || "").trim(),
);
const promptChanged = computed(
  () => promptText.value.trim() !== defaultPrompt.value,
);

function resetPrompt() {
  promptText.value = defaultPrompt.value;
}
const metrics = computed(() => {
  const item = preview.value;
  if (!item) return [];
  return [
    { label: "器件", value: String(item.metrics.parts) },
    { label: "板框", value: `${item.metrics.board.width}×${item.metrics.board.height}` },
    { label: "ERC", value: `${item.metrics.ercErrors} error` },
    { label: "DRC", value: `${item.metrics.drcErrors} error` },
    { label: "未连接", value: `${item.metrics.unconnected}` },
    { label: "Gerber", value: `${item.metrics.gerberFiles}` },
  ];
});

const actionLabel: Record<KicadAttempt["action"], string> = {
  initial: "初次编译",
  "enlarge-board": "扩板重试",
  reroute: "局部重布线",
  reposition: "间距修复",
  "ai-repair": "AI 修复 Spec",
  "compile-error": "编译失败",
};

async function loadPreview(
  id: string,
  meta?: {
    model?: string | null;
    usage?: KicadAutoResult["usage"];
    attempts?: KicadAttempt[];
    degraded?: boolean;
    warning?: string;
  },
) {
  try {
    const preview = await getKicadPreview(id);
    if (stopped || (!meta && job.value?.status === "succeeded" &&
        (job.value.kind === "preview" || job.value.result?.pendingReview) && result.value)) return;
    result.value = {
      ok: preview.ok,
      preview,
      yaml: "",
      model: meta?.model || "saved",
      usage: meta?.usage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      attempts: meta?.attempts ?? [],
      ...(meta?.degraded ? { degraded: true, warning: meta.warning } : {}),
    };
    savedRevision.value = null;
  } catch {
    // Keep the empty state; the user can regenerate.
  }
}

async function loadProject() {
  try {
    const detail = await getHardwareProject(props.projectId);
    if (stopped) return null;
    const raw =
      detail.project.source_prompt || detail.project.description || "";
    localPrompt.value = raw.trim();
    if (!promptText.value.trim()) promptText.value = localPrompt.value;
    readParts(detail.design?.spec_json);
    if (savedPreviewId.value !== detail.design?.kicad_preview_id) result.value = null;
    savedPreviewId.value = detail.design?.kicad_preview_id || null;
    if (savedPreviewId.value) {
      await loadPreview(savedPreviewId.value);
      if (!result.value && !stopped) error.value = "当前版本预览暂时不可用，请刷新或查看已归档的工程文件";
    }
    return detail;
  } catch {
    // Anonymous/expired sessions keep the fallback prompt.
    return null;
  }
}

watch(
  [() => props.projectId, () => props.previewId],
  ([, previewId]) => {
    clearTimer();
    job.value = null;
    resetLogs();
    if (previewId) {
      void loadPreview(previewId);
    } else {
      void loadProject().then(() => { if (!stopped && !props.readonly) return resumeJob(); });
    }
  },
  { immediate: true },
);
watch(
  [() => props.prompt, localPrompt],
  () => {
    if (!promptText.value.trim()) {
      promptText.value = (props.prompt || localPrompt.value || "").trim();
    }
  },
  { immediate: true },
);

async function refreshOnFocus() {
  if (props.readonly || busy.value || unsaved.value || stopped) return;
  try {
    const card = await getHardwareCard(props.projectId);
    if (stopped || busy.value || unsaved.value || props.readonly) return;
    if (card.design && card.design.id !== props.designId) {
      drawer.value = null;
      answer.value = "";
      job.value = null;
      resetLogs();
      await refreshSavedDesign(false);
    }
    if (!busy.value && isJobRunning(card.job)) {
      job.value = null;
      await resumeJob();
    }
  } catch {
    // 提交时服务端还会再次校验基础版本。
  }
}

onMounted(() => {
  window.addEventListener("focus", refreshOnFocus);
  void loadUsage();
  void checkKicadEnv();
});

onBeforeUnmount(() => {
  window.removeEventListener("focus", refreshOnFocus);
  stopped = true;
  clearTimer();
});

// 指令框会随回答、日志和窄屏换行改变高度，画布末尾和抽屉同步避让。
const collapsed = ref(false);
const composer = ref<HTMLElement | null>(null);
const composerHeight = ref(0);
watch(composer, (element, _, onCleanup) => {
  composerHeight.value = element?.offsetHeight ?? 0;
  if (!element) return;
  const observer = new ResizeObserver(() => {
    composerHeight.value = element.offsetHeight;
  });
  observer.observe(element, { box: "border-box" });
  onCleanup(() => observer.disconnect());
}, { flush: "post" });

const drawer = ref<"records" | "requirements" | null>(null);
const records = ref<DesignRecord[]>([]);
const effectiveRequirement = ref("");
const recordError = ref("");
const command = ref("");
const answer = ref("");
const asking = ref(false);
const mode = ref<"modify" | "ask">("modify");
const busy = computed(() => running.value || loading.value || saving.value || asking.value);
const unsaved = computed(() => !!preview.value?.ok && !alreadySaved.value);

async function toggleDrawer(next: "records" | "requirements") {
  drawer.value = drawer.value === next ? null : next;
  if (!drawer.value || !props.designId) return;
  recordError.value = "";
  try {
    const data = await getDesignRecords(props.projectId);
    if (data.designId !== props.designId) throw new Error("设计已更新，请刷新页面");
    records.value = data.records;
    effectiveRequirement.value = data.requirement;
  } catch (err) {
    recordError.value = errMsg(err);
  }
}

async function submitCommand() {
  const instruction = command.value.trim();
  if (props.readonly || !props.designId || busy.value || !instruction || unsaved.value) return;
  const modelConfigId = modelStore.optionsFor("hardware")?.selectedModelConfigId;
  if (mode.value === "modify" && envIssue.value) return;
  drawer.value = null;
  error.value = "";
  answer.value = "";
  try {
    if (mode.value === "ask") {
      asking.value = true;
      answer.value = await askDesignQuestion(props.projectId, instruction, props.designId, modelConfigId);
      void loadUsage();
    } else {
      loading.value = true;
      const created = await createHardwareJob(props.projectId, {
        kind: "revise", instruction, baseDesignId: props.designId, modelConfigId,
      });
      if (stopped) return;
      job.value = created;
      otherPreview.value = null;
      resetLogs();
      logOpen.value = false;
      schedule();
    }
    command.value = "";
    records.value = [];
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    asking.value = loading.value = false;
  }
}

async function run() {
  if (props.readonly || busy.value || !promptText.value.trim()) return;
  const prompt = promptText.value.trim();
  const projectPrompt = defaultPrompt.value;
  const confirmOverride = prompt !== projectPrompt;
  if (confirmOverride && !(await confirmAction(
    "本次预览将使用修改后的需求，项目原文保持不变。\n\n项目需求\n" + projectPrompt +
    "\n\n本次需求\n" + prompt + "\n\n确认按本次需求生成？",
    { title: "确认生成预览", confirmText: "按本次需求生成" },
  ))) return;
  loading.value = true;
  error.value = "";
  savedRevision.value = null;
  saveError.value = "";
  try {
    // 生成走任务队列：任务状态落库，离开页面再回来还能接着看进度
    // 显式带上当前选择的模型 ID：即使偏好保存还没完成，也不会用错模型
    const created = await createHardwareJob(props.projectId, {
      kind: "preview",
      prompt, projectPrompt, confirmOverride,
      modelConfigId:
        modelStore.optionsFor("hardware")?.selectedModelConfigId ?? undefined,
    });
    if (stopped) return;
    otherPreview.value = null;
    job.value = created;
    error.value = "";
    tab.value = "schematic";
    resetLogs();
    logOpen.value = true;
    schedule();
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loading.value = false;
  }
}

async function cancel() {
  const item = job.value;
  if (!item || !running.value) return;
  try {
    await cancelHardwareJob(item.id);
    clearTimer();
    if (item.instruction && !command.value) command.value = item.instruction;
    job.value = { ...item, status: "cancelled", phase: "cancelled" };
  } catch (err) {
    error.value = errMsg(err);
  }
}

/** 部署自检：容器里没有 python/kicad-cli 时提前提示，而不是等生成失败 */
const envIssue = ref<KicadEnvReport | null>(null);

async function checkKicadEnv(deep = false) {
  try {
    const { env } = await getKicadEnv(deep);
    envIssue.value = env.ready ? null : env;
  } catch {
    // 自检接口不可用（老版本后端）时不打扰用户
  }
}

async function save() {
  const item = preview.value;
  if (props.readonly || !item || saving.value) return;
  saving.value = true;
  saveError.value = "";
  try {
    const design = await saveKicadPreview(item.id, {
      projectId: props.projectId,
      model: result.value?.model,
      usage: result.value?.usage,
      description: noteDraft.value.trim(),
    });
    savedRevision.value = design.revision;
    savedPreviewId.value = item.id;
    saveDialogOpen.value = false;
    noteDraft.value = "";
    if (result.value) result.value.model = "saved";
    emit("saved", design);
    void getHardwareProject(props.projectId).then(detail => readParts(detail.design?.spec_json)).catch(() => {});
  } catch (err) {
    saveError.value = errMsg(err);
  } finally {
    saving.value = false;
    void loadUsage();
  }
}

/** 自动摘要：备注留空时后端会写入同一句，这里提前展示给用户看 */
const autoDescription = computed(() => {
  const item = preview.value;
  if (!item) return "";
  const board = item.metrics.board;
  return `KiCad AI · ${item.metrics.parts} 器件 · ${board.width}×${board.height}`;
});

function openSaveDialog() {
  if (props.readonly || !preview.value || saving.value) return;
  saveError.value = "";
  noteDraft.value = "";
  saveDialogOpen.value = true;
}

function closeSaveDialog() {
  if (saving.value) return;
  saveDialogOpen.value = false;
}
</script>

<template>
  <div class="hw-kicad-panel" :style="{ '--composer-height': composerHeight + 'px' }">
    <div class="design-viewport">
    <div class="design-scroll">
    <div class="hw-kicad-disclaimer" role="note">
      <span class="hw-kicad-disclaimer-icon" aria-hidden="true">⚠</span>
      <div class="hw-kicad-disclaimer-copy">
        <strong>AI 生成结果不可直接投产！
          自动生成的原理图与 PCB 只是起步草稿，请工程师在 KiCad 中复核器件封装、供电与布线、
          板厂工艺（孔径 / 间距 / 阻抗），确认后再打样或下单。
        </strong>
      </div>
    </div>

    <div v-if="envIssue" class="hw-kicad-env-warning" role="alert">
      <div class="hw-kicad-env-warning-head">
        <strong>当前部署缺少硬件生成环境</strong>
        <span>在容器里找不到 Python 生成环境 / generate.py / kicad-cli，点「开始生成」会直接失败。</span>
      </div>
      <ul>
        <li v-for="hint in envIssue.hints" :key="hint">{{ hint }}</li>
      </ul>
      <div class="hw-kicad-env-warning-foot">
        <span>
          缺失：{{ envIssue.missing.join("、") }}；详见 docs/kicad-server-deployment.md，
          或访问 <code>/api/kicad-preview/env?deep=1</code> 查看自检结果。
        </span>
        <button type="button" @click="checkKicadEnv(true)">重新检测</button>
      </div>
    </div>



    <section ref="designSection" class="hw-kicad-design">
      <div class="hw-kicad-toolbar">
        <div class="hw-kicad-toolbar-title">
          <div class="hw-kicad-toolbar-heading">
            <strong>KiCad 设计</strong>
            <span v-if="preview?.ok && !alreadySaved" class="hw-kicad-unsaved">未保存</span>
          </div>
          <span>自动编译 · 扩板 · AI 修复</span>
        </div>
      </div>

      <!-- 生成成功后最该点的动作：保存版本。放在预览正上方，主色大按钮 + 未保存提示 -->
      <div v-if="!readonly && preview?.ok && !alreadySaved" class="hw-kicad-save-cta">
        <div class="hw-kicad-save-cta-copy">
          <strong>预览已生成，还没有保存成版本</strong>
          <span>保存后才会写入版本历史，可导出制造文件、对比历史版本、发送到本地 KiCad 继续细化。</span>
        </div>
        <button
          class="hw-kicad-save-btn"
          type="button"
          :disabled="saving"
          @click="openSaveDialog"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
            <path d="M8 3v6h8V3M8 21v-7h8v7" />
          </svg>
          {{ saving ? "保存中..." : "保存版本" }}
        </button>
      </div>

      <div v-if="saveError" class="hw-kicad-error">{{ saveError }}</div>
      <div v-else-if="savedRevision" class="hw-kicad-saved">
        已保存为 v{{ savedRevision }}，当前版本已切换。
      </div>

    <template v-if="preview">
      <div v-if="!preview.ok || result?.degraded" class="hw-kicad-degraded" role="alert">
        <strong>{{ preview.pendingReview && preview.quality?.status === "review" ? "需求参数待确认，仅供诊断" : "工程检查未通过，仅供诊断" }}</strong>
        <span>{{ result?.warning || pendingNotes(preview.warnings).join("；") || preview.warnings[0] || "禁止投板，请根据报告修正设计。" }}</span>
      </div>

      <div class="hw-kicad-chips">
        <span v-for="metric in metrics" :key="metric.label">
          <small>{{ metric.label }}</small>
          <strong>{{ metric.value }}</strong>
        </span>
      </div>

      <HardwareQualityReport v-if="preview.quality" :quality="preview.quality" :href="preview.files.quality" />
      <div class="hw-kicad-attempts">
        <span
          v-for="attempt in result?.attempts || []"
          :key="attempt.round"
          class="hw-kicad-attempt"
          :class="{ ok: attempt.ok, bad: attempt.ok === false }"
        >
          第 {{ attempt.round }} 轮 · {{ actionLabel[attempt.action] }}
          <template v-if="attempt.previewId === preview.id"> · 当前版本</template>
          <template v-if="attempt.score != null"> · {{ attempt.score }} 分</template>
          <template v-if="attempt.board"> · {{ attempt.board }}</template>
          <template v-if="attempt.drcErrors !== undefined">
            · DRC {{ attempt.drcErrors }}
          </template>
          <template v-if="attempt.unconnected !== undefined">
            · 未连接 {{ attempt.unconnected }}
          </template>
        </span>
      </div>

      <div class="hw-kicad-tabs">
        <button type="button" :class="{ active: tab === 'schematic' }" @click="tab = 'schematic'">
          原理图
        </button>
        <button type="button" :class="{ active: tab === 'pcb' }" @click="tab = 'pcb'">PCB</button>
        <button type="button" :class="{ active: tab === 'files' }" @click="tab = 'files'">
          文件
        </button>
        <span v-if="!alreadySaved">
          {{ result?.model }} · 本次 {{ formatTokens(result?.usage.totalTokens) }} tokens
        </span>
        <span v-else>已保存版本</span>
      </div>

      <SchematicHint v-if="tab === 'schematic'" :sheets="preview.quality?.schematic?.sheets" />
      <div v-if="tab !== 'files'" class="hw-kicad-stage">
        <img
          v-if="tab === 'schematic'"
          :src="preview.files.schematic"
          alt="KiCad 原理图"
        />
        <img v-else :src="preview.files.pcb" alt="KiCad PCB" />
      </div>

      <div v-else class="hw-kicad-files">
        <a
          v-for="file in files"
          :key="file.label"
          class="hw-kicad-file"
          :class="{ 'is-primary': file.primary }"
          :href="file.href"
          download
        >
          <span class="hw-kicad-file-ext">{{ file.ext }}</span>
          <span class="hw-kicad-file-copy">
            <strong>{{ file.label }}</strong>
            <small>{{ file.note }}</small>
          </span>
          <span class="hw-kicad-file-action">下载</span>
        </a>
      </div>

      <div class="hw-kicad-footer">
        <span>AI 生成结果仅为草稿，不可直接投产；请工程师复核后再打样或下单。</span>
      </div>
    </template>

    <div v-else-if="!loading && !designId" class="hw-kicad-empty">
      <p>{{ running ? "正在生成设计，完成后将在这里显示。" : "在下方确认设计需求，生成第一版原理图和 PCB 预览。" }}</p>
    </div>
    </section>


    </div>
    <aside v-if="drawer" :key="drawer" class="design-drawer" :aria-label="drawer === 'records' ? '设计记录' : '设计需求'">
      <header><strong>{{ drawer === "records" ? "设计记录" : "设计需求" }}</strong>
        <button type="button" aria-label="关闭" @click="drawer = null">×</button>
      </header>
      <p v-if="recordError" role="alert">{{ recordError }}</p>
      <template v-if="drawer === 'records'">
        <p v-if="!records.length && !recordError">暂无记录</p>
        <article v-for="item in records" :key="item.designId + item.createdAt + item.title">
          <small>v{{ item.revision }} · {{ item.answer ? '提问' : '已保存' }} · {{ new Date(item.createdAt).toLocaleString() }}</small>
          <p>{{ item.title }}</p>
          <p v-if="item.answer">{{ item.answer }}</p>
          <button v-else-if="item.designId !== designId" type="button" @click="emit('viewVersion', item.designId)">查看版本</button>
        </article>
      </template>
      <template v-else>
        <h4>v{{ revision }} · 设计依据</h4>
        <p v-if="!recordError">{{ effectiveRequirement || "正在读取…" }}</p>
        <details><summary>项目原始需求</summary><p>{{ defaultPrompt }}</p></details>
      </template>
    </aside>
    </div>
    <section v-if="!readonly" ref="composer" class="hw-kicad-request" :class="{ collapsed }">
      <button type="button" class="composer-toggle" :aria-expanded="!collapsed"
        :aria-label="collapsed ? '展开输入框' : '收起输入框'"
        :title="collapsed ? '展开输入框' : '收起输入框'" @click="collapsed = !collapsed">
        <span v-if="collapsed">{{ running ? phaseText : asking ? '思考中…' : '展开输入框' }}</span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div v-show="!collapsed" class="composer-body">
      <div v-if="answer" class="design-answer" aria-live="polite">
        <button type="button" @click="answer = ''">收起</button>{{ answer }}
      </div>
      <details v-if="otherPreview || (job?.previewPrompt && job.previewPrompt.trim() !== promptText.trim())">
        <summary>{{ otherPreview ? '上次预览使用了不同需求，点击核对' : '当前任务与输入框需求不同，点击查看任务原文' }}</summary>
        <p style="white-space: pre-wrap">{{ (otherPreview || job)?.previewPrompt }}</p>
        <button v-if="otherPreview" type="button" :disabled="loading" @click="viewOtherPreview">查看上次任务结果</button>
      </details>

      <small v-if="running && job?.instruction" class="design-current-command">{{ job.instruction }}</small>
      <div v-if="running || loading" class="hw-kicad-loading">
        <span class="hw-spinner"></span>
        <span>{{ loading ? "正在提交生成任务..." : phaseText }}</span>
        <span class="hw-kicad-loading-hint">
          任务在后台继续执行，可以先去别的页面，回来会接着显示进度。
        </span>
        <button
          v-if="running"
          class="hw-kicad-cancel"
          type="button"
          @click="cancel"
        >
          停止
        </button>
      </div>

      <details
        v-if="logs.length"
        class="hw-kicad-logs"
        :open="logOpen"
        @toggle="logOpen = ($event.target as HTMLDetailsElement).open"
      >
        <summary class="hw-kicad-logs-head">
          <span>生成日志</span>
          <em>{{ logs.length }} 行</em>
          <span v-if="running" class="hw-kicad-logs-live">实时</span>
        </summary>
        <div ref="logBox" class="hw-kicad-logs-body" role="log" aria-live="polite">
          <p v-for="line in logs" :key="line.id" :class="{ 'is-error': /失败|错误|异常|error/i.test(line.message) }">
            <time>{{ formatLogTime(line.createdAt) }}</time>
            <span>{{ line.message }}</span>
          </p>
        </div>
      </details>

      <div v-if="error" class="hw-kicad-error">{{ error }}</div>
      <RequirementChecks v-if="job?.status === 'failed' && job.result?.acceptance" :report="job.result.acceptance" />
      <div
        v-if="failedArtifact && (failedArtifact.design || failedArtifact.issues)"
        class="hw-kicad-attachment"
      >
        <p>已保留失败前的设计草稿（未通过器件/网络校验，不可直接下单）：</p>
        <div class="hw-kicad-attachment-actions">
          <button
            v-if="failedArtifact.design"
            type="button"
            class="hw-kicad-link-btn"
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
            class="hw-kicad-link-btn"
            :disabled="Boolean(downloadingAttempt)"
            @click="downloadAttempt('issues')"
          >
            {{ downloadingAttempt === "issues" ? "下载中…" : "下载未解决清单" }}
          </button>
        </div>
      </div>

      <template v-if="designId">
        <textarea v-model="command" :readonly="busy || unsaved" class="hw-kicad-request-input"
          rows="2" maxlength="2000" aria-label="设计指令" @keydown.ctrl.enter.prevent="submitCommand"
          :placeholder="unsaved ? '请先保存当前预览' : mode === 'ask' ? '询问当前设计，例如：有哪些降本方案？' : '只需描述改动，例如：增加一个状态指示灯，其他保持不变'"/>
        <div class="design-controls">
          <strong>v{{ revision }}</strong>
          <button type="button" :aria-expanded="drawer === 'records'" @click="toggleDrawer('records')">设计记录</button>
          <button type="button" :aria-expanded="drawer === 'requirements'" @click="toggleDrawer('requirements')">设计需求</button>
          <select v-if="components.length" :disabled="busy || unsaved" aria-label="引用器件" @change="insertPart">
            <option value="" disabled selected>引用器件</option>
            <option v-for="(part, i) in components" :key="part.ref" :value="i">{{ part.ref }} · {{ part.value }}</option>
          </select>
          <select v-model="mode" :disabled="busy" aria-label="指令模式">
            <option value="modify">修改设计</option><option value="ask">仅提问</option>
          </select>
          <small>{{ mode === 'ask' ? '占用 1 次额度，不改设计' : '检查通过后自动保存新版本' }}</small>
          <button class="hw-action-btn is-primary" type="button" :disabled="busy || unsaved || !command.trim() || (mode === 'modify' && !!envIssue)" @click="submitCommand">
            {{ asking ? "思考中…" : mode === "ask" ? "提问" : "执行修改" }}
          </button>
        </div>
      </template>
      <template v-else>
      <textarea
        v-model="promptText"
        :readonly="loading || running"
        class="hw-kicad-request-input"
        rows="4"
        maxlength="10000"
        placeholder="例如：ESP32-S3 灯带控制器，60×40mm，USB-C 供电，5V/GND/DATA 输出，带 RESET/BOOT 按键"
      />

      <div class="hw-kicad-request-footer">
        <div class="hw-kicad-request-meta">
          <span>{{ promptChanged ? "本次需求已修改，提交前将核对" : "来自项目需求（上限 1 万字）" }}</span>
          <button v-if="promptChanged && !running && !loading" type="button" @click="resetPrompt">恢复项目需求</button>
          <em>{{ promptText.length }} / 10000 字</em>
        </div>
        <button
          class="hw-action-btn is-primary"
          type="button"
          :disabled="loading || running || !promptText.trim() || Boolean(envIssue)"
          :title="envIssue ? '先按上方提示补齐 KiCad 生成环境' : undefined"
          @click="run"
        >
          {{ running ? "生成中..." : loading ? "提交中..." : "开始生成" }}
        </button>
      </div>

      </template>
      <div class="hw-kicad-usage">
        <ModelSwitcher
          scope="hardware"
          label="硬件设计模型"
          compact
          :disabled="busy"
        />
        <template v-if="usage">
          <span :title="'按 AI 生成任务计次：生成失败也会占用次数（模型调用已经发生）'">
            <small>今日次数</small>
            <strong>{{ usage.used }} / {{ usage.limit > 0 ? usage.limit : "不限" }}</strong>
          </span>
          <span v-if="usage.limit > 0">
            <small>剩余</small>
            <strong>{{ usage.remaining ?? 0 }} 次</strong>
          </span>
          <span :title="'今日已消耗的 AI Token 总数（含自动修复；生成失败也已计入次数与 Token）'">
            <small>今日 Token</small>
            <strong>{{ formatTokens(usage.tokensToday) }}</strong>
          </span>
        </template>
      </div>

      </div>
    </section>

    <div v-if="saveDialogOpen" class="hw-modal-overlay" @click.self="closeSaveDialog">
      <div
        class="hw-save-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hw-save-title"
      >
        <div class="hw-modal-head">
          <div>
            <h2 id="hw-save-title">保存版本</h2>
            <span class="hw-save-meta">
              保存后写入版本历史；备注可留空，留空时自动生成摘要
            </span>
          </div>
          <button
            class="hw-modal-close"
            type="button"
            aria-label="关闭"
            @click="closeSaveDialog"
          >
            ×
          </button>
        </div>
        <div class="hw-save-body">
          <label class="hw-field-label" for="hw-save-note">
            版本备注 <span>选填 · 最多 500 字</span>
          </label>
          <textarea
            id="hw-save-note"
            v-model="noteDraft"
            class="hw-version-description"
            maxlength="500"
            placeholder="例如：第二版把麦克风换成 ECM，补了 5V 供电端子"
            @keydown.esc.prevent="closeSaveDialog"
          ></textarea>
          <div class="hw-save-meta">
            <span>{{ noteDraft.length }}/500</span>
            <span>留空则使用：{{ autoDescription }}</span>
          </div>
          <div v-if="saveError" class="hw-save-error">{{ saveError }}</div>
        </div>
        <div class="hw-save-actions">
          <button
            class="hw-action-btn"
            type="button"
            :disabled="saving"
            @click="closeSaveDialog"
          >
            取消
          </button>
          <button
            class="hw-action-btn is-primary"
            type="button"
            :disabled="saving"
            @click="save"
          >
            {{ saving ? "保存中..." : "保存版本" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.hw-kicad-panel {
  position: relative;
  isolation: isolate;
  --composer-space: calc(var(--composer-height) + 30px);
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  color: var(--text);
  background: var(--bg);
}

.hw-kicad-disclaimer {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  flex: none;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  border-radius: 10px;
  background: var(--warning-light);
  color: var(--text-secondary);
}

.hw-kicad-disclaimer-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex: none;
  margin-top: 1px;
  border-radius: 50%;
  color: var(--warning);
  font-size: 14px;
  font-weight: 700;
}

.hw-kicad-disclaimer-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.hw-kicad-disclaimer-copy strong {
  color: color-mix(in srgb, var(--warning) 70%, var(--text));
  font-size: 12.5px;
}

.hw-kicad-disclaimer-copy span {
  font-size: 11.5px;
  line-height: 1.6;
}

/* 按钮与全站一致：36px 高、9px 圆角、13px/600，主色 --accent */
.hw-kicad-panel .hw-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s, color 0.2s, transform 0.15s;
}

.hw-kicad-panel .hw-action-btn:hover:not(:disabled) {
  border-color: var(--accent);
  background: var(--accent-light);
  color: var(--accent);
}

.hw-kicad-panel .hw-action-btn.is-primary {
  border-color: transparent;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 5px 14px rgba(79, 70, 229, 0.2);
}

.hw-kicad-panel .hw-action-btn.is-primary:hover:not(:disabled) {
  border-color: transparent;
  background: var(--accent-hover);
  color: #fff;
  transform: translateY(-1px);
}

.hw-kicad-panel .hw-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.hw-kicad-toolbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  margin-bottom: 10px;
}

.hw-kicad-toolbar strong {
  display: block;
  margin-bottom: 3px;
  font-size: 15px;
}

.hw-kicad-toolbar span {
  color: var(--text-muted);
  font-size: 12px;
}

.hw-kicad-toolbar-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 3px;
}

.hw-kicad-toolbar-heading strong {
  margin-bottom: 0;
}

.hw-kicad-link {
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}

.hw-kicad-link:hover {
  text-decoration: underline;
}

.hw-kicad-loading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  font-size: 12px;
}

.hw-kicad-loading-hint {
  color: var(--text-muted);
  font-size: 11px;
}

.hw-kicad-cancel {
  margin-left: auto;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hw-kicad-cancel:hover {
  border-color: var(--danger);
  color: var(--danger);
}

.hw-kicad-logs {
  flex: none;
  margin-bottom: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-secondary);
  font-size: 12px;
}

.hw-kicad-logs-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  color: var(--text-secondary);
  font-weight: 600;
  cursor: pointer;
  list-style: none;
}

.hw-kicad-logs-head::-webkit-details-marker {
  display: none;
}

.hw-kicad-logs-head::before {
  content: "▸";
  color: var(--text-muted);
  font-size: 10px;
  transition: transform 0.15s;
}

.hw-kicad-logs[open] > .hw-kicad-logs-head::before {
  transform: rotate(90deg);
}

.hw-kicad-logs-head em {
  font-style: normal;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 400;
}

.hw-kicad-logs-live {
  margin-left: auto;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
  color: var(--accent);
  font-size: 10px;
  font-weight: 600;
}

.hw-kicad-logs-body {
  max-height: 220px;
  overflow: auto;
  margin: 0;
  padding: 6px 10px 8px;
  border-top: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.55;
}

.hw-kicad-logs-body p {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0;
  padding: 1px 0;
}

.hw-kicad-logs-body time {
  flex: none;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.hw-kicad-logs-body p span {
  color: var(--text-secondary);
  word-break: break-word;
}

.hw-kicad-logs-body p.is-error span {
  color: var(--danger);
}

.hw-kicad-error {
  flex: none;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
  border-radius: 8px;
  color: var(--danger);
  background: var(--danger-light);
  font-size: 12px;
  white-space: pre-wrap;
}

.hw-kicad-attachment {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  font-size: 12px;
}

.hw-kicad-attachment p {
  margin: 0;
  color: var(--text-muted);
}

.hw-kicad-attachment-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.hw-kicad-link-btn {
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}

.hw-kicad-link-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.hw-kicad-link-btn:disabled {
  opacity: 0.6;
  cursor: progress;
}

.hw-kicad-env-warning {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: none;
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
  border-radius: 9px;
  background: var(--warning-light);
  color: color-mix(in srgb, var(--warning) 60%, var(--text));
  font-size: 12px;
  line-height: 1.6;
}

.hw-kicad-env-warning-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.hw-kicad-env-warning-head strong {
  font-size: 12.5px;
}

.hw-kicad-env-warning ul {
  margin: 0;
  padding-left: 18px;
}

.hw-kicad-env-warning-foot {
  display: flex;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text-muted);
  font-size: 11px;
}

.hw-kicad-env-warning-foot code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--bg);
  font-size: 11px;
}

.hw-kicad-env-warning-foot button {
  margin-left: auto;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
}

.hw-kicad-env-warning-foot button:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.hw-kicad-saved {
  flex: none;
  margin-bottom: 8px;  color: var(--success);
  font-size: 12px;
}

/* 降级结果：编译/修复失败但拿到了最佳一版，必须让用户一眼看到 */
.hw-kicad-degraded {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: none;
  margin-bottom: 10px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 40%, var(--border));
  border-left: 3px solid var(--warning);
  border-radius: 10px;
  background: var(--warning-light);
}

.hw-kicad-degraded strong {
  color: var(--warning);
  font-size: 13px;
  font-weight: 700;
}

.hw-kicad-degraded span {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}

/* 生成成功后的主行动：保存版本（未保存时常驻在预览上方） */
.hw-kicad-toolbar-title .hw-kicad-unsaved {
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--warning) 45%, transparent);
  border-radius: 999px;
  background: var(--warning-light);
  color: var(--warning);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.7;
  letter-spacing: 0.02em;
}

.hw-kicad-save-cta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
  flex: none;
  margin-bottom: 12px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--border));
  border-left: 3px solid var(--accent);
  border-radius: 12px;
  background: linear-gradient(
    100deg,
    color-mix(in srgb, var(--accent) 9%, var(--bg)) 0%,
    var(--bg) 72%
  );
  animation: hw-cta-in 0.28s ease-out;
}

.hw-kicad-save-cta-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 240px;
  min-width: 0;
}

.hw-kicad-save-cta-copy strong {
  color: var(--text);
  font-size: 13.5px;
  font-weight: 700;
}

.hw-kicad-save-cta-copy span {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.hw-kicad-save-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex: none;
  height: 40px;
  padding: 0 22px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: var(--accent);
  color: #fff;
  font-family: inherit;
  font-size: 14px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--accent) 32%, transparent);
  transition: background 0.2s, transform 0.15s, box-shadow 0.2s;
}

.hw-kicad-save-btn svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.hw-kicad-save-btn:hover:not(:disabled) {
  background: var(--accent-hover);
  transform: translateY(-1px);
  box-shadow: 0 9px 22px color-mix(in srgb, var(--accent) 38%, transparent);
}

.hw-kicad-save-btn:active:not(:disabled) {
  transform: translateY(0);
}

.hw-kicad-save-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 2px;
}

.hw-kicad-save-btn:disabled {
  opacity: 0.65;
  cursor: progress;
  transform: none;
  box-shadow: none;
}

@keyframes hw-cta-in {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (max-width: 640px) {
  .hw-kicad-save-btn {
    width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .hw-kicad-save-cta {
    animation: none;
  }
  .hw-kicad-save-btn {
    transition: none;
  }
  .hw-kicad-save-btn:hover:not(:disabled) {
    transform: none;
  }
}

.hw-kicad-metrics {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 6px;
  flex: none;
  margin-bottom: 8px;
}

.hw-kicad-metrics span {
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-secondary);
}

.hw-kicad-metrics small {
  display: block;
  margin-bottom: 2px;
  color: var(--text-muted);
  font-size: 10px;
}

.hw-kicad-metrics strong {
  font-size: 13px;
}

.hw-kicad-attempts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  flex: none;
  margin-bottom: 8px;
}

.hw-kicad-attempt {
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--text-muted);
  background: var(--bg-secondary);
  font-size: 10px;
}

.hw-kicad-attempt.ok {
  border-color: color-mix(in srgb, var(--success) 30%, var(--border));
  color: var(--success);
}

.hw-kicad-attempt.bad {
  border-color: color-mix(in srgb, var(--danger) 30%, var(--border));
  color: var(--danger);
}

.hw-kicad-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  margin-bottom: 8px;
  padding: 3px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-secondary);
}

.hw-kicad-tabs button {
  min-height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  color: var(--text-secondary);
  background: transparent;
  font-family: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.2s, color 0.2s;
}

.hw-kicad-tabs button:hover {
  color: var(--accent);
}

.hw-kicad-tabs button.active {
  color: #fff;
  background: var(--accent);
}

.hw-kicad-tabs span {
  margin-left: auto;
  padding-right: 8px;
  color: var(--text-muted);
  font-size: 10px;
}

.hw-kicad-stage {
  flex: 1 1 auto;
  min-height: 280px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fff;
}

.hw-kicad-stage img {
  display: block;
  width: 100%;
  height: auto;
}

.hw-kicad-downloads {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  flex: none;
  padding: 9px 2px 0;
  font-size: 12px;
}

.hw-kicad-downloads a {
  color: var(--accent);
  text-decoration: none;
}

.hw-kicad-empty {
  flex: 1;
  padding: 10px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.hw-kicad-empty p {
  margin: 0 0 4px;
}

@media (max-width: 1100px) {
  .hw-kicad-metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.hw-kicad-toolbar {
  align-items: center;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.hw-kicad-toolbar-title strong {
  font-size: 16px;
}

.hw-kicad-toolbar-title span {
  font-size: 11px;
}

.hw-kicad-usage {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: none;
}

.hw-kicad-usage span {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg);
}

.hw-kicad-usage small {
  color: var(--text-muted);
  font-size: 10px;
}

.hw-kicad-usage strong {
  font-size: 11.5px;
  font-weight: 600;
}

.hw-kicad-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  flex: none;
  margin-bottom: 8px;
}

.hw-kicad-chips span {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-secondary);
}

.hw-kicad-chips small {
  color: var(--text-muted);
  font-size: 10px;
}

.hw-kicad-chips strong {
  font-size: 12px;
}

.hw-kicad-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  flex: none;
  padding: 8px 2px 2px;
  color: var(--text-muted);
  font-size: 11px;
}

.hw-kicad-footer a {
  color: var(--accent);
  text-decoration: none;
}

.hw-kicad-footer span {
  margin-right: auto;
  color: var(--text-muted);
}

.hw-kicad-prompt {
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: none;
  margin-bottom: 10px;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg-secondary);
}

.hw-kicad-prompt > span {
  flex: none;
  padding-top: 0;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 650;
}

.hw-kicad-prompt textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  max-height: 92px;
  padding: 2px 0;
  border: 0;
  border-radius: 0;
  color: var(--text);
  background: transparent;
  font: inherit;
  font-size: 12px;
  line-height: 1.55;
  resize: none;
}

.hw-kicad-files {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 8px;
  flex: 1;
  align-content: start;
  min-height: 0;
  padding: 2px 0 8px;
  overflow: auto;
}

.hw-kicad-file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--text);
  background: var(--bg-secondary);
  text-decoration: none;
}

.hw-kicad-file:hover {
  border-color: var(--accent);
}

.hw-kicad-file.is-primary {
  border-color: color-mix(in srgb, var(--accent) 35%, var(--border));
  background: var(--accent-light);
}

.hw-kicad-file-ext {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 8px;
  background: var(--bg);
  color: var(--accent);
  font-size: 10px;
  font-weight: 750;
}

.hw-kicad-file-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.hw-kicad-file-copy strong {
  font-size: 13px;
}

.hw-kicad-file-copy small {
  color: var(--text-muted);
  font-size: 10.5px;
}

.hw-kicad-file-action {
  margin-left: auto;
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
}

.hw-kicad-request {
  position: absolute;
  z-index: 5;
  inset-inline: 0;
  bottom: 16px;
  width: min(880px, 100% - 48px);
  max-height: 48%;
  margin-inline: auto;
  box-sizing: border-box;
  display: flex;
  padding: 10px;
  border: 0;
  border-radius: 18px;
  background: var(--bg-secondary);
  filter: drop-shadow(0 8px 15px rgb(15 23 42 / 16%)) drop-shadow(0 2px 3px rgb(15 23 42 / 8%));
}

.hw-kicad-request-head h2 {
  margin: 4px 0 2px;
  font-size: 17px;
  font-weight: 750;
  letter-spacing: -0.02em;
}

.hw-kicad-request-head p {
  margin: 0;
  color: var(--text-muted);
  font-size: 11.5px;
}

.hw-kicad-request-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 48px;
  flex: none;
  max-height: 140px;
  padding: 9px 11px;
  border: 0;
  border-radius: 9px;
  color: var(--text);
  background: var(--bg);
  font: inherit;
  font-size: 13px;
  line-height: 1.65;
  resize: vertical;
}

.hw-kicad-request-input:focus {
  outline: none;
  box-shadow: none;
}

.hw-kicad-request-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.hw-kicad-request-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
  font-size: 11px;
}

.hw-kicad-request-meta button {
  padding: 0;
  border: 0;
  color: var(--accent);
  background: transparent;
  font-size: 11px;
  cursor: pointer;
}

.hw-kicad-request-meta em {
  font-style: normal;
}

.hw-kicad-request .hw-action-btn.is-primary {
  padding: 0 16px;
}

.hw-kicad-design {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  /* 生成成功滚动定位时留一点上边距，标题不要贴着容器顶边 */
  scroll-margin-top: 8px;
  padding: 14px 15px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.hw-kicad-design .hw-kicad-stage {
  min-height: 320px;
}
.design-current-command { overflow-wrap: anywhere; flex: none; color: var(--text-muted); }
.design-viewport { position: relative; flex: 1 1 0; min-height: 0; }
.design-scroll {
  position: absolute;
  inset: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 12px 16px var(--composer-space);
  scroll-padding-bottom: var(--composer-space);
}
.design-scroll .hw-kicad-design { margin-top: 10px; min-height: 70%; }
.composer-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding-inline: 4px;
}
.composer-toggle {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 6px;
  padding: 7px;
  background: transparent;
  border: 0;
  border-radius: 16px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 13px;
}
.hw-kicad-panel:has(.hw-kicad-request:not(.collapsed)) {
  --composer-space: calc(var(--composer-height) + 68px);
}
.hw-kicad-request:not(.collapsed) .composer-toggle {
  position: absolute;
  bottom: 100%;
  left: 50%;
  transform: translateX(-50%);
  width: 60px;
  height: 32px;
  padding: 0;
  justify-content: center;
}
/* 两侧圆弧接入卡片顶边，向下重叠 2px 避免缩放时出现细缝。 */
.hw-kicad-request:not(.collapsed) .composer-toggle::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0 -10px -2px;
  background: var(--bg-secondary);
  clip-path: path("M0 32 C7 32 10 29 11 23 C13 7 22 0 40 0 C58 0 67 7 69 23 C70 29 73 32 80 32 V34 H0 Z");
}
.composer-toggle:hover { color: var(--text); }
.collapsed .composer-toggle:hover { background: var(--bg); }
.hw-kicad-request.collapsed { width: fit-content; max-width: 95%; padding: 3px; border-radius: 24px; }
.collapsed .composer-toggle { padding: 7px 14px; }
.collapsed .composer-toggle svg { transform: rotate(180deg); }
.design-controls, .design-drawer header { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.design-controls select { max-width: 140px; background: var(--bg); color: var(--text); border: 1px solid var(--border); padding: 6px; border-radius: 7px; }
.design-controls small, .design-drawer small { color: var(--text-muted); }
.design-controls button:not(.hw-action-btn), .design-drawer button, .design-answer button {
  cursor: pointer; border: 0; background: transparent; color: var(--accent); padding: 4px;
}
.design-controls button[aria-expanded=true] { background: var(--accent-light); border-radius: 6px; }
.design-drawer {
  position: absolute; z-index: 4; top: 10px; right: 18px; max-height: calc(100% - var(--composer-space) - 10px); overflow: auto; overscroll-behavior: contain;
  width: min(400px, 100% - 24px); box-sizing: border-box; padding: 0 16px 16px;
  background: var(--bg); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 8px 32px #10182820;
}
.design-drawer header { position: sticky; top: 0; background: var(--bg); padding: 12px 0; justify-content: space-between; }
.design-drawer header button { font-size: 20px; }
.design-drawer article { border-top: 1px solid var(--border); padding: 12px 0; }
.design-drawer p, .design-answer { font-size: 13px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.design-answer { max-height: 18vh; overflow: auto; flex: none; }
.design-answer button { float: right; }
@media (max-width: 680px) {
  .design-controls { gap: 4px; }
  .design-controls small { width: 100%; }
  .hw-kicad-request { width: calc(100% - 28px); max-height: 55%; bottom: 10px; }
}
</style>
