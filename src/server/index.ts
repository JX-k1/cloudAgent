import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import rateLimit from "express-rate-limit";
import cors from "cors";
import { loadConfig } from "../config";
import { ChatAgent } from "../agent";
import { timeoutStaleTasks, pruneInteractionLogs } from "../db";
import { syncTerminalBriefExecutions } from "../db/requirementBriefs";
import { ensureHardwareSettings } from "../db/hardwareSettings";
import { ensureSoftwareSettings } from "../db/softwareSettings";
import { ensureProductTemplates } from "../db/productTemplates";
import { ensureProductCoverPresets } from "../db/productCoverPresets";
import { pruneOrphanTemplateMedia } from "../db/productTemplateMedia";
import { pruneOrphanChatAttachments } from "../db/chatAttachments";
import {
  createChatAttachmentMediaRouter,
  createChatAttachmentUploadRouter,
} from "./routes/chatAttachments";
import { linkOrphanHardwareProjects } from "../db/products";
import { backfillRequirementBriefsFromMessages } from "../db/requirementBriefs";
import {
  migrateHardwarePromptsToHardwareScope,
  refreshHardwareProjectPromptsFromBriefs,
} from "../hardware/chatFlow";
import { ensureSoftwareKnowledgeDefaults } from "../db/softwareKnowledge";
import { setRedisAvailable } from "./middleware";
import { logger } from "../logger";
import { getRedisStatus } from "../redis";
import { fatalListenHandler } from "../net/ports";

import { createAuthRouter } from "./routes/auth";
import { createChatRouter } from "./routes/chat";
import taskRoutes from "./routes/tasks";
import conversationRoutes from "./routes/conversations";
import feedbackRoutes from "./routes/feedback";
import adminRoutes from "./routes/admin";
import { startWorker as startZbitWorker } from "../zbit/jobs";
import sfAdminRoutes from "./routes/sfAdmin";
import { startSfPoller, stopSfPoller } from "../executors/sf/poller";
import { startInboxStream, stopInboxStream } from "../executors/sf/inbox";
import healthRoutes from "./routes/health";
import recommendedQuestionsRoutes from "./routes/recommendedQuestions";
import productRoutes from "./routes/products";
import productMediaRoutes from "./routes/productMedia";
import userMediaRoutes from "./routes/userMedia";
import productCoverMediaRoutes from "./routes/productCoverMedia";
import adminProductCoversRoutes from "./routes/adminProductCovers";
import productTemplateMediaRoutes from "./routes/productTemplateMedia";
import productTemplateRoutes from "./routes/productTemplates";
import firmwareTemplateRoutes from "./routes/firmwareTemplates";
import modelConfigsRoutes from "./routes/modelConfigs";
import modelPreferencesRoutes from "./routes/modelPreferences";
import {
  versionUpdateRouter,
  adminVersionUpdateRouter,
} from "./routes/versionUpdates";
import { createHardwareRouter } from "./routes/hardware";
import { createHardwareJobsRouter } from "./routes/hardwareJobs";
import { startHardwareJobWorker } from "../hardware/jobs";
import { createEdaRouter } from "./routes/eda";
import { ensureEdaTables } from "../db/edaDevices";
import { ensureEdaProjectTables } from "../db/edaProjects";
import { ensureEdaGrantTable } from "../db/edaGrants";
import { ensureEdaChatTable } from "../db/edaChat";
import { ensureEdaPlanTable } from "../db/edaPlans";
import { ensureEdaSettingsTable } from "../db/edaSettings";
import { ensureHardwareJobsTable } from "../db/hardwareJobs";
import { inspectKicadEnv } from "../hardware/kicadEnv";
import { ensureHardwareSpecPartsTable, refreshSpecPartsCache } from "../db/hardwareSpecParts";
import hardwareSpecPartsRoutes from "./routes/hardwareSpecParts";
import { createKicadPreviewRouter } from "./routes/kicadPreview";
import { createSoftwareRouter } from "./routes/software";
import { syncDatabaseComments } from "../db/connection";
import { startConnectorGateway } from "../ws/connector";
import {
  platformAdminRouter,
  platformPublicRouter,
} from "./routes/platform";
import { ensurePlatformSettings } from "../db/platformSettings";
import { ensureSmsSettings } from "../db/smsSettings";
import { ensureDocsSettings } from "../db/docsSettings";
import { requireAuth } from "./middleware";

const config = loadConfig();

interface AgentEntry {
  agent: ChatAgent;
  lastAccess: number;
}

