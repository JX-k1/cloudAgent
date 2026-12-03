import type { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import {
  setToken as redisSetToken,
  getToken as redisGetToken,
  deleteToken as redisDeleteToken,
  refreshToken as redisRefreshToken,
} from "../redis";

export interface Session {
  userId: number;
  username: string;
  conversationId: number | null;
  isAdmin: boolean;
}

let redisAvailable = false;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
interface MemorySession {
  session: Session;
  expiresAt: number;
}
const memoryFallback = new Map<string, MemorySession>();

function setMemorySession(token: string, session: Session): void {
  memoryFallback.set(token, { session, expiresAt: Date.now() + SESSION_TTL_MS });
}

function getMemorySession(token: string): Session | null {
  const entry = memoryFallback.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryFallback.delete(token);
    return null;
  }
  // 与 Redis 保持一致：访问即滑动续期
  entry.expiresAt = Date.now() + SESSION_TTL_MS;
  return entry.session;
}

setInterval(() => {
  const now = Date.now();
  for (const [token, entry] of memoryFallback) {
    if (entry.expiresAt <= now) memoryFallback.delete(token);
  }
}, 5 * 60 * 1000).unref();

export function setRedisAvailable(val: boolean): void {
  redisAvailable = val;
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function saveSession(token: string, session: Session): void {
  if (redisAvailable) {
    redisSetToken(token, session).catch(() => {});
  } else {
    setMemorySession(token, session);
  }
}

export async function setTokenSession(token: string, session: Session): Promise<void> {
  if (redisAvailable) {
    try {
      await redisSetToken(token, session);
      return;
    } catch {}
  }
  setMemorySession(token, session);
}

export function removeTokenSync(token: string): boolean {
  if (redisAvailable) {
    redisDeleteToken(token).catch(() => {});
  }
  return memoryFallback.delete(token);
}

export async function removeToken(token: string): Promise<boolean> {
  let deleted = memoryFallback.delete(token);
  if (redisAvailable) {
    try {
      await redisDeleteToken(token);
      deleted = true;
    } catch {}
  }
  return deleted;
}

function getTokenFromReq(req: Request): string | undefined {
  return req.headers["x-auth-token"] as string | undefined;
}

async function checkAuth(req: Request, res: Response): Promise<Session | null> {
  const token = getTokenFromReq(req);
  if (!token) return null;

  if (redisAvailable) {
    try {
      const session = await redisGetToken(token);
      if (session) return session as Session;
    } catch {}
  }

  return getMemorySession(token);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  checkAuth(req, res).then((session) => {
    if (!session) {
      res.status(401).json({ error: "未登录" });
      return;
    }
    const token = getTokenFromReq(req);
    if (token && redisAvailable) {
      redisRefreshToken(token).catch(() => {});
    }
    (req as any)._session = session;
    next();
  });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  checkAuth(req, res).then((session) => {
    if (!session) {
      res.status(401).json({ error: "未登录" });
      return;
    }
    if (!session.isAdmin) {
      res.status(403).json({ error: "无管理员权限" });
      return;
    }
    const token = getTokenFromReq(req);
    if (token && redisAvailable) {
      redisRefreshToken(token).catch(() => {});
    }
    (req as any)._session = session;
    next();
  });
}
