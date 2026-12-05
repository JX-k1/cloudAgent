<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type DocsMcpProbe,
  type DocsSettings,
  type KnowledgeSource,
  type SoftwareKnowledgeItem,
  type SoftwareSkillItem,
  type ToolAuditItem,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const activeTab = ref<"knowledge" | "skills" | "audits">("knowledge");

const source = ref<KnowledgeSource | null>(null);
const knowledgeLoading = ref(false);
const knowledge = ref<SoftwareKnowledgeItem[]>([]);
const skillsLoading = ref(false);
const skills = ref<SoftwareSkillItem[]>([]);
const auditLoading = ref(false);
const audits = ref<ToolAuditItem[]>([]);
const auditTotal = ref(0);
const auditPage = ref(1);
const auditPageSize = 30;
const auditTool = ref("");
const auditStatus = ref("");

// ── 文档站 MCP 接入配置（表单预填默认值，保存后以数据库为准） ──
const docsSettings = ref<DocsSettings | null>(null);
const docsLoading = ref(false);
const docsSaving = ref(false);
const docsTesting = ref(false);
const docsProbe = ref<DocsMcpProbe | null>(null);
const docsForm = ref({
  mcpUrl: "",
  docsSiteUrl: "",
  enabled: true,
  requestTimeoutMs: "",
  initTimeoutMs: "",
});

/** 任一参数被后台保存过，就不再是纯默认值 */
const docsCustomized = computed(() =>
  Object.values(docsSettings.value?.overrides ?? {}).some(
    (value) => value !== null && value !== undefined,
  ),
);

/** 文档站页面地址默认由 MCP 地址推导（去掉末尾 /mcp） */
function deriveDocsSiteUrl(mcpUrl: string): string {
  return mcpUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/mcp$/i, "");
}

// 改 MCP 地址时，同步仍是“推导值”的页面地址，避免存下过期链接
watch(
  () => docsForm.value.mcpUrl,
  (next, previous) => {
    const site = docsForm.value.docsSiteUrl.trim();
    if (!site || site === deriveDocsSiteUrl(previous ?? "")) {
      docsForm.value.docsSiteUrl = deriveDocsSiteUrl(next);
    }
  },
);

function formatDate(value: string): string {
  return String(value || "").replace("T", " ").slice(0, 19);
}

