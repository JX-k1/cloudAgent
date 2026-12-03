import { http } from "./client";

export interface CloudService {
  id: number;
  code: string;
  name: string;
  description: string | null;
  capabilities_json: string[] | null;
  constraints_json: Record<string, unknown> | null;
  keywords: string | null;
  priority: number;
  enabled: number;
  docs_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface CloudServiceInput {
  code: string;
  name: string;
  description?: string | null;
  capabilities?: string[];
  constraints?: Record<string, unknown>;
  keywords?: string | null;
  priority?: number;
  enabled?: number;
  docs_url?: string | null;
}

export async function listCloudServices(): Promise<CloudService[]> {
  const { data } = await http.get<CloudService[]>("/cloud-services");
  return data;
}

export async function createCloudService(
  payload: CloudServiceInput,
): Promise<CloudService> {
  const { data } = await http.post<CloudService>("/cloud-services", payload);
  return data;
}

export async function updateCloudService(
  id: number,
  payload: Partial<CloudServiceInput>,
): Promise<CloudService> {
  const { data } = await http.put<CloudService>(`/cloud-services/${id}`, payload);
  return data;
}

export async function deleteCloudService(id: number): Promise<void> {
  await http.delete(`/cloud-services/${id}`);
}
