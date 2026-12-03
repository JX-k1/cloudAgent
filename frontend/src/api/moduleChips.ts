import { http } from "./client";
import type { ModuleChip } from "@/types";

export async function listModuleChips(): Promise<ModuleChip[]> {
  const { data } = await http.get<ModuleChip[]>("/module-chips");
  return data;
}

export async function createModuleChip(payload: Partial<ModuleChip>): Promise<ModuleChip> {
  const { data } = await http.post<ModuleChip>("/module-chips", payload);
  return data;
}

export async function updateModuleChip(id: number, payload: Partial<ModuleChip>): Promise<ModuleChip> {
  const { data } = await http.put<ModuleChip>(`/module-chips/${id}`, payload);
  return data;
}

export async function deleteModuleChip(id: number): Promise<void> {
  await http.delete(`/module-chips/${id}`);
}
