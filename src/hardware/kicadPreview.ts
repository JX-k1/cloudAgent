import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { findExtraLibraryDirs } from "./kicadLibrary";
import {
  compileTimeoutMs,
  describeDesign,
  readDesignShape,
} from "./compileBudget";
import {
  describeKicadEnvProblem,
  generatorDir,
  inspectKicadEnv,
  resolveKicadCli,
  resolveKicadPython,
} from "./kicadEnv";
import { HardwareJobCancelledError, assertNotCancelled } from "./cancellation";

export interface KicadPreviewMetrics {
  parts: number;
  board: { width: number; height: number };
  ercErrors: number;
  ercWarnings: number;
  drcErrors: number;
  drcWarnings: number;
  unconnected: number;
  gerberFiles: number;
}

export interface KicadPreviewResult {
  id: string;
  title: string;
  createdAt: string;
  ok: boolean;
  metrics: KicadPreviewMetrics;
  files: {
    schematic: string;
    pcb: string;
    project: string;
    gerber: string;
    netlist: string;
    erc: string;
    drc: string;
  };
  warnings: string[];
}

const ID_RE = /^[a-f0-9-]{8,64}$/;

function repoRoot(): string {
  return process.cwd();
}

/**
 * KiCad 生成器目录：generate.py + venv + 预览工作区的落点。
 * 默认 `deploy/kicad-generator`（由部署脚本/镜像提供），可用 KICAD_POC_DIR 覆盖。
 */
function pythonPath(root: string): string | null {
  return resolveKicadPython(root)?.path ?? null;
}

function kicadCliPath(): string | null {
  return resolveKicadCli();
}

/**
 * 杀掉整棵进程树。Windows 上 SIGKILL 只作用于直接子进程，
 * python 派生的 kicad-cli / eeschema 会变成孤儿继续吃 CPU，让下一轮更慢。
 */
function killProcessTree(child: { pid?: number; kill: (signal?: NodeJS.Signals) => boolean }): void {
  const pid = child.pid;
  if (pid && process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      // taskkill 不可用时退回只杀直接子进程
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // 进程可能已经退出
  }
}

function run(
  command: string,
  args: string[],
  opts: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    /** 逐行回调：把子进程输出实时给"生成日志"用 */
    onLine?: (line: string) => void;
    /** 用户停止任务时杀掉子进程 */
    signal?: AbortSignal;
  },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env,
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    let stdoutRest = "";
    let stderrRest = "";
    let settled = false;
    // Traceforge 会把 report 以多行 JSON 打到 stdout，整段跳过，避免日志刷屏
    let jsonDepth = 0;
    const braceDelta = (text: string): number =>
      (text.match(/\{/g)?.length ?? 0) - (text.match(/\}/g)?.length ?? 0);
    const emitLine = (raw: string) => {
      const line = String(raw || "").replace(/\s+$/, "");
      const text = line.trim();
      if (!text) return;
      // 步骤行（[1/5] build: ...）优先保留
      const isStep = /^\[\d+\/\d+\]/.test(text);
      if (jsonDepth > 0) {
        jsonDepth = Math.max(0, jsonDepth + braceDelta(text));
        return;
      }
      if (!isStep && (text === "{" || text === "}" || text.startsWith("{") || text.startsWith("}"))) {
        const delta = braceDelta(text);
        jsonDepth = Math.max(0, delta);
        return;
      }
      if (!isStep && (text.startsWith("\"") || text.startsWith("[") || /^[\]}]/.test(text))) {
        return;
      }
      try {
        opts.onLine?.(line);
      } catch {
        // 日志回调失败不影响命令执行
      }
    };
    const pushChunk = (
      chunk: unknown,
      target: "stdout" | "stderr",
    ): void => {
      const text = String(chunk);
      if (target === "stdout") {
        stdout += text;
        if (stdout.length > 200_000) stdout = stdout.slice(-200_000);
        stdoutRest += text;
        const parts = stdoutRest.split(/\r?\n/);
        stdoutRest = parts.pop() ?? "";
        for (const line of parts) emitLine(line);
      } else {
        stderr += text;
        if (stderr.length > 200_000) stderr = stderr.slice(-200_000);
        stderrRest += text;
        const parts = stderrRest.split(/\r?\n/);
        stderrRest = parts.pop() ?? "";
        for (const line of parts) emitLine(line);
      }
    };
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      killProcessTree(child);
      // 不带完整命令行：绝对路径对用户没意义，也容易把日志撑爆
      reject(
        new CommandTimeoutError(
          `命令超时（>${Math.round(timeoutMs / 1000)}s）：${path.basename(command)}`,
        ),
      );
    }, timeoutMs);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      killProcessTree(child);
      reject(new HardwareJobCancelledError());
    };
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => pushChunk(chunk, "stdout"));
    child.stderr.on("data", (chunk) => pushChunk(chunk, "stderr"));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      opts.signal?.removeEventListener("abort", onAbort);
      // 最后一行没有换行符时补发
      emitLine(stdoutRest);
      emitLine(stderrRest);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function safeId(id: string): string {
  if (!ID_RE.test(id)) throw new Error("无效的预览 ID");
  return id;
}

