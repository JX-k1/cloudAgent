import { http } from "./client";

export const fieldLabels = {
  wakeupWord: "唤醒词",
  wakeupSensitive: "唤醒灵敏度",
  wakeReplies: "唤醒回复",
  speaker: "音色",
  volume: "音量",
  welcome: "开机播报",
  commands: "命令词与回复",
  pins: "引脚分配",
  images: "屏幕图片",
};
export type EditableFirmwareField = keyof typeof fieldLabels;

export interface FirmwareSummary {
  productName: string;
  module: string;
  language: string;
  sourceVersion: string;
  sceneId: number;
  pins: Array<{ id: string; label: string; port: string; pin: string; pad: number; fn: string; frequency?: number }>;
  wakeupWords: string[];
  wakeupSensitive: "low" | "middle" | "high";
  wakeReplies: string[];
  speaker: string;
  volume: number;
  welcome: string;
  commands: Array<{ action: string; words: string; reply: string }>;
  actions: Array<{ action: string; triggers: string[]; controls: string[]; conditions: number }>;
  variables: string[];
  timers: string[];
  display: string;
  voiceChat: boolean;
  images: Array<{ title: string; width: number; height: number }>;
  iot: boolean;
  properties: string[];
  tools: string[];
  mcp: boolean;
}

export interface FirmwarePreview {
  summary: FirmwareSummary;
  versions: string[];
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface FirmwareTemplateRow {
  id: number;
  name: string;
  description: string;
  module: string;
  latestVersion: number;
  publishedVersion: number | null;
  status: "draft" | "published" | "disabled";
  updatedAt: string;
}

export interface FirmwareVersionRow extends Omit<FirmwarePreview, "versions"> {
  templateId: number;
  version: number;
  name: string;
  description: string;
  editable: EditableFirmwareField[];
  boundImages: string[];
  buildStatus: "untested" | "running" | "success" | "failed";
  buildMessage: string;
  createdAt: string;
}

export interface FirmwareDetail {
  template: FirmwareTemplateRow;
  versions: FirmwareVersionRow[];
}

export interface FirmwareSource {
  doc: Record<string, unknown>;
  versionIndex: number;
}

export type FirmwareDraft = (FirmwareSource | { sourceVersion: number }) & {
  name: string;
  description: string;
  editable: EditableFirmwareField[];
  images: Record<string, string>;
};

const base = "/admin/firmware-templates";

export async function listFirmwareTemplates() {
  return (await http.get<FirmwareTemplateRow[]>(base)).data;
}

export async function getFirmwareTemplate(id: number) {
  return (await http.get<FirmwareDetail>(`${base}/${id}`)).data;
}

export async function previewFirmwareTemplate(source: FirmwareSource, signal: AbortSignal) {
  return (await http.post<FirmwarePreview>(`${base}/preview`, source, { signal })).data;
}

export async function saveFirmwareDraft(id: number | undefined, draft: FirmwareDraft) {
  const path = id === undefined ? base : `${base}/${id}/versions`;
  return (await http.post<FirmwareTemplateRow>(path, draft, { timeout: 90000 })).data;
}

export async function runFirmwareAction(version: FirmwareVersionRow, action: "validate" | "publish" | "build") {
  const result = await http.post<{ valid?: boolean }>(`${base}/${version.templateId}/versions/${version.version}/${action}`, {});
  return result.data;
}

export async function disableFirmwareTemplate(id: number) {
  await http.post(`${base}/${id}/disable`, {});
}

export async function deleteFirmwareTemplate(row: FirmwareTemplateRow) {
  const result = await http.delete<{ deleted: boolean; retainedVersions: number }>(`${base}/${row.id}`, {
    params: { latestVersion: row.latestVersion },
  });
  return result.data;
}
