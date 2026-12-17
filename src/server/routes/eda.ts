// EDA device APIs: pairing, device list, revocation, and a read-only RPC proxy.
//
// /devices/claim is the only public endpoint: it exchanges a one-time pairing
// code for a device token. Everything else requires a normal user session.

import { Router } from "express";
import rateLimit from "express-rate-limit";
import fs from "node:fs/promises";
import path from "node:path";
import { ChatOpenAI } from "@langchain/openai";
import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { requireAuth } from "../middleware";
import {
  ensureModelConfigs,
  getEnabledModelConfigsSync,
  resolveModelConfigForUser,
} from "../../db/modelConfigs";
import { streamChat } from "../services/chatService";
import { buildProjectSystemPrompt, buildProjectTools } from "../../eda/tools";
import type { EdaProjection } from "../../eda/tools";
import { buildDrcAdvice } from "../../eda/drcAdvisor";
import { searchParts } from "../../eda/vendors/huaqiu/parts";
import {
  addEdaChatMessage,
  clearEdaChatMessages,
  listEdaChatMessages,
} from "../../db/edaChat";
import { addEdaChatUsage, countEdaChatsToday } from "../../db/edaChatUsage";
import { getEdaChatSettings } from "../../db/edaSettings";
import {
  deleteEdaGrants,
  ensureGrant,
  hasGrant,
  listGrants,
  setGrant,
} from "../../db/edaGrants";
import {
  claimPairing,
  createPairing,
  deleteRevokedDevice,
  getDevice,
  listDevices,
  revokeDevice,
} from "../../db/edaDevices";
import {
  deleteEdaProject,
  getEdaProject,
  listEdaProjects,
  setEdaProjectProduct,
  setEdaProjectAutoApply,
  upsertEdaProject,
} from "../../db/edaProjects";
import { getProduct } from "../../db/products";
import {
  createEdaPlan,
  deleteEdaPlans,
  getEdaPlan,
  markPlanApplied,
  markPlanFailed,
} from "../../db/edaPlans";
import {
  ConnectorGatewayError,
  closeDeviceConnection,
  isDeviceOnline,
  requestDevice,
} from "../../ws/connector";
import { logger } from "../../logger";

// P0: only read methods. Writes arrive with the P2 confirmation flow.
const READ_METHODS = new Set([
  "probe",
  "pcb.state",
  "pcb.selection",
  "schematic.state",
  "project.list",
]);

