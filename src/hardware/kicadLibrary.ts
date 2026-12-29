// KiCad 官方符号/封装库的只读访问层。
//
// 用途：把「器件目录」从手工录入改成从已安装的 KiCad 官方库自动派生。
// 只需要四类字段：symbol id、footprint id、引脚号集合、默认 footprint，
// 因此这里只解析 `.kicad_sym` 的受控子集（顶层 symbol、property、pin），
// 不引入完整 S-expression 依赖。
//
// 两个必须处理的现实问题：
//   1) `extends` 派生符号（稳压器、74 系列等）只写属性覆盖，引脚在父符号上；
//   2) KiCad 跨版本会改 footprint 名，需要按规范化 key 反查新名字。
//
// 本模块不做网络访问，也不依赖 KiCad 可执行文件。

import fs from "node:fs";
import path from "node:path";

export interface KicadLibraryPaths {
  symbols: string;
  footprints: string;
  /**
   * 额外库目录（Tier 2）：每个目录里放 `*.kicad_sym` 与 `*.pretty/`，
   * 例如 easyeda2kicad 从 LCSC 转换出来的库。同名库以官方目录优先。
   */
  extras?: string[];
}

export interface KicadLibPin {
  number: string;
  name: string;
  type: string;
}

export interface KicadSymbolMeta {
  libId: string;
  lib: string;
  name: string;
  description: string;
  keywords: string;
  /** 器件上的 LCSC 料号（easyeda2kicad 会写 LCSC Part 属性），没有则为空 */
  lcsc: string;
}

export interface KicadSymbolDetail extends KicadSymbolMeta {
  datasheet?: string;
  pins: KicadLibPin[];
  pinCount: number;
  /** symbol 自带的 Footprint 属性（可能为空，也可能带版本改名前的老名字） */
  footprintHint: string;
  /** extends 链：['AP2204K-1.5'] 表示引脚来自父符号 */
  extendsChain: string[];
}

interface LibSource {
  kind: "file" | "dir";
  path: string;
}

const ENV_PREFIXES = ["KICAD11", "KICAD10", "KICAD9", "KICAD8", "KICAD7"];

const DEFAULT_ROOTS = [
  "F:\\KiCad\\share\\kicad",
  "C:\\Program Files\\KiCad\\10.0\\share\\kicad",
  "C:\\Program Files\\KiCad\\9.0\\share\\kicad",
  "C:\\Program Files\\KiCad\\8.0\\share\\kicad",
  "/usr/share/kicad",
  "/usr/local/share/kicad",
  "/Applications/KiCad/KiCad.app/Contents/SharedSupport",
];

/** 额外库目录：显式参数 > 环境变量 KICAD_EXTRA_LIB_DIRS > 默认 data/kicad-curated */
export function findExtraLibraryDirs(explicit: string[] = []): string[] {
  const result: string[] = [];
  const push = (dir: string | undefined) => {
    const value = String(dir ?? "").trim();
    if (value && fs.existsSync(value) && !result.includes(value)) result.push(value);
  };
  for (const dir of explicit) push(dir);
  const env = process.env.KICAD_EXTRA_LIB_DIRS;
  if (env) {
    for (const dir of env.split(path.delimiter)) push(dir);
  }
  push(path.join(process.cwd(), "data", "kicad-curated"));
  return result;
}

/** 找到 KiCad 库目录：显式参数 > 环境变量 > 常见安装路径 */
export function findKicadLibraries(
  explicit: Partial<KicadLibraryPaths> = {},
): KicadLibraryPaths | null {
  const candidates: KicadLibraryPaths[] = [];
  if (explicit.symbols && explicit.footprints) {
    candidates.push({
      symbols: explicit.symbols,
      footprints: explicit.footprints,
      extras: explicit.extras,
    });
  }
  for (const prefix of ENV_PREFIXES) {
    const symbols = process.env[`${prefix}_SYMBOL_DIR`];
    const footprints = process.env[`${prefix}_FOOTPRINT_DIR`];
    if (symbols && footprints) candidates.push({ symbols, footprints });
  }
  const plainSymbols = process.env.KICAD_SYMBOL_DIR;
  const plainFootprints = process.env.KICAD_FOOTPRINT_DIR;
  if (plainSymbols && plainFootprints) {
    candidates.push({ symbols: plainSymbols, footprints: plainFootprints });
  }
  for (const root of DEFAULT_ROOTS) {
    candidates.push({
      symbols: path.join(root, "symbols"),
      footprints: path.join(root, "footprints"),
    });
  }
  const found =
    candidates.find(
      (item) => fs.existsSync(item.symbols) && fs.existsSync(item.footprints),
    ) ?? null;
  if (!found) return null;
  return { ...found, extras: findExtraLibraryDirs(explicit.extras ?? []) };
}

