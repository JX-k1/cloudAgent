<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createHardwareSpecPart,
  deleteHardwareSpecPart,
  deleteHardwareSpecParts,
  getHardwareSpecPart,
  getHardwareSpecPartStats,
  getKicadLibraryStatus,
  getLcscStatus,
  fetchLcscParts,
  importHardwareSpecSnapshot,
  importKicadLibrary,
  listHardwareSpecParts,
  reloadKicadLibrary,
  searchKicadLibrary,
  setHardwareSpecPartEnabled,
  specPartPinCount,
  updateHardwareSpecPart,
  verifyHardwareSpecPart,
  type HardwareSpecPart,
  type HardwareSpecPartSummary,
  type KicadSearchResult,
} from "@/api/hardwareSpecParts";
import { errMsg } from "@/api/client";
import { adminApi, type AdminLibraryReport } from "@/api/admin";

const list = ref<HardwareSpecPartSummary[]>([]);
const loading = ref(false);
const keyword = ref("");
const verifyingId = ref<number | null>(null);

/** 分页：服务端分页，关键词也下推到服务端 */
const page = ref(1);
const pageSize = ref(50);
const total = ref(0);

/** null = 还没查过，false = 服务端没装 KiCad 库 */
const libraryAvailable = ref<boolean | null>(null);

/** 当前页启用数（全量启用数需要单独查询，这里只展示本页） */
const enabledCount = computed(() => list.value.filter((item) => item.enabled === 1).length);

/** 全量统计（顶部指标卡）与状态筛选 */
const stats = ref<{ total: number; enabled: number; verified: number; failed: number } | null>(null);
const statusFilter = ref<"" | "enabled" | "disabled" | "verified" | "failed" | "unverified">("");

/** 表格多选（批量删除） */
const tableRef = ref<{ clearSelection: () => void } | null>(null);
const selectedIds = ref<number[]>([]);
const batchDeleting = ref(false);

async function loadStats() {
  try {
    stats.value = await getHardwareSpecPartStats();
  } catch {
    // 顶部统计失败不影响列表
  }
}

/** 库数据：官方 KiCad 库规模 + curated 额外库内容 */
const libReport = ref<AdminLibraryReport | null>(null);
const libLoading = ref(false);
const libOpen = ref(false);

async function loadLibrary(force = false) {
  libLoading.value = true;
  try {
    libReport.value = await adminApi.hardwareLibrary(force);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    libLoading.value = false;
  }
}