function parseList(value: string | null): string[] {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

function docsHref(route?: string): string {
  const base = source.value?.docsSiteUrl?.replace(/\/+$/, "") || "";
  const path = route?.trim();
  if (!base || !path) return "";
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

function openDoc(route?: string): void {
  const href = docsHref(route);
  if (!href) {
    ElMessage.warning("文档站地址未配置，无法打开");
    return;
  }
  window.open(href, "_blank", "noopener");
}

function openDocsHome(): void {
  const base = source.value?.docsSiteUrl;
  if (!base) {
    ElMessage.warning("文档站地址未配置");
    return;
  }
  window.open(base, "_blank", "noopener");
}

function knowledgeRoute(row: SoftwareKnowledgeItem): string {
  return row.docsRoute || `/software/knowledge/${encodeURIComponent(row.slug)}`;
}

function skillRoute(row: SoftwareSkillItem): string {
  return row.docsRoute || `/software/skills/${encodeURIComponent(row.slug)}`;
}

async function loadSource() {
  try {
    source.value = await adminApi.knowledgeSource();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function applyDocsSettings(next: DocsSettings) {
  docsSettings.value = next;
  // 数据库为空时直接显示默认值，管理员一眼能看到当前实际在用的参数
  docsForm.value = {
    mcpUrl: next.overrides.mcpUrl ?? next.defaults.mcpUrl,
    docsSiteUrl: next.overrides.docsSiteUrl ?? next.docsSiteUrl,
    enabled: next.enabled,
    requestTimeoutMs: String(
      next.overrides.requestTimeoutMs ?? next.defaults.requestTimeoutMs,
    ),
    initTimeoutMs: String(next.overrides.initTimeoutMs ?? next.defaults.initTimeoutMs),
  };
}

async function loadDocsSettings() {
  docsLoading.value = true;
  try {
    applyDocsSettings(await adminApi.docsSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    docsLoading.value = false;
  }
}

function parseDocsTimeout(value: string): { ok: boolean; value: number | null } {
  const text = value.trim();
  if (!text) return { ok: true, value: null };
  const number = Number(text);
  if (!Number.isFinite(number) || number <= 0) return { ok: false, value: null };
  return { ok: true, value: Math.round(number) };
}

async function saveDocsSettings() {
  const requestTimeout = parseDocsTimeout(docsForm.value.requestTimeoutMs);
  const initTimeout = parseDocsTimeout(docsForm.value.initTimeoutMs);
  if (!requestTimeout.ok || !initTimeout.ok) {
    ElMessage.warning("超时请填正整数毫秒，或清空使用默认值");
    return;
  }
  docsSaving.value = true;
  try {
    const next = await adminApi.updateDocsSettings({
      mcpUrl: docsForm.value.mcpUrl.trim(),
      docsSiteUrl: docsForm.value.docsSiteUrl.trim(),
      enabled: docsForm.value.enabled,
      requestTimeoutMs: requestTimeout.value,
      initTimeoutMs: initTimeout.value,
    });
    applyDocsSettings(next);
    docsProbe.value = null;
    await loadSource();
    ElMessage.success("文档站 MCP 配置已保存，下一轮对话立即生效");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    docsSaving.value = false;
  }
}

async function testDocsMcp() {
  docsTesting.value = true;
  docsProbe.value = null;
  try {
    const probe = await adminApi.testDocsMcp(docsForm.value.mcpUrl.trim() || undefined);
    docsProbe.value = probe;
    if (probe.ok) ElMessage.success(`连接成功：${probe.pageCount} 页文档`);
    else ElMessage.error(probe.error || "连接失败");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    docsTesting.value = false;
  }
}

function resetDocsForm() {
  const defaults = docsSettings.value?.defaults;
  docsForm.value = {
    mcpUrl: defaults?.mcpUrl ?? "",
    docsSiteUrl: defaults?.docsSiteUrl ?? "",
    enabled: defaults?.enabled ?? true,
    requestTimeoutMs: defaults ? String(defaults.requestTimeoutMs) : "",
    initTimeoutMs: defaults ? String(defaults.initTimeoutMs) : "",
  };
  docsProbe.value = null;
  ElMessage.info("已填入默认值，点击“保存配置”后生效");
}

async function loadKnowledge() {
  knowledgeLoading.value = true;
  try {
    knowledge.value = await adminApi.softwareKnowledge();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    knowledgeLoading.value = false;
  }
}

async function loadSkills() {
  skillsLoading.value = true;
  try {
    skills.value = await adminApi.softwareSkills();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    skillsLoading.value = false;
  }
}

async function loadAudits(targetPage = auditPage.value) {
  auditLoading.value = true;
  try {
    const data = await adminApi.toolAudits({
      page: targetPage,
      pageSize: auditPageSize,
      tool: auditTool.value.trim(),
      status: auditStatus.value,
    });
    audits.value = data.list;
    auditTotal.value = data.total;
    auditPage.value = data.page;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    auditLoading.value = false;
  }
}

function searchAudits() {
  void loadAudits(1);
}

function onTabChange(name: string | number) {
  if (name === "knowledge" && !knowledge.value.length) void loadKnowledge();
  if (name === "skills" && !skills.value.length) void loadSkills();
  if (name === "audits" && !audits.value.length) void loadAudits(1);
}

onMounted(() => {
  void loadSource();
  void loadDocsSettings();
  void loadKnowledge();
});
</script>

<template>
  <div>
    <div class="toolbar">
      <div>
        <h2 class="page-h2">知识与工具</h2>
        <p class="page-desc">
          软件知识和软件 Skill 已迁移到文档站，本页只读；工具调用审计仍在这里查看。
        </p>
      </div>
      <el-button
        type="primary"
        :disabled="!source?.docsSiteUrl"
        @click="openDocsHome"
      >
        打开文档站
      </el-button>
    </div>

    <el-card v-loading="docsLoading" shadow="never" class="docs-card">
      <template #header>
        <div class="toolbar docs-card-header">
          <div>
            <strong>文档站 MCP 接入</strong>
            <span class="docs-sub">
              芯片、软件、平台、硬件与示例知识都从这里检索；保存后下一轮对话即生效。
            </span>
          </div>
          <div class="docs-status">
            <el-tag :type="docsSettings?.enabled ? 'success' : 'info'" effect="light">
              {{ docsSettings?.enabled ? "已启用" : "已停用" }}
            </el-tag>
            <el-tag type="info" effect="plain">
              参数来源：{{ docsCustomized ? "后台配置" : "默认值" }}
            </el-tag>
          </div>
        </div>
      </template>

      <el-form label-width="140px" class="docs-form">
        <el-form-item label="MCP 地址">
          <el-input
            v-model="docsForm.mcpUrl"
            maxlength="500"
            placeholder="https://<文档站域名>/mcp"
          />
          <div class="docs-hint">
            只支持 http/https，末尾斜杠会被去掉；默认 {{ docsSettings?.defaults.mcpUrl }}。
          </div>
        </el-form-item>
        <el-form-item label="文档站页面地址">
          <el-input
            v-model="docsForm.docsSiteUrl"
            maxlength="500"
            placeholder="留空则按 MCP 地址自动推导"
          />
          <div class="docs-hint">
            用于“查看文档”跳转；默认 {{ docsSettings?.defaults.docsSiteUrl }}（MCP 地址去掉末尾 /mcp）。
          </div>
        </el-form-item>
        <el-form-item label="启用文档站 MCP">
          <el-switch v-model="docsForm.enabled" active-text="启用" inactive-text="停用" />
          <div class="docs-hint">
            默认启用；停用后对话不再注册 list_chip_docs / search_chip_docs / read_chip_doc 等文档工具。
          </div>
        </el-form-item>
        <el-form-item label="超时（毫秒）">
          <div class="docs-timeouts">
            <el-input
              v-model="docsForm.requestTimeoutMs"
              placeholder="请求超时"
              style="width: 220px"
            />
            <el-input
              v-model="docsForm.initTimeoutMs"
              placeholder="握手超时"
              style="width: 220px"
            />
          </div>
          <div class="docs-hint">
            默认 {{ docsSettings?.defaults.requestTimeoutMs }} / {{ docsSettings?.defaults.initTimeoutMs }}；
            允许范围 1000–120000 / 1000–60000。
          </div>
        </el-form-item>
      </el-form>

      <div class="docs-actions">
        <el-button type="primary" :loading="docsSaving" @click="saveDocsSettings">
          保存配置
        </el-button>
        <el-button :loading="docsTesting" @click="testDocsMcp">测试连接</el-button>
        <el-button @click="resetDocsForm">恢复默认值</el-button>
        <span class="docs-hint">当前生效：{{ docsSettings?.mcpUrl || "-" }}</span>
      </div>

      <el-alert
        v-if="docsProbe"
        :type="docsProbe.ok ? 'success' : 'error'"
        :closable="false"
        show-icon
        class="docs-probe"
      >
        <template #title>
          {{
            docsProbe.ok
              ? `连接成功：${docsProbe.pageCount} 页 / ${docsProbe.tools.length} 个工具`
              : `连接失败：${docsProbe.error || "未知错误"}`
          }}
        </template>
        <div v-if="docsProbe.ok" class="docs-probe-detail">
          <div v-if="docsProbe.samples.length">样例：{{ docsProbe.samples.join("、") }}</div>
          <div v-if="docsProbe.tools.length">工具：{{ docsProbe.tools.join("、") }}</div>
          <div v-if="docsProbe.warning">{{ docsProbe.warning }}</div>
        </div>
      </el-alert>
    </el-card>

    <el-alert type="info" :closable="false" show-icon style="margin-bottom: 14px">
      <template #title>内容编辑已迁移到文档站</template>
      <div class="migration-note">
        修改软件知识或 Skill 请到文档站编辑并发布；这里保留列表用于排查和跳转。
        <span v-if="source?.docsSiteUrl" class="muted">
          文档站：{{ source.docsSiteUrl }}
        </span>
      </div>
    </el-alert>

    <el-tabs v-model="activeTab" @tab-change="onTabChange">
      <el-tab-pane label="软件知识（只读）" name="knowledge">
        <div class="toolbar">
          <span class="muted">共 {{ knowledge.length }} 条知识</span>
          <span class="muted">编辑请到文档站</span>
        </div>
        <el-table :data="knowledge" v-loading="knowledgeLoading" border>
          <el-table-column prop="title" label="标题" min-width="200" show-overflow-tooltip />
          <el-table-column prop="category" label="分类" width="120" />
          <el-table-column prop="tags" label="标签" min-width="180" show-overflow-tooltip />
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag :type="row.enabled ? 'success' : 'info'" effect="light">
                {{ row.enabled ? "启用" : "停用" }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="文档路由" min-width="240" show-overflow-tooltip>
            <template #default="{ row }">{{ knowledgeRoute(row) }}</template>
          </el-table-column>
          <el-table-column label="更新时间" width="170">
            <template #default="{ row }">{{ formatDate(row.updated_at) }}</template>
          </el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" @click="openDoc(knowledgeRoute(row))">
                查看文档
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="软件 Skill（只读）" name="skills">
        <div class="toolbar">
          <span class="muted">共 {{ skills.length }} 个 Skill</span>
          <span class="muted">编辑请到文档站</span>
        </div>
        <el-table :data="skills" v-loading="skillsLoading" border>
          <el-table-column prop="name" label="名称" min-width="200" show-overflow-tooltip />
          <el-table-column prop="description" label="说明" min-width="260" show-overflow-tooltip />
          <el-table-column prop="tags" label="标签" min-width="160" show-overflow-tooltip />
          <el-table-column label="步骤" width="80">
            <template #default="{ row }">{{ parseList(row.steps_json).length }}</template>
          </el-table-column>
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag :type="row.enabled ? 'success' : 'info'" effect="light">
                {{ row.enabled ? "启用" : "停用" }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="文档路由" min-width="240" show-overflow-tooltip>
            <template #default="{ row }">{{ skillRoute(row) }}</template>
          </el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" @click="openDoc(skillRoute(row))">
                查看文档
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="工具调用审计" name="audits">
        <div class="toolbar audit-toolbar">
          <el-select v-model="auditTool" placeholder="全部工具" style="width: 220px" @change="searchAudits">
            <el-option label="全部工具" value="" />
            <el-option label="web_search" value="web_search" />
            <el-option label="get_current_time" value="get_current_time" />
            <el-option label="search_software_knowledge" value="search_software_knowledge" />
            <el-option label="get_software_skill" value="get_software_skill" />
            <el-option label="list_chip_docs" value="list_chip_docs" />
            <el-option label="search_chip_docs" value="search_chip_docs" />
            <el-option label="read_chip_doc" value="read_chip_doc" />
          </el-select>
          <el-select v-model="auditStatus" placeholder="全部状态" style="width: 150px" @change="searchAudits">
            <el-option label="全部状态" value="" />
            <el-option label="成功" value="success" />
            <el-option label="失败" value="error" />
            <el-option label="拒绝" value="denied" />
          </el-select>
          <el-button type="primary" @click="searchAudits">搜索</el-button>
          <el-button @click="loadAudits(auditPage)">刷新</el-button>
          <span class="muted">共 {{ auditTotal }} 条调用</span>
        </div>
        <el-table :data="audits" v-loading="auditLoading" border>
          <el-table-column label="时间" width="170">
            <template #default="{ row }">{{ formatDate(row.created_at) }}</template>
          </el-table-column>
          <el-table-column prop="tool_name" label="工具" width="210" />
          <el-table-column prop="permission" label="权限" width="90" />
          <el-table-column label="状态" width="90">
            <template #default="{ row }">
              <el-tag
                :type="row.status === 'success' ? 'success' : row.status === 'denied' ? 'warning' : 'danger'"
                effect="light"
              >
                {{ row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="耗时" width="90">
            <template #default="{ row }">{{ row.duration_ms }}ms</template>
          </el-table-column>
          <el-table-column label="用户/会话" width="130">
            <template #default="{ row }">
              {{ row.user_id ?? "-" }} / {{ row.conversation_id ?? "-" }}
            </template>
          </el-table-column>
          <el-table-column label="参数/结果" min-width="320">
            <template #default="{ row }">
              <div class="audit-detail">
                <span>{{ row.args_json }}</span>
                <small v-if="row.result_preview">→ {{ row.result_preview }}</small>
                <small v-if="row.error" class="audit-error">{{ row.error }}</small>
              </div>
            </template>
          </el-table-column>
        </el-table>
        <div style="display: flex; justify-content: center; padding: 14px">
          <el-pagination
            layout="prev, pager, next"
            :total="auditTotal"
            :page-size="auditPageSize"
            :current-page="auditPage"
            @current-change="loadAudits"
          />
        </div>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.page-desc {
  margin: 5px 0 0;
  color: var(--c-text3);
  font-size: 12px;
}

.migration-note {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  line-height: 1.6;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.audit-toolbar {
  justify-content: flex-start;
  flex-wrap: wrap;
}

.audit-detail {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  color: var(--c-text3);
  font-size: 11px;
  line-height: 1.5;
  word-break: break-all;
}

.audit-detail span {
  color: var(--c-text2);
}

.audit-error {
  color: var(--c-danger);
}

.docs-card {
  margin-bottom: 14px;
}

.docs-card-header {
  margin-bottom: 0;
}

.docs-sub {
  margin-left: 8px;
  color: var(--c-text3);
  font-size: 12px;
}

.docs-status {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.docs-form {
  max-width: 900px;
}

.docs-form :deep(.el-form-item__content) {
  flex-direction: column;
  align-items: stretch;
}

.docs-hint {
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.6;
  text-align: left;
}

.docs-timeouts {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.docs-actions {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 4px;
}

.docs-probe {
  margin-top: 12px;
}

.docs-probe-detail {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.6;
}
</style>
