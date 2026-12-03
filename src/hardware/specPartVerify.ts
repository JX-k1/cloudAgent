// 器件「试跑门禁」：把单个器件编译成一块最小板，验证 symbol / footprint / 引脚
// 能被工具链接受，再允许后台启用。
//
// 判定口径（为什么不是完整 ERC/DRC 通过）：
//   - 单器件最小板没有真实电路，任意连线都是「电气上说不通」的：
//     全部引脚接 GND 时，LDO 的 VOUT(power_out) 接 GND 会报 ERC 冲突，
//     这是接线方式造成的假阳性，不是器件问题。
//   - 所以门禁只看「结构可编译」：能生成工程、器件数 ≥1、DRC 0 错误、无未连接焊盘。
//   - ERC 的 error/warning 数仍然记录，供人工参考，不作为启用的硬条件。
//
// 实测（本机 KiCad 10 + Traceforge，120x100 最小板）：
//   HDC1080        erc 0/4   drc 0/0  unconnected 0 → 通过
//   AP2112K-3.3    erc 1/1   drc 0/0  unconnected 0 → 通过（ERC 错误是 VOUT 接 GND 的假阳性）
//   ESP32-S3-WROOM erc 0/36  drc 0/1  unconnected 0 → 通过

import type { SpecPartRow } from "../db/hardwareSpecParts";
import {
  generateKicadPreview,
  readKicadPreviewReport,
  removeKicadPreview,
  type KicadPreviewMetrics,
} from "./kicadPreview";

/**
 * 可容忍的 DRC 错误类型：EasyEDA→KiCad 转换出的封装经常带「外框自相交」
 * （malformed_courtyard），它不影响生成/布线，但会让 KiCad 打开工程时报 DRC 错误。
 * 这类错误只记录、不拦门禁；真正的短路/间距/未连接仍然拦截。
 */
export const TOLERATED_DRC_TYPES = ["malformed_courtyard"];

/** 从 kicad-cli 的 DRC 报告里数各类违规（`[type]:` 开头） */
export function parseDrcViolationTypes(report: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const line of String(report ?? "").split(/\r?\n/)) {
    const match = line.match(/\[([a-z0-9_]+)\]/i);
    if (!match) continue;
    const type = match[1];
    counts[type] = (counts[type] ?? 0) + 1;
  }
  return counts;
}

/** 试跑用的板框：内部使用，不交付给用户，留足摆放空间 */
export const VERIFY_BOARD = { width: 120, height: 100, margin: 5 };

export interface VerifyInput {
  name: string;
  libId: string;
  footprint: string;
  pins: string[];
}

export interface VerifyOutcome {
  ok: boolean;
  error: string | null;
  metrics: KicadPreviewMetrics | null;
  /** 被容忍的 DRC 错误数（目前只有 malformed_courtyard） */
  toleratedDrc?: number;
}

function safeYamlName(value: string): string {
  return value.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 48) || "part";
}

/** 生成单器件最小板 design.yaml：所有引脚接 GND，只为让工具链跑通 */
export function buildVerifyDesignYaml(input: VerifyInput): string {
  const pinMap = input.pins.map((pin) => `${pin}: GND`).join(", ");
  return [
    `name: verify_${safeYamlName(input.libId)}`,
    "fab: jlcpcb",
    `board: {width: ${VERIFY_BOARD.width}, height: ${VERIFY_BOARD.height}, layers: 2, thickness: 1.6, ground_plane: GND, margin: ${VERIFY_BOARD.margin}}`,
    "power_nets: [GND]",
    "parts:",
    "  - ref: U1",
    `    symbol: ${input.libId}`,
    `    footprint: ${input.footprint}`,
    "    value: verify",
    `    pins: {${pinMap}}`,
    "",
  ].join("\n");
}

/** 门禁判定（纯函数，便于单测）：toleratedDrc 为已确认可容忍的错误数 */
export function evaluateVerifyGate(
  metrics: KicadPreviewMetrics,
  toleratedDrc = 0,
): { ok: boolean; reason: string | null } {
  if (metrics.parts < 1) return { ok: false, reason: "生成结果里没有器件" };
  const fatalDrc = Math.max(0, metrics.drcErrors - Math.max(0, toleratedDrc));
  if (fatalDrc > 0) return { ok: false, reason: `DRC 有 ${fatalDrc} 个错误` };
  if (metrics.unconnected > 0) {
    return { ok: false, reason: `有 ${metrics.unconnected} 个未连接焊盘` };
  }
  return { ok: true, reason: null };
}

function parsePinNumbers(pinsJson: unknown): string[] {
  let value: unknown = pinsJson;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const raw of value) {
    const number = String((raw as { number?: unknown })?.number ?? "").trim();
    if (number) result.push(number);
  }
  return result;
}

/** 对一条器件记录做试跑，成功/失败都返回可落库的结果 */
export async function verifySpecPartRow(row: SpecPartRow): Promise<VerifyOutcome> {
  const pins = parsePinNumbers(row.pins_json);
  if (!pins.length) return { ok: false, error: "没有引脚定义，无法试跑", metrics: null };
  if (!row.footprint) return { ok: false, error: "缺少 footprint，无法试跑", metrics: null };

  const yaml = buildVerifyDesignYaml({
    name: row.name,
    libId: row.lib_id,
    footprint: row.footprint,
    pins,
  });

  let previewId: string | null = null;
  try {
    const preview = await generateKicadPreview(yaml);
    previewId = preview.id;

    // 读 DRC 报告，把「转换库常见但可容忍」的错误从门禁里剔除
    let toleratedDrc = 0;
    if (preview.metrics.drcErrors > 0) {
      try {
        const report = await readKicadPreviewReport(preview.id, "drc");
        const counts = parseDrcViolationTypes(report);
        for (const type of TOLERATED_DRC_TYPES) toleratedDrc += counts[type] ?? 0;
        toleratedDrc = Math.min(toleratedDrc, preview.metrics.drcErrors);
      } catch {
        toleratedDrc = 0;
      }
    }

    const gate = evaluateVerifyGate(preview.metrics, toleratedDrc);
    return {
      ok: gate.ok,
      error: gate.ok ? null : gate.reason,
      metrics: preview.metrics,
      toleratedDrc,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message.slice(0, 900) : "试跑失败",
      metrics: null,
    };
  } finally {
    // 试跑产物不保留（generateKicadPreview 内部已清理工作目录，这里清输出目录）
    if (previewId) await removeKicadPreview(previewId).catch(() => {});
  }
}

