import { snapshotId } from "./requirement/acceptance";
import type { RequirementIR } from "./requirement/ir";
import { schematicPreview } from "./schematicPreview";
import { kicadPool } from "./concurrency";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { collectPartEvidence } from "./partEvidence";
import { antennaEvidence, canArchivePreview, decodeDesign, normalizePowerNetsYaml, passesChecks, qualityMatches, validateElectrical, type Quality } from "./designQuality";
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
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { buildBomCsv, validateManufacturingPackage } from "./manufacturingFiles";
import { wantsPrimaryEdgePlacement } from "./hardwareDesignRules";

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
  quality?: Quality;
  metrics: KicadPreviewMetrics;
  files: {
    quality?: string;
    schematic: string;
    pcb: string;
    project: string;
    gerber: string;
    netlist: string;
    erc: string;
    drc: string;
  };
  warnings: string[];
  pendingReview?: boolean;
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
    let stopError: Error | undefined;
    const stop = (error: Error) => {
      if (settled || stopError) return;
      stopError = error;
      clearTimeout(timeout);
      killProcessTree(child);
    };
    const timeout = setTimeout(() => stop(new CommandTimeoutError(
      `命令超时（>${Math.round(timeoutMs / 1000)}s）：${path.basename(command)}`,
    )), timeoutMs);
    const onAbort = () => stop(new HardwareJobCancelledError());
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk) => pushChunk(chunk, "stdout"));
    child.stderr.on("data", (chunk) => pushChunk(chunk, "stderr"));
    child.on("error", (error) => {
      if (settled || stopError) return;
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
      if (stopError) return reject(stopError);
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

/** 子进程超时：单独一类错误，调用方据此给出"器件数/板框/可调项"的可读提示 */
export class CommandTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandTimeoutError";
  }
}

/** 只有生成器本身超时才考虑换布线策略，导出超时不应重跑布线。 */
export class RoutingTimeoutError extends CommandTimeoutError {}
export class PatchRejectedError extends Error {}

/**
 * 把管理后台「硬件工作台 → 运行配置」里的 PCB 布局分散设置映射成生成器环境变量。
 *
 * `spreadCost = 0` 时返回空对象：不覆盖进程环境变量，保持「事后铺开」的默认行为；
 * `> 0` 时按板面余量启用分区搜索，布线后比较 KiCad 实测结果。
 */
export function spreadEnvFromSettings(settings: {
  spreadCost: number;
  spreadMinSlack: number;
}): Record<string, string> {
  const cost = Math.max(0, Math.round(Number(settings.spreadCost) || 0));
  if (cost <= 0) return {};
  const slack = Math.max(0, Math.round(Number(settings.spreadMinSlack) || 0));
  return {
    KICAD_SPREAD_COST: String(cost),
    KICAD_SPREAD_MIN_SLACK: String(slack || 175),
  };
}

async function restoreRepairProject(id: string, work: string, yaml: string) {
  const source = previewDir(id);
  const saved = await fs.readFile(path.join(source, "design.yaml"), "utf8");
  if (saved !== yaml) throw new Error("补线基准与当前规格不一致");
  const zip = await JSZip.loadAsync(await fs.readFile(path.join(source, "project.zip")), {checkCRC32: true});
  const quality = JSON.parse(await zip.file("quality.json")!.async("string")) as Quality;
  if (quality.build.inputSha256 !== crypto.createHash("sha256").update(yaml).digest("hex") ||
      quality.issues.length || quality.drcTypes.some(t => t !== "unconnected_items"))
    throw new Error("补线基准工程校验失败");
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || entry.name === "quality.json" || entry.name === "accessories.csv") continue;
    if (/[\\:]/.test(entry.name) || entry.name.split("/").some(s => !s || s === "." || s === "..") ||
        !/^(?:libs\/.+|sym-lib-table|fp-lib-table|[^/]+\.kicad_(?:pro|pcb|sch|dru|prl))$/.test(entry.name))
      throw new Error("补线基准工程文件名无效");
    const dest = path.join(work, entry.name);
    await fs.mkdir(path.dirname(dest), {recursive: true});
    await fs.writeFile(dest, await entry.async("nodebuffer"), {flag: "wx"});
  }
  return quality;
}

