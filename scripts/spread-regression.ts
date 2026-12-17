// 布局「分散项」回归（npm run spread:regression）。
//
// 同一批设计（8–41 器件、40×30–100×80）跑多个布局变体，对比板面覆盖率和 DRC：
//
//   base     原版 Traceforge `_place()`（事后铺开也关掉）
//   gated    按余量启用功能分区和双布局实测（KICAD_SPREAD_COST）
//   ungated  同一搜索算法，余量阈值设为 0
//   post     现有的后处理铺开（KICAD_SPREAD_LAYOUT=1）
//
// 用法：
//   npm run spread:regression
//   npm run spread:regression -- --variants base,gated --concurrency 3
//   npm run spread:regression -- --cost 20 --min-slack 175
//   npm run spread:regression -- --only su03t,petdog
//
// 说明：
// - 全程只读已安装的 TraceForge，运行后验证源码摘要。
// - 产物落在 out/spread-regression/<case>/<variant>/，结果汇总写到
//   out/spread-regression/result.json。
// - 设计固件在 scripts/fixtures/spread-regression/。

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const GEN_DIR = path.join(ROOT, "deploy", "kicad-generator");
const GENERATE_PY = path.join(GEN_DIR, "generate.py");
const FIXTURES = path.join(ROOT, "scripts", "fixtures", "spread-regression");
const EXTRA_LIBS = path.join(ROOT, "data", "kicad-curated");
const VENV_PY =
  process.platform === "win32"
    ? path.join(GEN_DIR, ".venv", "Scripts", "python.exe")
    : path.join(GEN_DIR, ".venv", "bin", "python");

type VariantName = "base" | "gated" | "ungated" | "post";

interface Case {
  id: string;
  title: string;
  file: string;
  /** 夹具里的器件数，用于人眼核对（脚本不校验） */
  parts: number;
}

const CASES: Case[] = [
  { id: "blinker", title: "555 blinker", file: "blinker555-8p-40x30.yaml", parts: 8 },
  { id: "ci03t", title: "CI03T red LED", file: "ci03t-14p-60x40.yaml", parts: 14 },
  { id: "su03t", title: "SU-03T voice", file: "su03t-21p-80x60.yaml", parts: 21 },
  { id: "b2compact", title: "b2 compact", file: "b2compact-26p-60x40.yaml", parts: 26 },
  { id: "aitoy", title: "AI toy", file: "aitoy-27p-80x60.yaml", parts: 27 },
  { id: "ws2812b", title: "WS2812B strip", file: "ws2812b-33p-100x80.yaml", parts: 33 },
  { id: "petdog", title: "AI pet dog", file: "petdog-41p-100x80.yaml", parts: 41 },
];

interface RunResult {
  caseId: string;
  variant: VariantName;
  ok: boolean;
  code: number;
  timedOut: boolean;
  durationSec: number;
  gate: number | null;
  selected?: string;
  reason?: string;
  lengthMm?: number;
  vias?: number;
  board: { width: number; height: number } | null;
  coverX: number | null;
  gapX: number | null;
  coverY: number | null;
  gapY: number | null;
  ercErrors: number | null;
  drcErrors: number | null;
  drcWarnings: number | null;
  unconnected: number | null;
  error?: string;
}

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    return process.argv[index + 1];
  }
  const inline = process.argv.find((value) => value.startsWith(`--${name}=`));
  return inline ? inline.slice(name.length + 3) : fallback;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function log(message: string): void {
  console.log(`[spread:regression] ${message}`);
}

function fail(message: string): never {
  console.error(`[spread:regression] ${message}`);
  process.exit(1);
}

function pythonEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    ...extra,
  };
}

