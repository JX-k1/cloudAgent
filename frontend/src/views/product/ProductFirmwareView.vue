<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getProduct, getProductSfArtifacts } from "@/api/products";
import { downloadFirmware, isPlatformFirmware, downloadProductJson, downloadSoftwareDoc } from "@/api/software";
import { downloadTaskArtifact } from "@/api/tasks";
import { SMART_PI_IMPORT_PATH, SMART_PI_PLATFORM_NAME, SMART_PI_PLATFORM_URL } from "@/config";
import type { ProductDetail, ProductFirmwareArtifact } from "@/types";
import { productReferenceMode, productScope } from "@/utils/productTemplate";
import SmartPiAgent from "@/components/SmartPiAgent.vue";
import ProductNav from "@/components/ProductNav.vue";

const route = useRoute();
const router = useRouter();
const productId = computed(() => Number(route.params.id));

const detail = ref<ProductDetail | null>(null);
const loading = ref(true);
const error = ref("");
const downloading = ref<string | null>(null);
const downloadError = ref("");
const firmwareProgress = ref("");
const directDownload = ref("");
async function onFirmwareClick(event: MouseEvent, artifact: ProductFirmwareArtifact) {
  if (!isPlatformFirmware(artifact.firmware_link || "") || directDownload.value === artifact.task_id) return;
  event.preventDefault();
  if (downloading.value) return;
  downloading.value = downloadKey(artifact);
  downloadError.value = "";
  try {
    await downloadFirmware(artifact.task_id, text => { firmwareProgress.value = text; });
  } catch {
    directDownload.value = artifact.task_id;
    downloadError.value = "下载失败，再次点击可使用平台原链接下载。";
  } finally {
    downloading.value = null;
    firmwareProgress.value = "";
  }
}
/** 平台（SF）产物要打外部接口：单独拉、单独失败，不阻塞首屏 */
const sfSyncing = ref(false);
const sfError = ref("");

const product = computed(() => detail.value?.product || null);
const artifacts = computed(() => detail.value?.firmwareArtifacts || []);
const requirementBrief = computed(() => detail.value?.requirementBrief || null);
const softwareStatus = computed(() => requirementBrief.value?.executionStatus || "");
const softwareFailed = computed(
  () => softwareStatus.value === "failed" || softwareStatus.value === "timeout",
);
const softwareRunning = computed(() => softwareStatus.value === "running");

interface FirmwareBatch {
  key: string;
  createdAt: string;
  title: string;
  conversationTitle: string;
  artifacts: ProductFirmwareArtifact[];
}

interface FirmwareDay {
  key: string;
  label: string;
  weekday: string;
  batches: FirmwareBatch[];
}

/**
 * 同一 task_id 的产品版本 JSON 与固件聚合成一个「生成批次」：
 * 原来每个产物各占一行，同一个任务会出现两次，时间线看起来又长又乱。
 */
const batches = computed<FirmwareBatch[]>(() => {
  const sorted = [...artifacts.value].sort((a, b) =>
    String(b.created_at).localeCompare(String(a.created_at)),
  );
  const byTask = new Map<string, FirmwareBatch>();
  for (const artifact of sorted) {
    const key = artifact.task_id || `${artifact.conversation_id}-${artifact.created_at}`;
    let batch = byTask.get(key);
    if (!batch) {
      batch = {
        key,
        createdAt: String(artifact.created_at || ""),
        title: artifact.task_name || (artifact.kind === "product_json" ? "产品版本 JSON" : "软件固件"),
        conversationTitle: artifact.conversation_title || "",
        artifacts: [],
      };
      byTask.set(key, batch);
    }
    batch.artifacts.push(artifact);
  }
  const list = [...byTask.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const batch of list) {
    // 主件置顶；构建/测试日志沉底；其余按原顺序
    batch.artifacts.sort((a, b) => {
      const rank = (item: ProductFirmwareArtifact) =>
        item.primary ? 0 : isLogArtifact(item) ? 2 : 1;
      return rank(a) - rank(b);
    });
  }
  return list;
});

