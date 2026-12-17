// 制造交付物的纯函数：BOM CSV 生成与包完整性校验。
// 导出/压缩由 kicadPreview 负责，这里保持可单测、与 KiCad CLI 无关。

export interface BomDesignPart {
  ref: string;
  value?: string;
  symbol: string;
  footprint: string;
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function naturalRef(ref: string): [string, number, string] {
  const match = /^([A-Za-z]+)(\d+)/.exec(ref);
  return match ? [match[1].toUpperCase(), Number(match[2]), ref] : [ref.toUpperCase(), 0, ref];
}

/**
 * 按 value+footprint+symbol 合并 BOM 行，位号自然排序（R2 在 R10 前）。
 * 只输出设计与库回填后确定存在的字段；标称值不等同于已验证 MPN，采购前仍需料号核对。
 */
export function buildBomCsv(parts: BomDesignPart[]): string {
  const groups = new Map<string, { value: string; footprint: string; symbol: string; refs: string[] }>();
  for (const part of parts) {
    const value = String(part.value ?? "").trim();
    const footprint = String(part.footprint ?? "").trim();
    const symbol = String(part.symbol ?? "").trim();
    if (!part.ref || !symbol) continue;
    const key = JSON.stringify([value, footprint, symbol]);
    const group = groups.get(key) ?? { value, footprint, symbol, refs: [] };
    group.refs.push(String(part.ref));
    groups.set(key, group);
  }
  const lines = ["Designator,Quantity,Value,Footprint,Symbol"];
  const rows = [...groups.values()].sort((a, b) => {
    const left = naturalRef([...a.refs].sort().sort((x, y) => naturalRef(x)[0].localeCompare(naturalRef(y)[0]) || naturalRef(x)[1] - naturalRef(y)[1])[0]);
    const right = naturalRef([...b.refs].sort().sort((x, y) => naturalRef(x)[0].localeCompare(naturalRef(y)[0]) || naturalRef(x)[1] - naturalRef(y)[1])[0]);
    return left[0].localeCompare(right[0]) || left[1] - right[1] || a.value.localeCompare(b.value);
  });
  for (const row of rows) {
    const refs = [...row.refs].sort((a, b) => {
      const [pa, na] = naturalRef(a);
      const [pb, nb] = naturalRef(b);
      return pa.localeCompare(pb) || na - nb || a.localeCompare(b);
    });
    lines.push([
      csvCell(refs.join(" ")),
      refs.length,
      csvCell(row.value),
      csvCell(row.footprint),
      csvCell(row.symbol),
    ].join(","));
  }
  return "\ufeff" + lines.join("\r\n") + "\r\n";
}

/**
 * 交付给板厂/贴片厂之前的机械校验。文件名的不同写法对应 KiCad 9/10 的 Gerber 命名差异。
 * 缺钻孔、缺铜层/阻焊/丝印/板框，或缺 BOM/坐标，都直接报错而不是只比文件个数。
 */
export function validateManufacturingPackage(input: {
  gerberFiles: string[];
  bomCsv: string;
  positionsCsv: string;
}): string[] {
  const errors: string[] = [];
  const files = input.gerberFiles.map((name) => name.replace(/\\/g, "/"));
  if (!files.some((name) => /\.(?:drl|xln)$/i.test(name))) {
    errors.push("缺少 Excellon 钻孔文件（.drl）");
  }
  const requiredLayers: Array<[string, RegExp]> = [
    ["顶层铜", /(?:^|[-_/])F_Cu\.|\.gtl$/i],
    ["底层铜", /(?:^|[-_/])B_Cu\.|\.gbl$/i],
    ["顶层阻焊", /(?:^|[-_/])F_Mask\.|\.gts$/i],
    ["底层阻焊", /(?:^|[-_/])B_Mask\.|\.gbs$/i],
    ["顶层丝印", /(?:^|[-_/])F_Silkscreen\.|\.gto$/i],
    ["板框", /Edge_Cuts|\.gm\d*$/i],
  ];
  for (const [label, pattern] of requiredLayers) {
    if (!files.some((name) => pattern.test(name))) errors.push(`缺少${label} Gerber`);
  }
  if (!files.length) errors.push("gerber 目录为空");
  const bomLines = input.bomCsv.replace(/^\ufeff/, "").trim().split(/\r?\n/).filter(Boolean);
  if (bomLines.length < 2) errors.push("BOM 为空或只有表头");
  const posLines = input.positionsCsv.replace(/^\ufeff/, "").trim().split(/\r?\n/).filter(Boolean);
  if (posLines.length < 2) errors.push("贴片坐标文件为空或只有表头");
  return errors;
}