async function load() {
  loading.value = true;
  try {
    const result = await listHardwareSpecParts({
      page: page.value,
      pageSize: pageSize.value,
      keyword: keyword.value.trim() || undefined,
      status: statusFilter.value || undefined,
    });
    list.value = result.items;
    total.value = result.total;
    selectedIds.value = [];
    tableRef.value?.clearSelection();
    // 删到当前页空了：回退一页
    if (!result.items.length && result.total > 0 && page.value > 1) {
      page.value = Math.max(1, Math.ceil(result.total / pageSize.value));
      await load();
    }
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
  void loadStats();
}

function resetFilters() {
  keyword.value = "";
  statusFilter.value = "";
  search();
}

function onTableSelectionChange(rows: Array<{ id: number }>) {
  selectedIds.value = rows.map((row) => row.id);
}

/** 批量删除：走一次接口，后端单次上限 200 条 */
async function batchDelete() {
  const ids = [...selectedIds.value];
  if (!ids.length) return;
  try {
    await ElMessageBox.confirm(
      `确定要删除选中的 ${ids.length} 个器件吗？目录条目和 curated 里的库文件都会删除（官方库器件只删条目）。`,
      "批量删除器件",
      {
        type: "warning",
        confirmButtonText: `删除 ${ids.length} 项`,
        cancelButtonText: "取消",
      },
    );
  } catch {
    return;
  }
  batchDeleting.value = true;
  try {
    const result = await deleteHardwareSpecParts(ids);
    ElMessage.success(`已删除 ${result.deleted} 项${describeCleanup(result.cleanup)}`);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    batchDeleting.value = false;
  }
}

/** 把删除时的库文件清理结果拼成一句提示 */
function describeCleanup(cleanup?: {
  filesRemoved: number;
  librariesRemoved: string[];
  skipped: Array<{ libId: string; reason: string }>;
}): string {
  if (!cleanup) return "";
  const parts: string[] = [];
  if (cleanup.filesRemoved > 0) parts.push(`清理库文件 ${cleanup.filesRemoved} 个`);
  if (cleanup.librariesRemoved.length) parts.push(`移除空库 ${cleanup.librariesRemoved.join("、")}`);
  if (!parts.length) {
    const reason = cleanup.skipped[0]?.reason;
    parts.push(reason ? `未删库文件（${reason}）` : "未删库文件");
  }
  return `；${parts.join("，")}`;
}

function search() {
  page.value = 1;
  void load();
}

function onPageChange(next: number) {
  page.value = next;
  void load();
}

function onSizeChange(size: number) {
  pageSize.value = size;
  page.value = 1;
  void load();
}

async function loadStatus() {
  try {
    const status = await getKicadLibraryStatus();
    libraryAvailable.value = status.available;
  } catch {
    libraryAvailable.value = false;
  }
}

// ---------------------------------------------------------------- 从 KiCad 库检索导入

const searchVisible = ref(false);
const searchQuery = ref("");
const searching = ref(false);
const searchResults = ref<KicadSearchResult[]>([]);
const selected = ref<KicadSearchResult[]>([]);
const importingLib = ref(false);
const reloading = ref(false);

function openSearch() {
  searchVisible.value = true;
  searchResults.value = [];
  selected.value = [];
  if (!searchQuery.value.trim()) searchQuery.value = "";
}

async function doSearch() {
  const query = searchQuery.value.trim();
  if (!query) {
    ElMessage.warning("请输入关键词，例如 humidity sensor");
    return;
  }
  searching.value = true;
  try {
    searchResults.value = await searchKicadLibrary(query, 20);
    if (!searchResults.value.length) ElMessage.info("没有匹配的器件，换个关键词试试");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    searching.value = false;
  }
}

function onSelectionChange(rows: KicadSearchResult[]) {
  selected.value = rows;
}

/** 重新扫描库目录：LCSC 转换出的新库不用重启服务 */
async function reloadLibrary() {
  reloading.value = true;
  try {
    const status = await reloadKicadLibrary();
    libraryAvailable.value = status.available;
    if (status.available) {
      ElMessage.success(`库已重新扫描：${status.libs} 个库`);
    } else {
      ElMessage.warning("仍然没有找到 KiCad 库");
    }
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    reloading.value = false;
  }
}

// ---------------------------------------------------------------- 按 LCSC 料号拉取

const lcscVisible = ref(false);
const lcscText = ref("");
const lcscStatus = ref<{
  available: boolean;
  easyeda: boolean;
  easyedaBin: string;
  outputDir: string;
  error: string | null;
} | null>(null);
const lcscFetching = ref(false);
const lcscResults = ref<
  Array<{ lcscId: string; ok: boolean; libId?: string; error?: string }>
>([]);

async function openLcsc() {
  lcscVisible.value = true;
  lcscText.value = "";
  lcscResults.value = [];
  try {
    lcscStatus.value = await getLcscStatus();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function doLcscFetch() {
  if (!lcscText.value.trim()) {
    ElMessage.warning("请输入 LCSC 编号，例如 C2040");
    return;
  }
  lcscFetching.value = true;
  try {
    const result = await fetchLcscParts(lcscText.value);
    lcscResults.value = result.results;
    const okCount = result.results.filter((item) => item.ok).length;
    if (okCount > 0) {
      ElMessage.success(`已导入 ${okCount} 个器件（候选，试跑通过后启用）`);
      await load();
    } else {
      ElMessage.error("全部失败，原因见列表");
    }
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    lcscFetching.value = false;
  }
}

async function importSelected() {
  if (!selected.value.length) {
    ElMessage.warning("先勾选要导入的器件");
    return;
  }
  importingLib.value = true;
  try {
    const ids = selected.value.map((item) => item.libId);
    const result = await importKicadLibrary(ids);
    const skipped = result.skippedEntries.length
      ? `；跳过：${result.skippedEntries.map((item) => `${item.libId}（${item.reason}）`).join("；")}`
      : "";
    ElMessage.success(
      `导入完成：新增 ${result.inserted}，更新 ${result.updated}，跳过 ${result.skipped}${skipped}。导入的是候选，试跑通过后再启用。`,
    );
    searchVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    importingLib.value = false;
  }
}

// ---------------------------------------------------------------- 粘贴快照导入（服务端没有 KiCad 库时用）

const importVisible = ref(false);
const importText = ref("");
const importing = ref(false);

function openImport() {
  importText.value = "";
  importVisible.value = true;
}

async function doImport() {
  const raw = importText.value.trim();
  if (!raw) {
    ElMessage.warning("请粘贴 ingest 快照 JSON");
    return;
  }
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    ElMessage.error("不是合法的 JSON");
    return;
  }
  const entries = (snapshot as { entries?: unknown }).entries;
  if (!Array.isArray(entries) || !entries.length) {
    ElMessage.error("JSON 里没有 entries");
    return;
  }
  importing.value = true;
  try {
    const result = await importHardwareSpecSnapshot(snapshot);
    ElMessage.success(
      `导入完成：新增 ${result.inserted}，更新 ${result.updated}，跳过 ${result.skipped}。导入的是候选，试跑通过后再启用。`,
    );
    importVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    importing.value = false;
  }
}

// ---------------------------------------------------------------- 手工新增 / 编辑

interface PinRow {
  number: string;
  name: string;
}

const formVisible = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);
const form = ref({
  name: "",
  libId: "",
  footprint: "",
  kind: "other",
  description: "",
  keywords: "",
  integration: "",
  priority: 100,
  pins: [] as PinRow[],
});

const KINDS = ["mcu", "usb", "power", "sensor", "connector", "passive", "other"];

function pinsOf(part: HardwareSpecPart): PinRow[] {
  let raw = part.pins_json;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => ({
      number: String((item as { number?: unknown })?.number ?? "").trim(),
      name: String((item as { name?: unknown })?.name ?? "").trim(),
    }))
    .filter((item) => item.number);
}

