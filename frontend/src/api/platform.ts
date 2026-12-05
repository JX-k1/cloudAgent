import { http } from "./client";

export interface PlatformConfig {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  /** 管理后台是否允许在对话里自动生成硬件设计（关闭后对话只跑软件生成） */
  conversationHardwareEnabled?: boolean;
  updatedAt?: string;
}

export async function getPlatformConfig(): Promise<PlatformConfig> {
  const { data } = await http.get<PlatformConfig>("/platform");
  return data;
}
