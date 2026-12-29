import type { KicadPreviewResult } from "./kicadPreview";

export type RouteStrategy = "patch" | "space" | "fine" | "repack" | "targeted";

export function footprintFailure(types: string[]) {
  const reasons = [];
  if (types.includes("malformed_courtyard")) reasons.push("封装外廓线异常，请修正或更换封装");
  if (types.includes("drill_out_of_range")) reasons.push("钻孔尺寸超出制造规则，请检查焊盘或过孔孔径");
  return reasons.join("；");
}

export function nextRouteStrategy(types: string[], tried: Set<string>, nets: string[], allowPatch = true): RouteStrategy | undefined {
  if (footprintFailure(types)) return;
  // Several opens confined to the same USB rail need more escape space around the connector.
  if (!tried.has("space") && types.length > 1 && types.every(t=>t==="unconnected_items") &&
      nets.length===1 && /^(?:\+?5V|VBUS|USB_5V)$/i.test(nets[0])) return "space";
  const choices: RouteStrategy[] = needsPlacement(types)
    ? ["space", "repack", "fine"] : ["fine", "space", "repack"];
  if (nets.length) {
    choices.splice(2, 0, "targeted");
    if (allowPatch) choices.unshift("patch");
  }
  return choices.find(c => !tried.has(c));
}

export function needsPlacement(types: string[]) {
  return types.some(t => /courtyard|hole|overlap|copper_edge_clearance/.test(t));
}

// For the next routing attempt prioritize a mechanically valid layout.
// The final diagnostic preview still uses betterCandidate.
export function betterRepairBase(a: KicadPreviewResult, b: KicadPreviewResult) {
  const rank = (p: KicadPreviewResult) => [
    p.metrics.ercErrors, p.quality?.issues.length ?? Infinity,
    p.quality?.drcTypes.filter(t => /short|bridge/.test(t)).length ?? Infinity,
    Number(needsPlacement(p.quality?.drcTypes ?? [])),
    p.metrics.drcErrors, p.metrics.unconnected,
  ];
  const left = rank(a), right = rank(b);
  const i = left.findIndex((v, index) => v !== right[index]);
  return i >= 0 && left[i] < right[i];
}

export function patchTargets(preview: KicadPreviewResult, report: string) {
  const q = preview.quality;
  if (!q || q.issues.length || q.conflictPads.length || preview.metrics.ercErrors ||
      !preview.metrics.unconnected || q.drcTypes.length !== preview.metrics.unconnected ||
      !q.drcTypes.every(type => type === "unconnected_items")) return [];
  return disconnectedNets(preview, report);
}

// 混合 DRC 错误允许按未连接网络重新布局，但不能在原板上直接补线。
export function disconnectedNets(preview: KicadPreviewResult, report: string) {
  const blocks = report.split(/(?=^\[)/m).filter(s => s.startsWith("[unconnected_items]"));
  if (blocks.length !== preview.metrics.unconnected) return [];
  const targets = new Set<string>();
  for (const block of blocks) {
    const names = new Set([...block.matchAll(/^\s+@.*?\[([^\]\r\n]+)\]/gm)].map(m => m[1]));
    if (names.size !== 1) return [];
    targets.add([...names][0]);
  }
  return [...targets];
}
