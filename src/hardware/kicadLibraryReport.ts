// 管理后台「库数据」：一次性看清官方 KiCad 库与 curated 额外库的规模与内容。
//
// 只读扫描，结果缓存 60 秒（管理后台点开不需要每次都扫 2 万多个符号）。

import fs from "node:fs";
import path from "node:path";

import {
  KicadLibrary,
  findExtraLibraryDirs,
  findKicadLibraries,
  scanSymbolBlocks,
} from "./kicadLibrary";

export interface CuratedSymbol {
  name: string;
  pins: number;
  footprint: string | null;
}

export interface CuratedLibrary {
  lib: string;
  path: string;
  file: string;
  symbolCount: number;
  /** 只列前 N 个（看全量请用 npm run kicad:lib-report -- --symbols-out） */
  symbols: CuratedSymbol[];
}

export interface LibraryReport {
  generatedAt: string;
  official: {
    symbolsDir: string;
    footprintsDir: string;
    libraryCount: number;
    symbolCount: number;
    footprintLibraryCount: number;
    footprintCount: number;
    top: Array<{ library: string; symbols: number }>;
  } | null;
  curated: {
    dirs: string[];
    libraryCount: number;
    symbolCount: number;
    libraries: CuratedLibrary[];
  };
}

const REPORT_TTL_MS = 60_000;
const CURATED_SYMBOL_LIMIT = 50;

function countFootprints(dir: string): { libs: number; mods: number } {
  let libs = 0;
  let mods = 0;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { libs, mods };
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith(".pretty")) continue;
    libs += 1;
    try {
      mods += fs
        .readdirSync(path.join(dir, entry.name))
        .filter((name) => name.endsWith(".kicad_mod")).length;
    } catch {
      // 目录不可读就跳过
    }
  }
  return { libs, mods };
}

interface ScannedLibFile {
  lib: string;
  file: string;
  symbols: string[];
}

function scanSymbolDir(root: string): ScannedLibFile[] {
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ScannedLibFile[] = [];
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".kicad_sym")) {
      const file = path.join(root, entry.name);
      out.push({
        lib: entry.name.replace(/\.kicad_sym$/, ""),
        file,
        symbols: readSymbolNames(file),
      });
    } else if (entry.isDirectory() && entry.name.endsWith(".kicad_symdir")) {
      const dir = path.join(root, entry.name);
      const names: string[] = [];
      for (const name of fs.readdirSync(dir)) {
        if (name.endsWith(".kicad_sym")) names.push(...readSymbolNames(path.join(dir, name)));
      }
      out.push({ lib: entry.name.replace(/\.kicad_symdir$/, ""), file: dir, symbols: names });
    }
  }
  return out;
}

function readSymbolNames(file: string): string[] {
  try {
    return scanSymbolBlocks(fs.readFileSync(file, "utf8")).map((item) => item.name);
  } catch {
    return [];
  }
}

function buildCurated(
  dirs: string[],
  library: KicadLibrary | null,
): { libraries: CuratedLibrary[]; symbolCount: number } {
  const libraries: CuratedLibrary[] = [];
  let symbolCount = 0;
  for (const dir of dirs) {
    for (const scanned of scanSymbolDir(dir)) {
      symbolCount += scanned.symbols.length;
      const symbols: CuratedSymbol[] = [];
      for (const name of scanned.symbols.slice(0, CURATED_SYMBOL_LIMIT)) {
        const libId = `${scanned.lib}:${name}`;
        const detail = library?.read(libId) ?? null;
        const hint = detail?.footprintHint ?? "";
        const resolved = hint ? (library?.resolveFootprint(hint) ?? "") : "";
        symbols.push({
          name,
          pins: detail?.pinCount ?? 0,
          footprint: resolved || null,
        });
      }
      libraries.push({
        lib: scanned.lib,
        path: dir,
        file: scanned.file,
        symbolCount: scanned.symbols.length,
        symbols,
      });
    }
  }
  libraries.sort((left, right) => right.symbolCount - left.symbolCount);
  return { libraries, symbolCount };
}

let cached: { at: number; report: LibraryReport } | null = null;

/** 计算库报告（缓存 60 秒） */
export function buildLibraryReport(force = false): LibraryReport {
  if (!force && cached && Date.now() - cached.at < REPORT_TTL_MS) return cached.report;

  const paths = findKicadLibraries();
  const extras = findExtraLibraryDirs();
  const library = paths ? new KicadLibrary({ ...paths, extras }) : null;
  const officialLibs = paths ? scanSymbolDir(paths.symbols) : [];
  const footprints = paths ? countFootprints(paths.footprints) : { libs: 0, mods: 0 };
  const curated = buildCurated(extras, library);

  const report: LibraryReport = {
    generatedAt: new Date().toISOString(),
    official: paths
      ? {
          symbolsDir: paths.symbols,
          footprintsDir: paths.footprints,
          libraryCount: officialLibs.length,
          symbolCount: officialLibs.reduce((sum, item) => sum + item.symbols.length, 0),
          footprintLibraryCount: footprints.libs,
          footprintCount: footprints.mods,
          top: [...officialLibs]
            .sort((left, right) => right.symbols.length - left.symbols.length)
            .slice(0, 12)
            .map((item) => ({ library: item.lib, symbols: item.symbols.length })),
        }
      : null,
    curated: {
      dirs: extras,
      libraryCount: curated.libraries.length,
      symbolCount: curated.symbolCount,
      libraries: curated.libraries,
    },
  };
  cached = { at: Date.now(), report };
  return report;
}

/** 仅供测试 */
export function resetLibraryReportCache(): void {
  cached = null;
}