/** 已安装的 traceforge/design/generate.py 绝对路径 */
function traceforgeGeneratePath(): string {
  const result = spawnSync(
    VENV_PY,
    [
      "-c",
      "import importlib.util;print(importlib.util.find_spec('traceforge.design.generate').origin)",
    ],
    { cwd: ROOT, encoding: "utf8", env: pythonEnv() },
  );
  const value = String(result.stdout ?? "").trim();
  if (!value || !fs.existsSync(value)) {
    fail(`找不到已安装的 traceforge.design.generate：${value || result.stderr}`);
  }
  return value;
}

function sha256(file: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// ── KiCad PCB 解析：板框 + 器件焊盘外接框（与人工测量口径一致） ──────────────

function parenBlock(text: string, start: number): string {
  let depth = 0;
  let index = start;
  let inString = false;
  for (; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return text.slice(start);
}

function boardBox(text: string): { minx: number; miny: number; maxx: number; maxy: number } {
  let minx = Infinity;
  let miny = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  const re = /\(gr_(?:line|arc|rect)([\s\S]*?)\(layer "Edge\.Cuts"\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const pts = match[1].matchAll(/\((?:start|end|center) ([-\d.]+) ([-\d.]+)\)/g);
    for (const point of pts) {
      minx = Math.min(minx, Number(point[1]));
      maxx = Math.max(maxx, Number(point[1]));
      miny = Math.min(miny, Number(point[2]));
      maxy = Math.max(maxy, Number(point[2]));
    }
  }
  return { minx, miny, maxx, maxy };
}

interface PartBox {
  minx: number;
  miny: number;
  maxx: number;
  maxy: number;
}

function partBoxes(text: string): PartBox[] {
  const boxes: PartBox[] = [];
  let pos = 0;
  while ((pos = text.indexOf('(footprint "', pos)) !== -1) {
    const body = parenBlock(text, pos);
    pos += 1;
    if (/MountingHole:/.test(body.slice(0, 40))) continue;
    const at = /\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)/.exec(body);
    if (!at) continue;
    const fx = Number(at[1]);
    const fy = Number(at[2]);
    const rot = ((at[3] ? Number(at[3]) : 0) * Math.PI) / 180;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    let padPos = 0;
    while ((padPos = body.indexOf("(pad ", padPos)) !== -1) {
      const pad = parenBlock(body, padPos);
      padPos += 1;
      const pa = /\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)/.exec(pad);
      const ps = /\(size ([-\d.]+) ([-\d.]+)\)/.exec(pad);
      if (!pa || !ps) continue;
      const lx = Number(pa[1]);
      const ly = Number(pa[2]);
      const w = Number(ps[1]);
      const h = Number(ps[2]);
      const pr = ((pa[3] ? Number(pa[3]) : 0) * Math.PI) / 180;
      const corners: Array<[number, number]> = [
        [-w / 2, -h / 2],
        [w / 2, -h / 2],
        [-w / 2, h / 2],
        [w / 2, h / 2],
      ];
      for (const [dx, dy] of corners) {
        const rdx = dx * Math.cos(pr) - dy * Math.sin(pr);
        const rdy = dx * Math.sin(pr) + dy * Math.cos(pr);
        const gx = lx + rdx;
        const gy = ly + rdy;
        const ax = fx + gx * cos - gy * sin;
        const ay = fy + gx * sin + gy * cos;
        minx = Math.min(minx, ax);
        maxx = Math.max(maxx, ax);
        miny = Math.min(miny, ay);
        maxy = Math.max(maxy, ay);
      }
    }
    if (minx !== Infinity) boxes.push({ minx, miny, maxx, maxy });
  }
  return boxes;
}

function gapStats(intervals: Array<[number, number]>, lo: number, hi: number): { covered: number; largest: number } {
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let curLo: number | null = null;
  let curHi: number | null = null;
  let largest = 0;
  let firstLo: number | null = null;
  let lastHi: number | null = null;
  for (const [a, b] of sorted) {
    if (curLo === null) {
      curLo = a;
      curHi = b;
      if (firstLo === null) firstLo = a;
      continue;
    }
    if (a <= (curHi as number)) {
      curHi = Math.max(curHi as number, b);
      continue;
    }
    covered += (curHi as number) - curLo;
    largest = Math.max(largest, a - (curHi as number));
    curLo = a;
    curHi = b;
  }
  if (curLo !== null) {
    covered += (curHi as number) - curLo;
    lastHi = curHi as number;
  }
  const lead = firstLo !== null ? firstLo - lo : hi - lo;
  const tail = lastHi !== null ? hi - lastHi : hi - lo;
  return { covered, largest: Math.max(largest, lead, tail) };
}

// ── 跑单个设计 ────────────────────────────────────────────────────────────────

function runProcess(
  command: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv; timeoutMs: number; cwd: string },
): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: opts.cwd, env: opts.env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // 进程可能已退出
      }
    }, opts.timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (stdout.length > 200_000) stdout = stdout.slice(-200_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 200_000) stderr = stderr.slice(-200_000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${String(error)}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });
  });
}