function splitLibId(libId: string): { lib: string; name: string } | null {
  const index = libId.indexOf(":");
  if (index <= 0 || index === libId.length - 1) return null;
  return { lib: libId.slice(0, index), name: libId.slice(index + 1) };
}

/**
 * 归一化 footprint 名，用于跨版本改名反查。
 * 先按 traceforge 的规则抹平 `SOIC-8W_` → `SOIC-8_` 这类拼写差异，
 * 再统一去掉非字母数字（大小写、分隔符差异）。
 */
export function footprintKey(name: string): string {
  return name
    .replace(/^(soic|sop|ssop|tssop|dip)-(\d+)w[_-]/i, "$1-$2_")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** 从 start 处的 '(' 读到配对的 ')'，跳过字符串里的括号 */
function readSexpr(text: string, start: number): { body: string; end: number } | null {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === 92) {
        i += 1;
        continue;
      }
      if (code === 34) inString = false;
      continue;
    }
    if (code === 34) {
      inString = true;
      continue;
    }
    if (code === 40) depth += 1;
    else if (code === 41) {
      depth -= 1;
      if (depth === 0) return { body: text.slice(start, i + 1), end: i + 1 };
    }
  }
  return null;
}

export interface ScannedSymbol {
  name: string;
  block: string;
}

/**
 * 扫描 `.kicad_sym` 里的顶层 symbol（跳过 `NAME_0_1` 这类子符号）。
 * 顶层 symbol 正好是 `(kicad_symbol_lib ...)` 的直接子节点，深度为 2。
 */
export function scanSymbolBlocks(text: string): ScannedSymbol[] {
  const blocks: ScannedSymbol[] = [];
  let depth = 0;
  let inString = false;
  let current: { name: string; start: number } | null = null;
  let i = 0;

  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (inString) {
      if (code === 92) {
        i += 2;
        continue;
      }
      if (code === 34) inString = false;
      i += 1;
      continue;
    }
    if (code === 34) {
      inString = true;
      i += 1;
      continue;
    }
    if (code === 40) {
      depth += 1;
      if (depth === 2) {
        const head = text.slice(i + 1, i + 64);
        const match = head.match(/^\s*symbol\s+"([^"]+)"/);
        if (match) current = { name: match[1], start: i };
      }
      i += 1;
      continue;
    }
    if (code === 41) {
      if (depth === 2 && current) {
        blocks.push({ name: current.name, block: text.slice(current.start, i + 1) });
        current = null;
      }
      depth -= 1;
      i += 1;
      continue;
    }
    i += 1;
  }

  return blocks;
}

