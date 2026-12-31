import type { FirmwareVersionRow } from "./types";

// 产品模板跟随发布指针，产品创建时冻结版本。简报、重试和硬件设计只读冻结值。
export type FirmwareRef = `uploaded:${number}:${number}`;
export const firmwareRef = (version: Pick<FirmwareVersionRow, "templateId" | "version">): FirmwareRef =>
  `uploaded:${version.templateId}:${version.version}`;

export function isFirmwareRef(value: unknown): value is FirmwareRef {
  return typeof value === "string" && /^uploaded:[1-9]\d{0,9}:[1-9]\d{0,9}$/.test(value);
}

export function linkedTemplateId(key: unknown) {
  if (typeof key !== "string" || !/^uploaded:[1-9]\d{0,9}$/.test(key)) return null;
  return Number(key.slice(9));
}