function variantEnv(variant: VariantName, options: { cost: number; minSlack: number }): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    ...pythonEnv(),
    PYTHONHASHSEED: "0",
    KICAD_EXTRA_LIB_DIRS: EXTRA_LIBS,
    // 默认全部关掉，再按变体打开，避免外部环境变量串味
    KICAD_SPREAD_COST: "0",
    KICAD_SPREAD_LAYOUT: "0",
    KICAD_SPREAD_MIN_SLACK: String(options.minSlack),
  };
  if (variant === "gated" || variant === "ungated") base.KICAD_SPREAD_LAYOUT = "1";
  if (variant === "gated") {
    base.KICAD_SPREAD_COST = String(options.cost);
  } else if (variant === "ungated") {
    base.KICAD_SPREAD_COST = String(options.cost);
    base.KICAD_SPREAD_MIN_SLACK = "0";
  } else if (variant === "post") {
    base.KICAD_SPREAD_LAYOUT = "1";
  }
  return base;
}

async function runCase(
  testCase: Case,
  variant: VariantName,
  outRoot: string,
  options: { cost: number; minSlack: number; timeoutSec: number },
): Promise<RunResult> {
  const out = path.join(outRoot, testCase.id, variant);
  fs.mkdirSync(out, { recursive: true });
  const design = path.join(FIXTURES, testCase.file);
  const started = Date.now();
  const run = await runProcess(
    VENV_PY,
    [GENERATE_PY, "--design", design, "--out", out, "--skip-gerber", "--fix-small-drills"],
    {
      cwd: ROOT,
      env: { ...variantEnv(variant, options), KICAD_LAYOUT_BUDGET_SECONDS: String(options.timeoutSec) },
      timeoutMs: options.timeoutSec * 1000,
    },
  );
  const durationSec = (Date.now() - started) / 1000;
  const gateMatch = /分散代价生效（slack=([\d.]+)/.exec(run.stderr);
  const result: RunResult = {
    caseId: testCase.id,
    variant,
    ok: false,
    code: run.code,
    timedOut: run.timedOut,
    durationSec,
    gate: gateMatch ? Number(gateMatch[1]) : null,
    board: null,
    coverX: null,
    gapX: null,
    coverY: null,
    gapY: null,
    ercErrors: null,
    drcErrors: null,
    drcWarnings: null,
    unconnected: null,
  };
  try {
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    if (run.code !== 0 || run.timedOut) throw new Error("编译失败或超时");
    result.ok = Boolean(report.ok);
    const layout = report?.quality?.layout;
    const selected = layout?.candidates?.find((row: { name: string }) => row.name === layout.selected);
    result.selected = layout?.selected;
    result.reason = layout?.reason;
    result.lengthMm = selected?.lengthMm;
    result.vias = selected?.vias;
    const stats = report?.steps?.[0]?.stats ?? {};
    const boardMm = Array.isArray(stats.board_mm) ? stats.board_mm : [0, 0];
    result.board = { width: Number(boardMm[0]), height: Number(boardMm[1]) };
    const checks = report?.checks ?? {};
    result.ercErrors = Number(checks.erc_errors ?? 0);
    result.drcErrors = Number(checks.drc_errors ?? 0);
    result.drcWarnings = Number(checks.drc_warnings ?? 0);
    result.unconnected = Number(checks.unconnected_pads ?? 0);
    const pcb = fs.existsSync(report.files.pcb)
      ? report.files.pcb
      : (fs.readdirSync(out).find((file) => file.endsWith(".kicad_pcb")) ?? null);
    if (pcb) {
      const text = fs.readFileSync(path.join(out, path.basename(pcb)), "utf8");
      const box = boardBox(text);
      const parts = partBoxes(text);
      const width = box.maxx - box.minx;
      const height = box.maxy - box.miny;
      const gx = gapStats(parts.map((part) => [part.minx - box.minx, part.maxx - box.minx] as [number, number]), 0, width);
      const gy = gapStats(parts.map((part) => [part.miny - box.miny, part.maxy - box.miny] as [number, number]), 0, height);
      result.coverX = (gx.covered / width) * 100;
      result.gapX = gx.largest;
      result.coverY = (gy.covered / height) * 100;
      result.gapY = gy.largest;
    }
  } catch (error) {
    result.error = (error instanceof Error ? error.message : String(error)).slice(0, 200);
  }
  return result;
}

