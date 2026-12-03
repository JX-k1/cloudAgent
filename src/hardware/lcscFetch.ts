// LCSC 料号拉取：调用 easyeda2kicad（外部 AGPL CLI，独立进程，不链接不修改）
// 把 LCSC 编号转成 KiCad 符号/封装，落进额外库目录，再按料号找出 symbol 交给后台导入。
//
// 为什么是外部进程：easyeda2kicad 是 AGPL-3.0，作为工具调用义务最轻；
// 转换质量作者也明确「不保证正确」，所以导入后仍然要过「试跑门禁」。

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface LcscFetchResult {
  lcscId: string;
  ok: boolean;
  /** 转换成功后由调用方补：命中的 lib_id */
  libId?: string;
  error?: string;
}

const LCSC_ID_RE = /^C\d{3,12}$/;

/** 解析用户输入（逗号/空格/换行分隔或数组），统一大写并去重；非法项丢弃 */
export function parseLcscIds(input: string | string[] | undefined): string[] {
  if (!input) return [];
  const list = Array.isArray(input) ? input : String(input).split(/[\s,，;；]+/);
  const result: string[] = [];
  for (const raw of list) {
    const value = String(raw ?? "")
      .trim()
      .toUpperCase()
      .replace(/^LCSC[:\s-]*/, "");
    if (!LCSC_ID_RE.test(value)) continue;
    if (!result.includes(value)) result.push(value);
  }
  return result.slice(0, 10);
}

/** easyeda2kicad 可执行文件：环境变量 > Windows 用户 Scripts 自动探测 > PATH */
export function easyedaBinary(): string {
  const fromEnv = String(process.env.EASYEDA2KICAD_BIN || "").trim();
  if (fromEnv) return fromEnv;

  // pip 默认装到用户目录且不在 PATH，这里主动探测一次，省去手工配置
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    if (appData) {
      for (const version of ["Python314", "Python313", "Python312", "Python311", "Python310"]) {
        const candidate = path.join(appData, "Python", version, "Scripts", "easyeda2kicad.exe");
        try {
          if (fs.existsSync(candidate)) return candidate;
        } catch {
          // 忽略不可读目录
        }
      }
    }
  }
  return "easyeda2kicad";
}

/** easyeda2kicad 参数（纯函数，便于单测） */
export function buildEasyedaArgs(lcscId: string, outputBase: string): string[] {
  return ["--full", `--lcsc_id=${lcscId}`, "--output", outputBase, "--overwrite"];
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  missing: boolean;
}

/** 跑一个外部命令，捕获输出并按超时杀掉（不走 shell，避免命令注入） */
export function runProcess(
  command: string,
  args: string[],
  options: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const timeoutMs = options.timeoutMs ?? 180_000;
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        shell: false,
      });
    } catch (err) {
      resolve({
        code: null,
        stdout,
        stderr: err instanceof Error ? err.message : String(err),
        timedOut: false,
        missing: true,
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout = (stdout + String(chunk)).slice(-20_000);
    });
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-20_000);
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: null,
        stdout,
        stderr: err.message,
        timedOut,
        missing: err.code === "ENOENT",
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, missing: false });
    });
  });
}

/** 检测 easyeda2kicad 是否可用（--help 能跑起来就算有） */
export async function checkEasyeda(): Promise<{ available: boolean; bin: string; error?: string }> {
  const bin = easyedaBinary();
  const result = await runProcess(bin, ["--help"], { timeoutMs: 15_000 });
  if (result.missing) {
    return {
      available: false,
      bin,
      error: "未找到 easyeda2kicad，可 pip install easyeda2kicad 或用 EASYEDA2KICAD_BIN 指定路径",
    };
  }
  if (result.timedOut) return { available: false, bin, error: "easyeda2kicad --help 超时" };
  // 有些版本 --help 返回非 0；只要有输出就认为可用
  const output = `${result.stdout}${result.stderr}`;
  if (result.code === 0 || /usage|lcsc_id|options/i.test(output)) {
    return { available: true, bin };
  }
  return { available: false, bin, error: output.slice(-400) || "easyeda2kicad 不可用" };
}

/** 额外库目录（优先第一个已存在的 KICAD_EXTRA_LIB_DIRS，其次 data/kicad-curated） */
export function lcscOutputDir(extraDirs: string[]): string {
  const existing = extraDirs.find((dir) => {
    try {
      return fs.existsSync(dir);
    } catch {
      return false;
    }
  });
  return existing ?? path.join(process.cwd(), "data", "kicad-curated");
}

/**
 * 拉取单个料号：转换到 `<outputDir>/easyeda2kicad`，
 * 成功返回 ok=true（symbol 由调用方重新扫描库后按料号查找）。
 */
export async function fetchLcscPart(
  lcscId: string,
  outputDir: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!LCSC_ID_RE.test(lcscId)) return { ok: false, error: "非法的 LCSC 编号" };
  fs.mkdirSync(outputDir, { recursive: true });
  const outputBase = path.join(outputDir, "easyeda2kicad");
  const result = await runProcess(easyedaBinary(), buildEasyedaArgs(lcscId, outputBase), {
    timeoutMs: 180_000,
  });
  if (result.missing) {
    return { ok: false, error: "未找到 easyeda2kicad，可 pip install easyeda2kicad" };
  }
  if (result.timedOut) return { ok: false, error: "转换超时（180s）" };
  if (result.code !== 0) {
    return {
      ok: false,
      error: (result.stderr || result.stdout || "转换失败").slice(-600),
    };
  }
  return { ok: true };
}
