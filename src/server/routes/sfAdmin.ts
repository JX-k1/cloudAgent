// 管理后台：执行后端（SF）与用户绑定。
//
// 安全约定：
//   - 所有响应都不含密钥明文或密文，只给 hasKey / keyPrefix；
//   - 密钥轮换走平台接口（rotateFromKeyId），不在此处接收明文；
//   - 停用/启用会改变远端状态，必须带 operationId 便于审计对账。

import { Router } from "express";

import { createChildLogger } from "../../logger";
import { getSfBinding, listSfBindings, type SfBindingRow } from "../../db/sfBindings";
import { getDefaultBackend, listBackends } from "../../db/executorBackends";
import { listRecentInboxNotifications } from "../../db/interactions";

import { requireAdmin, type Session } from "../middleware";
import { invalidateBackendCache, publicBackend, resolveSfBackend } from "../../executors/sf/backend";
import { readableSfError } from "../../executors/sf/errors";
import {
  disableBinding,
  enableBinding,
  ensureBinding,
  provisionBinding,
  readQuota,
  readReadiness,
  rotateBindingKey,
} from "../../executors/sf/provision";
import { adminAuthFrom, masterKey, sfRequest } from "../../executors/sf/client";
import { maskKey } from "../../executors/sf/secrets";
import { getInboxStatus } from "../../executors/sf/inbox";

const log = createChildLogger("sf-admin");
const router = Router();
router.use(requireAdmin);

function publicBinding(row: SfBindingRow) {
  return {
    userId: row.user_id,
    backendId: row.backend_id,
    sfUserId: row.sf_user_id,
    factoryId: row.factory_id,
    defaultProjectId: row.default_project_id,
    projectMap: row.project_map,
    keyPrefix: row.key_prefix ? maskKey(row.key_prefix) : null,
    hasKey: Boolean(row.key_cipher),
    scopes: row.scopes_json,
    state: row.state,
    provisionedAt: row.provisioned_at,
    rotatedAt: row.rotated_at,
    lastCheckedAt: row.last_checked_at,
  };
}

function parseUserId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** interaction_logs.payload 里存的 JSON 原文 → 对象（坏数据按空对象处理） */
function payloadFields(raw: string | null): Record<string, any> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** 统一错误响应：可读中文 + 原始状态码 */
function fail(res: any, err: unknown) {
  const status = typeof (err as any)?.status === "number" ? (err as any).status : 0;
  log.warn({ err: (err as Error)?.message, status }, "SF 管理接口失败");
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: readableSfError(err),
    upstreamStatus: status,
  });
}

/** 后端列表（不含任何密钥材料） */
router.get("/backends", async (_req, res) => {
  try {
    const rows = await listBackends();
    res.json({ list: rows.map(publicBackend) });
  } catch (err) {
    fail(res, err);
  }
});

/** 让缓存失效并从环境变量重新投影密钥（运维换钥后调用，等价于重启） */
router.post("/backends/reload", async (_req, res) => {
  try {
    invalidateBackendCache();
    const backend = await resolveSfBackend();
    res.json({ ok: true, backend: publicBackend(backend) });
  } catch (err) {
    fail(res, err);
  }
});

/** 健康检查：控制面 /health + 可选的管理面只读探测 */
router.get("/health", async (req, res) => {
  try {
    const backend = await resolveSfBackend();
    const health = await sfRequest<{ releaseVersion?: string; status?: string }>({
      baseUrl: backend.base_url,
      auth: { kind: "none" },
      path: "/health",
      skipLog: true,
      maxRetries: 0,
      timeoutMs: 8000,
    });

    let admin: { ok: boolean; detail?: string } = { ok: true };
    const probeId = String(req.query.externalCustomerId || "").trim();
    if (probeId) {
      try {
        await sfRequest({
          baseUrl: backend.base_url,
          auth: adminAuthFrom(backend, masterKey()),
          path: "/platform/provision/customers",
          query: { externalCustomerId: probeId },
          skipLog: false,
        });
      } catch (err) {
        admin = { ok: false, detail: readableSfError(err) };
      }
    }

    res.json({
      ok: admin.ok,
      baseUrl: backend.base_url,
      releaseVersion: health.releaseVersion ?? null,
      admin,
      backend: publicBackend(backend),
    });
  } catch (err) {
    fail(res, err);
  }
});