function unescapeSexptr(value: string): string {
  return value.replace(/\\(["\\])/g, "$1");
}

export function readProperty(block: string, key: string): string {
  const pattern = new RegExp(`\\(property\\s+"${key}"\\s+"((?:[^"\\\\]|\\\\.)*)"`);
  const match = block.match(pattern);
  return match ? unescapeSexptr(match[1]) : "";
}

function readExtends(block: string): string | null {
  const match = block.match(/\(extends\s+"([^"]+)"/);
  return match ? match[1] : null;
}

/** 抽取 symbol 块里的全部引脚，按引脚号去重（多单元符号会重复定义） */
export function extractPins(block: string): KicadLibPin[] {
  const pins = new Map<string, KicadLibPin>();
  let index = 0;
  while ((index = block.indexOf("(pin ", index)) >= 0) {
    const sexpr = readSexpr(block, index);
    if (!sexpr) break;
    const typeMatch = sexpr.body.match(/^\(pin\s+(\S+)\s+(\S+)/);
    const nameMatch = sexpr.body.match(/\(name\s+"((?:[^"\\]|\\.)*)"/);
    const numberMatch = sexpr.body.match(/\(number\s+"((?:[^"\\]|\\.)*)"/);
    if (nameMatch && numberMatch && !pins.has(numberMatch[1])) {
      pins.set(numberMatch[1], {
        number: numberMatch[1],
        name: unescapeSexptr(nameMatch[1]),
        type: typeMatch?.[1] ?? "",
      });
    }
    index = sexpr.end;
  }
  return [...pins.values()];
}

function libMetaFromBlock(lib: string, scanned: ScannedSymbol): KicadSymbolMeta {
  return {
    libId: `${lib}:${scanned.name}`,
    lib,
    name: scanned.name,
    description: readProperty(scanned.block, "Description"),
    keywords: readProperty(scanned.block, "ki_keywords"),
    lcsc: readLcsc(scanned.block),
  };
}

/** easyeda2kicad 会把料号写进 symbol 属性，常见键名都试一遍 */
function readLcsc(block: string): string {
  return (
    readProperty(block, "LCSC Part") ||
    readProperty(block, "LCSC") ||
    readProperty(block, "JLCPCB Part") ||
    ""
  );
}

function scoreOf(meta: KicadSymbolMeta, terms: string[], rawQuery: string): number {
  const name = meta.name.toLowerCase();
  const keywords = meta.keywords.toLowerCase();
  const description = meta.description.toLowerCase();
  const query = rawQuery.trim().toLowerCase();
  let score = 0;
  if (name === query) score += 1000;
  if (terms.every((term) => name.includes(term))) score += 300;
  if (terms.every((term) => keywords.includes(term))) score += 120;
  if (terms.every((term) => description.includes(term))) score += 40;
  score += Math.max(0, 60 - name.length);
  return score;
}

/**
 * 只读的 KiCad 库访问器。进程内缓存 symbol 块与 footprint 索引，
 * 适合「一次检索/导入多个器件」的场景。
 */
export class KicadLibrary {
  readonly paths: KicadLibraryPaths;

  private sources: Map<string, LibSource> | null = null;
  private blockCache = new Map<string, Map<string, string>>();
  private metaCache = new Map<string, KicadSymbolMeta[]>();
  private footprintIndex: Map<string, string[]> | null = null;

  constructor(paths: KicadLibraryPaths) {
    this.paths = paths;
  }

  libNames(): string[] {
    return [...this.libSources().keys()].sort();
  }

  private symbolDirs(): string[] {
    return [this.paths.symbols, ...(this.paths.extras ?? [])];
  }

  private footprintDirs(): string[] {
    return [this.paths.footprints, ...(this.paths.extras ?? [])];
  }

  private libSources(): Map<string, LibSource> {
    if (this.sources) return this.sources;
    const map = new Map<string, LibSource>();
    for (const dir of this.symbolDirs()) {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue; // 额外库目录不存在或不可读时跳过
      }
      for (const entry of entries) {
        // 官方目录优先：同名库已存在时，额外目录不覆盖
        if (entry.isFile() && entry.name.endsWith(".kicad_sym")) {
          const lib = entry.name.slice(0, -".kicad_sym".length);
          if (!map.has(lib)) {
            map.set(lib, { kind: "file", path: path.join(dir, entry.name) });
          }
        } else if (entry.isDirectory() && entry.name.endsWith(".kicad_symdir")) {
          const lib = entry.name.slice(0, -".kicad_symdir".length);
          if (!map.has(lib)) {
            map.set(lib, { kind: "dir", path: path.join(dir, entry.name) });
          }
        }
      }
    }
    this.sources = map;
    return map;
  }

  /** 读取某个库的全部顶层 symbol 块（file 或 v10 的 unpacked 目录） */
  private blocks(lib: string): Map<string, string> {
    const cached = this.blockCache.get(lib);
    if (cached) return cached;

    const source = this.libSources().get(lib);
    const map = new Map<string, string>();
    if (source) {
      const files =
        source.kind === "file"
          ? [source.path]
          : fs
              .readdirSync(source.path)
              .filter((name) => name.endsWith(".kicad_sym"))
              .map((name) => path.join(source.path, name));
      for (const file of files) {
        let text: string;
        try {
          text = fs.readFileSync(file, "utf8");
        } catch {
          continue;
        }
        for (const scanned of scanSymbolBlocks(text)) {
          if (!map.has(scanned.name)) map.set(scanned.name, scanned.block);
        }
      }
    }
    this.blockCache.set(lib, map);
    return map;
  }

  private metaForLib(lib: string): KicadSymbolMeta[] {
    const cached = this.metaCache.get(lib);
    if (cached) return cached;

    const source = this.libSources().get(lib);
    if (!source) {
      this.metaCache.set(lib, []);
      return [];
    }
    const result: KicadSymbolMeta[] = [];
    const files =
      source.kind === "file"
        ? [source.path]
        : fs
            .readdirSync(source.path)
            .filter((name) => name.endsWith(".kicad_sym"))
            .map((name) => path.join(source.path, name));
    for (const file of files) {
      let text: string;
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        continue;
      }
      for (const scanned of scanSymbolBlocks(text)) {
        result.push(libMetaFromBlock(lib, scanned));
      }
    }
    this.metaCache.set(lib, result);
    return result;
  }

  // Exact part identification must not be truncated by fuzzy search ranking.
  findSymbolNames(matches: (name: string) => boolean): KicadSymbolMeta[] {
    const found: KicadSymbolMeta[] = [];
    for (const lib of this.libNames()) {
      for (const meta of this.metaForLib(lib)) if (matches(meta.name)) found.push(meta);
    }
    return found;
  }

  /** 按名称/描述/关键词离线检索（与 traceforge search_symbols 的语义一致） */
  search(query: string, limit = 20): KicadSymbolMeta[] {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const scored: Array<{ meta: KicadSymbolMeta; score: number }> = [];
    for (const lib of this.libNames()) {
      for (const meta of this.metaForLib(lib)) {
        const haystack =
          `${meta.libId} ${meta.description} ${meta.keywords} ${meta.lcsc}`.toLowerCase();
        if (!terms.every((term) => haystack.includes(term))) continue;
        scored.push({ meta, score: scoreOf(meta, terms, query) });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.meta.libId.localeCompare(b.meta.libId));
    return scored.slice(0, limit).map((item) => item.meta);
  }

  /** 读取单个 symbol：沿 extends 链取引脚，footprint 缺失时回退到父符号 */
  read(libId: string): KicadSymbolDetail | null {
    const parts = splitLibId(libId);
    if (!parts) return null;
    const blocks = this.blocks(parts.lib);
    const first = blocks.get(parts.name);
    if (!first) return null;

    const extendsChain: string[] = [];
    let block: string | undefined = first;
    let footprintHint = "";
    const datasheet = readProperty(first, "Datasheet");
    while (block) {
      if (!footprintHint) footprintHint = readProperty(block, "Footprint");
      const pins = extractPins(block);
      // DS31770 p.1: some KiCad releases inherit half-bridge labels for this common-drain part.
      if (libId === "Transistor_FET:DMG9926UDM") {
        const labels = ["S1","D1/D2","S2","G2","D1/D2","G1"];
        for (const pin of pins) if (/^[1-6]$/.test(pin.number)) pin.name = labels[Number(pin.number)-1];
      }
      if (pins.length) {
        return {
          libId: `${parts.lib}:${parts.name}`,
          lib: parts.lib,
          name: parts.name,
          description: readProperty(first, "Description"),
          keywords: readProperty(first, "ki_keywords"),
          lcsc: readLcsc(first),
          ...(datasheet && datasheet !== "~" ? { datasheet } : {}),
          pins,
          pinCount: pins.length,
          footprintHint,
          extendsChain,
        };
      }
      const parent = readExtends(block);
      if (!parent || extendsChain.length >= 6) break;
      extendsChain.push(parent);
      block = blocks.get(parent);
    }

    return {
      libId: `${parts.lib}:${parts.name}`,
      lib: parts.lib,
      name: parts.name,
      description: readProperty(first, "Description"),
      keywords: readProperty(first, "ki_keywords"),
      lcsc: readLcsc(first),
      pins: [],
      pinCount: 0,
      footprintHint,
      extendsChain,
    };
  }

  private footprintIds(): Map<string, string[]> {
    if (this.footprintIndex) return this.footprintIndex;
    const index = new Map<string, string[]>();
    for (const root of this.footprintDirs()) {
      let dirs: fs.Dirent[] = [];
      try {
        dirs = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of dirs) {
        if (!entry.isDirectory() || !entry.name.endsWith(".pretty")) continue;
        const lib = entry.name.slice(0, -".pretty".length);
        const dir = path.join(root, entry.name);
        let files: string[] = [];
        try {
          files = fs.readdirSync(dir);
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.endsWith(".kicad_mod")) continue;
          const id = `${lib}:${file.slice(0, -".kicad_mod".length)}`;
          const key = footprintKey(id.slice(lib.length + 1));
          const list = index.get(key) ?? [];
          if (!list.includes(id)) list.push(id);
          index.set(key, list);
        }
      }
    }
    this.footprintIndex = index;
    return index;
  }

  /** footprint 是否存在（精确匹配） */
  hasFootprint(libId: string): boolean {
    const parts = splitLibId(libId);
    if (!parts) return false;
    return this.footprintDirs().some((root) =>
      fs.existsSync(path.join(root, `${parts.lib}.pretty`, `${parts.name}.kicad_mod`)),
    );
  }

  /**
   * 把 symbol 自带的 footprint 名解析成当前安装里可用的 id。
   * 精确命中优先；否则按规范化 key 在同一库、再跨库找唯一匹配（应对 KiCad 改名）。
   */
  resolveFootprint(footprintId: string): string | null {
    const parts = splitLibId(footprintId);
    if (!parts) return null;
    if (this.hasFootprint(footprintId)) return footprintId;

    const key = footprintKey(parts.name);
    const candidates = this.footprintIds().get(key);
    if (!candidates?.length) return null;
    const sameLib = candidates.filter((id) => id.startsWith(`${parts.lib}:`));
    if (sameLib.length === 1) return sameLib[0];
    if (candidates.length === 1) return candidates[0];
    return null;
  }
}
