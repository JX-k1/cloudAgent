<script setup lang="ts">
import { computed } from "vue";
import type { AcceptanceReport, Verdict } from "../../../../src/hardware/qualityTypes";

const props = defineProps<{ report: AcceptanceReport }>();
const statuses: Record<Verdict, string> = {
  PASS: "通过", FAIL: "未通过", UNKNOWN: "待核实", NOT_APPLICABLE: "不适用",
};
const labels: Record<string,string> = {
  review:"需求复核", controller:"主控", interface:"端口", power:"电源", mains:"市电",
  netlist:"网表", microphone:"麦克风", speaker:"喇叭", uart4P:"串口", display:"显示屏",
  button:"按键", board:"板框", connections:"接线",
};
const rank = { FAIL:0, UNKNOWN:1, PASS:2, NOT_APPLICABLE:3 };
const rows = computed(() => [...props.report.checks].sort((a,b) => rank[a.status] - rank[b.status]));
const applicable = computed(() => rows.value.filter(c => c.status !== "NOT_APPLICABLE").length);
const passed = computed(() => rows.value.filter(c => c.status === "PASS").length);
</script>

<template>
  <details class="checks" :open="passed !== applicable">
    <summary>需求验收 · {{ passed }} / {{ applicable }} 项通过</summary>
    <ul>
      <li v-for="c of rows" :key="c.id" :class="c.status">
        <span>{{ statuses[c.status] }}</span>
        <div><b>{{ labels[c.id.split('.')[0]] ?? c.id }}</b> {{ c.refs.join('、') }} {{ c.detail }}</div>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.checks { margin-block: .65rem; font-size: 13px; }
summary { cursor: pointer; font-weight: 600; }
ul { list-style: none; padding: 0; margin: .5rem 0; }
li { display: grid; grid-template-columns: 4em 1fr; gap: .4rem; padding: .34rem 0; line-height: 1.55; overflow-wrap: anywhere; }
li + li { border-top: 1px solid #8393ac33; }
.PASS span { color: #13805b; }
.FAIL span { color: #d04444; }
.UNKNOWN span { color: #b56b12; }
.NOT_APPLICABLE { opacity: .7; }
</style>
