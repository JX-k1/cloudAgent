import { Router } from "express";
import { getPoolStatus } from "../../db/connection";
import { getRedisStatus } from "../../redis";

const router = Router();

router.get("/", async (_req, res) => {
  const [mysqlOk, redisOk] = await Promise.all([
    getPoolStatus().catch(() => false),
    getRedisStatus().catch(() => false),
  ]);

  const healthy = mysqlOk && redisOk;
  res.status(healthy ? 200 : 503).json({
    status: healthy ? "ok" : "degraded",
    mysql: mysqlOk ? "connected" : "disconnected",
    redis: redisOk ? "connected" : "disconnected",
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
  });
});

export default router;
