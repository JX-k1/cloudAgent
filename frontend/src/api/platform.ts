import { http } from "./client";
import type { PlatformScope } from "@/utils/platformScope";
import type { HomeStarterIdea } from "@/utils/homeStarterIdeas";
import type { ProductInspiration } from "../../../src/productInspirations";

export interface PlatformConfig {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  /** 首页「范围边界」：标题、导语、能做什么、不能做什么 */
  scope: PlatformScope;
  /** 首页输入框下方的「试试」快捷灵感 */
  homeStarterIdeas: HomeStarterIdea[];
  productInspirations: ProductInspiration[];
  /** 管理后台是否允许在对话里自动生成硬件设计（关闭后对话只跑软件生成） */
  conversationHardwareEnabled?: boolean;
  updatedAt?: string;
}

export async function getPlatformConfig(): Promise<PlatformConfig> {
  const { data } = await http.get<PlatformConfig>("/platform");
  return data;
}
