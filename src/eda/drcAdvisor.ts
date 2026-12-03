// Maps DRC violation types to short, human-readable advice.
//
// We deliberately do not auto-fix anything except track width: clearance and
// silkscreen fixes depend on design intent.

export interface DrcViolationLike {
  type?: string;
  severity?: string;
  description?: string;
}

export interface DrcAdviceGroup {
  type: string;
  count: number;
  advice: string;
}

export function adviceForType(type: string): string | null {
  const value = (type || "").toLowerCase();

  if (value.includes("width")) {
    return "线宽低于规则：可把对应走线加宽到设计规则的最小值（已支持自动生成修复计划）。";
  }
  if (value.includes("silk") || value.includes("silk_edge")) {
    return "丝印问题：调整位号/图形位置或缩小丝印；批量移动风险高，建议在 KiCad 里目视确认后手动改。";
  }
  if (value === "clearance" || value.includes("clearance")) {
    return "间距不足：需要移动走线/器件或调整规则；自动改可能破坏布线意图，建议手动处理。";
  }
  if (value.includes("dangling")) {
    return "走线悬空：删除这段走线，或把它连到目标焊盘/过孔。";
  }
  if (value.includes("unconnected")) {
    return "存在未连接项：补线或确认这些网络是否本来就该悬空（如安装孔）。";
  }
  if (value.includes("lib_footprint")) {
    return "封装库与板内不一致：更新库或重新放置封装；不影响电气连接，但会影响后续同步。";
  }
  if (value.includes("hole") || value.includes("drill")) {
    return "孔/钻孔相关：确认孔径与孔距是否满足板厂工艺，通常需要手动调整。";
  }
  return null;
}

export function buildDrcAdvice(violations: DrcViolationLike[] | undefined): DrcAdviceGroup[] {
  const groups = new Map<string, { count: number; advice: string }>();

  for (const violation of violations ?? []) {
    const type = String(violation.type || "unknown");
    const advice = adviceForType(type);
    if (!advice) continue;

    const entry = groups.get(type);
    if (entry) entry.count += 1;
    else groups.set(type, { count: 1, advice });
  }

  return [...groups.entries()]
    .map(([type, entry]) => ({ type, count: entry.count, advice: entry.advice }))
    .sort((a, b) => b.count - a.count);
}
