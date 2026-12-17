// 执行后端注册（当前只有 SF）。
//
// 原 Studio/OmniHIL 链路已弃用：软件任务统一走 Software Factory 协作交付；
// 命中已支持模组芯片的需求由 productJsonFlow 在本地生成，不经过 provider。

import type { ExecutorKind, ExecutorProvider } from "./types";
import { SfProvider } from "./sf/provider";

const providers = new Map<ExecutorKind, ExecutorProvider>();

export function getProvider(kind: ExecutorKind): ExecutorProvider {
  const cached = providers.get(kind);
  if (cached) return cached;
  if (kind !== "sf") throw new Error(`未知执行后端：${kind}`);
  const provider = new SfProvider();
  providers.set(kind, provider);
  return provider;
}

/** 仅供测试清理 */
export function __resetProviders(): void {
  providers.clear();
}
