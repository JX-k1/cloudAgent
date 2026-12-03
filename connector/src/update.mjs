// Self-update for packaged installs.
//
// Layout:
//   <root>/current.txt              -> active version
//   <root>/versions/<version>/...   -> unpacked payload
//   <root>/jxagent-kicad.cmd     -> launcher
//
// Dev checkouts (no `versions` directory) refuse to update.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { CONNECTOR_VERSION } from "./protocol.mjs";

function findInstallRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i += 1) {
    if (path.basename(dir) === "versions") return path.dirname(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function compareVersions(a, b) {
  const pa = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function assertSafePath(name) {
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.includes("../") || normalized.includes("..\\")) {
    throw new Error(`压缩包包含非法路径：${name}`);
  }
  return normalized;
}

export async function runUpdate({ manifestUrl }) {
  const root = findInstallRoot();
  if (!root) {
    return {
      updated: false,
      reason: "当前是源码目录，不是安装版；请使用安装包或直接 git pull。",
    };
  }

  const response = await fetch(manifestUrl, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) {
    throw new Error(`获取更新清单失败（HTTP ${response.status}）`);
  }
  const manifest = await response.json();
  const target = String(manifest.version || "");
  if (!/^\d+\.\d+\.\d+$/.test(target)) {
    throw new Error("更新清单里的 version 无效");
  }
  if (compareVersions(target, CONNECTOR_VERSION) <= 0) {
    return { updated: false, reason: `已是最新版本（${CONNECTOR_VERSION}）` };
  }

  const downloadUrl = new URL(String(manifest.url), manifestUrl).toString();
  const archive = await fetch(downloadUrl, { signal: AbortSignal.timeout(120000) });
  if (!archive.ok) throw new Error(`下载更新包失败（HTTP ${archive.status}）`);

  const buffer = Buffer.from(await archive.arrayBuffer());
  const digest = crypto.createHash("sha256").update(buffer).digest("hex");
  if (manifest.sha256 && digest !== String(manifest.sha256).toLowerCase()) {
    throw new Error("更新包校验失败（SHA-256 不匹配）");
  }

  const zip = await JSZip.loadAsync(buffer);
  const versionsDir = path.join(root, "versions");
  const staging = path.join(versionsDir, `.staging-${target}-${Date.now()}`);
  const finalDir = path.join(versionsDir, target);

  await fs.mkdir(staging, { recursive: true });
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const safe = assertSafePath(name);
    const targetFile = path.join(staging, safe);
    await fs.mkdir(path.dirname(targetFile), { recursive: true });
    await fs.writeFile(targetFile, await entry.async("nodebuffer"));
  }

  const entryFile = path.join(staging, "src", "index.mjs");
  await fs.access(entryFile).catch(() => {
    throw new Error("更新包缺少 src/index.mjs，已放弃");
  });

  await fs.rm(finalDir, { recursive: true, force: true });
  await fs.rename(staging, finalDir);

  const currentFile = path.join(root, "current.txt");
  const tempFile = `${currentFile}.tmp`;
  await fs.writeFile(tempFile, `${target}\n`, "utf8");
  await fs.rename(tempFile, currentFile);

  return {
    updated: true,
    from: CONNECTOR_VERSION,
    to: target,
    notes: manifest.notes ?? null,
  };
}
