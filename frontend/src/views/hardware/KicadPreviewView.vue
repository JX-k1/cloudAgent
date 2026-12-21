<script setup lang="ts">
import SchematicHint from "@/components/hardware/SchematicHint.vue";
import HardwareQualityReport from "@/components/hardware/HardwareQualityReport.vue";
import { computed, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { errMsg } from "@/api/client";
import { TOKEN_KEY } from "@/config";
import { getHardwareProject } from "@/api/hardware";
import {
  generateKicadPreview,
  generateKicadSpec,
  type KicadPreviewResult,
} from "@/api/kicadPreview";

type Tab = "schematic" | "pcb" | "files";

const route = useRoute();
const tab = ref<Tab>("schematic");
const yaml = ref("");
const generating = ref(false);
const dynamic = ref<KicadPreviewResult | null>(null);
const error = ref("");
const projectTitle = ref("");
const specPrompt = ref(
  "做一块 ESP32-S3 的 WS2812B 灯带控制器：60×40mm，2 层，USB-C 供电，3.3V LDO，74AHCT1G125 电平转换，5V/GND/DATA 输出端子，RESET/BOOT 按键，状态 LED，JLCPCB 可采购。",
);
const specGenerating = ref(false);
const specError = ref("");
const specModel = ref("");

function cleanProjectPrompt(prompt: string): string {
  return prompt.trim();
}

const tabs: Array<{ id: Tab; label: string }> = [
  { id: "schematic", label: "原理图" },
  { id: "pcb", label: "PCB" },
  { id: "files", label: "文件" },
];

const staticMetrics = [
  { label: "器件", value: "26" },
  { label: "板框", value: "60×40 mm" },
  { label: "ERC", value: "0 error" },
  { label: "DRC", value: "0 error" },
  { label: "未连接", value: "0 pads" },
  { label: "Gerber", value: "21 个" },
];

const staticFiles = [
  { label: "KiCad 工程", note: ".kicad_pro / .kicad_sch / .kicad_pcb", href: "/kicad/b2-compact/kicad-project.zip" },
  { label: "Gerber + drill", note: "21 个制造文件", href: "/kicad/b2-compact/gerber.zip" },
  { label: "网表", note: "KiCad netlist", href: "/kicad/b2-compact/netlist.net" },
  { label: "PCB 图片", note: "3D render PNG", href: "/kicad/b2-compact/pcb.png" },
  { label: "原理图 SVG", note: "矢量图，可放大", href: "/kicad/b2-compact/schematic.svg" },
];

const metrics = computed(() => {
  const result = dynamic.value;
  if (!result) return staticMetrics;
  return [
    { label: "器件", value: String(result.metrics.parts) },
    { label: "板框", value: `${result.metrics.board.width}×${result.metrics.board.height} mm` },
    { label: "ERC", value: `${result.metrics.ercErrors} error` },
    { label: "DRC", value: `${result.metrics.drcErrors} error` },
    { label: "未连接", value: `${result.metrics.unconnected} pads` },
    { label: "Gerber", value: `${result.metrics.gerberFiles} 个` },
  ];
});

const files = computed(() => {
  const result = dynamic.value;
  if (!result) return staticFiles;
  return [
    { label: "KiCad 工程", note: "动态生成", href: result.files.project },
    ...(result.files.gerber ? [{ label: "Gerber", note: `${result.metrics.gerberFiles} 个制造文件`, href: result.files.gerber }] : []),
    { label: "网表", note: "KiCad netlist", href: result.files.netlist },
    { label: "PCB 图片", note: "3D render PNG", href: result.files.pcb },
    { label: "原理图 SVG", note: "矢量图，可放大", href: result.files.schematic },
    { label: "DRC 报告", note: "KiCad DRC", href: result.files.drc },
    { label: "ERC 报告", note: "KiCad ERC", href: result.files.erc },
  ];
});

const schematicSrc = computed(
  () => dynamic.value?.files.schematic || "/kicad/b2-compact/schematic.svg",
);
const pcbSrc = computed(
  () => dynamic.value?.files.pcb || "/kicad/b2-compact/pcb.png",
);
const projectHref = computed(
  () => dynamic.value?.files.project || "/kicad/b2-compact/kicad-project.zip",
);
const gerberHref = computed(
  () => dynamic.value ? dynamic.value.files.gerber : "/kicad/b2-compact/gerber.zip",
);
const netlistHref = computed(
  () => dynamic.value?.files.netlist || "/kicad/b2-compact/netlist.net",
);
const title = computed(() => dynamic.value?.title || projectTitle.value || "ESP32-S3 灯带控制器");
const activeLabel = computed(
  () => tabs.find((item) => item.id === tab.value)?.label || "",
);
const bannerText = computed(() =>
  dynamic.value
    ? `动态生成：${dynamic.value.title}；ERC ${dynamic.value.metrics.ercErrors} error、DRC ${dynamic.value.metrics.drcErrors} error、${dynamic.value.metrics.unconnected} unconnected。`
    : "B2 Compact：26 器件、60×40、WROOM-1U 外部天线；ERC 0、DRC 0 error、0 unconnected。当前为静态实测产物，可在下方动态生成。",
);

async function generateSpec() {
  if (specGenerating.value) return;
  specGenerating.value = true;
  specError.value = "";
  try {
    const result = await generateKicadSpec(specPrompt.value);
    yaml.value = result.yaml;
    specModel.value = result.model;
    dynamic.value = null;
    error.value = "";
    tab.value = "schematic";
  } catch (err) {
    specError.value = errMsg(err);
  } finally {
    specGenerating.value = false;
  }
}

async function generate() {
  if (generating.value) return;
  generating.value = true;
  error.value = "";
  try {
    dynamic.value = await generateKicadPreview(yaml.value);
    tab.value = "schematic";
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    generating.value = false;
  }
}

onMounted(async () => {
  try {
    const response = await fetch("/kicad/b2-compact/design.yaml");
    if (response.ok) yaml.value = await response.text();
  } catch {
    // The textarea stays empty; the user can paste a spec.
  }

  const projectId = Number(route.query.project);
  if (Number.isInteger(projectId) && projectId > 0 && localStorage.getItem(TOKEN_KEY)) {
    try {
      const detail = await getHardwareProject(projectId);
      projectTitle.value = detail.project.name;
      const source = detail.project.source_prompt?.trim();
      if (source) specPrompt.value = cleanProjectPrompt(source);
    } catch {
      // Anonymous/expired sessions simply keep the default prompt.
    }
  }
});
</script>

<template>
  <div class="kicad-preview-page">
    <header class="kicad-header">
      <div>
        <h1>{{ title }}</h1>
        <p>
          由 <code>design.yaml</code> 生成 KiCad 工程，Traceforge 布线，
          <code>kicad-cli</code> 完成 ERC/DRC 与 Gerber 导出。
        </p>
      </div>
      <div class="kicad-actions">
        <a class="kicad-btn primary" :href="projectHref" download>下载 KiCad 工程</a>
        <a v-if="gerberHref" class="kicad-btn" :href="gerberHref" download>下载 Gerber</a>
        <RouterLink class="kicad-btn ghost" to="/">返回首页</RouterLink>
      </div>
    </header>

    <details class="kicad-dynamic" :open="!dynamic">
      <summary>动态生成 · design.yaml → KiCad</summary>
      <p>
        粘贴 Design Spec，后端调用 KiCad 生成、布线、ERC/DRC 并导出。首次运行约 20–40 秒。
        未登录时会提示先登录。
      </p>
      <p v-if="projectTitle" class="kicad-project-hint">
        当前项目：<strong>{{ projectTitle }}</strong>；已自动填入项目需求，可直接生成 Spec。
      </p>
      <label class="kicad-spec-label" for="kicad-spec-prompt">用 AI 生成 Design Spec</label>
      <textarea
        id="kicad-spec-prompt"
        v-model="specPrompt"
        class="kicad-prompt"
        rows="3"
        placeholder="描述你要做的板子：功能、接口、电源、尺寸、器件偏好..."
      />
      <div class="kicad-dynamic-actions">
        <button class="kicad-btn" type="button" :disabled="specGenerating || !specPrompt.trim()" @click="generateSpec">
          {{ specGenerating ? "生成 Spec 中..." : "AI 生成 Spec" }}
        </button>
        <span v-if="specGenerating" class="kicad-dynamic-status">
          <span class="kicad-spinner" /> 正在让模型整理 design.yaml...
        </span>
        <span v-else-if="specError" class="kicad-dynamic-error">{{ specError }}</span>
        <span v-else-if="specModel" class="kicad-dynamic-ok">
          已生成 · {{ specModel }}
        </span>
      </div>
      <div class="kicad-spec-divider">或直接编辑 design.yaml</div>
      <textarea v-model="yaml" spellcheck="false" rows="12" placeholder="name: ...&#10;board: ...&#10;parts: ..." />
      <div class="kicad-dynamic-actions">
        <button class="kicad-btn primary" type="button" :disabled="generating || !yaml.trim()" @click="generate">
          {{ generating ? "生成中..." : "生成 KiCad 预览" }}
        </button>
        <span v-if="generating" class="kicad-dynamic-status">
          <span class="kicad-spinner" /> 正在生成并跑 ERC/DRC...
        </span>
        <span v-else-if="error" class="kicad-dynamic-error">{{ error }}</span>
        <span v-else-if="dynamic" :class="dynamic.ok ? 'kicad-dynamic-ok' : 'kicad-dynamic-error'">
          {{ dynamic.ok ? '检查通过' : '仅供诊断' }} · {{ dynamic.metrics.parts }} 器件 · DRC {{ dynamic.metrics.drcErrors }} error
        </span>
      </div>
    </details>

    <section class="kicad-metrics" aria-label="设计指标">
      <div v-for="metric in metrics" :key="metric.label" class="kicad-metric">
        <span>{{ metric.label }}</span>
        <strong>{{ metric.value }}</strong>
      </div>
    </section>

    <HardwareQualityReport v-if="dynamic?.quality" :quality="dynamic.quality" :href="dynamic.files.quality" />
    <div class="kicad-banner">
      <strong>{{ dynamic ? "动态产物" : "实测产物" }}</strong>
      <span>{{ bannerText }}</span>
    </div>

    <nav class="kicad-tabs" aria-label="预览切换">
      <button
        v-for="item in tabs"
        :key="item.id"
        type="button"
        :class="{ active: tab === item.id }"
        @click="tab = item.id"
      >
        {{ item.label }}
      </button>
      <span class="kicad-tab-hint">{{ activeLabel }}</span>
    </nav>

    <SchematicHint v-if="tab === 'schematic'" :sheets="dynamic?.quality?.schematic?.sheets" />
    <main class="kicad-canvas">
      <img
        v-if="tab === 'schematic'"
        class="kicad-image schematic"
        :src="schematicSrc"
        alt="ESP32-S3 灯带控制器 KiCad 原理图"
      />
      <img
        v-else-if="tab === 'pcb'"
        class="kicad-image pcb"
        :src="pcbSrc"
        alt="ESP32-S3 灯带控制器 KiCad PCB 3D 渲染"
      />
      <div v-else class="kicad-files">
        <a
          v-for="file in files"
          :key="file.href"
          class="kicad-file"
          :href="file.href"
          download
        >
          <span>
            <strong>{{ file.label }}</strong>
            <small>{{ file.note }}</small>
          </span>
          <span class="kicad-file-arrow">↓</span>
        </a>
      </div>
    </main>

    <footer class="kicad-footer">
      <span>生成环境：KiCad 10.0.8 · Traceforge 1.0.1 · Python 3.12</span>
      <a :href="netlistHref" download>下载网表</a>
    </footer>
  </div>
</template>

<style scoped>
.kicad-preview-page {
  min-height: 100vh;
  padding: 28px 32px 40px;
  color: var(--text);
  background:
    radial-gradient(circle at 0 0, rgba(59, 130, 246, 0.08), transparent 32rem),
    var(--bg-secondary);
}

.kicad-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  max-width: 1440px;
  margin: 0 auto 20px;
}

