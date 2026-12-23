import type { HardwareDesignRow, HardwareProjectRow } from "../db/hardware";
import { projectRequirement } from "./promptSnapshot";

export function assertDesignBase(current: number | null, actual: number | null, expected: number | null) {
  if (actual !== expected || expected !== current)
    throw Object.assign(new Error("设计版本已更新，请刷新后重试"), { status: 409 });
}

// 只接受当前已保存版本的快照。未保存预览和失败任务不能进入下一轮。
export function assembleDesignContext(
  project: Pick<HardwareProjectRow, "source_prompt" | "description" | "name">,
  design: Pick<HardwareDesignRow, "spec_json" | "revision" | "kicad_yaml"> | null,
  savedPrompt: string | undefined,
  questions: Array<{ question: string; answer: string }>,
) {
  let spec = design?.spec_json;
  if (typeof spec === "string") {
    try { spec = JSON.parse(spec); } catch { spec = null; }
  }
  const snapshot = (spec as { requirement?: unknown } | null)?.requirement;
  const requirement = (typeof snapshot === "string" && snapshot.trim()) ||
    savedPrompt || projectRequirement(project) || project.name;
  const source = design?.kicad_yaml || JSON.stringify(spec ?? {});
  return {
    requirement,
    ...(spec && typeof spec === "object" && "requirementIR" in spec ? { requirementIR: spec.requirementIR } : {}),
    revision: design?.revision,
    engineering: source.length > 30000 ? source.slice(0, 30000) + "（工程内容已截断）" : source,
    discussion: questions.slice(0, 6).reverse().map(q => ({
      question: q.question, answer: q.answer.slice(0, 3000),
    })),
  };
}
