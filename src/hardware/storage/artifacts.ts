import fs from "node:fs/promises";
import path from "node:path";
import { getHardwareSettingsSync } from "../../db/hardwareSettings";

export function getArtifactDir(): string {
  return path.resolve(getHardwareSettingsSync().artifactDir);
}

function resolveStoragePath(storageKey: string): string {
  const base = getArtifactDir();
  const target = path.resolve(base, storageKey);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) {
    throw new Error("非法的产物存储路径");
  }
  return target;
}

export async function saveArtifactFile(storageKey: string, content: Buffer): Promise<void> {
  const target = resolveStoragePath(storageKey);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
}

export async function readArtifactFile(storageKey: string): Promise<Buffer> {
  return fs.readFile(resolveStoragePath(storageKey));
}

export async function deleteArtifactFile(storageKey: string): Promise<void> {
  try {
    await fs.unlink(resolveStoragePath(storageKey));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}