.kicad-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.kicad-kicker::before {
  width: 24px;
  height: 2px;
  background: var(--accent);
  content: "";
}

.kicad-header h1 {
  margin: 0 0 8px;
  font-size: clamp(26px, 3vw, 38px);
  line-height: 1.15;
}

.kicad-header p {
  max-width: 760px;
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.7;
}

.kicad-header code {
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg-tertiary);
  font-size: 0.92em;
}

.kicad-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.kicad-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 9px;
  color: var(--text);
  background: var(--bg);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s, color 0.2s, transform 0.15s;
}

.kicad-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.kicad-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.kicad-btn.primary {
  border-color: transparent;
  color: #fff;
  background: var(--accent);
  box-shadow: 0 5px 14px rgba(79, 70, 229, 0.2);
}

.kicad-btn.primary:hover {
  border-color: transparent;
  color: #fff;
  background: var(--accent-hover);
  transform: translateY(-1px);
}

.kicad-btn.ghost {
  background: transparent;
}

.kicad-dynamic {
  max-width: 1440px;
  margin: 0 auto 14px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.kicad-dynamic summary {
  color: var(--text);
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}

.kicad-dynamic p {
  margin: 8px 0 10px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.kicad-dynamic p.kicad-project-hint {
  margin: -2px 0 10px;
  color: var(--text-secondary);
}

.kicad-dynamic textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 180px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  color: var(--text);
  background: var(--bg-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.55;
  resize: vertical;
}

.kicad-spec-label {
  display: block;
  margin: 4px 0 6px;
  color: var(--text);
  font-size: 12px;
  font-weight: 700;
}

.kicad-dynamic textarea.kicad-prompt {
  min-height: 76px;
  font-family: inherit;
  font-size: 13px;
}

.kicad-spec-divider {
  margin: 14px 0 8px;
  color: var(--text-muted);
  font-size: 12px;
}

.kicad-dynamic-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 10px;
}

.kicad-dynamic-status,
.kicad-dynamic-ok,
.kicad-dynamic-error {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.kicad-dynamic-status {
  color: var(--text-muted);
}

.kicad-dynamic-ok {
  color: var(--success);
}

.kicad-dynamic-error {
  color: var(--danger);
}

.kicad-spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--border);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: kicad-spin 0.8s linear infinite;
}