/**
 * 收件箱通知流面板：进程内连接状态与计数 + 最近的通知行（只读，不触发任何网络动作）。
 * 通知帧详情存在 interaction_logs（`event_type = notification.*`），这里拆成摘要字段。
 */
router.get("/inbox", async (_req, res) => {
  try {
    const status = getInboxStatus();
    const rows = await listRecentInboxNotifications(8);
    const recent = rows.map((row) => {
      const payload = payloadFields(row.payload);
      const seq = Number(payload.seq);
      return {
        id: row.id,
        createdAt: row.created_at,
        eventType: row.event_type,
        kind: row.event_type.replace(/^notification\./, ""),
        issueId: row.task_id,
        planId: typeof payload.planId === "string" ? payload.planId : null,
        seq: Number.isFinite(seq) ? seq : null,
        actorName: typeof payload.actorName === "string" ? payload.actorName : null,
        body: typeof payload.body === "string" ? payload.body.slice(0, 200) : null,
      };
    });
    res.json({ status, recent });
  } catch (err) {
    fail(res, err);
  }
});

/** 绑定分页列表 */
router.get("/bindings", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = Math.min(100, parseInt((req.query.pageSize as string) || "20", 10));
    const keyword = (req.query.keyword as string) || "";
    const data = await listSfBindings(page, pageSize, keyword);
    res.json({ list: data.list.map(publicBinding), total: data.total, page, pageSize });
  } catch (err) {
    fail(res, err);
  }
});

router.get("/bindings/:userId", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await getSfBinding(userId);
    if (!row) return res.status(404).json({ error: "该用户尚未开通 SF 工作区" });
    res.json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

/** 开通（幂等；已存在则直接返回） */
router.post("/bindings/:userId/provision", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await provisionBinding(userId);
    res.status(201).json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

/** 强制重新绑定（绑定状态异常时用；不重复建工作区） */
router.post("/bindings/:userId/repair", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await ensureBinding(userId);
    res.json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/bindings/:userId/rotate", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await rotateBindingKey(userId);
    const session = (req as any)._session as Session | undefined;
    log.warn({ userId, operator: session?.userId }, "管理台轮换 SF 工作区密钥");
    res.json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/bindings/:userId/disable", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await disableBinding(userId);
    const session = (req as any)._session as Session | undefined;
    log.warn({ userId, operator: session?.userId }, "管理台停用 SF 工作区");
    res.json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/bindings/:userId/enable", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    const row = await enableBinding(userId);
    const session = (req as any)._session as Session | undefined;
    log.warn({ userId, operator: session?.userId }, "管理台启用 SF 工作区");
    res.json(publicBinding(row));
  } catch (err) {
    fail(res, err);
  }
});

/** 就绪诊断：直接透传平台的 projects[].definitions / capabilities */
router.get("/bindings/:userId/readiness", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    res.json(await readReadiness(userId));
  } catch (err) {
    fail(res, err);
  }
});

/** 配额与用量 */
router.get("/bindings/:userId/quota", async (req, res) => {
  try {
    const userId = parseUserId(req.params.userId);
    if (!userId) return res.status(400).json({ error: "用户 ID 无效" });
    res.json(await readQuota(userId));
  } catch (err) {
    fail(res, err);
  }
});

/** 当前生效的后端摘要（管理台首页用） */
router.get("/overview", async (_req, res) => {
  try {
    const backend = await getDefaultBackend("sf");
    res.json({
      configured: Boolean(backend),
      backend: backend ? publicBackend(backend) : null,
    });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
