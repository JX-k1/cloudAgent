<script setup lang="ts">
import RequirementChecks from "./RequirementChecks.vue";
import type { Quality } from "../../../../src/hardware/qualityTypes";

defineProps<{ quality: Quality; href?: string }>();
const reasons: Record<string, string> = {
  disabled: "分散权重为零",
  skipped: "本次编译跳过候选搜索",
  compact: "板面余量低于阈值",
  unsupported: "保留特殊板框、布线或布局约束",
  unchanged: "没有找到可移动的位置",
  budget: "剩余编译时间不足，保留已检查的基准板",
  failed: "候选计算失败，保留已检查的基准板",
  electrical: "候选的电气一致性或铺铜未通过比较",
  drc: "候选增加了违规或未连接",
  bypass: "候选的去耦匹配或距离变差",
  powerWidth: "候选增加了低于目标线宽的电源走线",
  fewerErrors: "减少了 DRC 错误或未连接",
  routing: "综合走线长度、过孔、电源窄线和警告后更优",
  reference: "候选未改善布线结果",
};
</script>

<template>
  <details v-if="quality.version === 1" class="quality-review" :open="quality.status === 'blocked'">
    <summary>
      <strong>工程检查 {{ quality.score }} / 100</strong>
      <span :class="{ blocked: quality.status === 'blocked' }">
        {{ quality.status === 'blocked' ? '未通过，禁止投板' : '自动检查通过，待工程复核' }}
      </span>
      <span>冲突 {{ quality.conflictPads.length }} · 已填充铜区 {{ quality.planes.filter(z => z.filled).length }}</span>
    </summary>
    <div class="review-body">
      <div v-if="quality.conflictPads.length" class="blocked">冲突焊盘 {{ quality.conflictPads.join('、') }}</div>
      <ul v-if="quality.issues.length" class="findings blocked">
        <li v-for="(issue, i) of quality.issues" :key="i"><b>{{ issue.target }}</b> {{ issue.detail }}</li>
      </ul>
      <div class="dimensions">
        <div v-for="d in quality.dimensions" :key="d.name">
          <b>{{ d.name }} {{ d.points }}/{{ d.max }}</b>
          <meter :min="0" :max="d.max" :value="d.points" :aria-label="d.name" />
          <span>{{ d.evidence }}</span>
        </div>
      </div>
      <RequirementChecks v-if="quality.acceptance" :report="quality.acceptance" />
      <details v-if="quality.review" :open="quality.review.status !== 'reviewed' || quality.review.findings.length > 0">
        <summary>独立复核 · {{ quality.review.status === 'reviewed' ? quality.review.findings.length + ' 条建议' : '待人工复核' }}</summary>
        <div v-if="quality.review.status !== 'reviewed'">
          {{ quality.review.status === 'budget' ? '设计资料超过本轮审查预算' : '未获得有效的复核结果' }}，请人工核对需求与电路。
        </div>
        <ul v-else-if="quality.review.findings.length" class="findings">
          <li v-for="(item, i) in quality.review.findings" :key="i">
            <b>{{ item.target }}</b> {{ item.risk }}<br />建议核对 · {{ item.verify }}
          </li>
        </ul>
        <div v-else>模型未提出额外风险，仍需完成工程复核。</div>
      </details>
      <details v-if="quality.evidence?.length">
        <summary>器件证据 · {{ quality.evidence.length }} 组符号及封装</summary>
        <div v-if="quality.documents?.length">
          详细接线阶段读取了 {{ quality.documents.length }} 份技术资料。摘录仅供参考，需核实封装和适用版本。
          <ul class="findings">
            <li v-for="doc in quality.documents" :key="doc.id + doc.sha256">
              <b>{{ doc.id }}</b> ·
              <a v-if="doc.route.startsWith('https://')" :href="doc.route" target="_blank" rel="noopener noreferrer">原厂资料</a>
              <span v-else>{{ doc.route }}</span>
              · <code :title="doc.sha256">{{ doc.sha256.slice(0,12) }}</code>
            </li>
          </ul>
        </div>
        <ul class="findings">
          <li v-for="row in quality.evidence" :key="row.sha256">
            <b>{{ row.id }}</b> · {{ row.footprint || '封装待核实' }} ·
            {{ row.source === 'missing' ? '缺少引脚表' : (row.source === 'catalog' ? '目录' : 'KiCad') + ' ' + row.pinCount + ' 脚' }}
            <template v-if="row.limits">
              · 引脚 {{ row.limits.pin }}
              <template v-if="row.limits.maxV"> · {{ row.limits.minV }}–{{ row.limits.maxV }} V</template>
              <template v-if="row.limits.maxOhm"> · {{ row.limits.minOhm }}–{{ row.limits.maxOhm }} Ω</template>
              <template v-if="row.limits.maxMa"> · 最大设定 {{ row.limits.maxMa }} mA</template>
              · <a v-if="row.limits.source.startsWith('https://')" :href="row.limits.source" target="_blank" rel="noopener noreferrer">参数依据</a>
            </template>
            <template v-else-if="row.datasheet?.startsWith('https://')">
              · <a :href="row.datasheet" target="_blank" rel="noopener noreferrer">手册待核实</a>
            </template>
            <span v-if="!row.limits && row.pinCount > 2"> · 工作条件待核实</span>
          </li>
        </ul>
      </details>
      <details v-if="quality.layout?.candidates?.length">
        <summary>布局比较 · 采用{{ quality.layout.selected === 'adaptive' ? '自适应布局' : '基准布局' }}</summary>
        <div>{{ reasons[quality.layout.reason] || quality.layout.reason }}</div>
        <div v-if="quality.layout.slack != null">
          余量 {{ quality.layout.slack }} mm²/器件 · 阈值 {{ quality.layout.threshold }} · 设定权重 {{ quality.layout.weight }}
          <template v-if="quality.layout.effectiveWeight != null"> · 候选权重 {{ quality.layout.effectiveWeight }}</template>
          <template v-if="quality.layout.trialGridMm"> · 布线网格 {{ quality.layout.trialGridMm }} mm</template>
        </div>
        <ul class="findings">
          <li v-for="candidate in quality.layout.candidates" :key="candidate.name">
            <b>{{ candidate.name === 'adaptive' ? '自适应' : '基准' }}</b>
            · DRC 错误 {{ candidate.errors }} · 未接 {{ candidate.unconnected }} · 警告 {{ candidate.warnings }}
            · 走线 {{ candidate.lengthMm }} mm · 过孔 {{ candidate.vias }} · 电源窄线 {{ candidate.narrowMm }} mm
          </li>
        </ul>
        <div v-if="quality.layout.moved?.length">已移动 {{ quality.layout.moved.join('、') }}</div>
        <div v-if="quality.layout.labels?.length">
          已避让 {{ quality.layout.labels.length }} 个丝印位号，所选布局的 DRC 警告由
          {{ quality.layout.warningsBeforeLabels }} 条降至 {{ quality.checks.drc_warnings }} 条。
        </div>
      </details>
      <details v-if="quality.notes.length">
        <summary>复核提示（{{ quality.notes.length }}）</summary>
        <ul class="findings">
          <li v-for="(note, i) of quality.notes" :key="i"><b>{{ note.target }}</b> {{ note.detail }}</li>
        </ul>
      </details>
      <details v-if="quality.bypass.length || quality.edges.length">
        <summary>去耦匹配与接口位置</summary>
        <ul class="findings">
          <li v-for="cap of quality.bypass" :key="cap.target">
            {{ cap.target }} · {{ cap.net }} · {{ cap.cap || '无独立匹配' }}
            <template v-if="cap.mm != null"> · 焊盘中心距 {{ cap.mm }} mm</template>
          </li>
          <li v-for="edge of quality.edges" :key="edge.ref">{{ edge.ref }} · 接口板边偏差 {{ edge.offset }} mm</li>
        </ul>
      </details>
      <div v-if="quality.build">
        KiCad {{ quality.build.kicad }} · TraceForge {{ quality.build.traceforge }} · 规格 SHA-256
        <code :title="quality.build.inputSha256">{{ quality.build.inputSha256.slice(0,12) }}</code>
      </div>
      <div>仍需核实{{ quality.pending.join('、') }}。评分仅供比较，不能替代实测。</div>
      <a v-if="href" :href="href" download>下载完整检查报告（JSON）</a>
    </div>
  </details>
</template>

<style scoped>
.quality-review { margin: 10px 0; font-size: 13px; line-height: 1.55; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 10px; overflow-wrap: anywhere; }
.quality-review summary { padding: 10px 12px; cursor: pointer; }
.quality-review summary > span { display: inline-block; margin-left: 10px; }
.review-body { display: grid; min-width: 0; gap: 10px; padding: 0 12px 18px; }
.review-body summary { padding: 2px 0; font-weight: 600; }
.dimensions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); gap: 8px; }
.dimensions > div { display: grid; align-content: start; gap: 4px; padding: 10px; background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 7px; }
.dimensions span { font-size: 12px; }
.dimensions meter { width: 100%; height: 8px; }
.findings { margin: 0; padding: 0 6px 10px 20px; max-height: 175px; overflow-y: auto; }
:global([data-theme="dark"]) .quality-review a { color: #93c5fd; }
.blocked { color: light-dark(#ac3020, #ff978d); }
</style>
