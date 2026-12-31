<script setup lang="ts">
import { computed } from "vue";
import type { FirmwareSummary } from "@/api/firmwareTemplates";

const props = defineProps<{
  summary: FirmwareSummary;
  errors: string[];
  warnings: string[];
  boundImages?: string[];
}>();

const sensitivityLabels = { low: "低", middle: "中", high: "高" } as const;
const groups = computed(() => [
  { title: "变量", values: props.summary.variables },
  { title: "定时器", values: props.summary.timers },
  { title: "小程序属性", values: props.summary.properties },
  { title: "智能体工具", values: props.summary.tools },
]);
</script>

<template>
  <section class="parsed" aria-label="固件解析结果">
    <div class="metadata">
      <strong>{{ summary.productName || "未命名产品" }}</strong>
      <el-tag>{{ summary.module }}</el-tag>
      <span>源版本 {{ summary.sourceVersion || "未标注" }}</span>
      <span>语言 {{ summary.language }}</span>
      <span>场景 {{ summary.sceneId }}</span>
    </div>
    <el-alert v-if="errors.length" type="error" :closable="false" show-icon :title="`校验发现 ${errors.length} 个问题`">
      <ul class="issues"><li v-for="(line, i) in errors" :key="i">{{ line }}</li></ul>
    </el-alert>
    <details v-if="warnings.length" class="warnings">
      <summary>查看 {{ warnings.length }} 条校验提醒</summary>
      <ul class="issues"><li v-for="(line, i) in warnings" :key="i">{{ line }}</li></ul>
    </details>
    <el-tabs>
      <el-tab-pane :label="`引脚 ${summary.pins.length}`">
        <el-table :data="summary.pins" size="small" max-height="300" empty-text="此版本没有可展示的引脚分配">
          <el-table-column label="用途" prop="label" min-width="106" />
          <el-table-column v-if="summary.module === 'JL-17T'" label="端口" prop="port" min-width="76" />
          <el-table-column v-if="summary.module === 'JL-17T'" label="焊盘" width="64"><template #default="{row}">{{ row.pad || '—' }}</template></el-table-column>
          <el-table-column label="平台编号" prop="pin" width="84" />
          <el-table-column label="复用功能" prop="fn" min-width="110" />
          <el-table-column label="频率" width="100"><template #default="{row}">{{ row.frequency ? `${row.frequency} Hz` : '—' }}</template></el-table-column>
        </el-table>
      </el-tab-pane>
      <el-tab-pane :label="`语音 ${summary.commands.length}`" lazy>
        <dl class="values">
          <dt>唤醒词</dt><dd>{{ summary.wakeupWords.join("、") || "—" }}</dd>
          <dt>唤醒灵敏度</dt><dd>{{ sensitivityLabels[summary.wakeupSensitive] ?? "—" }}</dd>
          <dt>唤醒回复</dt>
          <dd>
            <ol v-if="summary.wakeReplies?.length" class="replies">
              <li v-for="(reply, i) in summary.wakeReplies" :key="i">{{ reply }}</li>
            </ol>
            <template v-else>{{ summary.wakeReplies ? "不回复" : "—" }}</template>
          </dd>
          <dt>音色 / 音量</dt><dd>{{ summary.speaker || "—" }} / {{ summary.volume }}%</dd>
          <dt>开机播报</dt><dd>{{ summary.welcome || "—" }}</dd>
        </dl>
        <el-table :data="summary.commands" max-height="250" size="small" empty-text="没有语音命令">
          <el-table-column label="命令词" prop="words" min-width="150" />
          <el-table-column label="回复" prop="reply" min-width="140" />
          <el-table-column label="动作" prop="action" min-width="118" />
        </el-table>
      </el-tab-pane>
      <el-tab-pane :label="`动作 ${summary.actions.length}`" lazy>
        <el-table :data="summary.actions" max-height="320" size="small" empty-text="没有动作">
          <el-table-column label="动作" prop="action" min-width="136" />
          <el-table-column label="触发方式" min-width="104"><template #default="{row}">{{ row.triggers.join('、') || '—' }}</template></el-table-column>
          <el-table-column label="执行内容" min-width="190"><template #default="{row}">{{ row.controls.join('、') || '—' }}</template></el-table-column>
          <el-table-column label="条件数" prop="conditions" width="70" />
        </el-table>
      </el-tab-pane>
      <el-tab-pane label="屏幕与图片" lazy>
        <dl class="values">
          <dt>屏幕</dt><dd>{{ summary.display || "未配置" }}</dd>
          <dt>流式语音对话界面</dt><dd>{{ summary.voiceChat ? '开启' : '关闭' }}</dd>
        </dl>
        <el-table :data="summary.images" size="small" max-height="240" empty-text="没有图片资源">
          <el-table-column label="源图片名" prop="title" min-width="152" />
          <el-table-column label="尺寸" width="102"><template #default="{row}">{{ row.width }} × {{ row.height }}</template></el-table-column>
          <el-table-column label="资源" width="90"><template #default="{row}">
            <el-tag v-if="boundImages?.includes(row.title)" type="success" size="small">已绑定</el-tag>
            <el-tag v-else type="warning" size="small">待绑定</el-tag>
          </template></el-table-column>
        </el-table>
      </el-tab-pane>
      <el-tab-pane label="变量、定时器与联网" lazy>
        <dl class="values">
          <dt>小程序</dt><dd>{{ summary.iot ? "开启" : "关闭" }}</dd>
          <dt>MCP 发布</dt><dd>{{ summary.mcp ? "开启" : "关闭" }}</dd>
          <template v-for="group in groups" :key="group.title">
            <dt>{{ group.title }} ({{ group.values.length }})</dt>
            <dd>{{ group.values.join('、') || '—' }}</dd>
          </template>
        </dl>
      </el-tab-pane>
    </el-tabs>
  </section>
</template>

<style scoped>
.parsed { min-width: 0; overflow-wrap: anywhere; }
.metadata { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; font-size: 13px; color: var(--el-text-color-secondary); margin-bottom: 12px; }
.metadata strong { color: var(--el-text-color-primary); font-size: 15px; }
.values { display: grid; grid-template-columns: auto 1fr; gap: 8px 20px; margin: 4px 0 14px; line-height: 1.65; font-size: 13px; }
.values dt { color: var(--el-text-color-secondary); }
.values dd { margin: 0; color: var(--el-text-color-primary); }
.replies { margin: 0; padding-left: 1.5em; }
.replies li:only-child { margin-left: -1.5em; list-style: none; }
.issues { margin: 4px 0; padding-left: 18px; max-height: 125px; overflow: auto; line-height: 1.6; font-size: 12px; }
.warnings { margin: 8px 0 0; font-size: 13px; color: var(--el-color-warning-dark-2); }
.warnings summary { cursor: pointer; }
.parsed :deep(.el-table .cell) { word-break: break-word; }
</style>
