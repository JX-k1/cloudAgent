// 一次性/可重复执行的本地 KiCad 生成环境安装脚本（npm run kicad:setup）。
//
// 做三件事：
//   1) 找到本机 Python（要求 3.11+，traceforge-pcb 的硬性要求）；
//   2) 在 deploy/kicad-generator/.venv 建虚拟环境（--system-site-packages，
//      优先复用系统已装的 pydantic/pyyaml/rich 等依赖，安装更快）；
//   3) 安装 traceforge-pcb，并做一次真实探测（import + kicad-cli）验证。
//
// 注意：安装 pip 依赖需要能访问 PyPI；国内网络慢时可以先设置
//   PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
// 再执行 npm run kicad:setup。

import { spawnSync } from "node:child_process";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  inspectKicadEnv,
  probeKicadEnv,
} from "../src/hardware/kicadEnv";

const root = process.cwd();
const genDir = path.join(root, "deploy", "kicad-generator");
const requirements = path.join(genDir, "requirements.txt");
const venvDir = path.join(genDir, ".venv");
const venvPython =
  process.platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");

function log(message: string): void {
  console.log(`[kicad:setup] ${message}`);
}

function fail(message: string): never {
  console.error(`[kicad:setup] ${message}`);
  process.exit(1);
}

/** 用继承 stdio 的方式执行，失败时返回 false（不捕获输出，避免管道限制） */
function run(command: string, args: string[], label: string): boolean {
  log(`${label}：${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    cwd: root,
    // 显式指定临时目录：某些终端里 TEMP/TMP 没传下去时，pip 会把
    // pip-install-*/pip-unpack-* 等临时目录建在项目根目录里。
    env: { ...process.env, TEMP: os.tmpdir(), TMP: os.tmpdir(), TMPDIR: os.tmpdir() },
  });
  if (result.error) {
    log(`执行失败：${result.error.message}`);
    return false;
  }
  return result.status === 0;
}

function findBasePython(): string | null {
  const candidates =
    process.platform === "win32" ? ["python", "py"] : ["python3", "python"];
  for (const candidate of candidates) {
    const probe = spawnSync(
      candidate,
      ["-c", "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 3)"],
      { stdio: "ignore" },
    );
    if (probe.status === 0) return candidate;
  }
  return null;
}

if (!fsSync.existsSync(requirements)) {
  fail(`找不到 ${requirements}：请在仓库根目录执行，并确认 deploy/kicad-generator 已同步`);
}

let pythonCommand = "python";
if (!fsSync.existsSync(venvPython)) {
  const base = findBasePython();
  if (!base) {
    fail(
      "没有找到 Python 3.11+。请先安装 Python 3.11/3.12（traceforge-pcb 要求 3.11+），再重新执行 npm run kicad:setup",
    );
  }
  log(`使用 ${base} 创建 venv（--system-site-packages，复用系统依赖）`);
  const args = ["-m", "venv", "--system-site-packages", venvDir];
  if (base === "py") args.unshift("-3");
  if (!run(base, args, "创建 venv")) fail("创建 venv 失败");
} else {
  log(`venv 已存在：${venvDir}`);
}

if (!fsSync.existsSync(venvPython)) fail(`venv 创建后仍找不到 ${venvPython}`);

// 先只装 traceforge 本体（依赖多在系统 site-packages 里，安装只需几秒）
if (!run(venvPython, ["-m", "pip", "install", "--no-deps", "--disable-pip-version-check", "-r", requirements], "安装 traceforge-pcb")) {
  log("安装失败：国内网络可以先设置 PIP_INDEX_URL 镜像后重试");
}
// 验证依赖是否齐全；缺依赖时补一次完整安装
const importOk = spawnSync(
  venvPython,
  ["-c", "import traceforge, pydantic, yaml, rich; from traceforge.kicad.route import route_board"],
  { stdio: "ignore" },
);
if (importOk.status !== 0) {
  log("依赖不全，改为完整安装（会下载 pydantic / pyyaml / rich 等）");
  if (!run(venvPython, ["-m", "pip", "install", "--disable-pip-version-check", "-r", requirements], "补装依赖")) {
    fail("安装 Python 依赖失败，请检查网络或 PIP_INDEX_URL");
  }
}

if (!run(venvPython, [path.join(genDir, "patch_traceforge.py")], "修正 Traceforge 差分端子配对")) {
  fail("Traceforge 布局补丁安装失败");
}

const env = inspectKicadEnv(root);
if (!env.ready) {
  console.error("[kicad:setup] 环境仍不可用：", env.missing.join("、"));
  for (const hint of env.hints) console.error(`  - ${hint}`);
  process.exit(1);
}

const probe = await probeKicadEnv(root);
console.log("");
log(`Python：${probe.pythonVersion ?? "未知"}（${env.python}）`);
log(`traceforge-pcb：${probe.traceforgeVersion ?? "未知"}`);
log(`kicad-cli：${probe.kicadCliVersion ?? "未知"}（${env.kicadCli}）`);
if (probe.errors.length) {
  console.error("[kicad:setup] 探测发现问题：");
  for (const error of probe.errors) console.error(`  - ${error}`);
  process.exit(1);
}
log("本地硬件生成环境已就绪：npm run web 之后即可在页面点击「开始生成」");
