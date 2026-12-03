import { http } from "./client";

export interface PlatformConfig {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  updatedAt?: string;
}

export async function getPlatformConfig(): Promise<PlatformConfig> {
  const { data } = await http.get<PlatformConfig>("/platform");
  return data;
}
