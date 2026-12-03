<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { adminApi, type AdminHardwareTokenReport } from "@/api/admin";
import { errMsg } from "@/api/client";

const report = ref<AdminHardwareTokenReport | null>(null);
const loading = ref(false);
const days = ref(7);
const rangeOptions = [
  { label: "近 7 天", value: 7 },
  { label: "近 30 天", value: 30 },
  { label: "近 90 天", value: 90 },
];

function formatNum(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value.toLocaleString("zh-CN");
}

function formatDuration(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 1000) return `${value}ms`;
  return `${(value / 1000).toFixed(1)}s`;
}

function kindLabel(kind: string): string {
  if (kind === "repair") return "AI 修复";
  if (kind === "generate") return "生成";
  return kind;
}

function statusLabel(status: string): string {
  return status === "failed" ? "失败" : "成功";
}

function pct(part: number | null | undefined, whole: number | null | undefined): number {
  if (!whole) return 0;
  return Math.round(((part || 0) / whole) * 100);
}

function perDay(total: number | null | undefined): number {
  if (!total) return 0;
  return Math.round(total / (report.value?.days || days.value));
}

async function load() {
  loading.value = true;
  try {
    report.value = await adminApi.hardwareTokenUsage(days.value);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

watch(days, load);
onMounted(load);

defineExpose({ refresh: load });
</script>

<template>
  <div v-loading="loading" class="hwadmin-stack">
    <div class="hwadmin-kpis">
      <div class="hwadmin-kpi">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">今日 Token</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13 2 4.5 13H11l-1 9 8.5-11H12l1-9Z" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.today.totalTokens) }}</strong>
        <span class="hwadmin-kpi-hint">今日 {{ formatNum(report?.today.calls) }} 次任务</span>
      </div>

      <div class="hwadmin-kpi is-info">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">今日 AI 任务</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 12h4l2.5-6 4 12L16 12h5" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.today.calls) }}</strong>
        <span class="hwadmin-kpi-hint">生成与修复合计</span>
      </div>

      <div class="hwadmin-kpi is-warning">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">近 {{ report?.days || days }} 天 Token</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M4 19V13M9.5 19V7M15 19v-9M20.5 19V4" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.period.totalTokens) }}</strong>
        <span class="hwadmin-kpi-hint">
          输入 {{ formatNum(report?.period.inputTokens) }} · 输出 {{ formatNum(report?.period.outputTokens) }}
        </span>
      </div>

      <div class="hwadmin-kpi is-success">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">近 {{ report?.days || days }} 天任务</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z" />
              <path d="M8.5 12.2l2.4 2.4 4.6-4.8" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.period.calls) }}</strong>
        <span class="hwadmin-kpi-hint">日均 {{ perDay(report?.period.calls) }} 次</span>
      </div>

      <div class="hwadmin-kpi is-muted">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">其中 AI 修复</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.period.repairCalls) }}</strong>
        <span class="hwadmin-kpi-hint">占任务 {{ pct(report?.period.repairCalls, report?.period.calls) }}%</span>
      </div>

      <div class="hwadmin-kpi is-danger">
        <div class="hwadmin-kpi-top">
          <span class="hwadmin-kpi-label">其中失败</span>
          <span class="hwadmin-kpi-icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18Z" />
              <path d="M12 8v5M12 16.5v.5" />
            </svg>
          </span>
        </div>
        <strong>{{ formatNum(report?.period.failedCalls) }}</strong>
        <span class="hwadmin-kpi-hint">
          失败也计次数 · 占任务 {{ pct(report?.period.failedCalls, report?.period.calls) }}%
        </span>
      </div>
    </div>

    <div class="hwadmin-usage-head">
      <p class="hwadmin-panel-note">
        统计范围 <b>近 {{ report?.days || days }} 天</b> · 生成、自动修复与<b>失败</b>任务消耗的
        Token 都计入（失败同样占用生成次数）
      </p>
      <div class="hwadmin-panel-tools">
        <el-select v-model="days" style="width: 120px">
          <el-option
            v-for="item in rangeOptions"
            :key="item.value"
            :label="item.label"
            :value="item.value"
          />
        </el-select>
      </div>
    </div>

    <div class="hwadmin-grid-2">
      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>每日用量</h2>
            <span>按自然日汇总</span>
          </div>
        </header>
        <div class="hwadmin-panel-body is-flush">
          <el-table :data="report?.daily || []" class="hwadmin-table" size="small" max-height="340" empty-text="暂无用量记录">
            <el-table-column prop="date" label="日期" width="100" />
            <el-table-column prop="calls" label="任务" width="64" align="right" />
            <el-table-column label="生成 / 修复" width="100" align="right">
              <template #default="{ row }">{{ row.generateCalls }} / {{ row.repairCalls }}</template>
            </el-table-column>
            <el-table-column label="失败" width="64" align="right">
              <template #default="{ row }">
                <span :class="{ 'hwadmin-mono': row.failedCalls }">{{ row.failedCalls }}</span>
              </template>
            </el-table-column>
            <el-table-column label="输入" width="84" align="right">
              <template #default="{ row }">{{ formatNum(row.inputTokens) }}</template>
            </el-table-column>
            <el-table-column label="输出" width="84" align="right">
              <template #default="{ row }">{{ formatNum(row.outputTokens) }}</template>
            </el-table-column>
            <el-table-column label="总 Token" min-width="96" align="right">
              <template #default="{ row }">
                <strong class="hwadmin-mono">{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>按模型</h2>
            <span>调用量与平均耗时</span>
          </div>
        </header>
        <div class="hwadmin-panel-body is-flush">
          <el-table :data="report?.byModel || []" class="hwadmin-table" size="small" max-height="340" empty-text="暂无模型调用">
            <el-table-column prop="model" label="模型" min-width="140" show-overflow-tooltip />
            <el-table-column prop="calls" label="任务" width="70" align="right" />
            <el-table-column label="总 Token" min-width="100" align="right">
              <template #default="{ row }">
                <strong class="hwadmin-mono">{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
            <el-table-column label="平均耗时" width="96" align="right">
              <template #default="{ row }">{{ formatDuration(row.avgDurationMs) }}</template>
            </el-table-column>
          </el-table>
        </div>
      </section>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>用户用量</h2>
            <span>按消耗降序</span>
          </div>
        </header>
        <div class="hwadmin-panel-body is-flush">
          <el-table :data="report?.byUser || []" class="hwadmin-table" size="small" max-height="340" empty-text="暂无用户用量">
            <el-table-column prop="username" label="用户" min-width="120" show-overflow-tooltip />
            <el-table-column prop="calls" label="任务" width="70" align="right" />
            <el-table-column label="输入" width="86" align="right">
              <template #default="{ row }">{{ formatNum(row.inputTokens) }}</template>
            </el-table-column>
            <el-table-column label="输出" width="86" align="right">
              <template #default="{ row }">{{ formatNum(row.outputTokens) }}</template>
            </el-table-column>
            <el-table-column label="总 Token" min-width="96" align="right">
              <template #default="{ row }">
                <strong class="hwadmin-mono">{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </section>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>最近记录</h2>
            <span>最近 50 条任务</span>
          </div>
        </header>
        <div class="hwadmin-panel-body is-flush">
          <el-table :data="report?.recent || []" class="hwadmin-table" size="small" max-height="340" empty-text="暂无调用记录">
            <el-table-column prop="createdAt" label="时间" width="146" />
            <el-table-column prop="username" label="用户" min-width="86" show-overflow-tooltip />
            <el-table-column prop="model" label="模型" min-width="112" show-overflow-tooltip />
            <el-table-column label="类型 / 结果" width="152">
              <template #default="{ row }">
                <span class="hwadmin-status" :class="row.kind === 'repair' ? 'is-warning' : 'is-info'">
                  <i></i>{{ kindLabel(row.kind) }}
                </span>
                <span
                  v-if="row.status === 'failed'"
                  class="hwadmin-status is-failed"
                  :title="row.error || '生成失败'"
                  style="margin-left: 4px"
                >
                  <i></i>{{ statusLabel(row.status) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="总量" width="80" align="right">
              <template #default="{ row }">
                <strong class="hwadmin-mono">{{ formatNum(row.totalTokens) }}</strong>
              </template>
            </el-table-column>
            <el-table-column label="耗时" width="70" align="right">
              <template #default="{ row }">{{ formatDuration(row.durationMs) }}</template>
            </el-table-column>
          </el-table>
        </div>
      </section>
    </div>
  </div>
</template>
