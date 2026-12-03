<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminRequirementBriefDetail,
  type AdminRequirementBriefList,
  type AdminRequirementBriefSummary,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const loading = ref(false);
const list = ref<AdminRequirementBriefSummary[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const status = ref("");
const keyword = ref("");
const stats = ref<AdminRequirementBriefList["stats"]>({
  clarifying: 0,
  awaiting_confirmation: 0,
  confirmed: 0,
  cancelled: 0,
  total: 0,
});

const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<AdminRequirementBriefDetail | null>(null);

function statusLabel(value: string): string {
  if (value === "clarifying") return "待澄清";
  if (value === "awaiting_confirmation") return "待确认";
  if (value === "confirmed") return "已确认";
  if (value === "cancelled") return "已取消";
  return value;
}

function statusType(value: string): "warning" | "primary" | "success" | "info" {
  if (value === "clarifying") return "warning";
  if (value === "awaiting_confirmation") return "primary";
  if (value === "confirmed") return "success";
  return "info";
}

function formatDate(value: string): string {
  return String(value || "").replace("T", " ").slice(0, 19);
}

function eventLabel(value: string): string {
  if (value === "created") return "创建";
  if (value === "updated") return "更新";
  if (value === "confirmed") return "确认执行";
  if (value === "cancelled") return "取消";
  if (value === "reverted") return "撤回确认";
  if (value === "backfilled") return "历史回填";
  if (value === "execution_running") return "开始执行";
  if (value === "execution_completed") return "执行完成";
  if (value === "execution_failed") return "执行失败";
  if (value === "execution_timeout") return "执行超时";
  return value;
}

function feasibilityLabel(value: string): string {
  if (value === "blocked") return "硬件阻断";
  if (value === "caution") return "需留意";
  return "软件范围";
}

function feasibilityType(value: string): "danger" | "warning" | "success" {
  if (value === "blocked") return "danger";
  if (value === "caution") return "warning";
  return "success";
}

function executionLabel(value: string | null): string {
  if (value === "running") return "执行中";
  if (value === "completed") return "已完成";
  if (value === "failed") return "失败";
  if (value === "timeout") return "超时";
  return "未执行";
}

function executionType(value: string | null): "primary" | "success" | "danger" | "info" {
  if (value === "running") return "primary";
  if (value === "completed") return "success";
  if (value === "failed" || value === "timeout") return "danger";
  return "info";
}

async function load(targetPage = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.requirementBriefs({
      page: targetPage,
      pageSize,
      status: status.value,
      keyword: keyword.value.trim(),
    });
    list.value = data.list;
    total.value = data.total;
    page.value = data.page;
    stats.value = data.stats;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function search() {
  void load(1);
}

async function openDetail(row: AdminRequirementBriefSummary) {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await adminApi.requirementBrief(row.id);
  } catch (e) {
    ElMessage.error(errMsg(e));
    detailVisible.value = false;
  } finally {
    detailLoading.value = false;
  }
}

onMounted(() => {
  void load(1);
});
</script>

<template>
  <div>
    <div class="toolbar">
      <div>
        <h2 class="page-h2">需求简报</h2>
        <p class="page-desc">查看用户在产品对话中生成的需求、澄清问题和执行计划。</p>
      </div>
      <span class="muted">共 {{ total }} 份简报</span>
    </div>

    <div class="stat-grid brief-stats">
      <button class="stat-card is-button" type="button" @click="status = 'clarifying'; search()">
        <div class="label">待澄清</div>
        <div class="value" style="color: var(--c-warning)">{{ stats.clarifying }}</div>
      </button>
      <button class="stat-card is-button" type="button" @click="status = 'awaiting_confirmation'; search()">
        <div class="label">待确认</div>
        <div class="value" style="color: var(--c-primary)">{{ stats.awaiting_confirmation }}</div>
      </button>
      <button class="stat-card is-button" type="button" @click="status = 'confirmed'; search()">
        <div class="label">已确认</div>
        <div class="value" style="color: var(--c-success)">{{ stats.confirmed }}</div>
      </button>
      <button class="stat-card is-button" type="button" @click="status = 'cancelled'; search()">
        <div class="label">已取消</div>
        <div class="value">{{ stats.cancelled }}</div>
      </button>
      <button class="stat-card is-button" type="button" @click="status = ''; search()">
        <div class="label">全部</div>
        <div class="value">{{ stats.total }}</div>
      </button>
    </div>

    <div class="toolbar brief-toolbar">
      <el-select v-model="status" placeholder="全部状态" style="width: 150px" @change="search">
        <el-option label="全部状态" value="" />
        <el-option label="待澄清" value="clarifying" />
        <el-option label="待确认" value="awaiting_confirmation" />
        <el-option label="已确认" value="confirmed" />
        <el-option label="已取消" value="cancelled" />
      </el-select>
      <input
        v-model="keyword"
        class="search-input"
        placeholder="搜索摘要 / 会话标题 / 用户..."
        @keydown.enter="search"
      />
      <el-button type="primary" @click="search">搜索</el-button>
      <el-button @click="load(page)">刷新</el-button>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column label="版本" width="80">
        <template #default="{ row }">v{{ row.version }}</template>
      </el-table-column>
      <el-table-column label="需求摘要" min-width="260" show-overflow-tooltip>
        <template #default="{ row }">
          <div class="brief-summary-cell">
            <strong>{{ row.summary || "（未填写摘要）" }}</strong>
            <span v-if="row.taskName">{{ row.taskName }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="105">
        <template #default="{ row }">
          <el-tag :type="statusType(row.status)" effect="light">
            {{ statusLabel(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="范围" width="110">
        <template #default="{ row }">
          <el-tag :type="feasibilityType(row.feasibilityLevel)" effect="light">
            {{ feasibilityLabel(row.feasibilityLevel) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="执行" width="100">
        <template #default="{ row }">
          <el-tag :type="executionType(row.executionStatus)" effect="light">
            {{ executionLabel(row.executionStatus) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="会话 / 用户" min-width="220">
        <template #default="{ row }">
          <div class="brief-summary-cell">
            <strong>{{ row.conversationTitle }}</strong>
            <span>{{ row.username }} · 会话 {{ row.conversationId }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="问题" width="80">
        <template #default="{ row }">{{ row.questionCount }}</template>
      </el-table-column>
      <el-table-column label="计划" width="80">
        <template #default="{ row }">{{ row.planCount }} 步</template>
      </el-table-column>
      <el-table-column label="更新时间" width="170">
        <template #default="{ row }">{{ formatDate(row.updatedAt || row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="90" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openDetail(row)">查看</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div style="display: flex; justify-content: center; padding: 14px">
      <el-pagination
        layout="prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="page"
        @current-change="load"
      />
    </div>

    <el-drawer v-model="detailVisible" title="需求简报详情" size="900px">
      <div v-loading="detailLoading" class="brief-detail">
        <template v-if="detail">
          <header class="brief-detail-head">
            <div>
              <div class="brief-detail-kicker">需求简报 v{{ detail.version }}</div>
              <h3>{{ detail.brief.summary || "（未填写摘要）" }}</h3>
            </div>
            <el-tag :type="statusType(detail.status)" effect="light">
              {{ statusLabel(detail.status) }}
            </el-tag>
          </header>

          <div class="brief-meta">
            <span><b>用户：</b>{{ detail.username }} (ID {{ detail.userId }})</span>
            <span><b>会话：</b>{{ detail.conversationTitle }} (ID {{ detail.conversationId }})</span>
            <span v-if="detail.productName"><b>产品：</b>{{ detail.productName }}</span>
            <span><b>任务名：</b>{{ detail.brief.taskName || "-" }}</span>
            <span><b>执行：</b>{{ executionLabel(detail.executionStatus) }}<template v-if="detail.taskId"> · {{ detail.taskId }}</template></span>
            <span><b>更新时间：</b>{{ formatDate(detail.updatedAt) }}</span>
          </div>

          <div
            v-if="detail.brief.feasibility && detail.brief.feasibility.level !== 'ok'"
            class="brief-feasibility"
            :class="`is-${detail.brief.feasibility.level}`"
          >
            <strong>
              {{
                detail.brief.feasibility.level === "blocked"
                  ? "分阶段执行"
                  : "执行前请留意"
              }}
            </strong>
            <ul>
              <li v-for="(reason, index) in detail.brief.feasibility.reasons" :key="`r-${index}`">
                {{ reason }}
              </li>
              <li v-for="(risk, index) in detail.brief.feasibility.risks" :key="`k-${index}`">
                {{ risk }}
              </li>
            </ul>
          </div>

          <section v-if="detail.brief.questions.length" class="brief-block">
            <h4>澄清问题</h4>
            <div
              v-for="(question, index) in detail.brief.questions"
              :key="question.id || index"
              class="brief-question"
            >
              <div class="brief-question-head">
                <span class="brief-index">{{ index + 1 }}</span>
                <strong>{{ question.question }}</strong>
              </div>
              <p v-if="question.why" class="brief-question-why">{{ question.why }}</p>
              <div v-if="question.options.length" class="brief-options">
                <div
                  v-for="option in question.options"
                  :key="option.label"
                  class="brief-option"
                  :class="{ recommended: option.recommended }"
                >
                  <span>{{ option.label }}</span>
                  <el-tag v-if="option.recommended" type="primary" size="small" effect="light">
                    推荐
                  </el-tag>
                  <small v-if="option.description">{{ option.description }}</small>
                </div>
              </div>
            </div>
          </section>

          <section v-if="detail.brief.plan.length" class="brief-block">
            <h4>执行计划</h4>
            <ol class="brief-list">
              <li v-for="(step, index) in detail.brief.plan" :key="index">{{ step }}</li>
            </ol>
          </section>

          <div class="brief-grid">
            <section v-if="detail.brief.goals.length" class="brief-block">
              <h4>目标</h4>
              <ul class="brief-list">
                <li v-for="(item, index) in detail.brief.goals" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="detail.brief.constraints.length" class="brief-block">
              <h4>约束</h4>
              <ul class="brief-list">
                <li v-for="(item, index) in detail.brief.constraints" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="detail.brief.assumptions.length" class="brief-block">
              <h4>假设</h4>
              <ul class="brief-list">
                <li v-for="(item, index) in detail.brief.assumptions" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="detail.brief.deliverables.length" class="brief-block">
              <h4>交付物</h4>
              <ul class="brief-list">
                <li v-for="(item, index) in detail.brief.deliverables" :key="index">{{ item }}</li>
              </ul>
            </section>
            <section v-if="detail.brief.acceptance.length" class="brief-block">
              <h4>验收标准</h4>
              <ul class="brief-list">
                <li v-for="(item, index) in detail.brief.acceptance" :key="index">{{ item }}</li>
              </ul>
            </section>
          </div>

          <section v-if="detail.events.length" class="brief-block">
            <h4>版本历史</h4>
            <div class="brief-events">
              <div v-for="event in detail.events" :key="event.id" class="brief-event">
                <span class="brief-event-dot" aria-hidden="true"></span>
                <div>
                  <strong>v{{ event.version }} · {{ eventLabel(event.eventType) }}</strong>
                  <small>{{ event.actor }} · {{ formatDate(event.createdAt) }}</small>
                </div>
              </div>
            </div>
          </section>

          <section class="brief-block">
            <h4>用户原始输入</h4>
            <p class="brief-original">{{ detail.brief.userMessage || "-" }}</p>
          </section>
        </template>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.page-desc {
  margin: 5px 0 0;
  color: var(--c-text3);
  font-size: 12px;
}

.brief-stats .stat-card.is-button {
  border: 1px solid var(--c-border);
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  transition: border-color 0.15s, transform 0.15s;
}

.brief-stats .stat-card.is-button:hover {
  border-color: var(--c-primary);
  transform: translateY(-1px);
}

.brief-toolbar {
  gap: 10px;
  flex-wrap: wrap;
}

.brief-summary-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.brief-summary-cell strong {
  overflow: hidden;
  color: var(--c-text);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brief-summary-cell span {
  overflow: hidden;
  color: var(--c-text3);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.brief-detail {
  min-height: 200px;
}

.brief-detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--c-border);
}

.brief-detail-kicker {
  color: var(--c-text3);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.brief-detail-head h3 {
  margin: 6px 0 0;
  font-size: 19px;
  font-weight: 600;
  line-height: 1.5;
}

.brief-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 24px;
  padding: 12px 0;
  color: var(--c-text2);
  font-size: 12px;
  border-bottom: 1px solid var(--c-border);
}

.brief-block {
  margin-top: 18px;
}

.brief-feasibility {
  margin-top: 14px;
  padding: 11px 13px;
  border: 1px solid var(--c-warning);
  border-radius: 9px;
  background: var(--c-warning-l);
}

.brief-feasibility.is-blocked {
  border-color: var(--c-danger);
  background: rgba(239, 68, 68, 0.06);
}

.brief-feasibility strong {
  display: block;
  margin-bottom: 5px;
  color: var(--c-text);
  font-size: 12.5px;
}

.brief-feasibility.is-blocked strong {
  color: var(--c-danger);
}

.brief-feasibility ul {
  margin: 0;
  padding-left: 17px;
  color: var(--c-text2);
  font-size: 11.5px;
  line-height: 1.7;
}

.brief-block h4 {
  margin: 0 0 8px;
  color: var(--c-text);
  font-size: 13px;
  font-weight: 600;
}

.brief-question {
  padding: 12px 14px;
  margin-bottom: 10px;
  border: 1px solid var(--c-border);
  border-radius: 9px;
  background: var(--c-bg);
}

.brief-question-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
}

.brief-index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--c-primary);
  color: #fff;
  font-size: 10px;
  font-weight: 600;
}

.brief-question-why {
  margin: 5px 0 0 26px;
  color: var(--c-text3);
  font-size: 11.5px;
  line-height: 1.6;
}

.brief-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 10px 0 0 26px;
}

.brief-option {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border: 1px solid var(--c-border);
  border-radius: 7px;
  background: var(--c-bg);
  font-size: 12px;
}

.brief-option.recommended {
  border-color: var(--c-primary);
  background: var(--c-primary-l);
}

.brief-option small {
  width: 100%;
  color: var(--c-text3);
  font-size: 11px;
}

.brief-list {
  margin: 0;
  padding-left: 20px;
  color: var(--c-text2);
  font-size: 12.5px;
  line-height: 1.75;
}

.brief-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 24px;
}

.brief-events {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.brief-event {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--c-border);
  border-radius: 8px;
  background: var(--c-bg);
}

.brief-event-dot {
  width: 7px;
  height: 7px;
  flex-shrink: 0;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--c-primary);
}

.brief-event div {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brief-event strong {
  color: var(--c-text);
  font-size: 12px;
  font-weight: 500;
}

.brief-event small {
  color: var(--c-text3);
  font-size: 10.5px;
}

.brief-original {
  margin: 0;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--c-bg);
  color: var(--c-text2);
  font-size: 12px;
  line-height: 1.7;
  white-space: pre-wrap;
}
</style>