interface PreviewHooks {
  patch?: {id: string; nets: string[]};
  keepSpacing?: boolean;
  documents?: Quality["documents"];
  onLog?: (line: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  requirement?: string;
  requirementIR?: RequirementIR;
  onAcceptance?: (report: NonNullable<Quality["acceptance"]>) => void;
  routeRetry?: import("./routeRepair").RouteStrategy;
  repackNets?: string[];
  review?: (yaml: string, quality: Quality) => Promise<NonNullable<Quality["review"]>>;
}

export function isPendingNote(note: string) {
  return /^待(?:确认|核实)/.test(note.trimStart());
}

export function allowProduction(checksPassed: boolean, policy?: RequirementIR["reviewPolicy"]) {
  return checksPassed && !policy?.diagnosticOnly;
}

export async function generateKicadPreview(
  rawYaml: string,
  hooks?: PreviewHooks,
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
    return await kicadPool.run(() => buildPreview(id, yaml, hooks), hooks?.signal);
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
  hooks?: PreviewHooks,
): Promise<KicadPreviewResult> {
  // 旧保存 YAML / 工作台输入也先补应由被动供电路径支撑的 PWR_FLAG 声明。
  // 只改 power_nets 元数据；不凭网络名猜电源、不改器件与引脚。
  const powerFlagFix = normalizePowerNetsYaml(yaml);
  yaml = powerFlagFix.yaml;
  let acceptance: Quality["acceptance"];
  const lint = validateElectrical(yaml, hooks?.requirement, hooks?.requirementIR, report => {
    acceptance = report;
    hooks?.onAcceptance?.(report);
  });
  const shape = readDesignShape(yaml);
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
  for (const note of powerFlagFix.notes) log(note);
  // Traceforge/kicad-cli 输出里混着大量进度细节与 JSON，只保留对用户有意义的行
  const keepTraceforgeLine = (line: string): boolean =>
    /(\[\d+\/\d+\]|发现|违规|错误|警告|完成|保存|summary|checks:|report:|error|warning|failed|ok:)/i.test(line);
  const keepCliLine = (line: string): boolean =>
    /(错误|警告|失败|完成|已绘制|error|warning|failed|written)/i.test(line);

  const dir = previewDir(id);
  const work = workDir(id);
  await fs.mkdir(work, { recursive: true });
  const patchBase = hooks?.patch ? await restoreRepairProject(hooks.patch.id, work, yaml) : undefined;
  const designPath = path.join(work, "design.yaml");
  await fs.writeFile(designPath, yaml, "utf-8");

  // 额外库目录（LCSC/自建）传给 Python 侧，编译时一并参与符号/封装解析
  const extraDirs = findExtraLibraryDirs();
  // PCB 布局「分散代价」：管理后台 → 硬件工作台 → 运行配置。
  // 自适应候选仅在首次编译时评估，重试保留单次布线预算。
  const hwSettings = getHardwareSettingsSync();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // Windows 下 Python 输出默认按 GBK，日志会变乱码；统一成 UTF-8
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    KICAD_CLI: kicadCli,
    KICAD_ROUTE_RETRY: hooks?.patch ? "patch" : hooks?.routeRetry ?? "",
    KICAD_PATCH_NETS: JSON.stringify(hooks?.patch?.nets ?? []),
    KICAD_REPACK_NETS: JSON.stringify(hooks?.repackNets ?? []),
    ...(hooks?.keepSpacing ? { KICAD_SPREAD_LAYOUT: "0" } : {}),
    // 需求明确要求主控/模组尽量靠板边时，让生成器在首次布局时就把主模块钉到下边可用位置；
    // 未要求时保持原来的自动布局，避免改变历史回归基线。
    ...(wantsPrimaryEdgePlacement(hooks?.requirement ?? "")
      ? { KICAD_ANCHOR_PRIMARY_EDGE: "1" }
      : {}),
    ...(extraDirs.length ? { KICAD_EXTRA_LIB_DIRS: extraDirs.join(path.delimiter) } : {}),
    // 后台配置 >0 时覆盖进程环境变量；配置为 0 时保留环境变量（便于无数据库的开发环境）
    ...spreadEnvFromSettings(hwSettings),
  };
  const buildTimeoutMs = hooks?.timeoutMs ?? compileTimeoutMs(shape.parts, env);
  env.KICAD_LAYOUT_BUDGET_SECONDS = String(buildTimeoutMs / 1000);
  const started = Date.now();
  const budget = Math.ceil(buildTimeoutMs / 1000);
  const strategy = env.KICAD_ROUTE_RETRY || "initial";
  log(`Traceforge 编译 design.yaml · ${strategy} · ${describeDesign(shape)} · 预算 ${budget}s`);
  const progress = setInterval(() => {
    if (!hooks?.signal?.aborted) log(`Traceforge 仍在运行 · ${strategy} · 已用 ${Math.floor((Date.now() - started) / 1000)}s / ${budget}s`);
  }, 45_000);
  progress.unref();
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
      throw new RoutingTimeoutError(
        `编译超时（>${Math.round(buildTimeoutMs / 1000)}s，${describeDesign(shape)}）：` +
          "这块板子需要更长的编译时间，请减少器件/简化布线，或提高编译超时预算" +
          "（环境变量 KICAD_COMPILE_TIMEOUT，单位秒）",
      );
    }
    throw err;
  } finally {
    clearInterval(progress);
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

  // 先验收补线结果。失败候选不会保留，跳过两次 CLI 渲染。
  const quality: Quality = report?.quality;
  if (!qualityMatches(quality, yaml, report?.checks)) {
    throw new Error("检查报告不完整，或未匹配当前规格和检查结果");
  }
  if (!antennaEvidence(quality,decodeDesign(yaml).parts) && !quality.issues.some(i=>i.code==="ANTENNA_KEEPOUT"))
    quality.issues.push({code:"ANTENNA_KEEPOUT",target:"PCB",detail:"未核实模组天线禁布区，请核对封装与生成器版本"});
  if (acceptance) quality.acceptance = acceptance;
  if (patchBase && (quality.issues.length || quality.conflictPads.length || quality.checks.erc_errors ||
      quality.drcTypes.some(type => type !== "unconnected_items") ||
      quality.checks.unconnected_pads >= patchBase.checks.unconnected_pads)) {
    const before = patchBase.checks, after = quality.checks;
    throw new PatchRejectedError(
      `局部补线未通过，保留原候选（未连接 ${before.unconnected_pads}→${after.unconnected_pads}，` +
      `ERC ${before.erc_errors}→${after.erc_errors}，DRC ${before.drc_errors}→${after.drc_errors}，` +
      `工程问题 ${quality.issues.length}，冲突焊盘 ${quality.conflictPads.length}）`,
    );
  }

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
  const svg = await schematicPreview(svgDir, path.parse(schematic).name + ".svg");
  await fs.writeFile(path.join(work, "schematic.svg"), svg);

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

  // Re-read final parts after any repair. Never issue network requests for a supplied YAML preview.
  const evidence = await collectPartEvidence(decodeDesign(yaml).parts, hooks?.signal, { lookup: async () => undefined });
  quality.evidence = evidence.map(row => ({
    id: row.id, footprint: row.footprint, sha256: row.sha256, source: row.source,
    pinCount: row.pins.length, limits: row.limits, datasheet: row.datasheet, catalogVersion: row.catalog?.version,
  }));
  quality.documents = hooks?.documents?.filter(doc => evidence.some(row =>
    row.id === doc.id && row.footprint === doc.footprint));
  for (const row of evidence) {
    if (row.limits || !/^(RF_Module|Regulator_|74x|MCU_|Battery_Management|Power_Management)/i.test(row.id)) continue;
    const hasDoc = quality.documents?.some(doc => doc.id === row.id && doc.footprint === row.footprint);
    quality.notes.push({code: "LIMITS_UNVERIFIED", target: row.id,
      detail: (hasDoc ? "已摘录资料，" : "未取得匹配手册，") + "待核实供电范围、输入输出电平、额定电流、封装及推荐外围电路"});
  }
  const checksPassed = report.ok === true && passesChecks(quality, hooks?.requirementIR);
  const policy = hooks?.requirementIR?.reviewPolicy;
  const passed = allowProduction(checksPassed, policy);
  const pending = policy?.diagnosticOnly ? (acceptance?.checks ?? [])
    .filter(check => check.status === "UNKNOWN" && check.pendingVerification)
    .map(check => "待核实 " + check.detail) : [];
  if (policy?.diagnosticOnly) {
    for (const detail of [...policy.notes.filter(isPendingNote), ...pending])
      quality.notes.push({ code: "PENDING_REQUIREMENT", target: "需求复核", detail });
  }
  if (checksPassed && hooks?.review) {
    log("独立复核 · 对照需求、供电和布局证据");
    quality.review = await hooks.review(yaml, structuredClone(quality));
    assertNotCancelled(hooks.signal);
    log(quality.review.status === "reviewed" ? "独立复核建议 " + quality.review.findings.length + " 项" :
      "独立复核未完成，已标记人工核查");
  }
  for (const issue of lint.filter(i => i.severity === "warning")) {
    quality.notes.push({ code: issue.code, target: "电气复核", detail: issue.message });
  }
  const gerberDir = path.join(work, "gerber");
  let gerberFiles: string[] = [];
  let bomPath = "";
  let positionsPath = "";
  if (passed) {
    await fs.mkdir(gerberDir, { recursive: true });
    log("导出 Gerber / 钻孔 / 贴片坐标制造文件…");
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
    const drillRun = await run(
      kicadCli,
      [
        "pcb", "export", "drill", pcb, "-o", gerberDir + path.sep,
        "--format", "excellon", "--excellon-units", "mm", "--excellon-separate-th",
      ],
      { cwd: root, env, timeoutMs: 120_000, signal: hooks?.signal },
    );
    if (drillRun.code !== 0) throw new Error(`钻孔文件导出失败：${drillRun.stderr.slice(-800)}`);

    positionsPath = path.join(work, "positions.csv");
    const posRun = await run(
      kicadCli,
      [
        "pcb", "export", "pos", pcb, "-o", positionsPath,
        "--format", "csv", "--units", "mm", "--side", "both", "--exclude-dnp",
      ],
      { cwd: root, env, timeoutMs: 120_000, signal: hooks?.signal },
    );
    if (posRun.code !== 0) throw new Error(`贴片坐标导出失败：${posRun.stderr.slice(-800)}`);

    bomPath = path.join(work, "bom.csv");
    const bom = buildBomCsv(decodeDesign(yaml).parts);
    await fs.writeFile(bomPath, bom, "utf8");
    gerberFiles = await fs.readdir(gerberDir);
    if (!gerberFiles.length) throw new Error("Gerber 输出为空");
    const positionsCsv = await fs.readFile(positionsPath, "utf8");
    const packageErrors = validateManufacturingPackage({ gerberFiles, bomCsv: bom, positionsCsv });
    if (packageErrors.length) throw new Error(`制造包不完整：${packageErrors.join("；")}`);
  } else {
    log("仅生成诊断预览，不导出 Gerber");
  }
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

  await fs.writeFile(path.join(dir, "quality.json"), JSON.stringify(quality, null, 2), "utf8");
  const accessories: { name: string; path: string }[] = [];
  if (hooks?.requirementIR?.interfaces.microphone === "external2P") {
    // Off-board items have no placement coordinates or PCB footprint.
    const file = path.join(work, "accessories.csv");
    await fs.writeFile(file, "\uFEFF配件,数量,安装方式,选型备注\r\n外接咪头,1,接板上 2P 咪头座,按目标通道核对偏置、极性和插头规格\r\n", "utf8");
    accessories.push({name: "accessories.csv", path: file});
    log("板上安装 2P 咪头座，外接咪头已单列在 accessories.csv");
  }
  const projectEntries = [...accessories, { name: "quality.json", path: path.join(dir, "quality.json") }];
  for (const file of await fs.readdir(work, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !/\.kicad_(pro|sch|pcb|prl|dru)$/.test(file.name)) continue;
    const source = path.join(file.parentPath, file.name);
    const name = path.relative(work, source).split(path.sep).join("/");
    if (!name.startsWith("libs/")) projectEntries.push({ name, path: source });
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
  await zipFiles(path.join(dir, "project.zip"), projectEntries);
  if (passed) await zipFiles(path.join(dir, "gerber.zip"), [
    ...gerberFiles.map((name) => ({ name: `gerber/${name}`, path: path.join(gerberDir, name) })),
    ...accessories,
    { name: "bom.csv", path: bomPath },
    { name: "positions.csv", path: positionsPath },
  ]);

  const checks = report?.checks ?? {};
  const stats = report?.steps?.[0]?.stats ?? {};
  const boardMm = Array.isArray(stats.board_mm) ? stats.board_mm : [0, 0];
  const nameMatch = yaml.match(/^\s*name\s*:\s*["']?([^"'\n]+)["']?/m);
  const result: KicadPreviewResult = {
    id,
    title: nameMatch?.[1]?.trim() || "KiCad Preview",
    createdAt: new Date().toISOString(),
    ok: passed,
    ...(checksPassed && policy?.diagnosticOnly ? {pendingReview:true} : {}),
    quality,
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
      quality: `/api/kicad-preview/previews/${id}/quality.json`,
      schematic: `/api/kicad-preview/previews/${id}/schematic.svg`,
      pcb: `/api/kicad-preview/previews/${id}/pcb.png`,
      project: `/api/kicad-preview/previews/${id}/project.zip`,
      gerber: passed ? `/api/kicad-preview/previews/${id}/gerber.zip` : "",
      netlist: `/api/kicad-preview/previews/${id}/netlist.net`,
      erc: `/api/kicad-preview/previews/${id}/erc.rpt`,
      drc: `/api/kicad-preview/previews/${id}/drc.rpt`,
    },
    warnings: [
      ...(!passed ? ["仅供诊断，禁止投板"] : []),
      ...(policy?.notes ?? []),
      ...pending,
      ...quality.issues.map(i => i.target + " " + i.detail),
      ...lint.map(i => i.message),
    ],
  };
  // 原文依据只供归档，不能写入公开的预览结果或制造包。
  if (hooks?.requirementIR) {
    await fs.writeFile(path.join(dir, "requirement.json"), JSON.stringify(hooks.requirementIR), "utf8");
  }
  await fs.writeFile(path.join(dir, "result.json"), JSON.stringify(result, null, 2), "utf-8");
  await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  return result;
}