function text(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function rpcStatus(err: unknown): number {
  if (err instanceof ConnectorGatewayError) {
    switch (err.code) {
      case "DEVICE_OFFLINE":
        return 409;
      case "PERMISSION_DENIED":
        return 403;
      case "DEADLINE_EXCEEDED":
        return 504;
      default:
        return 400;
    }
  }
  return 500;
}

function parseProjection(row: { projection_json: string | null }): EdaProjection | null {
  if (!row.projection_json) return null;
  try {
    return JSON.parse(row.projection_json) as EdaProjection;
  } catch {
    return null;
  }
}

export function createEdaRouter(): Router {
  const router = Router();

  // Pairing codes are short and typed by humans; throttle guessing.
  const claimLimiter = rateLimit({
    windowMs: 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "尝试过于频繁，请稍后再试" },
  });

  // Public: connector exchanges a pairing code for a long-lived device token.
  router.post("/devices/claim", claimLimiter, async (req, res) => {
    try {
      const code = text(req.body?.code, 16).toUpperCase();
      if (!code) return res.status(400).json({ error: "请填写配对码" });

      const claimed = await claimPairing(code, {
        name: text(req.body?.name, 120) || undefined,
        platform: text(req.body?.platform, 40) || undefined,
        kicadVersion: text(req.body?.kicadVersion, 40) || undefined,
        connectorVersion: text(req.body?.connectorVersion, 20) || undefined,
      });

      if (!claimed) {
        return res.status(400).json({ error: "配对码无效、已使用或已过期" });
      }

      logger.info(
        { deviceId: claimed.device.id, userId: claimed.device.user_id },
        "KiCad 连接器配对成功",
      );

      // The plaintext token is returned exactly once.
      res.json({
        deviceId: claimed.device.id,
        name: claimed.device.name,
        token: claimed.token,
      });
    } catch (err) {
      logger.error({ err }, "连接器配对失败");
      res.status(500).json({ error: "配对失败，请稍后再试" });
    }
  });

  // Public: packaged connector checks for updates and downloads them.
  const releaseDir = path.join(process.cwd(), "data", "connector");

  router.get("/connector/latest", async (_req, res) => {
    try {
      const raw = await fs.readFile(path.join(releaseDir, "release.json"), "utf8");
      // 兼容 Windows 编辑器/PowerShell 写入的 UTF-8 BOM
      res.json(JSON.parse(raw.replace(/^\uFEFF/, "")));
    } catch {
      res.status(404).json({ error: "尚未发布连接器版本" });
    }
  });

  router.get("/connector/download/:file", async (req, res) => {
    const name = String(req.params.file || "");
    if (!/^[A-Za-z0-9._-]+\.zip$/.test(name)) {
      return res.status(400).json({ error: "文件名无效" });
    }

    try {
      await fs.access(path.join(releaseDir, name));
    } catch {
      return res.status(404).json({ error: "安装包不存在" });
    }

    res.download(path.join(releaseDir, name), name);
  });

  router.use(requireAuth);

  router.get("/models", async (req, res) => {
    const session = (req as any)._session;
    await ensureModelConfigs();
    const configs = getEnabledModelConfigsSync();
    // 用户自选的工程问答模型优先；没有自选时用后台场景默认模型
    const fallback = await resolveModelConfigForUser(session.userId, "eda");
    const defaultModelId =
      fallback && configs.some((config) => config.id === fallback.id)
        ? fallback.id
        : configs[0]?.id ?? null;
    res.json({
      models: configs.map((config) => ({
        id: config.id,
        displayName: config.displayName,
        modelName: config.modelName,
        isDefault: config.id === defaultModelId,
      })),
      defaultModelId,
    });
  });

  // Create a short-lived pairing code shown in the web UI.
  router.post("/devices/pair", async (req, res) => {
    try {
      const session = (req as any)._session;
      const name = text(req.body?.name, 120) || "我的 KiCad";
      const { code, expiresAt } = await createPairing(session.userId, name);
      res.json({ code, expiresAt });
    } catch (err) {
      logger.error({ err }, "创建配对码失败");
      res.status(500).json({ error: "创建配对码失败" });
    }
  });

  router.get("/devices", async (req, res) => {
    try {
      const session = (req as any)._session;
      const devices = await listDevices(session.userId);
      res.json({
        devices: devices.map((device) => ({
          id: device.id,
          name: device.name,
          platform: device.platform,
          kicadVersion: device.kicad_version,
          connectorVersion: device.connector_version,
          status: device.status,
          online: device.status === "active" && isDeviceOnline(device.id),
          lastSeenAt: device.last_seen_at,
          createdAt: device.created_at,
        })),
      });
    } catch (err) {
      logger.error({ err }, "读取设备列表失败");
      res.status(500).json({ error: "读取设备列表失败" });
    }
  });

  router.delete("/devices/:id", async (req, res) => {
    try {
      const session = (req as any)._session;
      const device = await getDevice(session.userId, req.params.id);
      if (!device) return res.status(404).json({ error: "设备不存在" });

      await revokeDevice(session.userId, device.id);
      closeDeviceConnection(device.id);
      res.json({ ok: true });
    } catch (err) {
      logger.error({ err }, "吊销设备失败");
      res.status(500).json({ error: "吊销设备失败" });
    }
  });

  router.delete("/devices/:id/permanent", async (req, res) => {
    try {
      const session = (req as any)._session;
      const device = await getDevice(session.userId, req.params.id);
      if (!device) return res.status(404).json({ error: "设备不存在" });
      if (device.status !== "revoked") {
        return res.status(409).json({ error: "请先吊销设备，再永久删除" });
      }

      const projects = await listEdaProjects(session.userId, device.id);
      for (const project of projects) {
        await deleteEdaGrants(project.id);
        await deleteEdaPlans(project.id);
        await clearEdaChatMessages(project.id, session.userId);
        await deleteEdaProject(session.userId, project.id);
      }

      const deleted = await deleteRevokedDevice(session.userId, device.id);
      if (!deleted) return res.status(404).json({ error: "设备不存在" });

      closeDeviceConnection(device.id);
      res.json({ ok: true, deletedProjects: projects.length });
    } catch (err) {
      logger.error({ err }, "删除设备失败");
      res.status(500).json({ error: "删除设备失败" });
    }
  });

  // Read-only proxy used by the UI ("test connection") and, later, by tools.
  router.post("/devices/:id/rpc", async (req, res) => {
    const session = (req as any)._session;
    const method = text(req.body?.method, 64);

    if (!READ_METHODS.has(method)) {
      return res.status(400).json({ error: `P0 只允许只读方法：${[...READ_METHODS].join(", ")}` });
    }

    try {
      const device = await getDevice(session.userId, req.params.id);
      if (!device) return res.status(404).json({ error: "设备不存在" });

      const data = await requestDevice(
        session.userId,
        device.id,
        method,
        (req.body?.params as Record<string, unknown>) ?? {},
      );
      res.json({ ok: true, data });
    } catch (err) {
      const message = err instanceof Error ? err.message : "设备调用失败";
      res.status(rpcStatus(err)).json({ error: message });
    }
  });

  // ---- P1: local projects -------------------------------------------------

  async function ownedDevice(userId: number, deviceId: string) {
    if (!deviceId) return null;
    const device = await getDevice(userId, deviceId);
    if (!device || device.status !== "active") return null;
    return device;
  }

  function projectSummary(row: {
    id: string;
    name: string;
    device_id: string;
    product_id?: number | null;
    auto_apply?: number | null;
    path_hash: string;
    kicad_version: string | null;
    sheet_count: number;
    component_count: number;
    net_count: number;
    last_opened_at: string | null;
    created_at: string;
  }) {
    return {
      id: row.id,
      name: row.name,
      deviceId: row.device_id,
      productId: row.product_id ?? null,
      autoApply: Boolean(row.auto_apply),
      kicadVersion: row.kicad_version,
      counts: {
        sheets: row.sheet_count,
        components: row.component_count,
        nets: row.net_count,
      },
      lastOpenedAt: row.last_opened_at,
      createdAt: row.created_at,
    };
  }

  // List projects on the device (hashed names only, no paths).
  router.get("/devices/:id/projects", async (req, res) => {
    const session = (req as any)._session;
    try {
      const device = await ownedDevice(session.userId, req.params.id);
      if (!device) return res.status(404).json({ error: "设备不存在或已吊销" });

      const data = (await requestDevice(
        session.userId,
        device.id,
        "project.list",
        {},
        30000,
      )) as { count?: number; projects?: unknown[] };

      res.json({ count: data?.count ?? 0, projects: data?.projects ?? [] });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "读取工程列表失败",
      });
    }
  });

  async function openAndStore(
    userId: number,
    deviceId: string,
    pathHash: string,
    productId?: number,
  ) {
    const device = await ownedDevice(userId, deviceId);
    if (!device) {
      throw new ConnectorGatewayError("PERMISSION_DENIED", "设备不存在或已吊销");
    }

    const opened = (await requestDevice(
      userId,
      device.id,
      "project.open",
      { pathHash },
      200000,
    )) as {
      pathHash?: string;
      name?: string;
      projection?: Record<string, unknown>;
    };

    if (!opened?.projection) {
      throw new ConnectorGatewayError("INVALID_ARGUMENT", "设备没有返回工程投影");
    }

    const row = await upsertEdaProject(userId, {
      deviceId: device.id,
      pathHash: opened.pathHash || pathHash,
      name: opened.name || "未命名工程",
      kicadVersion: device.kicad_version,
      projection: opened.projection as any,
      productId: productId ?? null,
    });

    await ensureGrant(row.id, userId, "projection");

    return { row, projection: opened.projection };
  }

  router.post("/projects/import", async (req, res) => {
    const session = (req as any)._session;
    const deviceId = text(req.body?.deviceId, 32);
    const pathHash = text(req.body?.pathHash, 64);
    if (!deviceId || !pathHash) {
      return res.status(400).json({ error: "缺少 deviceId 或 pathHash" });
    }

    const productIdRaw = Number(req.body?.productId);
    const productId = Number.isFinite(productIdRaw) && productIdRaw > 0 ? productIdRaw : undefined;
    if (productId) {
      const product = await getProduct(session.userId, productId);
      if (!product) return res.status(404).json({ error: "产品不存在" });
      if (product.status === "archived") {
        return res.status(409).json({ error: "产品已归档，仅支持查看，不能导入或关联工程" });
      }
    }

    try {
      const { row, projection } = await openAndStore(
        session.userId,
        deviceId,
        pathHash,
        productId,
      );
      res.json({ project: projectSummary(row), projection });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "导入工程失败",
      });
    }
  });

  router.get("/projects", async (req, res) => {
    const session = (req as any)._session;
    try {
      const deviceId = req.query.deviceId ? String(req.query.deviceId) : undefined;
      const rows = await listEdaProjects(session.userId, deviceId);
      res.json({ projects: rows.map(projectSummary) });
    } catch (err) {
      res.status(500).json({ error: "读取工程失败" });
    }
  });

  router.patch("/projects/:id/product", async (req, res) => {
    const session = (req as any)._session;
    const productIdRaw = Number(req.body?.productId);
    const productId =
      Number.isFinite(productIdRaw) && productIdRaw > 0 ? productIdRaw : null;

    if (productId) {
      const product = await getProduct(session.userId, productId);
      if (!product) return res.status(404).json({ error: "产品不存在" });
      if (product.status === "archived") {
        return res.status(409).json({ error: "产品已归档，仅支持查看，不能导入或关联工程" });
      }
    }

    const ok = await setEdaProjectProduct(session.userId, req.params.id, productId);
    if (!ok) return res.status(404).json({ error: "工程不存在" });
    res.json({ ok: true, productId });
  });

  router.patch("/projects/:id/auto-apply", async (req, res) => {
    const session = (req as any)._session;
    const autoApply = Boolean(req.body?.autoApply);
    const ok = await setEdaProjectAutoApply(
      session.userId,
      req.params.id,
      autoApply,
    );
    if (!ok) return res.status(404).json({ error: "工程不存在" });
    res.json({ ok: true, autoApply });
  });

  router.get("/projects/:id", async (req, res) => {
    const session = (req as any)._session;
    try {
      const row = await getEdaProject(session.userId, req.params.id);
      if (!row) return res.status(404).json({ error: "工程不存在" });

      let projection: unknown = null;
      try {
        projection = row.projection_json ? JSON.parse(row.projection_json) : null;
      } catch {
        projection = null;
      }

      res.json({ project: projectSummary(row), projection });
    } catch (err) {
      res.status(500).json({ error: "读取工程失败" });
    }
  });

  router.post("/projects/:id/open-in-kicad", async (req, res) => {
    const session = (req as any)._session;
    try {
      const row = await getEdaProject(session.userId, req.params.id);
      if (!row) return res.status(404).json({ error: "工程不存在" });

      await requestDevice(
        session.userId,
        row.device_id,
        "project.open_in_kicad",
        { pathHash: row.path_hash },
        30000,
      );
      res.json({ ok: true });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "在 KiCad 中打开失败",
      });
    }
  });

  router.post("/projects/:id/refresh", async (req, res) => {
    const session = (req as any)._session;
    try {
      const row = await getEdaProject(session.userId, req.params.id);
      if (!row) return res.status(404).json({ error: "工程不存在" });

      const { row: updated, projection } = await openAndStore(
        session.userId,
        row.device_id,
        row.path_hash,
      );
      res.json({ project: projectSummary(updated), projection });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "刷新工程失败",
      });
    }
  });

  router.post("/projects/:id/erc", async (req, res) => {
    const session = (req as any)._session;
    try {
      const row = await getEdaProject(session.userId, req.params.id);
      if (!row) return res.status(404).json({ error: "工程不存在" });

      const result = await requestDevice(
        session.userId,
        row.device_id,
        "project.erc",
        { pathHash: row.path_hash },
        300000,
      );
      res.json({ result });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "ERC 执行失败",
      });
    }
  });

  router.post("/projects/:id/drc", async (req, res) => {
    const session = (req as any)._session;
    try {
      const row = await getEdaProject(session.userId, req.params.id);
      if (!row) return res.status(404).json({ error: "工程不存在" });

      const result = (await requestDevice(
        session.userId,
        row.device_id,
        "project.drc",
        { pathHash: row.path_hash },
        360000,
      )) as any;
      res.json({
        result: { ...result, advice: buildDrcAdvice(result?.violations) },
      });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "DRC 执行失败",
      });
    }
  });

  router.get("/parts/search", async (req, res) => {    try {
      const query = text(req.query.q, 200);
      if (!query) return res.status(400).json({ error: "请填写搜索关键词" });

      const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 20);
      const result = await searchParts(query, { limit });
      res.json(result);
    } catch (err) {
      logger.warn({ err }, "器件搜索失败");
      res.status(502).json({
        error: err instanceof Error ? err.message : "器件搜索失败，请稍后再试",
      });
    }
  });

  // Suggest real MPNs for BOM lines (does not modify the design).
  router.post("/projects/:id/bom/complete", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });

      const projection = parseProjection(project);
      if (!projection) return res.status(409).json({ error: "工程投影为空，请先刷新工程" });

      const lines = Array.isArray(projection.bom) ? projection.bom : [];
      const targets = lines.slice(0, 8);
      const results = [];

      for (const line of targets) {
        const query = [line.value, (line.footprint || "").split(":").pop()]
          .filter(Boolean)
          .join(" ");

        try {
          const found = await searchParts(query, { limit: 3 });
          results.push({
            value: line.value,
            footprint: line.footprint,
            qty: line.qty,
            refs: line.refs,
            query,
            candidates: found.parts,
          });
        } catch (err) {
          results.push({
            value: line.value,
            footprint: line.footprint,
            qty: line.qty,
            refs: line.refs,
            query,
            candidates: [],
            error: err instanceof Error ? err.message : "搜索失败",
          });
        }
      }

      res.json({ lines: results, truncated: lines.length > targets.length });
    } catch (err) {
      logger.warn({ err }, "BOM 补全失败");
      res.status(500).json({ error: "BOM 补全失败" });
    }
  });

  router.delete("/projects/:id", async (req, res) => {
    const session = (req as any)._session;
    try {
      const ok = await deleteEdaProject(session.userId, req.params.id);
      if (!ok) return res.status(404).json({ error: "工程不存在" });
      await deleteEdaGrants(req.params.id);
      await deleteEdaPlans(req.params.id);
      await clearEdaChatMessages(req.params.id, session.userId);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: "删除工程失败" });
    }
  });

  // ---- P1: grants + project chat -----------------------------------------

  router.get("/projects/:id/grants", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });
      res.json({ scopes: await listGrants(project.id, session.userId) });
    } catch {
      res.status(500).json({ error: "读取授权失败" });
    }
  });

  router.put("/projects/:id/grants", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });

      for (const scope of ["files", "write"] as const) {
        const value = req.body?.[scope];
        if (typeof value === "boolean") {
          await setGrant(project.id, session.userId, scope, value);
        }
      }
      res.json({ scopes: await listGrants(project.id, session.userId) });
    } catch {
      res.status(500).json({ error: "更新授权失败" });
    }
  });

  router.get("/projects/:id/messages", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });

      const rows = await listEdaChatMessages(project.id, 100);
      res.json({
        messages: rows.map((row) => ({
          id: row.id,
          role: row.role,
          content: row.content,
          createdAt: row.created_at,
        })),
      });
    } catch {
      res.status(500).json({ error: "读取对话失败" });
    }
  });

  router.post("/projects/:id/chat", async (req, res) => {
    const session = (req as any)._session;

    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });

      if (!(await hasGrant(project.id, session.userId, "projection"))) {
        return res.status(403).json({ error: "该工程未授权读取投影，请重新导入" });
      }

      const projection = parseProjection(project);
      if (!projection) {
        return res.status(409).json({ error: "工程投影为空，请先刷新工程" });
      }

      const message = text(req.body?.message, 4000);
      if (!message) return res.status(400).json({ error: "消息不能为空" });

      const requestedModelId = Number(req.body?.modelConfigId);
      await ensureModelConfigs();
      const enabledModels = getEnabledModelConfigsSync();
      const requestedModel = Number.isInteger(requestedModelId) && requestedModelId > 0
        ? enabledModels.find((config) => config.id === requestedModelId) ?? null
        : null;
      if (Number.isInteger(requestedModelId) && requestedModelId > 0 && !requestedModel) {
        return res.status(400).json({ error: "所选模型不可用，请刷新模型列表后重试" });
      }
      const modelConfig =
        requestedModel ?? (await resolveModelConfigForUser(session.userId, "eda"));
      if (!modelConfig || !modelConfig.apiKey) {
        return res.status(503).json({
          error: "没有可用的模型，请在管理后台 → 平台配置 → 模型配置中配置 API Key",
        });
      }

      const chatSettings = await getEdaChatSettings();
      if (chatSettings.dailyChatLimit > 0) {
        const used = await countEdaChatsToday(session.userId);
        if (used >= chatSettings.dailyChatLimit) {
          return res.status(429).json({
            error: `今日工程问答次数已达上限（${chatSettings.dailyChatLimit} 次），请明天再试`,
          });
        }
      }
      const startedAt = Date.now();
      let usageInput = 0;
      let usageOutput = 0;
      let usageTotal = 0;
      let usageSeen = false;

      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");

      let clientClosed = false;
      res.on("close", () => {
        clientClosed = true;
      });

      const write = (payload: unknown) => {
        if (clientClosed || res.writableEnded) return;
        try {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        } catch {
          // client went away
        }
      };
      const end = () => {
        if (clientClosed || res.writableEnded) return;
        try {
          res.write("data: [DONE]\n\n");
          res.end();
        } catch {
          // ignore
        }
      };

      const historyRows = await listEdaChatMessages(project.id, 20);
      const history = historyRows
        .filter((row) => row.role === "human" || row.role === "ai")
        .map((row) =>
          row.role === "human" ? new HumanMessage(row.content) : new AIMessage(row.content),
        );

      await addEdaChatMessage(project.id, session.userId, "human", message);

      const model = new ChatOpenAI(modelConfig.modelName, {
        apiKey: modelConfig.apiKey,
        temperature: modelConfig.temperature,
        timeout: 120_000,
        ...(modelConfig.baseURL ? { configuration: { baseURL: modelConfig.baseURL } } : {}),
      });

      const proposePlan = async (
        ops: Array<Record<string, unknown>>,
        channel: "schematic" | "pcb" = "schematic",
      ) => {
        if (!(await hasGrant(project.id, session.userId, "write"))) {
          throw new Error("未开启该工程的写权限，请在工程详情页启用修改");
        }

        const planned = (await requestDevice(
          session.userId,
          project.device_id,
          channel === "pcb" ? "pcb.plan_ops" : "project.plan_ops",
          { pathHash: project.path_hash, ops },
          120000,
        )) as any;

        if (!planned?.diff?.length) {
          throw new Error("没有需要修改的内容");
        }

        const row = await createEdaPlan(
          session.userId,
          project.id,
          ops,
          planned.diff,
          planned.revision ?? null,
          channel,
        );

        write({
          plan: {
            planId: row.id,
            channel,
            diff: planned.diff,
            warnings: planned.warnings ?? [],
            expiresAt: row.expires_at,
          },
        });

        return {
          planId: row.id,
          diff: planned.diff,
          warnings: planned.warnings ?? [],
        };
      };

      const planDrcFix = async (targetWidthMm?: number) => {
        if (!(await hasGrant(project.id, session.userId, "write"))) {
          throw new Error("未开启该工程的写权限，请在工程详情页启用修改");
        }

        const { row, planned } = await buildDrcFixPlan(session.userId, project, targetWidthMm);
        write({
          plan: {
            planId: row.id,
            channel: "pcb",
            diff: planned.diff,
            warnings: [],
            expiresAt: row.expires_at,
          },
        });

        return { planId: row.id, diff: planned.diff };
      };

      const tools = buildProjectTools({
        userId: session.userId,
        project,
        projection,
        proposePlan,
        planDrcFix,
      });

      let full = "";
      const result = await streamChat(
        {
          model,
          systemPrompt: buildProjectSystemPrompt({
            userId: session.userId,
            project,
            projection,
          }),
          maxHistoryTokens: 12000,
          history,
          input: message,
          userId: session.userId,
          conversationId: null,
          tools,
        },
        {
          onText: (chunk) => {
            full += chunk;
            write({ text: chunk });
          },
          onToolCall: (names) => {
            write({ tool: names });
          },
          onUsage: (usage) => {
            const input = Number(
              usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? 0,
            );
            const output = Number(
              usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens ?? 0,
            );
            const total = Number(usage.total_tokens ?? usage.totalTokens ?? 0);
            if (
              Number.isFinite(input) ||
              Number.isFinite(output) ||
              Number.isFinite(total)
            ) {
              usageSeen = true;
            }
            if (Number.isFinite(input)) usageInput += input;
            if (Number.isFinite(output)) usageOutput += output;
            if (Number.isFinite(total)) usageTotal += total;
          },
        },
      );

      const answer = result.fullContent || full;
      if (answer) {
        await addEdaChatMessage(project.id, session.userId, "ai", answer);
      }
      const totalTokens = usageTotal || usageInput + usageOutput || null;
      await addEdaChatUsage({
        projectId: project.id,
        userId: session.userId,
        model: modelConfig.modelName,
        inputTokens: usageSeen ? usageInput : null,
        outputTokens: usageSeen ? usageOutput : null,
        totalTokens: usageSeen ? totalTokens : null,
        durationMs: Date.now() - startedAt,
      }).catch((err) => logger.warn({ err }, "记录工程问答用量失败"));
      end();
    } catch (err) {
      logger.error({ err }, "工程对话失败");
      try {
        if (!res.headersSent) {
          res.status(500).json({ error: "工程对话失败" });
          return;
        }
        res.write(`data: ${JSON.stringify({ error: "工程对话失败，请稍后重试" })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      } catch {
        // ignore
      }
    }
  });

  // ---- P2: reversible edits (plans, apply, backups) -----------------------

  async function requireWrite(userId: number, project: { id: string }): Promise<void> {
    if (!(await hasGrant(project.id, userId, "write"))) {
      throw new ConnectorGatewayError("PERMISSION_DENIED", "未开启该工程的写权限");
    }
  }

  /**
   * Runs DRC and turns `track_width` violations into a frozen width-fix plan.
   * Only width violations are auto-fixable; everything else stays manual.
   */
  async function buildDrcFixPlan(
    userId: number,
    project: { id: string; device_id: string; path_hash: string },
    targetWidthMm?: number,
  ): Promise<{ row: any; planned: any; width: number }> {
    const drc = (await requestDevice(
      userId,
      project.device_id,
      "project.drc",
      { pathHash: project.path_hash },
      300000,
    )) as any;

    const ids = new Set<string>();
    for (const violation of drc?.violations ?? []) {
      if (violation.type !== "track_width") continue;
      for (const item of violation.items ?? []) {
        if (item?.uuid) ids.add(String(item.uuid));
      }
    }

    if (!ids.size) {
      throw new ConnectorGatewayError("INVALID_ARGUMENT", "没有线宽类 DRC 问题");
    }

    let width = targetWidthMm;
    if (typeof width !== "number") {
      const rules = (await requestDevice(
        userId,
        project.device_id,
        "pcb.design_rules",
        { pathHash: project.path_hash },
        30000,
      )) as any;
      width = Number(rules?.minTrackWidthMm);
    }
    if (!Number.isFinite(width) || width <= 0) width = 0.2;
    if (!(width >= 0.05 && width <= 5)) {
      throw new ConnectorGatewayError("INVALID_ARGUMENT", "目标线宽需在 0.05–5 mm");
    }

    const ops = [{ op: "set_track_width", ids: [...ids], widthMm: width }];
    const planned = (await requestDevice(
      userId,
      project.device_id,
      "pcb.plan_ops",
      { pathHash: project.path_hash, ops },
      120000,
    )) as any;

    if (!planned?.diff?.length) {
      throw new ConnectorGatewayError("INVALID_ARGUMENT", "修复计划没有产生差异");
    }

    const row = await createEdaPlan(
      userId,
      project.id,
      ops,
      planned.diff,
      planned.revision ?? null,
      "pcb",
    );

    return { row, planned, width };
  }

  function validOps(ops: unknown): ops is Array<Record<string, unknown>> {
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 20) return false;
    return ops.every((op: any) => {
      if (!op || typeof op !== "object") return false;
      if (!["set_value", "set_field"].includes(op.op)) return false;
      const hasRefs = Array.isArray(op.refs) && op.refs.length > 0 && op.refs.length <= 100;
      const hasFootprint = typeof op.footprint === "string" && op.footprint.length > 0;
      if (!hasRefs && !hasFootprint) return false;
      if (typeof op.value !== "string" || op.value.length > 200) return false;
      if (op.op === "set_field" && (typeof op.field !== "string" || !op.field)) return false;
      return true;
    });
  }

  function validPcbOps(ops: unknown): ops is Array<Record<string, unknown>> {
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 20) return false;
    return ops.every((op: any) => {
      if (!op || typeof op !== "object") return false;
      if (op.op === "set_track_width") {
        const validScope =
          op.scope === "net"
            ? typeof op.net === "string" && op.net.length > 0
            : op.scope === "netclass"
              ? typeof op.netclass === "string" && op.netclass.length > 0
              : op.scope === "selected";
        return typeof op.widthMm === "number" && op.widthMm > 0 && validScope;
      }
      if (op.op === "move_footprint") {
        return typeof op.ref === "string" && op.ref.length > 0;
      }
      if (op.op === "rotate_footprint") {
        return typeof op.ref === "string" && typeof op.angleDeg === "number";
      }
      if (op.op === "delete_items") {
        return op.scope === "selected" || (Array.isArray(op.ids) && op.ids.length > 0);
      }
      if (op.op === "refill_zones") return true;
      return false;
    });
  }

  router.post("/projects/:id/plans", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });
      await requireWrite(session.userId, project);

      const channel = req.body?.channel === "pcb" ? "pcb" : "schematic";
      const ops = req.body?.ops;
      const valid = channel === "pcb" ? validPcbOps(ops) : validOps(ops);
      if (!valid) {
        return res.status(400).json({
          error:
            channel === "pcb"
              ? "PCB ops 无效：支持 set_track_width / move_footprint / rotate_footprint"
              : "ops 无效：仅支持 set_value / set_field，refs 1–100 个，最多 20 条",
        });
      }

      const planned = (await requestDevice(
        session.userId,
        project.device_id,
        channel === "pcb" ? "pcb.plan_ops" : "project.plan_ops",
        { pathHash: project.path_hash, ops },
        120000,
      )) as any;

      if (!planned?.diff?.length) {
        return res.status(400).json({ error: "没有需要修改的内容", warnings: planned?.warnings ?? [] });
      }

      const storedOps =
        channel === "pcb" && Array.isArray(planned?.resolvedOps) && planned.resolvedOps.length
          ? planned.resolvedOps
          : ops;

      const row = await createEdaPlan(
        session.userId,
        project.id,
        storedOps,
        planned.diff,
        planned.revision ?? null,
        channel,
      );

      res.json({
        planId: row.id,
        channel,
        revision: row.revision,
        diff: planned.diff,
        warnings: planned.warnings ?? [],
        expiresAt: row.expires_at,
      });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "生成修改计划失败",
      });
    }
  });

  router.post("/projects/:id/drc-fix", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });
      await requireWrite(session.userId, project);

      const targetWidthMm =
        typeof req.body?.targetWidthMm === "number" ? req.body.targetWidthMm : undefined;
      const { row, planned, width } = await buildDrcFixPlan(
        session.userId,
        project,
        targetWidthMm,
      );

      res.json({
        planId: row.id,
        channel: "pcb",
        targetWidthMm: width,
        diff: planned.diff,
        expiresAt: row.expires_at,
      });
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "生成 DRC 修复计划失败",
      });
    }
  });

  router.post("/projects/:id/plans/:planId/apply", async (req, res) => {
    const session = (req as any)._session;
    let planId: string | null = null;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });
      await requireWrite(session.userId, project);

      const plan = await getEdaPlan(session.userId, project.id, req.params.planId);
      if (!plan) return res.status(404).json({ error: "修改计划不存在" });
      planId = plan.id;

      // failed 计划允许重试：上一次失败已经由连接器回滚并恢复备份
      if (plan.status !== "proposed" && plan.status !== "failed") {
        return res.status(409).json({ error: `计划状态为 ${plan.status}，不能重复执行` });
      }
      if (new Date(String(plan.expires_at).replace(" ", "T")).getTime() < Date.now()) {
        return res.status(409).json({ error: "计划已过期，请重新预览" });
      }

      const ops =
        typeof plan.ops_json === "string" ? JSON.parse(plan.ops_json) : plan.ops_json;
      const result = (await requestDevice(
        session.userId,
        project.device_id,
        plan.channel === "pcb" ? "pcb.apply_ops" : "project.apply_ops",
        {
          pathHash: project.path_hash,
          ops,
          revision: plan.revision,
          confirmed: true,
        },
        180000,
      )) as any;

      await markPlanApplied(plan.id, result?.backupId ?? null, result);

      // The stored snapshot is now stale; re-read the project so the UI and
      // subsequent answers see the new values.
      try {
        await openAndStore(session.userId, project.device_id, project.path_hash);
      } catch (refreshErr) {
        logger.warn({ err: refreshErr }, "修改后刷新工程投影失败");
      }

      const summary = {
        changed: Array.isArray(result?.diff) ? result.diff.length : 0,
        drcAdded: result?.verification?.drc?.addedCount ?? null,
        drcRemoved: result?.verification?.drc?.removedCount ?? null,
      };

      res.json({ ...result, channel: plan.channel, summary });
    } catch (err) {
      if (planId) {
        await markPlanFailed(planId, {
          error: err instanceof Error ? err.message : String(err),
        }).catch(() => {});
      }
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "执行修改失败",
      });
    }
  });

  router.post("/projects/:id/backups/:backupId/restore", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });
      await requireWrite(session.userId, project);

      const channel = req.body?.channel === "pcb" ? "pcb" : "schematic";
      const result = await requestDevice(
        session.userId,
        project.device_id,
        channel === "pcb" ? "pcb.restore" : "project.restore",
        { pathHash: project.path_hash, backupId: req.params.backupId, confirmed: true },
        120000,
      );

      try {
        await openAndStore(session.userId, project.device_id, project.path_hash);
      } catch (refreshErr) {
        logger.warn({ err: refreshErr }, "回滚后刷新工程投影失败");
      }

      res.json(result);
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "回滚失败",
      });
    }
  });

  router.get("/projects/:id/backups", async (req, res) => {
    const session = (req as any)._session;
    try {
      const project = await getEdaProject(session.userId, req.params.id);
      if (!project) return res.status(404).json({ error: "工程不存在" });

      const result = await requestDevice(
        session.userId,
        project.device_id,
        "project.backups",
        { pathHash: project.path_hash },
        30000,
      );
      res.json(result);
    } catch (err) {
      res.status(rpcStatus(err)).json({
        error: err instanceof Error ? err.message : "读取备份失败",
      });
    }
  });

  return router;
}
