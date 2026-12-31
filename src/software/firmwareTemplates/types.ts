import type { PinAssignment } from "../productjson/jlPins";

// 沿用原有 wakeupWord 权限控制整组唤醒词，既有模板不会自动开放灵敏度或回复。
export const editableFirmwareFields = ["wakeupWord", "wakeupSensitive", "wakeReplies", "speaker", "volume", "welcome", "commands", "pins", "images"] as const;
export type EditableFirmwareField = typeof editableFirmwareFields[number];

export interface FirmwareSummary {
  productName: string;
  module: string;
  language: string;
  sourceVersion: string;
  sceneId: number;
  pins: PinAssignment[];
  wakeupWords: string[];
  wakeupSensitive: "low" | "middle" | "high";
  wakeReplies: string[];
  speaker: string;
  volume: number;
  welcome: string;
  commands: { action: string; words: string; reply: string }[];
  actions: { action: string; triggers: string[]; controls: string[]; conditions: number }[];
  variables: string[];
  timers: string[];
  display: string;
  voiceChat: boolean;
  images: { title: string; width: number; height: number }[];
  iot: boolean;
  properties: string[];
  tools: string[];
  mcp: boolean;
}

/** 旧版摘要只有唤醒词。直接从冻结版本的 wakeup 块补齐，不回写已发布版本。 */
export function withWakeupSummary(summary: FirmwareSummary, rawWakeup: unknown): FirmwareSummary {
  if (summary.wakeupSensitive && Array.isArray(summary.wakeReplies) && Array.isArray(summary.wakeupWords)) return summary;
  // JSON_EXTRACT 的返回值可能仍包含产品版本内部的 JSON 字符串。
  for (let i = 0; i < 2 && typeof rawWakeup === "string"; i++) {
    try { rawWakeup = JSON.parse(rawWakeup); } catch { break; }
  }
  const wake = rawWakeup as Record<string, unknown> | null;
  const sensitive = wake?.wakeupSensitive;
  return {
    ...summary,
    wakeupWords: Array.isArray(wake?.wakeupWord)
      ? wake.wakeupWord.map(entry => entry?.word).filter(word => typeof word === "string" && word)
      : summary.wakeupWords ?? [],
    wakeupSensitive: summary.wakeupSensitive ?? (sensitive === "low" || sensitive === "high" ? sensitive : "middle"),
    wakeReplies: summary.wakeReplies ?? (Array.isArray(wake?.wakeReply)
      ? wake.wakeReply.filter(reply => typeof reply === "string") : []),
  };
}

export interface FirmwarePreview {
  summary: FirmwareSummary;
  versions: string[];
  warnings: string[];
  errors: string[];
  valid: boolean;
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
export interface FirmwareVersionRow {
  templateId: number;
  version: number;
  name: string;
  description: string;
  summary: FirmwareSummary;
  editable: EditableFirmwareField[];
  valid: boolean;
  warnings: string[];
  errors: string[];
  boundImages: string[];
  buildStatus: "untested" | "running" | "success" | "failed";
  buildMessage: string;
  createdAt: string;
}
export interface FirmwareVersionData extends Pick<FirmwareVersionRow, "name" | "description" | "summary" | "editable" | "valid" | "warnings" | "errors"> {
  doc: any;
  images: Record<string, string>;
}
export interface StoredFirmwareVersion extends FirmwareVersionRow {
  hasPublished: boolean;
  doc: any;
  images: Record<string, string>;
}
