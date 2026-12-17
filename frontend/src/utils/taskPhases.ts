// 任务阶段（「正在思考」里的步骤）的合并与去重。
//
// 服务端在每次推送阶段时分配单调 seq；页面刷新/重进后会通过
// `GET /api/tasks/:id/stream` 回放全部历史阶段。
// 如果客户端只是 push，回放就会把已经显示过的步骤再追加一遍 —— 表现为
// 「刷新后思考内容重复」。这里统一按 seq 去重（老数据没有 seq 时按内容去重），
// 并按 seq 排序，保证实时流与回放得到同一份列表。

import type { TaskPhase } from "../types";

function samePhase(a: TaskPhase, b: TaskPhase): boolean {
  if (typeof a.seq === "number" && typeof b.seq === "number") return a.seq === b.seq;
  return a.phase_name === b.phase_name && a.step === b.step && a.detail === b.detail;
}

/** 合并一个阶段：已存在则原样返回，否则追加（全部带 seq 时按 seq 排序） */
export function mergePhase(list: TaskPhase[], phase: TaskPhase): TaskPhase[] {
  // 待人工阶段（action_*）是「状态」而不是「事件」：同一步骤只保留一条，
  // 内容变化（例如 plan_review 补上裁决项）时原地替换，避免出现两行「等待人工」。
  if (String(phase.step ?? "").startsWith("action_")) {
    // 只在本轮（最近一次 manual_action_cleared 之后）查找同 step：
    // 多轮审查可能再次出现 action_plan_review，旧轮次的那条不能被覆盖/挡住新待办。
    let idx = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].step === "manual_action_cleared") break;
      if (list[i].step === phase.step) {
        idx = i;
        break;
      }
    }
    if (idx >= 0) {
      const prev = list[idx];
      if (
        prev.detail === phase.detail &&
        JSON.stringify(prev.review ?? []) === JSON.stringify(phase.review ?? []) &&
        JSON.stringify(prev.reviewGuide ?? null) === JSON.stringify(phase.reviewGuide ?? null) &&
        JSON.stringify(prev.questions ?? []) === JSON.stringify(phase.questions ?? [])
      ) {
        return list;
      }
      const next = [...list];
      next[idx] = { ...phase, seq: phase.seq ?? prev.seq };
      return next;
    }
    // 本轮还没有这个待办：按普通阶段追加（清除标记之后再次进入同一待办也要显示）。
    const next = [...list, phase];
    if (typeof phase.seq === "number" && next.every((item) => typeof item.seq === "number")) {
      next.sort((a, b) => (a.seq as number) - (b.seq as number));
    }
    return next;
  }
  if (list.some((item) => samePhase(item, phase))) return list;
  const next = [...list, phase];
  // 只有整份列表都有 seq 才排序：混合了服务重启前落库的旧阶段（无 seq）时保持插入顺序
  if (typeof phase.seq === "number" && next.every((item) => typeof item.seq === "number")) {
    next.sort((a, b) => (a.seq as number) - (b.seq as number));
  }
  return next;
}

/** 整个列表去重：保留首次出现的顺序（老数据里的重复回放也一并清理） */
export function dedupePhases(list: TaskPhase[] | null | undefined): TaskPhase[] {
  let out: TaskPhase[] = [];
  for (const phase of list ?? []) out = mergePhase(out, phase);
  return out;
}