export async function getKicadPreview(id: string): Promise<KicadPreviewResult> {
  const dir = previewDir(id);
  const text = await fs.readFile(path.join(dir, "result.json"), "utf8");
  const item = JSON.parse(text) as KicadPreviewResult;
  if (item.id !== id) throw new Error("预览编号不匹配");
  const yaml = item.quality?.build ? await readKicadPreviewYaml(id) : "";
  const ir = await readPreviewRequirement(id);
  const matches = ir?.version === 2
    ? item.quality?.acceptance?.snapshot === snapshotId(ir)
    : !item.quality?.acceptance;
  if (!matches || !allowProduction(canArchivePreview(item, yaml), ir?.reviewPolicy)) {
    item.ok = false;
    item.files.gerber = "";
    if (!item.quality?.build || (item.quality.status === "review" && !(matches && ir?.reviewPolicy?.diagnosticOnly))) {
      item.warnings = ["历史工程未通过当前版本的质量核验，需重新生成"];
      delete item.quality;
    }
  }
  return item;
}

const ASSET_NAMES = new Set([
  "quality.json",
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

export async function readPreviewRequirement(id: string): Promise<RequirementIR | undefined> {
  try {
    return JSON.parse(await fs.readFile(path.join(previewDir(id), "requirement.json"), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return undefined;
  }
}

export async function readKicadPreviewYaml(id: string): Promise<string> {
  return fs.readFile(path.join(previewDir(id), "design.yaml"), "utf8");
}
