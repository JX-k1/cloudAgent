// Small on-disk DRC cache keyed by PCB file hash.
//
// After an edit we always run DRC on the new file; the next edit can reuse that
// result as its "before" snapshot instead of running DRC twice per write.

import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const CACHE_DIR = path.join(os.homedir(), ".jxagent-connector", "cache", "drc");
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 100;

export async function hashFile(file) {
  const buffer = await fs.readFile(file);
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export async function getCached(hash) {
  try {
    const raw = await fs.readFile(path.join(CACHE_DIR, `${hash}.json`), "utf8");
    const entry = JSON.parse(raw);
    if (!entry?.savedAt || Date.now() - entry.savedAt > TTL_MS) {
      await fs.rm(path.join(CACHE_DIR, `${hash}.json`), { force: true });
      return null;
    }
    return {
      summary: entry.summary,
      violations: entry.violations ?? [],
      cachedAt: entry.savedAt,
    };
  } catch {
    return null;
  }
}

export async function putCached(hash, snapshot) {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(
      path.join(CACHE_DIR, `${hash}.json`),
      JSON.stringify({
        savedAt: Date.now(),
        summary: snapshot.summary,
        violations: snapshot.violations ?? [],
      }),
      "utf8",
    );
    void prune();
  } catch {
    // cache is best-effort
  }
}

async function prune() {
  try {
    const names = (await fs.readdir(CACHE_DIR)).filter((name) => name.endsWith(".json"));
    if (names.length <= MAX_ENTRIES) return;

    const entries = [];
    for (const name of names) {
      const file = path.join(CACHE_DIR, name);
      const stat = await fs.stat(file).catch(() => null);
      if (stat) entries.push({ file, mtime: stat.mtimeMs });
    }
    entries.sort((a, b) => a.mtime - b.mtime);
    for (const entry of entries.slice(0, entries.length - MAX_ENTRIES)) {
      await fs.rm(entry.file, { force: true });
    }
  } catch {
    // ignore
  }
}
