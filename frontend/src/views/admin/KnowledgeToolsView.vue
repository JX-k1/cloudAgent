<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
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
</style>
