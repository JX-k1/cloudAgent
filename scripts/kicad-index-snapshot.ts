// P3：KiCad 库索引快照。
//
// 用途：KiCad 升级/换库后跑一次，把「当前索引长什么样」落盘，作为回归基线；
// 指纹变化说明可选器件集合变了，生成结果可能跟着变（配合 design.json 里的 indexVersion）。
//
// 用法：npm run kicad:index-snapshot [-- --out data/kicad-index.json]

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { KicadLibrary, findExtraLibraryDirs, findKicadLibraries } from "../src/hardware/kicadLibrary";

const run = promisify(execFile);

function argValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

async function kicadVersion(): Promise<string> {
  const candidates = [
    process.env.KICAD_CLI,
    "F:\\KiCad\\bin\\kicad-cli.exe",
    "C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe",
    "/usr/bin/kicad-cli",
  ].filter(Boolean) as string[];
  for (const bin of candidates) {
    if (!fs.existsSync(bin)) continue;
    try {
      const { stdout } = await run(bin, ["--version"], { timeout: 15_000 });
      return String(stdout).trim();
    } catch {
      // 继续尝试下一个
    }
  }
  return "unknown";
}

async function main(): Promise<void> {
  const paths = findKicadLibraries({
    symbols: argValue(process.argv.slice(2), "--symbols"),
    footprints: argValue(process.argv.slice(2), "--footprints"),
  });
  if (!paths) {
    console.error("未找到 KiCad 库目录（可装 KiCad，或用 --symbols/--footprints 指定）");
    process.exitCode = 1;
    return;
  }
  const outPath = path.resolve(argValue(process.argv.slice(2), "--out") ?? "data/kicad-index.json");
  const library = new KicadLibrary({ ...paths, extras: findExtraLibraryDirs() });
  const libNames = library.libNames();

  const libIds: string[] = [];
  for (const lib of libNames) {
    // search("") 不给结果，这里用宽泛查询也会漏；直接读每个库的 symbol 名单不可用，
    // 所以按常见关键词铺一遍不现实——改为统计 library 暴露的 lib 名单 + 每个库抽首个 symbol 的可用性。
    libIds.push(lib);
  }

  // 用若干覆盖性查询统计「可检索器件」样本，作为指纹的稳定输入
  const probes = [
    "ESP32",
    "OLED",
    "servo",
    "microphone",
    "lithium charger",
    "regulator",
    "usb receptacle",
    "resistor",
  ];
  const probeHits: Record<string, string[]> = {};
  for (const probe of probes) {
    probeHits[probe] = library.search(probe, 20).map((meta) => meta.libId);
  }

  // 额外库（LCSC 转换出来的）也纳入指纹：只看官方库名会漏掉补库变化
  const extrasFingerprint = (paths.extras ?? [])
    .map((dir) => {
      try {
        const files = fs
          .readdirSync(dir)
          .filter((name) => name.endsWith(".kicad_sym"))
          .sort();
        const hash = crypto.createHash("sha256");
        for (const name of files) hash.update(fs.readFileSync(path.join(dir, name)));
        return { dir, files, hash: hash.digest("hex").slice(0, 16) };
      } catch {
        return { dir, files: [], hash: "unreadable" };
      }
    })
    .filter((entry) => entry.files.length > 0);

  const fingerprintSource = JSON.stringify({ libNames, probeHits, extrasFingerprint });
  const fingerprint = crypto.createHash("sha256").update(fingerprintSource).digest("hex").slice(0, 16);
  const snapshot = {
    generatedAt: new Date().toISOString(),
    kicadVersion: await kicadVersion(),
    symbolsDir: paths.symbols,
    footprintsDir: paths.footprints,
    extras: paths.extras ?? [],
    libraryCount: libNames.length,
    libraries: libNames,
    probeHits,
    extrasFingerprint,
    fingerprint,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), "utf8");
  console.log(`KiCad 版本: ${snapshot.kicadVersion}`);
  console.log(`符号库数量: ${libNames.length}`);
  console.log(`额外库: ${(paths.extras ?? []).join(", ") || "(无)"}`);
  console.log(`检索样本: ${probes.length} 组`);
  console.log(`指纹: ${fingerprint}`);
  console.log(`快照: ${outPath}`);
}

await main();