@keyframes kicad-spin {
  to {
    transform: rotate(360deg);
  }
}

.kicad-metrics {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 10px;
  max-width: 1440px;
  margin: 0 auto 14px;
}

.kicad-metric {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.kicad-metric span {
  display: block;
  margin-bottom: 6px;
  color: var(--text-muted);
  font-size: 12px;
}

.kicad-metric strong {
  font-size: 18px;
  line-height: 1.2;
}

.kicad-banner {
  display: flex;
  align-items: baseline;
  gap: 10px;
  max-width: 1440px;
  margin: 0 auto 14px;
  padding: 10px 14px;
  border: 1px solid rgba(245, 158, 11, 0.35);
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.08);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.kicad-banner strong {
  flex: none;
  color: #b45309;
}

.kicad-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 1440px;
  margin: 0 auto 10px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--bg);
}

.kicad-tabs button {
  min-height: 32px;
  padding: 0 14px;
  border: 0;
  border-radius: 7px;
  color: var(--text-secondary);
  background: transparent;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.kicad-tabs button:hover {
  color: var(--text);
}

.kicad-tabs button.active {
  color: #fff;
  background: var(--accent);
}

.kicad-tab-hint {
  margin-left: auto;
  padding-right: 10px;
  color: var(--text-muted);
  font-size: 12px;
}

.kicad-canvas {
  max-width: 1440px;
  min-height: 420px;
  margin: 0 auto;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.kicad-image {
  display: block;
  width: 100%;
  height: auto;
}

.kicad-image.schematic {
  min-width: 900px;
  background: #fff;
}

.kicad-image.pcb {
  max-height: 72vh;
  object-fit: contain;
  background: #0b3d2e;
}

.kicad-files {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 10px;
  padding: 18px;
}

.kicad-file {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 10px;
  color: var(--text);
  background: var(--bg-secondary);
  text-decoration: none;
}

.kicad-file:hover {
  border-color: var(--accent);
}

.kicad-file strong {
  display: block;
  margin-bottom: 4px;
  font-size: 14px;
}

.kicad-file small {
  color: var(--text-muted);
  font-size: 12px;
}

.kicad-file-arrow {
  color: var(--accent);
  font-size: 20px;
}

.kicad-footer {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  max-width: 1440px;
  margin: 14px auto 0;
  color: var(--text-muted);
  font-size: 12px;
}

.kicad-footer a {
  color: var(--accent);
  text-decoration: none;
}

@media (max-width: 980px) {
  .kicad-preview-page {
    padding: 20px 16px 28px;
  }

  .kicad-header {
    flex-direction: column;
  }

  .kicad-actions {
    justify-content: flex-start;
  }

  .kicad-metrics {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .kicad-banner {
    align-items: flex-start;
    flex-direction: column;
    gap: 4px;
  }
}
</style>
