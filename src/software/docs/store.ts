// 协议文档产物落盘：与产品版本 JSON 同目录体系（data/software/docs/<taskId>/）。

import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

import { getProductJsonSettings } from "../productjson/config";
import { assertTaskId } from "../productjson/compile";

export interface SavedDocFile {
  filename: string;
  /** 相对 docs 根目录的路径 */
  storageKey: string;
  sizeBytes: number;
  sha256: string;
}

export interface SavedDocArtifacts {
  markdown: SavedDocFile;
  csv: SavedDocFile;
}

/** docs 根目录：与 productjson 产物目录同级（data/software/docs） */
export function protocolDocRoot(): string {
  const artifactDir = path.resolve(getProductJsonSettings().artifactDir);
  return path.join(path.dirname(artifactDir), "docs");
}

export function protocolDocFile(taskId: string, filename: string): string {
  const id = assertTaskId(taskId);
  const base = protocolDocRoot();
  const target = path.resolve(base, id, filename);
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error("非法的文档产物路径");
  return target;
}

async function writeFile(
  taskId: string,
  filename: string,
  content: string,
): Promise<SavedDocFile> {
  const target = protocolDocFile(taskId, filename);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const buffer = Buffer.from(content, "utf8");
  await fs.writeFile(target, buffer);
  return {
    filename,
    storageKey: path.join(assertTaskId(taskId), filename).split(path.sep).join("/"),
    sizeBytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

/** 落盘 Markdown + 指令表 CSV */
export async function saveProtocolDocArtifacts(
  taskId: string,
  doc: { markdown: string; csv: string },
): Promise<SavedDocArtifacts> {
  const markdown = await writeFile(taskId, "protocol.md", doc.markdown);
  const csv = await writeFile(taskId, "commands.csv", doc.csv);
  return { markdown, csv };
}

/** 落盘「产品说明文档」（软件版本 JSON 分支生成成功后同步产出） */
export async function saveProductManualArtifact(
  taskId: string,
  markdown: string,
): Promise<SavedDocFile> {
  return writeFile(taskId, "manual.md", markdown);
}

/** 把 software_artifacts.storage_key 解析成绝对路径（限产品版本 JSON 产物目录） */
export function resolveArtifactFile(storageKey: string): string {
  const base = path.resolve(getProductJsonSettings().artifactDir);
  const target = path.resolve(base, String(storageKey ?? ""));
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error("非法的产物路径");
  return target;
}

/** 把文档产物的 storage_key 解析成绝对路径（限 docs 目录） */
export function resolveDocFile(storageKey: string): string {
  const base = protocolDocRoot();
  const target = path.resolve(base, String(storageKey ?? ""));
  if (!target.startsWith(`${base}${path.sep}`)) throw new Error("非法的文档产物路径");
  return target;
}
