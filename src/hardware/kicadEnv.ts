// KiCad 生成环境（Python venv + generate.py + kicad-cli）的自检。
//
// 硬件生成在 app 容器里调 `python deploy/kicad-generator/generate.py`，
// 再调 `kicad-cli` 导出。默认的 node:22-alpine 镜像没有这两样东西，
// 部署时很容易只看到一句「未找到 KiCad 生成器 Python 环境」。这里统一解析路径、
// 给出可执行的修复提示，并提供一次真实探测（import traceforge / kicad-cli version）。

import { spawn } from "node:child_process";
import fsSync from "node:fs";
import path from "node:path";

export type KicadEnvMissing = "python" | "generatePy" | "kicadCli";

export interface KicadEnvReport {
  ready: boolean;
  root: string;
  generatorDir: string;
  generatePy: string | null;
  python: string | null;
  pythonSource: "KICAD_POC_PYTHON" | "venv" | null;
  kicadCli: string | null;
  missing: KicadEnvMissing[];
  hints: string[];
}

export interface KicadEnvProbe {
  pythonVersion: string | null;
  traceforgeVersion: string | null;
  kicadCliVersion: string | null;
  errors: string[];
}

/** 生成器目录：KICAD_POC_DIR，或 <cwd>/deploy/kicad-generator */
export function generatorDir(root: string): string {
  const env = String(process.env.KICAD_POC_DIR || "").trim();
  if (env) return path.resolve(root, env);
  return path.join(root, "deploy/kicad-generator");
}

function venvPython(root: string): string {
  const venv = path.join(generatorDir(root), ".venv");
  return process.platform === "win32"
    ? path.join(venv, "Scripts/python.exe")
    : path.join(venv, "bin/python");
}

/** Python 解释器：KICAD_POC_PYTHON 优先，其次 <生成器目录>/.venv */
export function resolveKicadPython(
  root: string,
): { path: string; source: "KICAD_POC_PYTHON" | "venv" } | null {
  const env = String(process.env.KICAD_POC_PYTHON || "").trim();
  if (env && fsSync.existsSync(env)) return { path: env, source: "KICAD_POC_PYTHON" };
  const venv = venvPython(root);
  if (fsSync.existsSync(venv)) return { path: venv, source: "venv" };
  return null;
}

/** kicad-cli：KICAD_CLI 优先，其次常见安装位置 */
export function resolveKicadCli(): string | null {
  const env = process.env.KICAD_CLI;
  if (env && fsSync.existsSync(env)) return env;
  const candidates =
    process.platform === "win32"
      ? [
          "F:\\KiCad\\bin\\kicad-cli.exe",
          "C:\\Program Files\\KiCad\\10.0\\bin\\kicad-cli.exe",
          "C:\\Program Files\\KiCad\\9.0\\bin\\kicad-cli.exe",
          "C:\\Program Files\\KiCad\\8.0\\bin\\kicad-cli.exe",
        ]
      : ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"];
  return candidates.find((candidate) => fsSync.existsSync(candidate)) || null;
}

/** 纯路径检查，不发子进程；启动日志与 /env 接口共用 */
export function inspectKicadEnv(root: string = process.cwd()): KicadEnvReport {
  const dir = generatorDir(root);
  const python = resolveKicadPython(root);
  const kicadCli = resolveKicadCli();
  const generatePyPath = path.join(dir, "generate.py");
  const generatePy = fsSync.existsSync(generatePyPath) ? generatePyPath : null;

  const missing: KicadEnvMissing[] = [];
  if (!python) missing.push("python");
  if (!generatePy) missing.push("generatePy");
  if (!kicadCli) missing.push("kicadCli");

  const hints: string[] = [];
  if (!python) {
    hints.push(
      "没有可用的 Python 生成环境：Docker 部署需要带 KiCad 的 app 镜像（默认 alpine 镜像不含 Python）",
    );
    hints.push(
      "重建命令：docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build",
    );
    hints.push(
      "或设置 KICAD_POC_PYTHON，指向已安装 traceforge-pcb 的 Python 3.11+",
    );
  }
  if (!generatePy) {
    hints.push(
      `缺少 ${generatePyPath}：把仓库的 deploy/kicad-generator/ 一起同步到服务器后重新构建`,
    );
  }
  if (!kicadCli) {
    hints.push("缺少 kicad-cli：安装 KiCad 9/10，或用 KICAD_CLI 指向容器内的 kicad-cli");
  }

  return {
    ready: missing.length === 0,
    root,
    generatorDir: dir,
    generatePy,
    python: python?.path ?? null,
    pythonSource: python?.source ?? null,
    kicadCli,
    missing,
    hints,
  };
}

function runQuick(
  command: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = spawn(command, args, { windowsHide: true });
    const finish = (code: number, extra?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: extra ? `${stderr}${extra}` : stderr });
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-1, "（超时）");
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => finish(-1, String(error)));
    child.on("close", (code) => finish(code ?? -1));
  });
}

/**
 * 真实探测：确认 python 能 import traceforge、kicad-cli 能执行。
 * 只在 /env?deep=1 时调用，避免每次打开页面都起子进程。
 */
export async function probeKicadEnv(
  root: string = process.cwd(),
): Promise<KicadEnvProbe> {
  const env = inspectKicadEnv(root);
  const result: KicadEnvProbe = {
    pythonVersion: null,
    traceforgeVersion: null,
    kicadCliVersion: null,
    errors: [],
  };

  if (env.python) {
    const version = await runQuick(env.python, ["-c", "import sys; print(sys.version.split()[0])"]);
    if (version.code === 0) result.pythonVersion = version.stdout.trim();
    else result.errors.push(`python 无法执行：${(version.stderr || version.stdout).trim()}`);

    const tf = await runQuick(env.python, [
      "-c",
      "import traceforge, importlib.metadata as m; print(m.version('traceforge-pcb'))",
    ]);
    if (tf.code === 0) result.traceforgeVersion = tf.stdout.trim();
    else result.errors.push(`python 里没有可用的 traceforge：${(tf.stderr || tf.stdout).trim().slice(-400)}`);
  } else {
    result.errors.push("未找到 Python 解释器（KICAD_POC_PYTHON 或 .venv）");
  }

  if (env.kicadCli) {
    const cli = await runQuick(env.kicadCli, ["version"]);
    if (cli.code === 0) result.kicadCliVersion = cli.stdout.trim().split("\n")[0];
    else result.errors.push(`kicad-cli 无法执行：${(cli.stderr || cli.stdout).trim()}`);
  } else {
    result.errors.push("未找到 kicad-cli（KICAD_CLI 或 /usr/bin/kicad-cli）");
  }

  return result;
}

/** 生成失败时给用户看的完整说明（包含已解析路径） */
export function describeKicadEnvProblem(env: KicadEnvReport): string {
  const labels: Record<KicadEnvMissing, string> = {
    python: "Python 解释器",
    generatePy: "generate.py",
    kicadCli: "kicad-cli",
  };
  const missingText = env.missing.map((item) => labels[item]).join("、");
  const lines = [
    `KiCad 生成环境不可用：缺少 ${missingText}`,
    `已解析：python=${env.python ?? "未找到"}，generate.py=${env.generatePy ?? "未找到"}，kicad-cli=${env.kicadCli ?? "未找到"}`,
    ...env.hints.map((hint) => `修复：${hint}`),
  ];
  return lines.join("\n");
}
