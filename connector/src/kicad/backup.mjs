// Local backups for project-level edits.
//
// Backups live under ~/.jxagent-connector/backups/<projectHash>/<backupId>/
// and contain only KiCad project files, never the whole directory.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const BACKUP_ROOT = path.join(os.homedir(), ".jxagent-connector", "backups");
const PROJECT_EXTENSIONS = [".kicad_pro", ".kicad_sch", ".kicad_pcb"];
const KEEP_PER_PROJECT = 20;

async function sha256File(file) {
  const buffer = await fs.readFile(file);
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function projectFiles(dir) {
  const entries = await fs.readdir(dir).catch(() => []);
  return entries
    .filter((name) => PROJECT_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext)))
    .sort();
}

export async function createBackup(projectDir, projectHash, meta = {}) {
  const id = `bk_${crypto.randomBytes(8).toString("hex")}`;
  const dir = path.join(BACKUP_ROOT, projectHash, id);
  await fs.mkdir(dir, { recursive: true });

  const files = [];
  for (const name of await projectFiles(projectDir)) {
    const source = path.join(projectDir, name);
    const target = path.join(dir, name);
    await fs.copyFile(source, target);
    const stat = await fs.stat(target);
    files.push({ name, bytes: stat.size, sha256: await sha256File(target) });
  }

  const manifest = {
    id,
    projectHash,
    channel: meta.channel === "pcb" ? "pcb" : "schematic",
    createdAt: new Date().toISOString(),
    files,
  };
  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  await prune(projectHash);
  return manifest;
}

export async function listBackups(projectHash) {
  const root = path.join(BACKUP_ROOT, projectHash);
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const backups = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const raw = await fs.readFile(path.join(root, entry.name, "manifest.json"), "utf8");
      backups.push(JSON.parse(raw));
    } catch {
      // ignore broken backup dirs
    }
  }

  return backups.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

async function prune(projectHash) {
  const backups = await listBackups(projectHash);
  for (const backup of backups.slice(KEEP_PER_PROJECT)) {
    await fs.rm(path.join(BACKUP_ROOT, projectHash, backup.id), {
      recursive: true,
      force: true,
    });
  }
}

export async function restoreBackup(projectHash, backupId, projectDir) {
  const dir = path.join(BACKUP_ROOT, projectHash, backupId);
  const raw = await fs.readFile(path.join(dir, "manifest.json"), "utf8");
  const manifest = JSON.parse(raw);

  const restored = [];
  for (const file of manifest.files) {
    const source = path.join(dir, file.name);
    const target = path.join(projectDir, file.name);
    const actual = await sha256File(source);
    if (actual !== file.sha256) {
      throw new Error(`备份文件校验失败：${file.name}`);
    }
    const temp = `${target}.jxagent.restore.tmp`;
    await fs.copyFile(source, temp);
    await fs.rename(temp, target);
    restored.push(file.name);
  }

  return { id: manifest.id, restored };
}