async function pool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 终端显示宽度：CJK 全角字符占 2 列，否则表格会错位 */
function visualWidth(value: string): number {
  let width = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    const wide =
      code >= 0x1100 &&
      (code <= 0x115f ||
        (code >= 0x2e80 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6));
    width += wide ? 2 : 1;
  }
  return width;
}

function pad(value: unknown, width: number): string {
  const text = String(value ?? "-");
  return text + " ".repeat(Math.max(0, width - visualWidth(text)));
}

function printTable(results: RunResult[], variants: VariantName[]): void {
  const byKey = new Map<string, RunResult>();
  for (const result of results) byKey.set(`${result.caseId}:${result.variant}`, result);
  console.log("");
  console.log(
    pad("设计", 14) +
      pad("器件", 5) +
      pad("板框", 9) +
      pad("变体", 9) +
      pad("门控", 6) +
      pad("covX", 7) +
      pad("空带X", 8) +
      pad("covY", 7) +
      pad("空带Y", 8) +
      pad("DRC", 13) +
      pad("耗时", 8),
  );
  for (const testCase of CASES) {
    for (const variant of variants) {
      const result = byKey.get(`${testCase.id}:${variant}`);
      if (!result) continue;
      const board = result.board ? `${result.board.width}x${result.board.height}` : "-";
      const drc = `${result.drcErrors ?? "-"}E/${result.drcWarnings ?? "-"}W/${result.unconnected ?? "-"}U`;
      console.log(
        pad(testCase.title, 14) +
          pad(testCase.parts, 5) +
          pad(board, 9) +
          pad(variant, 9) +
          pad(result.gate ?? "off", 6) +
          pad(result.coverX === null ? "-" : `${result.coverX.toFixed(0)}%`, 7) +
          pad(result.gapX === null ? "-" : `${result.gapX.toFixed(1)}`, 8) +
          pad(result.coverY === null ? "-" : `${result.coverY.toFixed(0)}%`, 7) +
          pad(result.gapY === null ? "-" : `${result.gapY.toFixed(1)}`, 8) +
          pad(drc, 13) +
          pad(`${result.durationSec.toFixed(0)}s`, 8),
      );
    }
  }
}

