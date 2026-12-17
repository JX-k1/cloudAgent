import "dotenv/config";
import { readFileSync } from "node:fs";
import type { MySQLConfig, RedisConfig, AppConfig, SfConfig } from "./types";

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

/**
 * 密钥优先从文件读取（Docker secret / 只读挂载，权限 0600），其次环境变量。
 * 两者都为空时返回空串，由调用方决定是否阻断启动。
 *
 * 兼容平台交接包形态：文件里可能先有若干 `#` 注释行再是密钥行（如
 * `machine-ingress-token.txt`）。此时取第一条非注释、非空行作为密钥，
 * 否则整段文本会被当成密钥发出去（实测会被平台 401/404）。
 */
function readSecret(filePath: string | undefined, inline: string | undefined): string {
  const file = (filePath || "").trim();
  if (file) {
    try {
      const text = readFileSync(file, "utf8").trim();
      if (text) {
        if (!text.includes("\n")) return text;
        const line = text
          .split(/\r?\n/)
          .map((item) => item.trim())
          .find((item) => item && !item.startsWith("#"));
        if (line) return line;
      }
    } catch {
      // 文件不存在/不可读时退回环境变量，最终由启动自检报告
    }
  }
  return (inline || "").trim();
}

function loadSfConfig(): SfConfig {
  return {
    enabled: parseBool(process.env.SF_ENABLED, false),
    base: (process.env.SF_BASE || "").trim(),
    publicBase: (process.env.SF_PUBLIC_BASE || "").trim(),
    provisionKey: readSecret(process.env.SF_PROVISION_KEY_FILE, process.env.SF_PROVISION_KEY),
    ingressToken: readSecret(process.env.SF_INGRESS_TOKEN_FILE, process.env.SF_INGRESS_TOKEN),
    keyEncSecret: readSecret(process.env.SF_KEY_ENC_SECRET_FILE, process.env.SF_KEY_ENC_SECRET),
    requestTimeoutMs: parseInt(process.env.SF_REQUEST_TIMEOUT_MS || "30000", 10),
    maxRetries: parseInt(process.env.SF_MAX_RETRIES || "3", 10),
    pollIntervalMs: Math.max(2000, parseInt(process.env.SF_POLL_INTERVAL_MS || "5000", 10)),
    pollJitterMs: Math.max(0, parseInt(process.env.SF_POLL_JITTER_MS || "1500", 10)),
    eventsPageLimit: Math.min(500, Math.max(1, parseInt(process.env.SF_EVENTS_PAGE_LIMIT || "500", 10))),
    maxPollPerTick: Math.max(1, parseInt(process.env.SF_MAX_POLL_PER_TICK || "50", 10)),
    pauseTimeoutOnAction: parseBool(process.env.SF_PAUSE_TIMEOUT_ON_ACTION, true),
    // 策略常量：用户侧永不主动取消远端任务（只转发 lead agent），不可通过环境变量打开
    userSideAutoCancel: false,
    inboxEnabled: parseBool(process.env.SF_INBOX_ENABLED, false),
    inboxWs: (
      process.env.SF_INBOX_WS ||
      "wss://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/web/ws"
    ).trim(),
    collabFlow: (process.env.SF_COLLAB_FLOW || "plan").trim() === "assign" ? "assign" : "plan",
    bundleTemplate: (process.env.SF_BUNDLE_TEMPLATE || "fullstack-software-delivery").trim(),
    reviewAgentEnabled: parseBool(process.env.SF_REVIEW_AGENT_ENABLED, true),
    reviewAgentTimeoutMs: Math.max(
      5_000,
      Math.min(120_000, parseInt(process.env.SF_REVIEW_AGENT_TIMEOUT_MS || "30000", 10) || 30_000),
    ),
  };
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV || "development";

  return {
    corsOrigins: (process.env.CORS_ORIGINS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || "60000", 10),
    rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX || "100", 10),
    nodeEnv,
    mysql: {
      host: process.env.MYSQL_HOST || "127.0.0.1",
      port: parseInt(process.env.MYSQL_PORT || "3306", 10),
      user: process.env.MYSQL_USER || "root",
      password: process.env.MYSQL_PASSWORD || "",
      database: process.env.MYSQL_DATABASE || "cloud_agent",
      connectionLimit: parseInt(process.env.MYSQL_POOL_SIZE || "20", 10),
    },
    redis: {
      host: process.env.REDIS_HOST || "127.0.0.1",
      port: parseInt(process.env.REDIS_PORT || "6379", 10),
      password: process.env.REDIS_PASSWORD || undefined,
      db: parseInt(process.env.REDIS_DB || "0", 10),
    },
    connectorWsPort: parseInt(process.env.CONNECTOR_WS_PORT || "3012", 10),
    taskTimeoutMs: parseInt(process.env.TASK_TIMEOUT_SECONDS || "3600", 10) * 1000,
    interactionLogRetentionDays: parseInt(process.env.INTERACTION_LOG_RETENTION_DAYS || "7", 10),
    interactionLogMaxRows: parseInt(process.env.INTERACTION_LOG_MAX_ROWS || "20000", 10),
    sf: loadSfConfig(),
  };
}

/**
 * SF 配置自检：开关打开但缺关键项时返回可读原因（调用方据此强制关闭并告警），
 * 避免“半配置”状态进入真实派发。
 */
export function validateSfConfig(sf: SfConfig): string | null {
  if (!sf.enabled) return null;
  const missing: string[] = [];
  if (!sf.base) missing.push("SF_BASE");
  if (!sf.provisionKey) missing.push("SF_PROVISION_KEY(_FILE)");
  if (!sf.ingressToken) missing.push("SF_INGRESS_TOKEN(_FILE)");
  if (!sf.keyEncSecret) missing.push("SF_KEY_ENC_SECRET");
  if (missing.length) return `缺少 ${missing.join(" / ")}`;
  try {
    if (Buffer.from(sf.keyEncSecret, "base64").length !== 32) {
      return "SF_KEY_ENC_SECRET 必须是 32 字节 base64 字符串";
    }
  } catch {
    return "SF_KEY_ENC_SECRET 不是合法 base64";
  }
  if (!/^https?:\/\//i.test(sf.base)) return "SF_BASE 必须以 http:// 或 https:// 开头";
  return null;
}

export type { MySQLConfig, RedisConfig, AppConfig };