function previewDir(id: string): string {
  return path.join(repoRoot(), "data/kicad-previews", safeId(id));
}

// The DSH Python sandbox cannot write under data/ on Windows, but Node can.
// Generate in the generator workspace (Python-writable), then copy the artifacts
// into the served data/ directory.
function workDir(id: string): string {
  return path.join(generatorDir(repoRoot()), "previews", safeId(id));
}

async function zipFiles(
  output: string,
  entries: Array<{ name: string; path: string }>,
): Promise<void> {
  const zip = new JSZip();
  for (const entry of entries) {
    zip.file(entry.name, await fs.readFile(entry.path));
  }
  await fs.writeFile(output, await zip.generateAsync({ type: "nodebuffer" }));
}

async function findOne(dir: string, suffix: string): Promise<string | null> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findOne(full, suffix);
      if (nested) return nested;
    } else if (entry.name.endsWith(suffix)) {
      return full;
    }
  }
  return null;
}

/** 子进程超时：单独一类错误，调用方据此给出"器件数/板框/可调项"的可读提示 */
export class CommandTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandTimeoutError";
  }
}

export async function generateKicadPreview(
  rawYaml: string,
  hooks?: { onLog?: (line: string) => void; signal?: AbortSignal; timeoutMs?: number },
): Promise<KicadPreviewResult> {
  assertNotCancelled(hooks?.signal);
  const yaml = String(rawYaml ?? "").trim();
  if (!yaml) throw new Error("design.yaml 不能为空");
  if (yaml.length > 200_000) throw new Error("design.yaml 过大（上限 200KB）");
  if (!/^\s*name\s*:/m.test(yaml) || !/^\s*parts\s*:/m.test(yaml)) {
    throw new Error("design.yaml 必须包含 name 和 parts");
  }

  const id = crypto.randomUUID();
  try {
    return await buildPreview(id, yaml, hooks);
  } catch (err) {
    // 失败/超时的中间产物不要留在 previews 下（成功路径由 buildPreview 自己清 work）
    await fs.rm(previewDir(id), { recursive: true, force: true }).catch(() => {});
    await fs.rm(workDir(id), { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

/** 真正跑一次编译：id 由调用方分配，失败时由调用方清理目录 */
async function buildPreview(
  id: string,
  yaml: string,
  hooks?: { onLog?: (line: string) => void; signal?: AbortSignal; timeoutMs?: number },
): Promise<KicadPreviewResult> {
  const shape = readDesignShape(yaml);
  // 调用方可以显式给预算（测试/特殊部署），否则按器件数算
  const buildTimeoutMs = hooks?.timeoutMs ?? compileTimeoutMs(shape.parts);
  const root = repoRoot();
  const python = pythonPath(root);
  const kicadCli = kicadCliPath();
  const generator = path.join(generatorDir(root), "generate.py");
  const envReport = inspectKicadEnv(root);
  if (!python || !kicadCli || !fsSync.existsSync(generator)) {
    throw new Error(describeKicadEnvProblem(envReport));
  }
  const kicadCliBin = kicadCli;
  const previewRoot = path.join(generatorDir(root), "previews");
  const previewRootPosix = previewRoot.split(path.sep).join("/");

  const log = (line: string): void => {
    try {
      // 绝对路径对用户没意义，去掉生成目录前缀，避免一行日志里塞满路径
      let short = String(line ?? "");
      for (const prefix of [
        previewRoot + path.sep,
        previewRootPosix + "/",
        previewRoot,
        root + path.sep,
        root.split(path.sep).join("/") + "/",
      ]) {
        if (prefix) short = short.split(prefix).join("");
      }
      short = short.split(kicadCliBin).join("kicad-cli");
      hooks?.onLog?.(short.slice(0, 300));
    } catch {
      // 日志失败不影响生成
    }
  };
  // Traceforge/kicad-cli 输出里混着大量进度细节与 JSON，只保留对用户有意义的行
  const keepTraceforgeLine = (line: string): boolean =>
    /(\[\d+\/\d+\]|发现|违规|错误|警告|完成|保存|summary|checks:|report:|error|warning|failed|ok:)/i.test(line);
  const keepCliLine = (line: string): boolean =>
    /(错误|警告|失败|完成|已绘制|error|warning|failed|written)/i.test(line);

  const dir = previewDir(id);
  const work = workDir(id);
  await fs.mkdir(work, { recursive: true });
  const designPath = path.join(work, "design.yaml");
  await fs.writeFile(designPath, yaml, "utf-8");

  // 额外库目录（LCSC/自建）传给 Python 侧，编译时一并参与符号/封装解析
  const extraDirs = findExtraLibraryDirs();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // Windows 下 Python 输出默认按 GBK，日志会变乱码；统一成 UTF-8
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    KICAD_CLI: kicadCli,
    ...(extraDirs.length ? { KICAD_EXTRA_LIB_DIRS: extraDirs.join(path.delimiter) } : {}),
  };
  log("Traceforge 编译 design.yaml（生成原理图与 PCB）…");
  let build: { code: number; stdout: string; stderr: string };
  try {
    build = await run(
      python,
      [
        generator,
        "--design",
        designPath,
        "--out",
        work,
        "--skip-gerber",
        "--fix-small-drills",
      ],
      {
        cwd: root,
        env,
        // 按器件数给预算：大板本来就该跑更久，不再写死 180s 把正常板子判死
        timeoutMs: buildTimeoutMs,
        signal: hooks?.signal,
        onLine: (line) => {
          if (keepTraceforgeLine(line)) log(`traceforge: ${line}`);
        },
      },
    );
  } catch (err) {
    if (err instanceof CommandTimeoutError) {
      throw new Error(
        `编译超时（>${Math.round(buildTimeoutMs / 1000)}s，${describeDesign(shape)}）：` +
          "这块板子需要更长的编译时间，请减少器件/简化布线，或提高编译超时预算" +
          "（环境变量 KICAD_COMPILE_TIMEOUT，单位秒）",
      );
    }
    throw err;
  }
  if (build.code !== 0) {
    throw new Error(
      `KiCad 生成失败：${(build.stderr || build.stdout).slice(-1200) || "未知错误"}`,
    );
  }

  let report: any;
  try {
    report = JSON.parse(await fs.readFile(path.join(work, "report.json"), "utf8"));
  } catch {
    throw new Error("KiCad 生成完成但没有 report.json");
  }
  const schematic = report?.files?.schematic;
  const pcb = report?.files?.pcb;
  if (!schematic || !pcb) throw new Error("KiCad 生成完成但缺少原理图/PCB");

  const svgDir = path.join(work, "svg");
  await fs.mkdir(svgDir, { recursive: true });
  log("导出原理图 SVG…");
  const svgRun = await run(
    kicadCli,
    ["sch", "export", "svg", schematic, "-o", svgDir + path.sep],
    {
      cwd: root,
      env,
      timeoutMs: 120_000,
      signal: hooks?.signal,
      onLine: (line) => {
        if (keepCliLine(line)) log(`kicad-cli: ${line}`);
      },
    },
  );
  if (svgRun.code !== 0) throw new Error(`原理图 SVG 导出失败：${svgRun.stderr.slice(-800)}`);
  const svgSource = await findOne(svgDir, ".svg");
  if (!svgSource) throw new Error("原理图 SVG 未生成");
  await fs.copyFile(svgSource, path.join(work, "schematic.svg"));

  log("渲染 PCB 预览图…");
  const pngRun = await run(kicadCli, ["pcb", "render", pcb, "-o", path.join(work, "pcb.png")], {
    cwd: root,
    env,
    timeoutMs: 120_000,
      signal: hooks?.signal,
    onLine: (line) => {
      if (keepCliLine(line)) log(`kicad-cli: ${line}`);
    },
  });
  if (pngRun.code !== 0) throw new Error(`PCB 渲染失败：${pngRun.stderr.slice(-800)}`);

  const gerberDir = path.join(work, "gerber");
  await fs.mkdir(gerberDir, { recursive: true });
  log("导出 Gerber 制造文件…");
  const gerberRun = await run(
    kicadCli,
    ["pcb", "export", "gerbers", pcb, "-o", gerberDir + path.sep],
    {
      cwd: root,
      env,
      timeoutMs: 120_000,
      signal: hooks?.signal,
      onLine: (line) => {
        if (keepCliLine(line)) log(`kicad-cli: ${line}`);
      },
    },
  );
  if (gerberRun.code !== 0) throw new Error(`Gerber 导出失败：${gerberRun.stderr.slice(-800)}`);
  const gerberFiles = await fs.readdir(gerberDir);

  const netlistSource = report?.files?.netlist;
  if (netlistSource && fsSync.existsSync(netlistSource)) {
    await fs.copyFile(netlistSource, path.join(work, "netlist.net"));
  }
  const ercSource = report?.files?.ERC;
  const drcSource = report?.files?.DRC;

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "design.yaml"), yaml, "utf-8");
  await fs.copyFile(path.join(work, "schematic.svg"), path.join(dir, "schematic.svg"));
  await fs.copyFile(path.join(work, "pcb.png"), path.join(dir, "pcb.png"));
  if (fsSync.existsSync(path.join(work, "netlist.net"))) {
    await fs.copyFile(path.join(work, "netlist.net"), path.join(dir, "netlist.net"));
  }
  if (ercSource && fsSync.existsSync(ercSource)) {
    await fs.copyFile(ercSource, path.join(dir, "erc.rpt"));
  }
  if (drcSource && fsSync.existsSync(drcSource)) {
    await fs.copyFile(drcSource, path.join(dir, "drc.rpt"));
  }

  const projectEntries: Array<{ name: string; path: string }> = [];
  for (const suffix of [".kicad_pro", ".kicad_sch", ".kicad_pcb", ".kicad_prl", ".kicad_dru"]) {
    const source = await findOne(work, suffix);
    if (source) projectEntries.push({ name: path.basename(source), path: source });
  }
  // 项目级库表 + 随工程打包的自建库（生成器会把 data/kicad-curated 复制到 libs/）
  for (const name of ["sym-lib-table", "fp-lib-table"]) {
    const source = path.join(work, name);
    if (fsSync.existsSync(source)) projectEntries.push({ name, path: source });
  }
  const libsRoot = path.join(work, "libs");
  if (fsSync.existsSync(libsRoot)) {
    for (const relative of fsSync.readdirSync(libsRoot, { recursive: true })) {
      const source = path.join(libsRoot, String(relative));
      if (!fsSync.statSync(source).isFile()) continue;
      projectEntries.push({ name: `libs/${String(relative).replace(/\\/g, "/")}`, path: source });
    }
  }
  await zipFiles(path.join(dir, "project.zip"), projectEntries);  await zipFiles(
    path.join(dir, "gerber.zip"),
    gerberFiles.map((name) => ({ name: `gerber/${name}`, path: path.join(gerberDir, name) })),
  );

  const checks = report?.checks ?? {};
  const stats = report?.steps?.[0]?.stats ?? {};
  const boardMm = Array.isArray(stats.board_mm) ? stats.board_mm : [0, 0];
  const nameMatch = yaml.match(/^\s*name\s*:\s*["']?([^"'\n]+)["']?/m);
  const result: KicadPreviewResult = {
    id,
    title: nameMatch?.[1]?.trim() || "KiCad Preview",
    createdAt: new Date().toISOString(),
    ok: Boolean(report?.ok),
    metrics: {
      parts: Number(stats.parts ?? 0),
      board: { width: Number(boardMm[0] ?? 0), height: Number(boardMm[1] ?? 0) },
      ercErrors: Number(checks.erc_errors ?? 0),
      ercWarnings: Number(checks.erc_warnings ?? 0),
      drcErrors: Number(checks.drc_errors ?? 0),
      drcWarnings: Number(checks.drc_warnings ?? 0),
      unconnected: Number(checks.unconnected_pads ?? 0),
      gerberFiles: gerberFiles.length,
    },
    files: {
      schematic: `/api/kicad-preview/previews/${id}/schematic.svg`,
      pcb: `/api/kicad-preview/previews/${id}/pcb.png`,
      project: `/api/kicad-preview/previews/${id}/project.zip`,
      gerber: `/api/kicad-preview/previews/${id}/gerber.zip`,
      netlist: `/api/kicad-preview/previews/${id}/netlist.net`,
      erc: `/api/kicad-preview/previews/${id}/erc.rpt`,
      drc: `/api/kicad-preview/previews/${id}/drc.rpt`,
    },
    warnings: report?.ok ? [] : ["ERC/DRC 未全部通过，请查看报告"],
  };
  await fs.writeFile(path.join(dir, "result.json"), JSON.stringify(result, null, 2), "utf-8");
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  return result;
}

export async function getKicadPreview(id: string): Promise<KicadPreviewResult> {
  const dir = previewDir(id);
  const text = await fs.readFile(path.join(dir, "result.json"), "utf8");
  return JSON.parse(text) as KicadPreviewResult;
}

const ASSET_NAMES = new Set([
  "schematic.svg",
  "pcb.png",
  "project.zip",
  "gerber.zip",
  "netlist.net",
  "erc.rpt",
  "drc.rpt",
]);

export function kicadPreviewAsset(id: string, asset: string): string {
  safeId(id);
  if (!ASSET_NAMES.has(asset)) throw new Error("无效的预览文件");
  return path.join(previewDir(id), asset);
}

/** 删除一次预览的全部产物（试跑门禁等一次性场景用） */
export async function removeKicadPreview(id: string): Promise<void> {
  const dir = previewDir(id);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function readKicadPreviewReport(
  id: string,
  kind: "erc" | "drc",
): Promise<string> {
  const file = path.join(previewDir(id), `${kind}.rpt`);
  return fs.readFile(file, "utf8");
}

export async function readKicadPreviewYaml(id: string): Promise<string> {
  return fs.readFile(path.join(previewDir(id), "design.yaml"), "utf8");
}
