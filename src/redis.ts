import Redis from "ioredis";
import type { RedisConfig, CachedMessage } from "./types";

let _redis: Redis | null = null;

export function initRedis(cfg: RedisConfig): Redis {
  if (_redis) return _redis;

  _redis = new Redis({
    host: cfg.host,
    port: cfg.port,
    password: cfg.password || undefined,
    db: cfg.db ?? 0,
    lazyConnect: false,
    retryStrategy(times) {
      if (times > 5) return null;
      return Math.min(times * 200, 2000);
    },
  });

  _redis.on("error", (err) => {
    console.error("[Redis] 连接错误:", err.message);
  });

  return _redis;
}

export function getRedis(): Redis {
  if (!_redis) throw new Error("Redis 未初始化，请先调用 initRedis");
  return _redis;
}

export async function getRedisStatus(): Promise<boolean> {
  if (!_redis) return false;
  try {
    const result = await _redis.ping();
    return result === "PONG";
  } catch {
    return false;
  }
}

export async function closeRedis(): Promise<void> {
  if (_redis) {
    await _redis.quit();
    _redis = null;
  }
}

const TOKEN_PREFIX = "token:";
const TOKEN_TTL = 30 * 24 * 60 * 60;

export async function setToken(token: string, session: unknown): Promise<void> {
  const redis = getRedis();
  await redis.setex(`${TOKEN_PREFIX}${token}`, TOKEN_TTL, JSON.stringify(session));
}

export async function getToken(token: string): Promise<unknown | null> {
  const redis = getRedis();
  const data = await redis.get(`${TOKEN_PREFIX}${token}`);
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export async function deleteToken(token: string): Promise<void> {
  const redis = getRedis();
  await redis.del(`${TOKEN_PREFIX}${token}`);
}

export async function refreshToken(token: string): Promise<void> {
  const redis = getRedis();
  await redis.expire(`${TOKEN_PREFIX}${token}`, TOKEN_TTL);
}

const MSG_CACHE_TTL = 3600;
const LIST_CACHE_TTL = 30;

function msgKey(userId: number, conversationId: number): string {
  return `user:${userId}:conv:msgs:${conversationId}`;
}

function listKey(userId: number): string {
  return `user:${userId}:conv:list`;
}

export async function cacheMessages(
  userId: number,
  conversationId: number,
  messages: CachedMessage[]
): Promise<void> {
  const redis = getRedis();
  const key = msgKey(userId, conversationId);
  await redis.setex(key, MSG_CACHE_TTL, JSON.stringify(messages));
}

export async function getCachedMessages(
  userId: number,
  conversationId: number
): Promise<CachedMessage[] | null> {
  const redis = getRedis();
  const key = msgKey(userId, conversationId);
  const data = await redis.get(key);
  if (!data) return null;
  try {
    return JSON.parse(data) as CachedMessage[];
  } catch {
    return null;
  }
}

export function invalidateMessages(
  userId: number,
  conversationId: number
): void {
  const redis = getRedis();
  redis.del(msgKey(userId, conversationId));
}

export async function cacheConversationList(
  userId: number,
  list: unknown[]
): Promise<void> {
  const redis = getRedis();
  await redis.setex(listKey(userId), LIST_CACHE_TTL, JSON.stringify(list));
}

export async function getCachedConversationList<T>(
  userId: number
): Promise<T[] | null> {
  const redis = getRedis();
  const data = await redis.get(listKey(userId));
  if (!data) return null;
  try {
    return JSON.parse(data) as T[];
  } catch {
    return null;
  }
}

export function invalidateConversationList(userId: number): void {
  const redis = getRedis();
  redis.del(listKey(userId));
}

export const TASK_DISPATCH_CHANNEL = "task:dispatch";

export async function publishTask(payload: unknown): Promise<void> {
  const redis = getRedis();
  await redis.publish(TASK_DISPATCH_CHANNEL, JSON.stringify(payload));
}

export async function subscribeTaskChannel(
  handler: (message: string) => void
): Promise<() => void> {
  const redis = getRedis();
  const sub = redis.duplicate();
  await sub.subscribe(TASK_DISPATCH_CHANNEL);
  sub.on("message", (_channel, message) => {
    handler(message);
  });
  return () => {
    sub.unsubscribe(TASK_DISPATCH_CHANNEL);
    sub.quit();
  };
}

export type { RedisConfig, CachedMessage };