const userAgents = new Map<number, AgentEntry>();
const MAX_AGENTS = 500;
const AGENT_IDLE_MS = 30 * 60 * 1000;

function cleanupAgents(): void {
  const now = Date.now();
  for (const [userId, entry] of userAgents) {
    if (now - entry.lastAccess > AGENT_IDLE_MS) {
      userAgents.delete(userId);
      logger.debug({ userId }, "清理空闲 agent");
    }
  }
}

async function getUserAgent(userId: number): Promise<ChatAgent> {
  const existing = userAgents.get(userId);
  if (existing) {
    existing.lastAccess = Date.now();
    return existing.agent;
  }

  if (userAgents.size >= MAX_AGENTS) {
    let oldest: { userId: number; lastAccess: number } | null = null;
    for (const [uid, entry] of userAgents) {
      if (!oldest || entry.lastAccess < oldest.lastAccess) {
        oldest = { userId: uid, lastAccess: entry.lastAccess };
      }
    }
    if (oldest) {
      userAgents.delete(oldest.userId);
      logger.debug({ userId: oldest.userId }, "LRU 驱逐 agent");
    }
  }

  const agent = await ChatAgent.create(config);
  agent.userId = userId;
  userAgents.set(userId, { agent, lastAccess: Date.now() });
  return agent;
}

