import fs from "node:fs/promises";
import path from "node:path";

// KiCad exports one standalone SVG per sheet. Keep the existing single asset URL.
export async function schematicPreview(dir: string, rootName: string): Promise<string> {
  const files = (await fs.readdir(dir, { recursive: true }))
    .filter(name => /\.svg$/i.test(name));
  if (!files.length) throw new Error("原理图 SVG 未生成");
  const pages = await Promise.all(files.map(async name => {
    const source = await fs.readFile(path.join(dir, name), "utf8");
    const svg = source.slice(source.indexOf("<svg"));
    const box = svg.match(/^<svg\b[^>]*\bviewBox="([^"]+)"/)?.[1].trim().split(/[\s,]+/).map(Number);
    if (!box || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) {
      throw new Error("原理图 SVG 尺寸无效：" + name);
    }
    const id = svg.match(/>Id:\s*(\d+)\/(\d+)</);
    const order = path.basename(name) === rootName ? 0 : Number(id?.[1] ?? Number.MAX_SAFE_INTEGER);
    return { source, svg, name, order, total: Number(id?.[2]), width: box[2], height: box[3] };
  }));
  if (pages.some(page => page.total > pages.length)) throw new Error("原理图 SVG 导出缺页");
  if (pages.length === 1) return pages[0].source;
  pages.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, "en", { numeric: true }));

  const width = Math.max(...pages.map(page => page.width));
  const gap = width / 50;
  let y = 0;
  const sheets = pages.map(page => {
    const height = width * page.height / page.width;
    // Replace physical mm dimensions only on the outer tag of each sheet.
    const sheet = page.svg.replace(/^<svg\b[^>]*>/, tag =>
      tag.replace(/\s(?:width|height|x|y)="[^"]*"/g, "")
        .replace("<svg", `<svg y="${y}" width="${width}" height="${height}"`));
    y += height + gap;
    return sheet;
  });
  const height = y - gap;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}mm" height="${height}mm" viewBox="0 0 ${width} ${height}">
<rect width="100%" height="100%" fill="#e5e7eb"/>
${sheets.join("\n")}
</svg>`;
}
