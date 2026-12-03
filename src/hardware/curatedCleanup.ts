// 目录条目删除时的「库文件清理」：只动 curated 额外库，绝不碰官方 KiCad 库。
//
// 规则：
//   - libId 形如 `Library:Symbol`；Library 在官方 symbols 目录里存在 → 直接跳过（官方库只读）；
//   - 在额外库目录里找到 `<Library>.kicad_sym`：只删掉目标 symbol 块；库空了才删文件；
//   - symbol 的 Footprint 若指向同库 `<Library>.pretty/<fp>.kicad_mod`，且库里再没有别的
//     symbol 引用它，就一并删掉；.pretty 目录空了再删目录；
//   - 库文件删掉时，顺带删 `<Library>.pretty` 与 `<Library>.3dshapes`。

import fs from "node:fs";
import path from "node:path";

import {
  findExtraLibraryDirs,
  findKicadLibraries,
  scanSymbolBlocks,
} from "./kicadLibrary";

export interface CleanupOptions {
  /** 额外库目录（默认按 findExtraLibraryDirs() 解析） */
  dirs?: string[];
  /** 官方 symbols 目录（默认自动探测；测试可注入） */
  officialSymbolsDir?: string | null;
}

export interface CleanupResult {
  /** 是否在 curated 里找到了并删掉了这个 symbol */
  symbolRemoved: boolean;
  filesRemoved: number;
  librariesRemoved: string[];
  skippedReason?: string;
}

/** 只接受 `Lib:Symbol`，两段都不能带路径分隔符/上跳 */
export function parseCuratedLibId(raw: unknown): { lib: string; symbol: string } | null {
  const text = String(raw ?? "").trim();
  const index = text.indexOf(":");
  if (index <= 0 || index === text.length - 1) return null;
  const lib = text.slice(0, index);
  const symbol = text.slice(index + 1);
  for (const part of [lib, symbol]) {
    if (!part || part.includes("/") || part.includes("\\") || part.includes("..")) return null;
  }
  return { lib, symbol };
}

function officialLibraryExists(lib: string, officialDir: string | null | undefined): boolean {
  if (!officialDir) return false;
  return (
    fs.existsSync(path.join(officialDir, `${lib}.kicad_sym`)) ||
    fs.existsSync(path.join(officialDir, `${lib}.kicad_symdir`))
  );
}

function readFootprintProperty(block: string): string {
  const match = /\(property\s+"Footprint"\s+"([^"]*)"/.exec(block);
  return match ? match[1] : "";
}

/** 库里是否还有 symbol 指向该封装（含自身之外的） */
function footprintStillReferenced(text: string, lib: string, footprint: string): boolean {
  const needle = `${lib}:${footprint}`;
  return scanSymbolBlocks(text).some((item) => readFootprintProperty(item.block) === needle);
}