function printSummary(results: RunResult[], variants: VariantName[], caseCount: number): void {
  console.log("");
  for (const variant of variants) {
    const rows = results.filter((r) => r.variant === variant && r.coverX !== null);
    const enabled = rows.filter((r) => r.gate !== null);
    const avgCover = rows.length ? rows.reduce((sum, r) => sum + (r.coverX as number), 0) / rows.length : 0;
    const avgGap = rows.length ? rows.reduce((sum, r) => sum + (r.gapX as number), 0) / rows.length : 0;
    console.log(
      `[${variant}] 通过 ${rows.filter(r => r.ok).length}/${caseCount} 个，平均 covX ${avgCover.toFixed(1)}%，` +
        `平均最大空带 ${avgGap.toFixed(1)}mm，门控生效 ${enabled.length} 个`,
    );
  }
}

async function main(): Promise<void> {
  const variantList = arg("variants", "base,gated")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as VariantName[];
  const known: VariantName[] = ["base", "gated", "ungated", "post"];
  for (const variant of variantList) {
    if (!known.includes(variant)) fail(`未知变体 ${variant}，可选：${known.join(",")}`);
  }
  const only = arg("only", "").split(",").map((value) => value.trim()).filter(Boolean);
  const cases = only.length ? CASES.filter((item) => only.includes(item.id)) : CASES;
  if (!cases.length) fail(`--only 没匹配到设计：${only.join(",")}`);

  const cost = Number(arg("cost", "20"));
  const minSlack = Number(arg("min-slack", "175"));
  const concurrency = Math.max(1, Number(arg("concurrency", "2")));
  const timeoutSec = Math.max(60, Number(arg("timeout-sec", "1200")));
  const outRoot = path.resolve(ROOT, arg("out", "out/spread-regression"));

  if (!fs.existsSync(VENV_PY)) fail(`找不到 KiCad 生成环境的 Python：${VENV_PY}（先跑 npm run kicad:setup）`);
  if (!fs.existsSync(GENERATE_PY)) fail(`找不到生成器：${GENERATE_PY}`);
  if (!fs.existsSync(FIXTURES)) fail(`找不到设计固件目录：${FIXTURES}`);
  if (!fs.existsSync(EXTRA_LIBS)) log(`警告：没有 ${EXTRA_LIBS}，用到自建库（ci03t/su03t）的设计会失败`);

  const tfPath = traceforgeGeneratePath();
  const pristine = sha256(tfPath);
  log(`traceforge: ${tfPath}`);
  log(`变体：${variantList.join(", ")}｜设计：${cases.map((c) => c.id).join(", ")}`);
  log(`cost=${cost} min-slack=${minSlack} concurrency=${concurrency}`);
  log(`目标目录：${outRoot}`);

  const results: RunResult[] = [];
  try {
    for (const variant of variantList) {
      log(`── 变体 ${variant} ──`);
      const rows = await pool(cases, concurrency, async (testCase) => {
        const result = await runCase(testCase, variant, outRoot, { cost, minSlack, timeoutSec });
        const status = result.ok ? "ok" : result.timedOut ? "超时" : "失败";
        log(
          `  ${testCase.id.padEnd(10)} ${status.padEnd(4)} ` +
            `covX=${result.coverX === null ? "-" : result.coverX.toFixed(0) + "%"} ` +
            `gapX=${result.gapX === null ? "-" : result.gapX.toFixed(1) + "mm"} ` +
            `DRC=${result.drcErrors ?? "-"}E/${result.unconnected ?? "-"}U ` +
            `gate=${result.gate ?? "off"} (${result.durationSec.toFixed(0)}s)`,
        );
        return result;
      });
      results.push(...rows);
    }
  } finally {
    if (sha256(tfPath) !== pristine) throw new Error("回归期间 TraceForge 源码发生变化");
  }

  printTable(results, variantList);
  printSummary(results, variantList, cases.length);

  fs.mkdirSync(outRoot, { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    options: { variants: variantList, cost, minSlack, concurrency },
    results,
  };
  fs.writeFileSync(path.join(outRoot, "result.json"), JSON.stringify(payload, null, 2), "utf8");
  console.log("");
  log(`结果已写入 ${path.join(outRoot, "result.json")}`);
}

main().catch((error) => {
  console.error("[spread:regression]", error);
  process.exit(1);
});
