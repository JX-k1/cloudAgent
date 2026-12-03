import "dotenv/config";
import type { MySQLConfig, RedisConfig, AppConfig } from "./types";

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV || "development";
  if (nodeEnv === "production" && !process.env.WS_AUTH_TOKEN) {
    throw new Error("生产环境必须设置 WS_AUTH_TOKEN，禁止使用默认密钥");
  }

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
    wsPort: parseInt(process.env.WS_PORT || "3011", 10),
    connectorWsPort: parseInt(process.env.CONNECTOR_WS_PORT || "3012", 10),
    wsAuthToken: process.env.WS_AUTH_TOKEN || "cloud-agent-executor-token",
    taskTimeoutMs: parseInt(process.env.TASK_TIMEOUT_SECONDS || "3600", 10) * 1000,
    omnihilTimeoutMs: parseInt(process.env.OMNIHIL_TIMEOUT_SECONDS || "60", 10) * 1000,
    interactionLogRetentionDays: parseInt(process.env.INTERACTION_LOG_RETENTION_DAYS || "7", 10),
    interactionLogMaxRows: parseInt(process.env.INTERACTION_LOG_MAX_ROWS || "20000", 10),
  };
}

export type { MySQLConfig, RedisConfig, AppConfig };
