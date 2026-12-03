// Builds a self-contained connector zip for installation / self-update.
//
// Layout inside the zip (extracted into <root>/versions/<version>/):
//   src/  node_modules/  package.json  README.md  VERSION  jxagent-kicad.cmd
//   install.ps1  install.cmd   ← 解压后双击 install.cmd 即可自安装

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));
const version = process.env.DIST_VERSION || pkg.version;

const LAUNCHER = `@echo off
setlocal
set "ROOT=%~dp0"
set "NODE=node"

if not exist "%ROOT%current.txt" goto portable
set /p VER=<"%ROOT%current.txt"
if not exist "%ROOT%versions\\%VER%\\src\\index.mjs" goto portable
if exist "%ROOT%versions\\%VER%\\runtime\\node.exe" set "NODE=%ROOT%versions\\%VER%\\runtime\\node.exe"
"%NODE%" "%ROOT%versions\\%VER%\\src\\index.mjs" %*
exit /b %errorlevel%

:portable
rem Portable mode: running straight from the extracted zip (no install.cmd yet).
if not exist "%ROOT%src\\index.mjs" goto missing
if exist "%ROOT%runtime\\node.exe" set "NODE=%ROOT%runtime\\node.exe"
"%NODE%" "%ROOT%src\\index.mjs" %*
exit /b %errorlevel%

:missing
echo [jxagent-kicad] Cannot find the connector.
echo.
echo If you just unzipped the package, run install.cmd once in this folder,
echo then open a NEW terminal and run: jxagent-kicad pair --code=XXXX
echo.
echo Or run directly without installing:
echo   install.cmd
exit /b 1
`;

async function addDirectory(zip, dir, prefix) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const name = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === ".git" || entry.name === "dist") continue;
      await addDirectory(zip, full, name);
      continue;
    }
    zip.file(name, await fs.readFile(full));
  }
}

const zip = new JSZip();
await addDirectory(zip, path.join(ROOT, "src"), "src");
await addDirectory(zip, path.join(ROOT, "node_modules"), "node_modules");
await addDirectory(zip, path.join(ROOT, "vendor", "pydeps"), "vendor/pydeps");

// Bundle a Node runtime so end users do not need to install Node themselves.
const nodeExe =
  process.env.NODE_EXE ||
  path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe");
await fs.access(nodeExe).catch(() => {
  throw new Error(`找不到 Node 可执行文件：${nodeExe}（可用 NODE_EXE 覆盖）`);
});
zip.file("runtime/node.exe", await fs.readFile(nodeExe), {
  binary: true,
  compression: "DEFLATE",
  compressionOptions: { level: 6 },
});
zip.file(
  "runtime/LICENSE",
  await fs.readFile(path.join(path.dirname(nodeExe), "LICENSE")),
);
zip.file("runtime/VERSION", `${process.version}\n`);
zip.file("package.json", await fs.readFile(path.join(ROOT, "package.json")));
zip.file("README.md", await fs.readFile(path.join(ROOT, "README.md")));

// Windows PowerShell 5.1 misreads UTF-8 Chinese without a BOM; force it.
function withBom(buffer) {
  return buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf
    ? buffer
    : Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buffer]);
}

zip.file("install.ps1", withBom(await fs.readFile(path.join(ROOT, "packaging", "install.ps1"))));
zip.file("gui.ps1", withBom(await fs.readFile(path.join(ROOT, "packaging", "gui.ps1"))));
zip.file("install.cmd", await fs.readFile(path.join(ROOT, "packaging", "install.cmd")));
zip.file(
  "启动小助手.cmd",
  await fs.readFile(path.join(ROOT, "packaging", "启动小助手.cmd")),
);
zip.file("VERSION", `${version}\n`);
zip.file("jxagent-kicad.cmd", LAUNCHER);

const buffer = await zip.generateAsync({
  type: "nodebuffer",
  compression: "DEFLATE",
  compressionOptions: { level: 6 },
});

const outDir = path.join(ROOT, "dist");
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `jxagent-kicad-${version}.zip`);
await fs.writeFile(outFile, buffer);

const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
console.log(
  JSON.stringify(
    {
      version,
      file: outFile,
      bytes: buffer.length,
      sha256,
    },
    null,
    2,
  ),
);
