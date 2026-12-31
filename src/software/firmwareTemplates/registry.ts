import { getFirmwareTemplate, getFirmwareVersion, listPublishedFirmwareVersions } from "../../db/firmwareTemplates";
import { firmwareRef, isFirmwareRef, linkedTemplateId } from "./reference";
import type { FirmwareVersionRow } from "./types";

export function firmwareOption(row: FirmwareVersionRow) {
  const wiring = row.summary.pins.map((p) => `${p.label} ${p.port || "平台脚 " + p.pin}（${p.fn}${p.frequency ? " · " + p.frequency + " Hz" : ""}）`).join("、");
  return { id: `uploaded:${row.templateId}`, label: `${row.name} · ${row.summary.module} · v${row.version}`,
    wiring: wiring || "此版本未分配数字外设。" };
}

export async function publishedOptions() {
  return (await listPublishedFirmwareVersions()).map(firmwareOption);
}

export async function resolvePublishedRef(key: unknown) {
  const id = linkedTemplateId(key);
  if (!id) throw Error("固件模板标识无效");
  const entry = await getFirmwareTemplate(id);
  const version = entry?.versions.find((v) => v.version === entry.template.publishedVersion);
  if (entry?.template.status !== "published" || !version?.valid)
    throw Error("关联的固件模板已停用或尚未发布，请在产品模板中重新选择");
  return firmwareRef(version);
}

export async function frozenVersion(ref: unknown) {
  if (!isFirmwareRef(ref)) throw Error("固件模板版本标识无效");
  const [, id, number] = ref.split(":");
  const row = await getFirmwareVersion(Number(id), Number(number));
  if (!row?.valid || !row.hasPublished) throw Error("产品关联的固件版本不可用，请检查该版本的校验结果");
  return row;
}
