import type { KicadPreviewResult } from "./kicadPreview";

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