function openCreate() {
  editingId.value = null;
  form.value = {
    name: "",
    libId: "",
    footprint: "",
    kind: "other",
    description: "",
    keywords: "",
    integration: "",
    priority: 100,
    pins: [{ number: "1", name: "" }],
  };
  formVisible.value = true;
}

/** 列表行不带 pins_json，编辑前按 id 拉详情 */
async function openEdit(part: HardwareSpecPartSummary) {
  try {
    const detail = await getHardwareSpecPart(part.id);
    editingId.value = detail.id;
    form.value = {
      name: detail.name,
      libId: detail.lib_id,
      footprint: detail.footprint ?? "",
      kind: detail.kind || "other",
      description: detail.description ?? "",
      keywords: detail.keywords ?? "",
      integration: detail.integration ?? "",
      priority: detail.priority ?? 100,
      pins: pinsOf(detail),
    };
    formVisible.value = true;
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function addPin() {
  form.value.pins.push({ number: "", name: "" });
}

async function saveForm() {
  const name = form.value.name.trim();
  const libId = form.value.libId.trim();
  if (!name || !libId) {
    ElMessage.warning("名称和 symbol（Library:Symbol）不能为空");
    return;
  }
  if (!libId.includes(":")) {
    ElMessage.warning("symbol 必须形如 Library:Symbol");
    return;
  }
  const pins = form.value.pins
    .map((pin) => ({ number: pin.number.trim(), name: pin.name.trim() }))
    .filter((pin) => pin.number);
  if (!pins.length) {
    ElMessage.warning("至少要有一个引脚号");
    return;
  }
  const duplicated = pins
    .map((pin) => pin.number)
    .filter((number, index, all) => all.indexOf(number) !== index);
  if (duplicated.length) {
    ElMessage.warning(`引脚号重复：${[...new Set(duplicated)].join(", ")}`);
    return;
  }

  saving.value = true;
  try {
    const payload = {
      name,
      libId,
      footprint: form.value.footprint.trim() || null,
      kind: form.value.kind,
      description: form.value.description.trim() || null,
      keywords: form.value.keywords.trim() || null,
      integration: form.value.integration.trim() || null,
      priority: Number(form.value.priority) || 100,
      pins,
    };
    if (editingId.value == null) {
      await createHardwareSpecPart(payload);
      ElMessage.success("已新增器件（候选），试跑通过后可启用");
    } else {
      await updateHardwareSpecPart(editingId.value, payload);
      ElMessage.success("已保存；引脚或封装有变化时会重置试跑状态");
    }
    formVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

// ---------------------------------------------------------------- 行操作

async function toggle(part: HardwareSpecPart) {
  const next = part.enabled !== 1;
  try {
    await setHardwareSpecPartEnabled(part.id, next);
    ElMessage.success(next ? "已启用，下一次生成生效" : "已停用");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

/** 试跑门禁：单器件编译 + DRC，通过后才允许启用 */
async function verify(part: HardwareSpecPart) {
  verifyingId.value = part.id;
  try {
    const result = await verifyHardwareSpecPart(part.id);
    if (result.ok) {
      ElMessage.success("试跑通过，可以启用了");
    } else {
      ElMessage.error(`试跑未通过：${result.error ?? "未知原因"}`);
    }
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    verifyingId.value = null;
  }
}

async function del(part: HardwareSpecPart) {
  try {
    await ElMessageBox.confirm(
      `确定要删除「${part.name}」吗？目录条目和 curated 里的库文件都会删除（官方库器件只删条目）。`,
      "删除器件",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    const result = await deleteHardwareSpecPart(part.id);
    ElMessage.success(`已删除${describeCleanup(result.cleanup)}`);
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(() => {
  void load();
  void loadStatus();
  void loadLibrary();
});
</script>

<template>
  <div>
    <header class="spec-parts-head">
      <div>
        <h2>硬件器件目录</h2>
        <p>
          候选器件库：<b>启用</b>后才会进入生成提示词；新增/导入的器件必须先「试跑」（单器件编译 + DRC）通过。
        </p>
      </div>
      <div class="spec-parts-actions">
        <el-tooltip
          v-if="libraryAvailable === false"
          content="服务端没有找到 KiCad 库（symbols/footprints），请改用「粘贴快照」导入"
          placement="bottom"
        >
          <span>
            <el-button type="primary" disabled>从 KiCad 库导入</el-button>
          </span>
        </el-tooltip>
        <el-button v-else type="primary" @click="openSearch">从 KiCad 库导入</el-button>
        <el-button @click="openLcsc">按料号拉取</el-button>
        <el-button @click="openCreate">手工新增</el-button>
        <el-button @click="openImport">粘贴快照</el-button>
      </div>
    </header>

    <section class="spec-parts-stats">
      <div class="spec-stat">
        <span>总条目</span>
        <strong>{{ stats?.total ?? total }}</strong>
      </div>
      <div class="spec-stat">
        <span>已启用</span>
        <strong>{{ stats?.enabled ?? enabledCount }}</strong>
      </div>
      <div class="spec-stat is-ok">
        <span>试跑通过</span>
        <strong>{{ stats ? stats.verified : "—" }}</strong>
      </div>
      <div class="spec-stat is-bad">
        <span>试跑失败</span>
        <strong>{{ stats ? stats.failed : "—" }}</strong>
      </div>
    </section>

    <el-card shadow="never" style="margin-bottom: 14px">
      <template #header>
        <div style="display: flex; align-items: center; justify-content: space-between">
          <span>库数据：官方 KiCad 库 + curated 额外库</span>
          <div style="display: flex; align-items: center; gap: 8px">
            <el-tag v-if="libReport" type="info" effect="plain">缓存 60s</el-tag>
            <el-button size="small" :loading="libLoading" @click="loadLibrary(true)">刷新</el-button>
            <el-button size="small" text @click="libOpen = !libOpen">
              {{ libOpen ? "收起" : "展开" }}
            </el-button>
          </div>
        </div>
      </template>

      <div v-if="libReport" v-show="libOpen">
        <el-descriptions v-if="libReport.official" :column="4" size="small" border>
          <el-descriptions-item label="官方符号库">
            {{ libReport.official.libraryCount }} 个
          </el-descriptions-item>
          <el-descriptions-item label="符号数">
            {{ libReport.official.symbolCount }}
          </el-descriptions-item>
          <el-descriptions-item label="官方封装库">
            {{ libReport.official.footprintLibraryCount }} 个
          </el-descriptions-item>
          <el-descriptions-item label="封装数">
            {{ libReport.official.footprintCount }}
          </el-descriptions-item>
        </el-descriptions>
        <div v-if="libReport.official" class="hwadmin-help" style="margin: 8px 0 12px">
          符号目录：<code>{{ libReport.official.symbolsDir }}</code><br />
          封装目录：<code>{{ libReport.official.footprintsDir }}</code>
        </div>

        <div v-if="libReport.official?.top?.length" style="margin-bottom: 12px">
          <span class="hwadmin-help">符号最多的库：</span>
          <el-tag
            v-for="item in libReport.official.top"
            :key="item.library"
            size="small"
            effect="plain"
            style="margin: 0 6px 6px 0"
          >
            {{ item.library }} · {{ item.symbols }}
          </el-tag>
        </div>

        <div class="hwadmin-help" style="margin-bottom: 8px">
          curated 额外库目录：<code>{{ libReport.curated.dirs.join("，") || "(未配置)" }}</code>
          · 共 <b>{{ libReport.curated.libraryCount }}</b> 个库 /
          <b>{{ libReport.curated.symbolCount }}</b> 个符号
        </div>

        <el-table
          v-if="libReport.curated.libraries.length"
          :data="libReport.curated.libraries"
          size="small"
          border
          style="width: 100%"
        >
          <el-table-column prop="lib" label="库名" width="260" />
          <el-table-column prop="symbolCount" label="符号数" width="90" />
          <el-table-column label="符号（前几个）" min-width="260">
            <template #default="{ row }">
              <el-tag
                v-for="symbol in row.symbols.slice(0, 6)"
                :key="symbol.name"
                size="small"
                effect="plain"
                style="margin: 0 4px 4px 0"
              >
                {{ symbol.name }}{{ symbol.pins ? ` · ${symbol.pins}脚` : "" }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="path" label="目录" min-width="220" show-overflow-tooltip />
        </el-table>
        <el-empty
          v-else
          description="curated 库为空：导入的 LCSC/网络器件会自动出现在这里"
          :image-size="60"
        />
      </div>
      <el-skeleton v-else :rows="3" animated />
    </el-card>

    <section class="spec-parts-toolbar">
      <el-input
        v-model="keyword"
        placeholder="按名称 / symbol / footprint 过滤"
        clearable
        style="width: 300px"
        @keyup.enter="search"
        @clear="search"
      />
      <el-select
        v-model="statusFilter"
        placeholder="全部状态"
        clearable
        style="width: 150px"
        @change="search"
      >
        <el-option label="已启用" value="enabled" />
        <el-option label="未启用" value="disabled" />
        <el-option label="试跑通过" value="verified" />
        <el-option label="试跑失败" value="failed" />
        <el-option label="未试跑" value="unverified" />
      </el-select>
      <el-button @click="search">搜索</el-button>
      <el-button text @click="resetFilters">重置</el-button>
      <div class="spacer" />
      <span v-if="selectedIds.length" class="spec-parts-selected">
        已选 {{ selectedIds.length }} 项
      </span>
      <el-button
        type="danger"
        plain
        :disabled="!selectedIds.length"
        :loading="batchDeleting"
        @click="batchDelete"
      >
        批量删除
      </el-button>
    </section>

    <el-table
      ref="tableRef"
      :data="list"
      v-loading="loading"
      row-key="id"
      stripe
      style="width: 100%"
      empty-text="还没有器件：点右上角「从 KiCad 库导入」或「手工新增」"
      @selection-change="onTableSelectionChange"
    >
      <el-table-column type="selection" width="46" />
      <el-table-column label="名称" min-width="200">
        <template #default="{ row }">
          <div class="spec-name">
            <span>{{ row.name }}</span>
            <el-tag v-if="row.kind && row.kind !== 'other'" size="small" effect="plain">
              {{ row.kind }}
            </el-tag>
            <el-tag v-if="row.integration" size="small" type="warning" effect="plain" title="已填写「内部已集成」说明，生成时会避免重复设计">
              集成
            </el-tag>
          </div>
          <div v-if="row.description" class="muted spec-desc">
            {{ row.description.slice(0, 70) }}
          </div>
        </template>
      </el-table-column>
      <el-table-column label="内部已集成" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <span v-if="row.integration" class="spec-integration">{{ row.integration }}</span>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>
      <el-table-column label="symbol" min-width="190" show-overflow-tooltip>
        <template #default="{ row }">
          <code class="spec-code">{{ row.lib_id }}</code>
        </template>
      </el-table-column>
      <el-table-column label="footprint" min-width="200" show-overflow-tooltip>
        <template #default="{ row }">
          <code class="spec-code">{{ row.footprint || "—" }}</code>
        </template>
      </el-table-column>
      <el-table-column label="引脚" width="64" align="center">
        <template #default="{ row }">{{ specPartPinCount(row) }}</template>
      </el-table-column>
      <el-table-column label="来源" width="112">
        <template #default="{ row }">
          <el-tag size="small" effect="plain">{{ row.source }}</el-tag>
          <div v-if="row.catalog_version" class="muted spec-desc">
            {{ row.catalog_version }}
          </div>
        </template>
      </el-table-column>
      <el-table-column label="校验" width="96" align="center">
        <template #default="{ row }">
          <el-tooltip
            v-if="row.verify_status === 'failed' && row.verify_error"
            :content="row.verify_error"
            placement="top"
          >
            <el-tag size="small" type="danger" effect="light">未通过</el-tag>
          </el-tooltip>
          <el-tag
            v-else
            size="small"
            :type="row.verify_status === 'ok' ? 'success' : 'info'"
            effect="light"
          >
            {{ row.verify_status === "ok" ? "已通过" : "未试跑" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="启用" width="76" align="center">
        <template #default="{ row }">
          <el-switch :model-value="row.enabled === 1" @change="toggle(row)" />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="176" fixed="right">
        <template #default="{ row }">
          <el-button size="small" link type="primary" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" link :loading="verifyingId === row.id" @click="verify(row)">
            试跑
          </el-button>
          <el-button size="small" link type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="spec-parts-pagination">
      <el-pagination
        background
        layout="total, sizes, prev, pager, next, jumper"
        :total="total"
        :current-page="page"
        :page-size="pageSize"
        :page-sizes="[20, 50, 100, 200]"
        @current-change="onPageChange"
        @size-change="onSizeChange"
      />
    </div>

    <!-- 从 KiCad 库检索导入 -->
    <el-dialog v-model="searchVisible" title="从 KiCad 官方库导入" width="860px">
      <div style="display: flex; gap: 8px; margin-bottom: 12px">
        <el-input
          v-model="searchQuery"
          placeholder="例如 humidity sensor / usb-c / esp32"
          clearable
          @keyup.enter="doSearch"
        />
        <el-button type="primary" :loading="searching" @click="doSearch">搜索</el-button>
        <el-button text :loading="reloading" @click="reloadLibrary">刷新库</el-button>
      </div>
      <el-table
        :data="searchResults"
        border
        height="360"
        empty-text="输入关键词搜索 KiCad 官方库（首次搜索约 6 秒）"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="46" />
        <el-table-column label="名称" min-width="160">
          <template #default="{ row }">
            <div>
              {{ row.name }}
              <el-tag
                v-if="row.lcsc"
                size="small"
                type="warning"
                effect="plain"
                style="margin-left: 6px"
              >
                {{ row.lcsc }}
              </el-tag>
            </div>
            <div v-if="row.description" class="muted" style="font-size: 12px">
              {{ row.description.slice(0, 60) }}
            </div>
          </template>
        </el-table-column>
        <el-table-column label="symbol" min-width="200">
          <template #default="{ row }">
            <code style="font-size: 12px">{{ row.libId }}</code>
          </template>
        </el-table-column>
        <el-table-column label="footprint" min-width="240">
          <template #default="{ row }">
            <code style="font-size: 12px">{{ row.footprint || "（无默认封装）" }}</code>
          </template>
        </el-table-column>
        <el-table-column label="引脚" width="64" align="center">
          <template #default="{ row }">{{ row.pinCount }}</template>
        </el-table-column>
      </el-table>
      <template #footer>
        <div style="display: flex; align-items: center; justify-content: space-between">
          <span class="muted" style="font-size: 12px">
            导入后为候选，需「试跑」通过再启用
          </span>
          <div>
            <el-button @click="searchVisible = false">取消</el-button>
            <el-button type="primary" :loading="importingLib" @click="importSelected">
              导入选中（{{ selected.length }}）
            </el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 手工新增 / 编辑 -->
    <el-dialog
      v-model="formVisible"
      :title="editingId == null ? '手工新增器件' : '编辑器件'"
      width="720px"
    >
      <el-form label-width="96px">
        <el-form-item label="名称">
          <el-input v-model="form.name" placeholder="例如 SHT30-DIS" maxlength="120" />
        </el-form-item>
        <el-form-item label="symbol">
          <el-input v-model="form.libId" placeholder="Library:Symbol，例如 Sensor_Humidity:SHT30-DIS" />
        </el-form-item>
        <el-form-item label="footprint">
          <el-input v-model="form.footprint" placeholder="Library:Footprint，留空则无法试跑/启用" />
        </el-form-item>
        <el-form-item label="分类">
          <el-select v-model="form.kind" style="width: 200px">
            <el-option v-for="kind in KINDS" :key="kind" :label="kind" :value="kind" />
          </el-select>
          <span class="muted" style="margin-left: 10px; font-size: 12px">
            优先级
          </span>
          <el-input-number v-model="form.priority" :min="0" :step="10" style="margin-left: 6px" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" maxlength="500" />
        </el-form-item>
        <el-form-item label="关键词">
          <el-input v-model="form.keywords" maxlength="255" placeholder="用于预筛，逗号分隔" />
        </el-form-item>
        <el-form-item label="内部已集成">
          <el-input
            v-model="form.integration"
            type="textarea"
            :rows="3"
            maxlength="1000"
            show-word-limit
            placeholder="自建器件的参考信息：写清模组内部已有什么、不要重复设计什么。例如：内置麦克风、音频 Codec 与 1W 功放；咪头/喇叭直接接模组 MIC±/SPK±，不要再放 MEMS 麦克风或功放芯片。"
          />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            这段说明会随器件一起注入硬件生成提示词（选型/规划/修复），并明确「已集成功能不要重复设计」；
            内置语音模组（CI-03T / SU-03T 等）已有平台资料，这里用于自建模组的补充约束。
          </div>
        </el-form-item>
        <el-form-item label="引脚">
          <div style="width: 100%">
            <div
              v-for="(pin, index) in form.pins"
              :key="index"
              style="display: flex; gap: 8px; margin-bottom: 6px"
            >
              <el-input v-model="pin.number" placeholder="引脚号（1 / A1）" style="width: 120px" />
              <el-input v-model="pin.name" placeholder="名称（可空）" style="width: 200px" />
              <el-button link type="danger" @click="form.pins.splice(index, 1)">删除</el-button>
            </div>
            <el-button size="small" @click="addPin">+ 添加引脚</el-button>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveForm">保存</el-button>
      </template>
    </el-dialog>

    <!-- 按 LCSC 料号拉取 -->
    <el-dialog v-model="lcscVisible" title="按 LCSC 料号拉取" width="780px">
      <el-alert
        v-if="lcscStatus && !lcscStatus.available"
        type="warning"
        :closable="false"
        show-icon
        :title="lcscStatus.error || '服务端不可用：需要 easyeda2kicad 与可用的 KiCad 库'"
      />
      <div v-if="lcscStatus" class="muted" style="font-size: 12px; margin: 10px 0">
        输出目录：{{ lcscStatus.outputDir }} · 可执行文件：{{ lcscStatus.easyedaBin }}
      </div>
      <el-input
        v-model="lcscText"
        type="textarea"
        :rows="3"
        placeholder="C2040, C20197（最多 10 个，逗号或换行分隔）"
      />
      <el-table
        v-if="lcscResults.length"
        :data="lcscResults"
        border
        height="240"
        style="margin-top: 12px"
      >
        <el-table-column prop="lcscId" label="料号" width="110" />
        <el-table-column label="结果" width="90">
          <template #default="{ row }">
            <el-tag :type="row.ok ? 'success' : 'danger'" size="small" effect="light">
              {{ row.ok ? "成功" : "失败" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="libId" label="symbol" min-width="210" />
        <el-table-column prop="error" label="原因" min-width="230" />
      </el-table>
      <template #footer>
        <el-button @click="lcscVisible = false">关闭</el-button>
        <el-button
          type="primary"
          :loading="lcscFetching"
          :disabled="lcscStatus ? !lcscStatus.available : false"
          @click="doLcscFetch"
        >
          拉取并导入
        </el-button>
      </template>
    </el-dialog>

    <!-- 粘贴 ingest 快照（服务端无 KiCad 库时用） -->
    <el-dialog v-model="importVisible" title="粘贴 KiCad ingest 快照" width="720px">
      <el-form label-width="90px">
        <el-form-item label="快照 JSON">
          <el-input
            v-model="importText"
            type="textarea"
            :rows="12"
            placeholder="把 data/kicad-catalog-ingest.json 的内容粘贴到这里"
          />
        </el-form-item>
        <el-form-item label="说明">
          <span class="muted" style="font-size: 12px">
            导入的都是候选（enabled=0），确认没问题后逐个试跑并启用
          </span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="importVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" @click="doImport">导入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.spec-parts-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.spec-parts-head h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--c-text);
}

.spec-parts-head p {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--c-text2);
}

.spec-parts-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.spec-parts-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.spec-stat {
  padding: 12px 14px;
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-surface);
}

.spec-stat span {
  display: block;
  font-size: 12px;
  color: var(--c-text2);
}

.spec-stat strong {
  display: block;
  margin-top: 2px;
  font-size: 22px;
  line-height: 1.3;
  color: var(--c-text);
}

.spec-stat.is-ok strong {
  color: var(--c-success);
}

.spec-stat.is-bad strong {
  color: var(--c-danger);
}

.spec-parts-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.spec-parts-toolbar .spacer {
  flex: 1;
}

.spec-parts-selected {
  font-size: 12px;
  color: var(--c-text2);
}

.spec-name {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--c-text);
}

.spec-desc {
  margin-top: 2px;
  font-size: 11.5px;
}

.spec-code {
  font-size: 12px;
  color: var(--c-text2);
}

/* 「内部已集成」说明：自建模组的关键约束，生成时用来避免重复设计 */
.spec-integration {
  font-size: 12px;
  line-height: 1.5;
  color: var(--c-warning, #b45309);
}

.spec-parts-pagination {
  display: flex;
  justify-content: flex-end;
  margin: 12px 0 16px;
}

@media (max-width: 900px) {
  .spec-parts-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