function removeDirIfEmpty(dir: string): boolean {
  try {
    if (!fs.existsSync(dir)) return false;
    if (fs.readdirSync(dir).length) return false;
    fs.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从 curated 库里删掉一个 symbol（及其独占封装）。
 * 找不到 / 属于官方库 / libId 非法时返回 skip 原因，不抛错。
 */
export function removeCuratedSymbol(
  libId: string,
  options: CleanupOptions = {},
): CleanupResult {
  const parsed = parseCuratedLibId(libId);
  if (!parsed) {
    return { symbolRemoved: false, filesRemoved: 0, librariesRemoved: [], skippedReason: "非法 libId" };
  }
  const { lib, symbol } = parsed;
  const dirs = options.dirs ?? findExtraLibraryDirs();
  const officialDir =
    options.officialSymbolsDir !== undefined
      ? options.officialSymbolsDir
      : (findKicadLibraries()?.symbols ?? null);

  if (officialLibraryExists(lib, officialDir)) {
    return {
      symbolRemoved: false,
      filesRemoved: 0,
      librariesRemoved: [],
      skippedReason: "官方库器件，不删除库文件",
    };
  }

  for (const dir of dirs) {
    // 未打包的目录库：一个 symbol 一个文件，直接删
    const symdir = path.join(dir, `${lib}.kicad_symdir`);
    if (fs.existsSync(symdir) && fs.statSync(symdir).isDirectory()) {
      const file = path.join(symdir, `${symbol}.kicad_sym`);
      if (!fs.existsSync(file)) continue;
      fs.rmSync(file, { force: true });
      const filesRemoved = 1;
      if (fs.readdirSync(symdir).length === 0) {
        fs.rmSync(symdir, { recursive: true, force: true });
      }
      return { symbolRemoved: true, filesRemoved, librariesRemoved: [] };
    }

    const libFile = path.join(dir, `${lib}.kicad_sym`);
    if (!fs.existsSync(libFile)) continue;

    const text = fs.readFileSync(libFile, "utf8");
    const blocks = scanSymbolBlocks(text);
    const target = blocks.find((item) => item.name === symbol);
    if (!target) {
      return {
        symbolRemoved: false,
        filesRemoved: 0,
        librariesRemoved: [],
        skippedReason: `库里没有 ${lib}:${symbol}`,
      };
    }

    const footprintProp = readFootprintProperty(target.block);
    const [fpLib, fpName] = footprintProp.includes(":")
      ? [footprintProp.slice(0, footprintProp.indexOf(":")), footprintProp.slice(footprintProp.indexOf(":") + 1)]
      : ["", ""];

    const start = text.indexOf(target.block);
    const remaining = `${text.slice(0, start)}${text.slice(start + target.block.length)}`;
    const remainingBlocks = scanSymbolBlocks(remaining);
    let filesRemoved = 0;
    const librariesRemoved: string[] = [];

    if (!remainingBlocks.length) {
      // 库空了：删库文件 + 同名的 .pretty/.3dshapes
      fs.rmSync(libFile, { force: true });
      filesRemoved += 1;
      librariesRemoved.push(lib);
      const prettyDir = path.join(dir, `${lib}.pretty`);
      const shapesDir = path.join(dir, `${lib}.3dshapes`);
      for (const targetDir of [prettyDir, shapesDir]) {
        try {
          if (fs.existsSync(targetDir)) {
            filesRemoved += fs.readdirSync(targetDir).filter((name) => !name.startsWith(".")).length;
            fs.rmSync(targetDir, { recursive: true, force: true });
          }
        } catch {
          // 删不掉就留下，不影响目录条目的删除
        }
      }
    } else {
      fs.writeFileSync(libFile, remaining, "utf8");
      // 封装没人引用了就一起删
      if (fpLib === lib && fpName && !footprintStillReferenced(remaining, lib, fpName)) {
        const footprintFile = path.join(dir, `${lib}.pretty`, `${fpName}.kicad_mod`);
        if (fs.existsSync(footprintFile)) {
          fs.rmSync(footprintFile, { force: true });
          filesRemoved += 1;
        }
        removeDirIfEmpty(path.join(dir, `${lib}.pretty`));
      }
    }

    return { symbolRemoved: true, filesRemoved, librariesRemoved };
  }

  return {
    symbolRemoved: false,
    filesRemoved: 0,
    librariesRemoved: [],
    skippedReason: "不在 curated 额外库里",
  };
}

export interface CleanupManyResult {
  symbolsRemoved: number;
  filesRemoved: number;
  librariesRemoved: string[];
  skipped: Array<{ libId: string; reason: string }>;
}

/** 批量清理：逐条删 symbol，最后统一由调用方重建索引 */
export function removeCuratedSymbols(
  libIds: string[],
  options: CleanupOptions = {},
): CleanupManyResult {
  const result: CleanupManyResult = {
    symbolsRemoved: 0,
    filesRemoved: 0,
    librariesRemoved: [],
    skipped: [],
  };
  for (const libId of libIds) {
    const one = removeCuratedSymbol(libId, options);
    if (one.symbolRemoved) result.symbolsRemoved += 1;
    if (one.skippedReason) result.skipped.push({ libId, reason: one.skippedReason });
    result.filesRemoved += one.filesRemoved;
    for (const lib of one.librariesRemoved) {
      if (!result.librariesRemoved.includes(lib)) result.librariesRemoved.push(lib);
    }
  }
  return result;
}
