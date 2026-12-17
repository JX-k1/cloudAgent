// SF 执行后端的解析与投影。
//
// 设计决定：**环境变量是唯一事实源**，`executor_backends` 里的 SF 行只是它的加密投影
// （密文 + 非敏感展示信息）。这样“换环境变量 + 重启”就是唯一的轮换路径，不会出现
// 管理台里的密钥和环境变量互相打架。
//
// 解析结果进程内缓存 60 秒，避免每次请求都读库 + 解密。

import { loadConfig, validateSfConfig } from "../../config";
import {
  ensureDefaultBackend,
  getDefaultBackend,
  touchBackendStatus,
  type ExecutorBackendOptions,
  type ExecutorBackendRow,
} from "../../db/executorBackends";
import { SfError } from "./errors";
import { decryptSecret, decodeMasterKey, encryptSecret } from "./secrets";

const CACHE_TTL_MS = 60_000;
let cached: { row: ExecutorBackendRow; at: number } | null = null;

export function invalidateBackendCache(): void {
  cached = null;
}

function envOptions(): ExecutorBackendOptions {
  const cfg = loadConfig().sf;
  return {
    pollIntervalMs: cfg.pollIntervalMs,
  };
}

function sameOptions(a: ExecutorBackendOptions | null, b: ExecutorBackendOptions): boolean {
  if (!a) return false;
  return ["pollIntervalMs"].every(
    (key) => (a as any)[key] === (b as any)[key] || ((a as any)[key] === undefined && (b as any)[key] === undefined),
  );
}

function cipherMatches(cipher: Buffer | null, plain: string, key: Buffer): boolean {
  if (!cipher || !plain) return false;
  try {
    return decryptSecret(cipher, key) === plain;
  } catch {
    return false;
  }
}

/**
 * 解析当前生效的 SF 后端；配置不完整时抛可读错误（而不是静默降级，
 * 否则用户会看到任务卡在“派发中”）。
 */
export async function resolveSfBackend(): Promise<ExecutorBackendRow> {
  const cfg = loadConfig().sf;
  if (!cfg.enabled) {
    throw new SfError({ status: 0, message: "SF 执行后端未启用（SF_ENABLED=0）", code: "SF_DISABLED" });
  }
  const configError = validateSfConfig(cfg);
  if (configError) {
    throw new SfError({ status: 0, message: `SF 配置不完整：${configError}`, code: "SF_CONFIG_INVALID" });
  }

  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.row;

  const key = decodeMasterKey(cfg.keyEncSecret);
  const existing = await getDefaultBackend("sf");
  const options = envOptions();

  if (
    existing &&
    existing.base_url === cfg.base &&
    cipherMatches(existing.api_key_cipher, cfg.provisionKey, key) &&
    cipherMatches(existing.ingress_token_cipher, cfg.ingressToken, key) &&
    sameOptions(existing.options_json, options)
  ) {
    cached = { row: existing, at: Date.now() };
    return existing;
  }

  const row = await ensureDefaultBackend({
    kind: "sf",
    name: "Software Factory",
    baseUrl: cfg.base,
    apiKeyCipher: encryptSecret(cfg.provisionKey, key),
    ingressTokenCipher: encryptSecret(cfg.ingressToken, key),
    options,
    isDefault: true,
  });
  cached = { row, at: Date.now() };
  return row;
}

/** 管理台"后端状态"用：把密文与密钥全部剥掉 */
export function publicBackend(row: ExecutorBackendRow) {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    baseUrl: row.base_url,
    integrationId: row.integration_id,
    options: row.options_json,
    status: row.status,
    isDefault: row.is_default === 1,
    lastCheckAt: row.last_check_at,
    hasProvisionKey: Boolean(row.api_key_cipher),
    hasIngressToken: Boolean(row.ingress_token_cipher),
  };
}

/** 健康检查结果回写（失败不影响主流程） */
export async function reportBackendStatus(
  backendId: number,
  ok: boolean,
  detail?: string,
): Promise<void> {
  await touchBackendStatus(backendId, ok ? "connected" : "error").catch(() => {});
  if (detail) {
    const { logger } = await import("../../logger");
    logger.debug({ backendId, ok, detail }, "SF 后端健康检查");
  }
}