export async function startServer(): Promise<{ app: express.Express; httpServer: import("http").Server }> {
  await ChatAgent.create(config);

  try {
    await ensureHardwareSettings();
    await ensureSoftwareSettings();
    await ensurePlatformSettings();
    await ensureSmsSettings();
    // 文档站 MCP 地址等配置：启动时加载，后台保存后立即刷新
    await ensureDocsSettings();
    await ensureProductTemplates();
    // 内置产品封面：建表 + 把 assets/product-covers 里新增的图播种进库
    try {
      const addedCovers = await ensureProductCoverPresets();
      if (addedCovers > 0) {
        logger.info({ count: addedCovers }, "已导入内置产品封面");
      }
    } catch (err) {
      logger.warn({ err }, "内置产品封面初始化失败（后台仍可手动上传）");
    }
    try {
      const removedTemplateMedia = await pruneOrphanTemplateMedia({ olderThanHours: 168 });
      if (removedTemplateMedia > 0) {
        logger.info({ count: removedTemplateMedia }, "清理未引用的模板图片");
      }
    } catch {
      // 模板图片清理失败不阻塞启动
    }
    try {
      // 用户选了附件但最终没发送：24 小时后清理落盘文件与元数据
      const removedAttachments = await pruneOrphanChatAttachments(24 * 60 * 60 * 1000);
      if (removedAttachments > 0) {
        logger.info({ count: removedAttachments }, "清理未发送的对话附件");
      }
    } catch {
      // 附件清理失败不阻塞启动
    }
    await linkOrphanHardwareProjects();
    await backfillRequirementBriefsFromMessages();
    await ensureHardwareJobsTable();
    const refreshedPrompts = await refreshHardwareProjectPromptsFromBriefs();
    if (refreshedPrompts > 0) {
      logger.info({ count: refreshedPrompts }, "已从关联简报更新硬件项目需求");
    }
    const scopedPrompts = await migrateHardwarePromptsToHardwareScope();
    if (scopedPrompts > 0) {
      logger.info({ count: scopedPrompts }, "硬件项目提示词已收窄为硬件范围");
    }
    await ensureSoftwareKnowledgeDefaults();
    await ensureEdaTables();
    await ensureEdaProjectTables();
    await ensureEdaGrantTable();
    await ensureEdaChatTable();
    await ensureEdaPlanTable();
    await ensureEdaSettingsTable();
    await ensureHardwareSpecPartsTable();
    await refreshSpecPartsCache();
    await startHardwareJobWorker(config);
    await syncDatabaseComments();
  } catch (err) {
    logger.warn({ err }, "初始化平台与硬件配置失败，请在管理后台检查配置");
  }

  // 硬件生成/预览需要在容器里能跑 python + kicad-cli；缺失时启动就给出明确提示，
  // 不要等用户点「开始生成」才报错（默认 node:22-alpine 镜像就没有这两样）。
  try {
    const kicadEnv = inspectKicadEnv(process.cwd());
    if (!kicadEnv.ready) {
      logger.warn(
        {
          missing: kicadEnv.missing,
          generatorDir: kicadEnv.generatorDir,
          hints: kicadEnv.hints,
        },
        "KiCad 生成环境不可用：硬件生成/预览会失败（部署见 docs/kicad-server-deployment.md）",
      );
    } else {
      logger.info(
        { python: kicadEnv.python, kicadCli: kicadEnv.kicadCli },
        "KiCad 生成环境已就绪",
      );
    }
  } catch {
    // 自检失败不阻塞启动
  }

  try {
    const redisOk = await getRedisStatus();
    setRedisAvailable(redisOk);
    logger.info({ redisAvailable: redisOk }, "Redis 状态");
  } catch {
    setRedisAvailable(false);
    logger.warn("Redis 不可用，降级到内存存储");
  }

  const app = express();

  const corsOrigins = config.corsOrigins.length > 0
    ? config.corsOrigins
    : (config.nodeEnv === "production" ? false : true);
  app.use(cors({
    origin: corsOrigins,
    exposedHeaders: ["X-Brief-Stage"],
    credentials: true,
  }));

  // 普通接口保持默认 100KB；硬件设计需要提交完整 Circuit JSON，单独放宽到 6MB；
  // 产品图片以 data URL 上传，由产品路由自己按 8MB 解析。
  const defaultJsonParser = express.json();
  const hardwareJsonParser = express.json({ limit: "6mb" });
  app.use((req, res, next) => {
    if (
      req.path === "/api/hardware" ||
      req.path.startsWith("/api/hardware/") ||
      req.path === "/api/products" ||
      req.path.startsWith("/api/products/") ||
      req.path === "/api/product-templates" ||
      req.path.startsWith("/api/product-templates/") ||
      req.path === "/api/admin/firmware-templates" ||
      req.path.startsWith("/api/admin/firmware-templates/") ||
      (req.path === "/api/chat" && req.headers["x-firmware-images"] === "1") ||
      req.path === "/api/admin/product-covers" ||
      req.path.startsWith("/api/admin/product-covers/") ||
      req.path === "/api/admin/platform" ||
      req.path.startsWith("/api/admin/platform/") ||
      // 对话附件上传吃原始字节（Content-Type 可能是 application/json 的 .json 文件），
      // 不能被 JSON 解析器提前吃掉
      req.path === "/api/chat/attachments" ||
      // 头像同样是 data URL（路由内部按 2MB 单独解析）
      req.path === "/api/auth/avatar"
    ) {
      return next();
    }
    return defaultJsonParser(req, res, next);
  });

  // 产品图片 / 模板图片都是 <img src> 直连的只读资源：不参与接口限流，也不要求登录头，
  // 因此挂在限流器与需要登录的路由之前（图片名是随机 key，不可枚举）。
  app.use("/api/products/media", productMediaRoutes);
  app.use("/api/user-media", userMediaRoutes);
  // 对话附件同样是 <img src> / 下载直连的只读资源（上传走 /api/chat/attachments）
  app.use("/api/chat-attachments", createChatAttachmentMediaRouter());
  app.use("/api/product-templates/media", productTemplateMediaRoutes);
  app.use("/api/product-covers/media", productCoverMediaRoutes);

  if (config.nodeEnv === "production") {
    const limiter = rateLimit({
      windowMs: config.rateLimitWindowMs,
      max: config.rateLimitMaxRequests,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: "请求过于频繁，请稍后再试" },
    });
    app.use(limiter);
  }

  app.use("/api/health", healthRoutes);
  app.use("/api/platform", platformPublicRouter);
  app.use("/api/admin/platform", platformAdminRouter);
  app.use("/api/auth", createAuthRouter());
  // 普通用户切换自己的对话模型 / 硬件设计模型（管理员默认模型由 /api/admin/model-configs 维护）
  app.use("/api/model-preferences", modelPreferencesRoutes);
  // 附件上传必须挂 /api/chat 之前：它吃原始字节，不能落到聊天路由的 JSON 解析里
  app.use(
    "/api/chat/attachments",
    requireAuth,
    createChatAttachmentUploadRouter(),
  );
  app.use("/api/chat", requireAuth, createChatRouter(
    (userId) => getUserAgent(userId),
    () => config
  ));
  app.use("/api/conversations", conversationRoutes);
  app.use("/api/products", productRoutes);
  app.use("/api/product-templates", productTemplateRoutes);
  app.use("/api/tasks", taskRoutes);
  app.use("/api/feedback", feedbackRoutes);
  // 单独挂载：封面上传要放宽 JSON 体积上限，且路由自带 requireAdmin
  app.use("/api/admin/product-covers", adminProductCoversRoutes);
  // SF 管理接口必须挂在 /api/admin 之前，否则会被 adminRoutes 先吃前缀
  app.use("/api/admin/sf", sfAdminRoutes);
  app.use("/api/admin/firmware-templates", firmwareTemplateRoutes);
  app.use("/api/admin", adminRoutes);
  app.use("/api/recommended-questions", recommendedQuestionsRoutes);
  app.use("/api/version-updates", versionUpdateRouter);
  app.use("/api/admin/model-configs", modelConfigsRoutes);
  app.use("/api/admin/hardware-spec-parts", hardwareSpecPartsRoutes);
  app.use("/api/admin/version-updates", adminVersionUpdateRouter);
  app.use(
    "/api/hardware",
    hardwareJsonParser,
    createHardwareJobsRouter(() => config),
    createHardwareRouter(() => config),
  );
  app.use("/api/eda", createEdaRouter());
  app.use("/api/kicad-preview", createKicadPreviewRouter(() => config));
  // 软件固件分支（产品版本 JSON）：只读状态/校验/产物下载
  app.use("/api/software", createSoftwareRouter());

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.too.large" || err?.status === 413) {
      const isHardware =
        req.path === "/api/hardware" || req.path.startsWith("/api/hardware/");
      return res.status(413).json({
        error: isHardware
          ? "设计数据过大，超过服务端 6MB 请求上限。请减少板子复杂度，或联系管理员调整限制。"
          : "请求体过大，请减少提交内容",
      });
    }
    if (err?.type === "entity.parse.failed") {
      return res.status(400).json({ error: "请求 JSON 格式无效" });
    }
    logger.error({ err }, "未处理的请求错误");
    return res.status(500).json({ error: "服务器内部错误" });
  });

  const port = parseInt(process.env.WEB_PORT || "3000", 10);
  const server = app.listen(port, () => {
    server.once("close",startZbitWorker());
    logger.info({ port }, "Web 服务已启动");
  });
  server.on(
    "error",
    fatalListenHandler({ port, label: "Web 服务", env: "WEB_PORT" })
  );

  const connectorHttpServer = startConnectorGateway(config.connectorWsPort);

  // SF 执行后端：开关关闭时内部立即返回，不产生任何网络或定时器
  startSfPoller();
  // 集成收件箱流（一把 sfp_ 覆盖本集成全部客户；SF_INBOX_ENABLED=0 时不连）
  startInboxStream();

  // 重启不代表其他实例的任务已终止。按最后活动时间回收，已关联 SF 的任务由轮询器负责。
  const sweepStaleTasks = async () => {
    try {
      const count = await timeoutStaleTasks(config.taskTimeoutMs);
      if (count) logger.warn({ count }, "回收超时任务");
      // 即使本轮没有新超时，也要补偿之前失败的简报写入。
      const synced = await syncTerminalBriefExecutions();
      if (synced) logger.info({ synced }, "同步任务终态到简报");
    } catch (err) {
      logger.error({ err }, "任务回收或简报同步失败");
    }
  };
  void sweepStaleTasks();

  let pruning = false;
  const pruneLogs = () => {
    if (pruning) return;
    pruning = true;
    return pruneInteractionLogs(config.interactionLogRetentionDays, config.interactionLogMaxRows)
      .then((count) => {
        if (count > 0) logger.info({ count }, "清理过期交互日志");
      })
      .catch((err) => logger.error({ err: err instanceof Error ? err.message : err }, "交互日志清理失败"))
      .finally(() => { pruning = false; });
  };

  void pruneLogs();

  const agentCleanupInterval = setInterval(cleanupAgents, 5 * 60 * 1000);
  agentCleanupInterval.unref();

  const staleTaskInterval = setInterval(sweepStaleTasks, 5 * 60 * 1000);
  staleTaskInterval.unref();

  const interactionLogInterval = setInterval(pruneLogs, 20 * 60 * 1000);
  interactionLogInterval.unref();

  let shuttingDown = false;

  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "正在优雅关闭...");

    clearInterval(agentCleanupInterval);
    clearInterval(staleTaskInterval);
    clearInterval(interactionLogInterval);
    stopSfPoller();
    stopInboxStream();

    server.close(() => {
      logger.info("HTTP 服务已关闭");
    });
    connectorHttpServer.close(() => {
      logger.info("连接器网关已关闭");
    });

    setTimeout(() => {
      logger.warn("强制退出");
      process.exit(1);
    }, 10000).unref();
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return { app, httpServer: server };
}
