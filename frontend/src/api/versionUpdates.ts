import { http } from "./client";
import type { VersionUpdate } from "@/types";

export interface VersionUpdateInput {
  version?: string;
  title?: string;
  content?: string;
  publishedAt?: string | null;
  remindFrom?: string | null;
  remindUntil?: string | null;
  enabled?: boolean;
}

export interface CurrentVersionResult {
  current: VersionUpdate | null;
  shouldRemind: boolean;
}

/** 当前版本 + 本次登录是否需要提醒（每个用户每个版本只提醒一次） */
export async function getCurrentVersionUpdate(): Promise<CurrentVersionResult> {
  const { data } = await http.get<CurrentVersionResult>("/version-updates/current");
  return data;
}

export async function acknowledgeVersionUpdate(id: number): Promise<void> {
  await http.post(`/version-updates/${id}/ack`);
}

/** 管理后台：全部版本更新 */
export async function listAllVersionUpdates(): Promise<VersionUpdate[]> {
  const { data } = await http.get<VersionUpdate[]>("/admin/version-updates");
  return data;
}

export async function createVersionUpdate(
  input: VersionUpdateInput,
): Promise<VersionUpdate> {
  const { data } = await http.post<VersionUpdate>("/admin/version-updates", input);
  return data;
}

export async function updateVersionUpdate(
  id: number,
  input: VersionUpdateInput,
): Promise<VersionUpdate> {
  const { data } = await http.put<VersionUpdate>(
    `/admin/version-updates/${id}`,
    input,
  );
  return data;
}

export async function deleteVersionUpdate(id: number): Promise<void> {
  await http.delete(`/admin/version-updates/${id}`);
}
