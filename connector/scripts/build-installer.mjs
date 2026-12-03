// Builds a Windows installer (.exe) from the connector zip payload.
//
// Usage: node scripts/build-installer.mjs
// Requires Inno Setup 7 (ISCC.exe); set ISCC_EXE to override the path.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const pkg = JSON.parse(await fs.readFile(path.join(ROOT, "package.json"), "utf8"));
const version = process.env.DIST_VERSION || pkg.version;
const zipPath = path.join(DIST, `jxagent-kicad-${version}.zip`);

function findIscc() {
  if (process.env.ISCC_EXE) return process.env.ISCC_EXE;
  const candidates = [
    "C:\\Program Files\\Inno Setup 7\\ISCC.exe",
    "C:\\Program Files (x86)\\Inno Setup 7\\ISCC.exe",
    "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
    "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

// Always rebuild the zip so the installer and portable package stay in sync.
execFileSync(process.execPath, [path.join(ROOT, "scripts", "build-dist.mjs")], {
  stdio: "inherit",
  env: { ...process.env, DIST_VERSION: version },
});

const payload = path.join(DIST, "payload");
await fs.rm(payload, { recursive: true, force: true });
await fs.mkdir(payload, { recursive: true });

const zip = await JSZip.loadAsync(await fs.readFile(zipPath));
for (const [name, entry] of Object.entries(zip.files)) {
  if (entry.dir) continue;
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("../")) {
    throw new Error(`ZIP 包含非法路径：${name}`);
  }
  const target = path.join(payload, normalized);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, await entry.async("nodebuffer"));
}

const icon = path.join(ROOT, "packaging", "jxagent.ico");
await fs.copyFile(icon, path.join(payload, "jxagent.ico"));

const iscc = findIscc();
if (!iscc) {
  throw new Error(
    "找不到 ISCC.exe。请安装 Inno Setup 7（https://jrsoftware.org/isdl.php），或设置 ISCC_EXE。",
  );
}

const iss = path.join(ROOT, "packaging", "installer.iss");
execFileSync(
  iscc,
  [
    "/Q",
    `/DMyAppVersion=${version}`,
    `/DMyPayload=${payload}`,
    `/DMyOutputDir=${DIST}`,
    `/DMyIcon=${icon}`,
    iss,
  ],
  { stdio: "inherit" },
);

const setupPath = path.join(DIST, `JxAgent-Setup-${version}.exe`);
const stat = await fs.stat(setupPath);
const sha256 = crypto
  .createHash("sha256")
  .update(await fs.readFile(setupPath))
  .digest("hex");

console.log(
  JSON.stringify(
    {
      version,
      file: setupPath,
      bytes: stat.size,
      sha256,
    },
    null,
    2,
  ),
);