const latestKey = computed(() => batches.value[0]?.key || "");

/** 按自然日分组，时间线从新到旧 */
const timeline = computed<FirmwareDay[]>(() => {
  const days: FirmwareDay[] = [];
  for (const batch of batches.value) {
    const key = dateKey(batch.createdAt);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      day = { key, label: dayLabel(key), weekday: weekdayLabel(key), batches: [] };
      days.push(day);
    }
    day.batches.push(batch);
  }
  return days;
});

const batchCount = computed(() => batches.value.length);
const jsonCount = computed(() => artifacts.value.filter((item) => item.kind === "product_json").length);
const firmwareCount = computed(
  () => artifacts.value.filter((item) => item.kind === "firmware" && !isLogArtifact(item)).length,
);
const logCount = computed(
  () => artifacts.value.filter((item) => item.kind === "firmware" && isLogArtifact(item)).length,
);
const docCount = computed(
  () =>
    artifacts.value.filter(
      (item) => item.kind === "doc" || item.kind === "doc_csv" || item.kind === "doc_manual",
    ).length,
);

function isLogArtifact(artifact: ProductFirmwareArtifact): boolean {
  return /\.log$/i.test(String(artifact.filename || ""));
}

/** 下载按钮统一文案：固件就是“下载”，JSON/文档保留更具体的说明 */
function downloadLabel(artifact: ProductFirmwareArtifact): string {
  if (artifact.kind === "product_json") return "下载 JSON";
  if (artifact.kind === "doc") return "下载文档";
  if (artifact.kind === "doc_csv") return "下载指令表";
  if (artifact.kind === "doc_manual") return "下载说明文档";
  return "下载";
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function dayKey(date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 后端返回的是本地 "YYYY-MM-DD HH:mm:ss"（老数据可能是 ISO），取日期部分 */
function dateKey(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(String(value || ""));
  return match ? match[1] : "";
}

function dayLabel(key: string): string {
  if (!key) return "日期未知";
  const today = new Date();
  if (key === dayKey(today)) return "今天";
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (key === dayKey(yesterday)) return "昨天";
  const [year, month, day] = key.split("-").map((part) => Number(part));
  if (!year || !month || !day) return key;
  return year === today.getFullYear() ? `${month}月${day}日` : `${year}年${month}月${day}日`;
}

function weekdayLabel(key: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return "";
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return "";
  return WEEKDAYS[date.getDay()];
}

/** "2026-12-10 11:46:36" → "11:46" */
function timeOf(value: string): string {
  const match = /(?:\s|T)(\d{2}:\d{2})/.exec(String(value || ""));
  return match ? match[1] : "";
}

function kindLabel(artifact: ProductFirmwareArtifact): string {
  if (artifact.kind === "product_json") return "产品版本 JSON";
  if (artifact.kind === "doc") return "协议文档";
  if (artifact.kind === "doc_csv") return "指令表 CSV";
  if (artifact.kind === "doc_manual") return "说明文档";
  return "固件";
}

function formatSize(bytes: number | null | undefined): string {
  const value = Number(bytes || 0);
  if (!value) return "";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function artifactName(artifact: ProductFirmwareArtifact): string {
  if (artifact.kind === "product_json") return artifact.filename || "产品版本 JSON";
  if (artifact.kind === "doc") return artifact.filename || "协议文档（Markdown）";
  if (artifact.kind === "doc_csv") return artifact.filename || "指令表（CSV）";
  if (artifact.kind === "doc_manual") return artifact.filename || "产品说明文档（Markdown）";
  return artifact.filename || "平台固件包";
}

function artifactMeta(artifact: ProductFirmwareArtifact): string {
  if (artifact.kind === "product_json") {
    return [formatSize(artifact.size_bytes), "导入平台后使用"].filter(Boolean).join(" · ");
  }
  if (artifact.kind === "doc") {
    return [formatSize(artifact.size_bytes), "本地生成 · Markdown"].filter(Boolean).join(" · ");
  }
  if (artifact.kind === "doc_manual") {
    return [formatSize(artifact.size_bytes), "随产品版本 JSON 生成 · Markdown"]
      .filter(Boolean)
      .join(" · ");
  }
  if (artifact.kind === "doc_csv") {
    return [formatSize(artifact.size_bytes), "本地生成 · 一行一条命令"].filter(Boolean).join(" · ");
  }
  if (isLogArtifact(artifact)) {
    return [formatSize(artifact.size_bytes), "构建 / 测试日志"].filter(Boolean).join(" · ");
  }
  return [formatSize(artifact.size_bytes), artifact.source === "sf" ? "" : ""]
    .filter(Boolean)
    .join(" · ");
}

function downloadKey(artifact: ProductFirmwareArtifact): string {
  return `${artifact.task_id}-${artifact.kind}`;
}

async function downloadArtifact(artifact: ProductFirmwareArtifact): Promise<void> {
  downloadError.value = "";
  downloading.value = downloadKey(artifact);
  try {
    // SF 计划交付产物：走后端代下载（需要 x-auth-token，普通链接拿不到）
    const sfMatch = /^\/api\/tasks\/([^/]+)\/artifacts\/([^/]+)\/download$/.exec(
      String(artifact.download_url || ""),
    );
    if (sfMatch) {
      await downloadTaskArtifact(decodeURIComponent(sfMatch[1]), {
        id: decodeURIComponent(sfMatch[2]),
        name: artifact.filename || "firmware.bin",
      });
      return;
    }
    if (artifact.kind === "doc" || artifact.kind === "doc_csv" || artifact.kind === "doc_manual") {
      await downloadSoftwareDoc(artifact.task_id, artifact.kind, artifact.filename || undefined);
    } else {
      await downloadProductJson(artifact.task_id, artifact.filename || undefined);
    }
  } catch (e) {
    downloadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    downloading.value = null;
  }
}

/**
 * 平台交付产物是「慢数据」：详情接口已经不再同步等它，这里在首屏渲染后再补。
 * 失败只影响这一块，用户仍能下载本地产物。
 */
let sfRetryTimer: ReturnType<typeof setTimeout> | null = null;
let sfRetryAttempt = 0;
const SF_RETRY_DELAYS_MS = [500, 1500, 3000];

async function loadSfArtifacts(): Promise<{ failed: boolean }> {
  if (!detail.value) return { failed: false };
  sfSyncing.value = true;
  sfError.value = "";
  try {
    // 打开页面时强制跳过服务端缓存：任务刚完成时缓存里可能是旧列表。
    const result = await getProductSfArtifacts(productId.value, { refresh: true });
    const platformArtifacts = result.artifacts;
    if (!detail.value) return { failed: false };
    const seen = new Set(
      detail.value.firmwareArtifacts.map(
        (item) => `${item.kind}-${item.task_id}-${item.filename ?? ""}`,
      ),
    );
    const merged = [...detail.value.firmwareArtifacts];
    for (const item of platformArtifacts) {
      const key = `${item.kind}-${item.task_id}-${item.filename ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    detail.value.firmwareArtifacts = merged;
    if (result.failed) {
      sfError.value = "平台交付产物暂时没有取回";
      return { failed: true };
    }
    return { failed: false };
  } catch (e) {
    sfError.value = e instanceof Error ? e.message : String(e);
    return { failed: true };
  } finally {
    sfSyncing.value = false;
  }
}

/**
 * 平台产物按需补拉。任务刚完成时本地任务状态、SF 交付列表和平台读接口可能
 * 短暂不同步；一次返回空不能直接当成“没有固件”，否则页面会永久停在空态。
 * 这里自动退避重试几次，期间显示“正在同步平台产物”。
 */
async function syncSfArtifacts(resetAttempts = true): Promise<void> {
  if (sfRetryTimer) {
    clearTimeout(sfRetryTimer);
    sfRetryTimer = null;
  }
  if (resetAttempts) sfRetryAttempt = 0;
  const { failed } = await loadSfArtifacts();
  const empty = artifacts.value.length === 0;
  if (!failed && !empty) return;
  if (sfRetryAttempt >= SF_RETRY_DELAYS_MS.length) {
    if (failed) sfError.value = "平台交付产物暂时没有取回，请稍后刷新页面重试";
    return;
  }
  if (failed) sfError.value = "平台交付产物暂时没有取回，正在自动重试…";
  const delay = SF_RETRY_DELAYS_MS[sfRetryAttempt++];
  sfRetryTimer = setTimeout(() => {
    sfRetryTimer = null;
    void syncSfArtifacts(false);
  }, delay);
  // 自动重试等待期间保持“正在同步平台产物”，不要闪一下“还没有固件”。
  sfSyncing.value = true;
}

onMounted(async () => {
  try {
    detail.value = await getProduct(productId.value);
    if (route.hash.startsWith("#agent-")) {
      await nextTick();
      document.getElementById(route.hash.slice(1))?.scrollIntoView({block:"center"});
    }
    if (productScope(detail.value.product) === "hardware") {
      await router.replace({ name: "product", params: { id: productId.value } });
      return;
    }
    // 本地列表先渲染，平台产物随后补（不 await，避免列表等平台）。
    // 即使 sfFirmwareReady 暂时是 false 也要试一次：任务状态和页面读取
    // 存在极短的竞态，只信这一个布尔值会让页面永远不发起补拉。
    void syncSfArtifacts();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
});

onUnmounted(() => {
  if (sfRetryTimer) clearTimeout(sfRetryTimer);
  sfRetryTimer = null;
});
</script>

<template>
  <div class="product-shell">
    <ProductNav :product-id="productId" :product-name="product?.name" :scope="productScope(product)" :reference-mode="productReferenceMode(product)" />
    <main class="product-single">
      <header class="product-single-head">
        <div>
          <h1>软件固件</h1>
          <p>软件任务生成的固件、产品版本 JSON、说明文档与协议文档会按时间线汇总在这里，可直接下载。</p>
        </div>
        <span v-if="artifacts.length" class="product-panel-count">
          {{ batchCount }} 个任务 · {{ jsonCount }} 份 JSON · {{ firmwareCount }} 份固件
          <template v-if="logCount"> · {{ logCount }} 份日志</template>
          <template v-if="docCount"> · {{ docCount }} 份文档</template>
          <template v-if="sfSyncing"> · 同步平台产物…</template>
        </span>
        <span v-else-if="sfSyncing" class="product-panel-count">正在同步平台产物…</span>
      </header>

      <p v-if="loading" class="product-list-hint">加载中…</p>
      <p v-else-if="error" class="product-list-error">{{ error }}</p>
      <template v-else-if="artifacts.length">
        <p v-if="downloadError" class="product-list-error">{{ downloadError }}</p>
        <p v-if="sfError" class="product-list-error">平台产物同步失败：{{ sfError }}</p>

        <div class="fw-layout">
          <div class="fw-timeline">
            <section v-for="day in timeline" :key="day.key" class="fw-day" :aria-label="`${day.label}的生成记录`">
              <header class="fw-day-head">
                <strong class="fw-day-title">{{ day.label }}</strong>
                <span v-if="day.weekday" class="fw-day-week">{{ day.weekday }}</span>
                <span class="fw-day-count">{{ day.batches.length }} 个任务</span>
              </header>

              <ol class="fw-list">
                <li
                  v-for="batch in day.batches"
                  :key="batch.key"
                  class="fw-item"
                  :class="{ 'is-latest': batch.key === latestKey }"
                >
                  <time class="fw-item-time" :datetime="batch.createdAt">{{ timeOf(batch.createdAt) }}</time>
                  <span class="fw-item-axis" aria-hidden="true"><span class="fw-item-dot"></span></span>

                  <article :id="`agent-${batch.key}`" class="fw-card" :class="{ 'is-latest': batch.key === latestKey }">
                    <header class="fw-card-head">
                      <div class="fw-card-title">
                        <strong>{{ batch.title }}</strong>
                        <span class="fw-card-sub">
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12Z" />
                          </svg>
                          <span class="fw-card-sub-text">{{ batch.conversationTitle || "未关联对话" }}</span>
                        </span>
                      </div>
                      <SmartPiAgent v-if="batch.artifacts.some(a => a.kind === 'product_json')" :task-id="batch.key" />
                      <span v-if="batch.key === latestKey" class="fw-latest">最新</span>
                    </header>

                    <ul class="fw-files">
                      <li
                        v-for="(artifact, artifactIndex) in batch.artifacts"
                        :key="`${artifact.task_id}-${artifactIndex}`"
                        class="fw-file"
                        :class="{ 'is-primary': artifact.primary, 'is-log': isLogArtifact(artifact) }"
                      >
                        <span
                          class="fw-file-badge"
                          :class="
                            artifact.kind === 'product_json'
                              ? 'json'
                              : artifact.kind === 'doc' ||
                                  artifact.kind === 'doc_csv' ||
                                  artifact.kind === 'doc_manual'
                                ? 'doc'
                                : 'firmware'
                          "
                        >
                          <svg
                            v-if="
                              artifact.kind === 'doc' ||
                              artifact.kind === 'doc_csv' ||
                              artifact.kind === 'doc_manual'
                            "
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5ZM14 3v5h5M9 13h6M9 17h6" />
                          </svg>
                          <svg v-else-if="artifact.kind === 'product_json'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5ZM14 3v5h5M10 13l-2 2 2 2M14 13l2 2-2 2" />
                          </svg>
                          <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M9 3h6v3H9zM9 18h6v3H9zM3 9h3v6H3zM18 9h3v6h-3zM7 7h10v10H7z" />
                          </svg>
                          {{ kindLabel(artifact) }}
                        </span>

                        <div class="fw-file-info">
                          <span class="fw-file-name" :title="artifactName(artifact)">
                            {{ artifactName(artifact) }}
                            <span v-if="artifact.primary" class="fw-primary-tag">主件</span>
                          </span>
                          <span class="fw-file-meta">{{ artifactMeta(artifact) }}</span>
                        </div>

                        <a
                          v-if="artifact.firmware_link"
                          class="fw-dl"
                          :class="{ 'is-primary': batch.key === latestKey }"
                          :href="artifact.firmware_link"
                          @click="onFirmwareClick($event, artifact)"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
                          </svg>
                          {{ downloading === downloadKey(artifact) ? firmwareProgress : "下载固件" }}
                        </a>
                        <button
                          v-else
                          class="fw-dl"
                          :class="{ 'is-primary': batch.key === latestKey }"
                          type="button"
                          :disabled="downloading === downloadKey(artifact)"
                          @click="downloadArtifact(artifact)"
                        >
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="M12 3v12M7 10l5 5 5-5M5 21h14" />
                          </svg>
                          {{
                            downloading === downloadKey(artifact)
                              ? "下载中…"
                              : downloadLabel(artifact)
                          }}
                        </button>
                      </li>
                    </ul>
                  </article>
                </li>
              </ol>
            </section>
          </div>

          <aside class="fw-aside">
            <section class="fw-guide">
              <h2>下载后怎么用</h2>
              <p>同一任务的 JSON 与固件聚合成一条记录，按生成时间从新到旧排列。</p>
              <ul class="fw-guide-list">
                <li>
                  <span class="fw-guide-num" aria-hidden="true">1</span>
                  <div>
                    <b>产品版本 JSON</b>
                    <p>
                      到
                      <a :href="SMART_PI_PLATFORM_URL" target="_blank" rel="noopener noreferrer">{{ SMART_PI_PLATFORM_NAME }}</a>
                      「{{ SMART_PI_IMPORT_PATH }}」导入，再生成 SDK / 固件。
                    </p>
                  </div>
                </li>
                <li>
                  <span class="fw-guide-num" aria-hidden="true">2</span>
                  <div>
                    <b>固件包</b>
                    <p>厂商平台在线构建完成后可直接下载烧录；未开启在线构建时只有 JSON。</p>
                  </div>
                </li>
                <li>
                  <span class="fw-guide-num" aria-hidden="true">3</span>
                  <div>
                    <b>说明文档 / 协议文档 / 指令表</b>
                    <p>说明文档随产品版本 JSON 自动生成；协议文档与指令表由文档任务基于同一份 JSON 生成，Markdown 给主控对接方，CSV 可导入测试用例。</p>
                  </div>
                </li>
              </ul>
              <a class="fw-guide-link" :href="SMART_PI_PLATFORM_URL" target="_blank" rel="noopener noreferrer">
                打开 {{ SMART_PI_PLATFORM_NAME }}
                <span aria-hidden="true">↗</span>
              </a>
            </section>
          </aside>
        </div>
      </template>
      <div v-else class="product-detail-empty">
        <template v-if="sfSyncing">
          <p>正在同步平台产物</p>
          <span>本地还没有固件，正在从平台拉取交付文件，稍等一下。</span>
        </template>
        <template v-else-if="sfError">
          <p>平台产物加载失败</p>
          <span>{{ sfError }}</span>
        </template>
        <template v-else-if="softwareFailed">
          <p>软件任务失败</p>
          <span>
            最近一次软件任务{{ softwareStatus === "timeout" ? "超时" : "未能完成" }}。请回到对话查看原因，点击「重试软件」。
          </span>
        </template>
        <template v-else-if="softwareRunning">
          <p>软件任务执行中</p>
          <span>任务完成后，生成的固件与产品版本 JSON 会自动出现在这里。</span>
        </template>
        <template v-else-if="softwareStatus === 'completed' || productScope(product) === 'software'">
          <p>暂无可下载的软件文件</p>
          <span>网页类项目可能只提供预览链接。请到对话查看交付结果和相关链接。</span>
        </template>
        <template v-else>
          <p>还没有固件</p>
          <span>在对话里完成一个软件任务后，固件与产品版本 JSON 会自动出现在这里。</span>
        </template>
        <router-link
          class="product-action-btn primary"
          :to="{ name: 'product-chat', params: { id: productId } }"
        >
          {{ softwareFailed ? "去对话重试" : "去对话" }}
        </router-link>
      </div>
    </main>
  </div>
</template>

<style scoped>
.product-panel-count {
  flex-shrink: 0;
  color: var(--text-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

/* ── 时间线 + 右侧使用说明 ── */
.fw-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 32px;
  align-items: start;
}

.fw-timeline {
  display: flex;
  flex-direction: column;
  gap: 28px;
  min-width: 0;
}

.fw-day-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 12px;
}

.fw-day-title {
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
}

.fw-day-week {
  color: var(--text-muted);
  font-size: 12px;
}

.fw-day-count {
  margin-left: auto;
  color: var(--text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.fw-list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}

/* 贯穿整组的竖线：52px 时间列 + 22px 轴列的中心 = 63px */
.fw-list::before {
  content: "";
  position: absolute;
  top: 16px;
  bottom: 16px;
  left: 63px;
  width: 1px;
  background: var(--border);
}

.fw-item {
  display: grid;
  grid-template-columns: 52px 22px minmax(0, 1fr);
  align-items: start;
}

.fw-item-time {
  padding-top: 14px;
  color: var(--text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.fw-item-axis {
  display: flex;
  justify-content: center;
  padding-top: 18px;
}

.fw-item-dot {
  position: relative;
  z-index: 1;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--border);
  box-shadow: 0 0 0 4px var(--bg);
}

.fw-item.is-latest .fw-item-dot {
  background: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-light);
}

.fw-card {
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
  transition: border-color 0.15s, box-shadow 0.15s;
}

.fw-card:hover {
  border-color: color-mix(in srgb, var(--accent) 28%, var(--border));
  box-shadow: var(--shadow);
}

.fw-card.is-latest {
  border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
  background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 4%, var(--bg)), var(--bg) 140px);
}

.fw-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.fw-card-title {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.fw-card-title strong {
  color: var(--text);
  font-size: 14px;
  font-weight: 650;
  line-height: 1.45;
  word-break: break-word;
}

.fw-card-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 12px;
}

.fw-card-sub svg {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}

.fw-card-sub-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fw-latest {
  flex-shrink: 0;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  line-height: 1.6;
}

/* ── 产物行 ── */
.fw-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.fw-file {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg-secondary);
}

/* 主件：更大、强调边框与底色；日志：压缩并弱化 */
.fw-file.is-primary {
  padding: 12px;
  border-color: color-mix(in srgb, var(--accent) 55%, var(--border));
  background: color-mix(in srgb, var(--accent) 6%, var(--bg));
  box-shadow: 0 1px 2px color-mix(in srgb, var(--accent) 12%, transparent);
}

.fw-file.is-primary .fw-file-name {
  font-size: 14.5px;
  font-weight: 700;
}

.fw-file.is-log {
  padding: 5px 10px;
  border-style: dashed;
  background: transparent;
  opacity: 0.82;
}

.fw-file.is-log .fw-file-name {
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 500;
}

.fw-file.is-log .fw-file-meta {
  font-size: 10.5px;
}

.fw-file.is-log .fw-dl {
  height: 26px;
  padding: 0 9px;
  font-size: 11px;
}

.fw-primary-tag {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.6;
  vertical-align: 1px;
}

.fw-file-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}

.fw-file-badge svg {
  width: 12px;
  height: 12px;
}

.fw-file-badge.json {
  background: var(--accent-light);
  color: var(--accent);
}

.fw-file-badge.doc {
  background: var(--warning-light, #fff7e6);
  color: var(--warning, #b26a00);
}

.fw-file-badge.firmware {
  background: var(--success-light);
  color: var(--success);
}

.fw-file-info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.fw-file-name {
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fw-file-meta {
  color: var(--text-muted);
  font-size: 11px;
}

/* ── 下载按钮：默认描边，最新批次实心强调 ── */
.fw-dl {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex-shrink: 0;
  height: 30px;
  padding: 0 11px;
  border: 1px solid color-mix(in srgb, var(--accent) 38%, var(--border));
  border-radius: 8px;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}

.fw-dl svg {
  width: 13px;
  height: 13px;
}

.fw-dl:hover {
  background: var(--accent-light);
}

.fw-dl.is-primary {
  border-color: var(--accent);
  background: var(--accent);
  color: #fff;
}

.fw-dl.is-primary:hover {
  border-color: var(--accent-hover);
  background: var(--accent-hover);
}

.fw-dl:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ── 右侧说明 ── */
.fw-aside {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.fw-guide {
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.fw-guide h2 {
  margin: 0 0 6px;
  color: var(--text);
  font-size: 13px;
  font-weight: 700;
}

.fw-guide > p {
  margin: 0 0 14px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.fw-guide-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.fw-guide-list li {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.fw-guide-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
}

.fw-guide-list b {
  display: block;
  margin-bottom: 3px;
  color: var(--text);
  font-size: 12.5px;
}

.fw-guide-list p {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.fw-guide-list a,
.fw-guide-link {
  color: var(--accent);
  font-weight: 500;
  text-decoration: none;
}

.fw-guide-list a:hover,
.fw-guide-link:hover {
  text-decoration: underline;
}

.fw-guide-link {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-top: 14px;
  font-size: 12.5px;
  font-weight: 600;
}

/* ── 响应式 ── */
@media (max-width: 1180px) {
  .fw-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }

  .fw-aside {
    position: static;
  }
}

@media (max-width: 720px) {
  .fw-item {
    grid-template-columns: minmax(0, 1fr);
  }

  .fw-item-time,
  .fw-item-axis {
    display: none;
  }

  .fw-list::before {
    display: none;
  }

  .fw-file {
    flex-wrap: wrap;
  }

  .fw-file-info {
    flex: 1 1 160px;
  }

  .fw-dl {
    margin-left: auto;
  }
}

@media (max-width: 560px) {
  .product-single-head {
    flex-direction: column;
    gap: 8px;
  }
}
</style>
