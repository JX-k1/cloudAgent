// 编译预算：generate.py 的跑批时间随器件数增长（实测 41 器件 ≈ 150–185s），
// 写死 180s 会把正常的大板判成"超时"，所以按器件数给预算，并允许环境变量覆盖。

/** 基础预算（0 器件也要起 KiCad、定板框） */
export const COMPILE_TIMEOUT_BASE_MS = 120_000;
/** 每个器件多给的时间：布线/DRC 基本随器件数线性增长 */
export const COMPILE_TIMEOUT_PER_PART_MS = 4_000;
/** 单次编译封顶：再大也不等到天荒地老 */
export const COMPILE_TIMEOUT_MAX_MS = 600_000;
/** 环境变量覆盖的上下限（秒） */
const OVERRIDE_MIN_SECONDS = 60;
const OVERRIDE_MAX_SECONDS = 3600;

export interface DesignShape {
  parts: number;
  width: number;
  height: number;
}

/** 从 design.yaml 里读器件数与板框（只做正则，不引入 YAML 依赖） */
export function readDesignShape(yaml: string): DesignShape {
  const text = String(yaml ?? "");
  const parts = (text.match(/^\s*-\s*ref\s*:/gm) ?? []).length;
  const width = Number(/(?:^|\n)\s+width\s*:\s*(\d+(?:\.\d+)?)/.exec(text)?.[1] ?? 0);
  const height = Number(/(?:^|\n)\s+height\s*:\s*(\d+(?:\.\d+)?)/.exec(text)?.[1] ?? 0);
  return {
    parts,
    width: Number.isFinite(width) ? width : 0,
    height: Number.isFinite(height) ? height : 0,
  };
}

/**
 * 单次编译的超时预算。
 * - `KICAD_COMPILE_TIMEOUT`（秒）优先，夹在 60–3600 之间；
 * - 单次布线 120s + 4s × 器件数。启用候选实测时最多跑两次，合计封顶 600s。
 */
export function compileTimeoutMs(parts: number, env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.KICAD_COMPILE_TIMEOUT ?? "").trim();
  const override = Number(raw);
  if (raw && Number.isFinite(override) && override > 0) {
    const seconds = Math.min(Math.max(override, OVERRIDE_MIN_SECONDS), OVERRIDE_MAX_SECONDS);
    return seconds * 1000;
  }
  const rounded = Math.max(0, Math.round(Number(parts) || 0));
  const single = COMPILE_TIMEOUT_BASE_MS + COMPILE_TIMEOUT_PER_PART_MS * rounded;
  const compare = Number(env.KICAD_SPREAD_COST) > 0 && !env.KICAD_ROUTE_RETRY;
  return Math.min(single * (compare ? 2 : 1), COMPILE_TIMEOUT_MAX_MS);
}

/** 给日志/报错用的尺寸描述：`41 器件 · 板框 110×90` */
export function describeDesign(shape: DesignShape): string {
  const board = shape.width > 0 && shape.height > 0 ? `板框 ${shape.width}×${shape.height}` : "板框未知";
  return `${shape.parts} 器件 · ${board}`;
}
