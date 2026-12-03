import { WebSocketServer, WebSocket } from "ws";
import { createServer, type Server as HttpServer } from "http";
import crypto from "crypto";
import type { AppConfig, ActiveTaskStream } from "../types";
import type { TaskPhaseUpdate } from "./types";
import type {
  ConnectedExecutor,
  WsServerMessage,
} from "./types";
import {
  extractFirmwareLink,
  isStudioActivityEvent,
  parseConversationNumericId,
  studioEventToPhase,
  type StudioActivityEvent,
} from "./protocol";
import { updateTaskStatus, updateTaskFirmwareLink, updateTaskPhases, insertInteractionLog } from "../db";
import { markProductTemplateSoftwareSuccessForTask } from "../db/products";
import { createChildLogger } from "../logger";

const log = createChildLogger("ws");

/** 精简帧，仅保留排查用的关键字段，避免日志过长 */
function frameSummary(raw: string): string {
  try {
    const m = JSON.parse(raw);
    const s: Record<string, any> = { type: m.type };
    if (m.taskId) s.taskId = m.taskId;
    if (m.conversationId) s.conversationId = m.conversationId;
    if (m.eventId) s.eventId = String(m.eventId).slice(0, 12);
    if (m.payload?.state) s.state = m.payload.state;
    if (m.payload?.role || m.role) s.role = m.payload?.role || m.role;
    if (m.taskIds || m.conversationIds) {
      s.taskIds = m.taskIds?.length;
      s.conversationIds = m.conversationIds?.length;
    }
    return JSON.stringify(s);
  } catch {
    return raw.slice(0, 200);
  }
}

function knownTaskStreamIds(): string[] {
  return Array.from(taskStreams.keys());
}

const taskStreams = new Map<string, ActiveTaskStream>();
/** 正在落库终态的任务，避免重连时被误判为“无任务流”而置为 timeout */
const settlingTasks = new Set<string>();
const pendingPhases = new Map<string, TaskPhaseUpdate[]>();
const connectedExecutors = new Map<WebSocket, ConnectedExecutor>();
const pendingChallenges = new Map<WebSocket, { challenge: string; ts: number }>();
let executorCount = 0;

const EVENT_DEDUP_MAX = 10000;
const DELIVERY_LINK_MAX = 1000;
/** 无 SSE 流时的缓冲上限，防止内存无界增长 */
const PENDING_TASKS_MAX = 500;
const PENDING_PHASES_PER_TASK_MAX = 500;

/** 插入前按插入顺序淘汰最旧条目，保证 Map 大小有界 */
function evictOldest<K, V>(map: Map<K, V>, max: number, incomingKey: K): void {
  if (map.has(incomingKey) || map.size < max) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** 全局 eventId 去重表（同一事实跨通道重投 ID 不变） */
const processedEventIds = new Map<string, number>();
/** taskId -> 已收到的 firmwareLink（delivery.ready 可能先于/后于 turn done 到达） */
const pendingDeliveryLinks = new Map<string, string>();

function markEventProcessed(eventId?: string): boolean {
  if (!eventId) return true;
  if (processedEventIds.has(eventId)) return false;
  processedEventIds.set(eventId, Date.now());
  if (processedEventIds.size > EVENT_DEDUP_MAX) {
    const remove = Math.floor(EVENT_DEDUP_MAX * 0.1);
    let i = 0;
    for (const key of processedEventIds.keys()) {
      processedEventIds.delete(key);
      if (++i >= remove) break;
    }
  }
  return true;
}

/** 将 Studio 事件的身份字段解析为本地 taskStreams 的 taskId */
function resolveLocalTaskId(ev: StudioActivityEvent): string | undefined {
  if (ev.taskId && taskStreams.has(ev.taskId)) return ev.taskId;
  const convId = parseConversationNumericId(ev.conversationId);
  if (convId !== undefined) {
    for (const [tid, stream] of taskStreams) {
      if (stream.conversationId === convId) return tid;
    }
  }
  return ev.taskId;
}

function rememberDeliveryLink(taskId: string | undefined, link: string): void {
  if (!taskId || !link) return;
  pendingDeliveryLinks.set(taskId, link);
  if (pendingDeliveryLinks.size > DELIVERY_LINK_MAX) {
    const remove = Math.floor(DELIVERY_LINK_MAX * 0.1);
    let i = 0;
    for (const key of pendingDeliveryLinks.keys()) {
      pendingDeliveryLinks.delete(key);
      if (++i >= remove) break;
    }
  }
}

async function persistTerminal(
  taskId: string,
  status: "completed" | "failed",
  result?: string,
  firmwareLink?: string
): Promise<void> {
  log.warn({ taskId, status, result, firmwareLink }, "无 SSE 流，直接落库终态");
  await updateTaskStatus(taskId, status, result, firmwareLink).catch(() => {});
  const phases = taskStreams.get(taskId)?.phasesEmitted ?? pendingPhases.get(taskId) ?? [];
  await updateTaskPhases(taskId, phases).catch(() => {});
  pendingPhases.delete(taskId);
}

export function getTaskStreams(): ReadonlyMap<string, ActiveTaskStream> {
  return taskStreams;
}

export function isTaskSettling(taskId: string): boolean {
  return settlingTasks.has(taskId);
}

export function createTaskStream(
  taskId: string,
  stream: ActiveTaskStream
): void {
  stream.donePromise = new Promise<void>((resolve) => {
    stream.doneResolve = resolve;
  });
  stream.settled = false;
  taskStreams.set(taskId, stream);
  log.info(
    { taskId, conversationId: stream.conversationId, userId: stream.userId, knownTaskIds: knownTaskStreamIds() },
    "创建任务 SSE 流"
  );

  // SSE 客户端断开：仅解绑推送，任务继续执行（不再标记 timeout，也不结束任务）
  const res = stream.res;
  if (res && typeof res.once === "function") {
    res.once("close", () => {
      if (stream.settled) return;
      stream.res = null;
      log.info({ taskId }, "SSE 客户端断开，任务继续执行（仅解绑推送）");
    });
  }

  const buffered = pendingPhases.get(taskId);
  if (buffered && buffered.length > 0) {
    log.info({ taskId, count: buffered.length }, "回放缓冲的阶段更新");
    for (const phase of buffered) {
      pushPhaseToStream(taskId, phase);
    }
    pendingPhases.delete(taskId);
  }
}

/**
 * 将已存在的运行中任务重新绑定到一个新的 SSE 响应（页面刷新后恢复推送）。
 * 若内存中已无该任务流（如服务重启），则新建流并从缓冲回放。
 */
export function attachTaskStream(
  taskId: string,
  res: any,
  fallback: { conversationId: number; userId: number }
): boolean {
  const stream = taskStreams.get(taskId);
  if (stream) {
    stream.res = res;
    for (const phase of stream.phasesEmitted) {
      try {
        res.write(`data: ${JSON.stringify({ phase })}\n\n`);
      } catch {
        stream.res = null;
        return false;
      }
    }
    if (typeof res.once === "function") {
      res.once("close", () => {
        if (stream.settled) return;
        stream.res = null;
        log.info({ taskId }, "重连 SSE 客户端断开，任务继续执行");
      });
    }
    log.info({ taskId, replayedPhases: stream.phasesEmitted.length }, "任务 SSE 流已重连");
    return true;
  }

  log.info({ taskId, ...fallback }, "内存中无任务流，重建并回放缓冲");
  createTaskStream(taskId, {
    res,
    conversationId: fallback.conversationId,
    userId: fallback.userId,
    phasesEmitted: [],
  });
  return true;
}

/** 主动结束流并标记终态，避免 SSE close 回调重复落库 */
export function settleTaskStream(taskId: string): ActiveTaskStream | undefined {
  const s = taskStreams.get(taskId);
  if (s) s.settled = true;
  return removeTaskStream(taskId);
}

export function removeTaskStream(taskId: string): ActiveTaskStream | undefined {
  const s = taskStreams.get(taskId);
  if (s) {
    if (s.timeout) clearTimeout(s.timeout);
    taskStreams.delete(taskId);
    if (s.doneResolve) {
      s.doneResolve();
      s.doneResolve = undefined;
    }
  }
  pendingPhases.delete(taskId);
  return s;
}

export function pushPhaseToStream(
  taskId: string,
  phase: TaskPhaseUpdate
): boolean {
  const stream = taskStreams.get(taskId);
  if (!stream) {
    let list = pendingPhases.get(taskId);
    if (!list) {
      evictOldest(pendingPhases, PENDING_TASKS_MAX, taskId);
      list = [];
      pendingPhases.set(taskId, list);
    }
    if (list.length < PENDING_PHASES_PER_TASK_MAX) list.push(phase);
    log.warn(
      { taskId, phase: phase.phase_name, buffered: list.length, knownTaskIds: knownTaskStreamIds() },
      "阶段更新无对应 SSE 流，已缓冲"
    );
    return false;
  }

  stream.phasesEmitted.push(phase);
  if (!stream.res) {
    log.debug(
      { taskId, phase: phase.phase_name, total: stream.phasesEmitted.length },
      "阶段已记录（当前无 SSE 客户端）"
    );
    return true;
  }
  try {
    stream.res.write(
      `data: ${JSON.stringify({ phase })}\n\n`
    );
    log.debug(
      { taskId, phase: phase.phase_name, step: phase.step, total: stream.phasesEmitted.length },
      "阶段更新已推送 SSE"
    );
    return true;
  } catch {
    log.warn({ taskId }, "阶段推送失败，解绑 SSE 流（任务继续）");
    stream.res = null;
    return false;
  }
}

export function completeTaskStream(
  taskId: string,
  result?: string,
  firmwareLink?: string
): boolean {
  const stream = taskStreams.get(taskId);
  if (!stream) return false;

  if (stream.res) {
    try {
      stream.res.write(
        `data: ${JSON.stringify({ task_completed: { taskId, result, firmwareLink } })}\n\n`
      );
    } catch {
      stream.res = null;
    }
  }
  stream.settled = true;
  if (stream.timeout) clearTimeout(stream.timeout);
  taskStreams.delete(taskId);
  pendingPhases.delete(taskId);

  settlingTasks.add(taskId);
  updateTaskStatus(taskId, "completed", result, firmwareLink)
    .then(async () => {
      await updateTaskPhases(taskId, stream.phasesEmitted);
      await markProductTemplateSoftwareSuccessForTask(taskId).catch(() => {});
    })
    .finally(() => {
      settlingTasks.delete(taskId);
      if (stream.doneResolve) {
        stream.doneResolve();
        stream.doneResolve = undefined;
      }
    });
  return true;
}

export function failTaskStream(taskId: string, result: string): boolean {
  const stream = taskStreams.get(taskId);
  log.warn(
    { taskId, result, hasStream: !!stream, caller: new Error().stack?.split("\n")[2]?.trim() },
    "failTaskStream 标记任务失败"
  );
  if (!stream) return false;

  if (stream.res) {
    try {
      stream.res.write(
        `data: ${JSON.stringify({ task_failed: { taskId, result } })}\n\n`
      );
    } catch {
      stream.res = null;
    }
  }
  stream.settled = true;
  if (stream.timeout) clearTimeout(stream.timeout);
  taskStreams.delete(taskId);
  pendingPhases.delete(taskId);

  settlingTasks.add(taskId);
  updateTaskStatus(taskId, "failed", result)
    .then(() => updateTaskPhases(taskId, stream.phasesEmitted))
    .finally(() => {
      settlingTasks.delete(taskId);
      if (stream.doneResolve) {
        stream.doneResolve();
        stream.doneResolve = undefined;
      }
    });
  return true;
}

function sendJson(ws: WebSocket, data: WsServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
    if (data.type !== "ping") {
      log.info({ out: data.type }, "WS 发送帧");
    }
  }
}

function generateChallenge(): { challenge: string; ts: number } {
  return {
    challenge: crypto.randomBytes(32).toString("hex"),
    ts: Date.now(),
  };
}

function verifySignature(
  secret: string,
  challenge: string,
  ts: number,
  signature: string
): boolean {
  const now = Date.now();
  if (Math.abs(now - ts) > 5 * 60 * 1000) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${challenge}:${ts}`)
    .digest("hex");

  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

async function handleStudioEvent(
  _ws: WebSocket,
  executor: ConnectedExecutor,
  ev: StudioActivityEvent
): Promise<void> {
  log.info(
    {
      executorId: executor.id,
      type: ev.type,
      taskId: ev.taskId,
      conversationId: ev.conversationId,
      eventId: (ev.eventId || "").slice(0, 12),
      state: (ev.payload as any)?.state,
      role: (ev.payload as any)?.role || ev.role,
    },
    "收到 Studio 事件"
  );

  if (!markEventProcessed(ev.eventId)) {
    log.info({ type: ev.type, eventId: (ev.eventId || "").slice(0, 12) }, "忽略重复事件");
    return;
  }

  if (ev.messageId) {
    const ver = typeof ev.sourceVersion === "number" ? ev.sourceVersion : 0;
    const prev = executor.seenMessages.get(ev.messageId);
    if (prev !== undefined && ver < prev) return;
    executor.seenMessages.set(ev.messageId, ver);
  }

  if (ev.occurredAt) {
    const t = Date.parse(ev.occurredAt);
    if (Number.isFinite(t)) {
      const key = ev.taskId || ev.conversationId || "";
      const last = executor.lastOccurredAt.get(key);
      if (last !== undefined && t < last) {
        console.warn(`[WS] 事件 ${ev.type} occurredAt 回退 (key=${key})`);
      }
      executor.lastOccurredAt.set(key, t);
    }
  }

  const localTaskId = resolveLocalTaskId(ev);
  log.info(
    {
      type: ev.type,
      eventTaskId: ev.taskId,
      eventConversationId: ev.conversationId,
      localTaskId,
      knownTaskIds: knownTaskStreamIds(),
    },
    "Studio 事件 → 本地任务映射"
  );

  void insertInteractionLog({
    conversationId: parseConversationNumericId(ev.conversationId) ?? null,
    userId: ev.userId != null && Number.isFinite(Number(ev.userId)) ? Number(ev.userId) : null,
    taskId: localTaskId ?? ev.taskId ?? null,
    channel: "ws",
    direction: "in",
    eventType: ev.type,
    payload: ev,
  });

  if (ev.type === "turn.state.changed") {
    const state = String(ev.payload?.state || "");
    const result = ev.payload?.result !== undefined ? String(ev.payload.result) : undefined;

    if (state === "running") {
      if (localTaskId) {
        pushPhaseToStream(localTaskId, { phase_name: "回合", step: "turn_running", detail: "任务执行中" });
        await updateTaskStatus(localTaskId, "running").catch(() => {});
      }
      return;
    }

    if (state === "done") {
      const link =
        (ev.taskId ? pendingDeliveryLinks.get(ev.taskId) : undefined) ||
        extractFirmwareLink(result);
      const done = localTaskId ? completeTaskStream(localTaskId, result, link) : false;
      if (!done && localTaskId) {
        await persistTerminal(localTaskId, "completed", result, link);
        console.log(`[WS] 事件任务 ${localTaskId} 已完成 (无SSE流，直接落库)`);
      } else {
        console.log(`[WS] 事件任务 ${localTaskId ?? ev.taskId} 已完成`);
      }
      if (ev.taskId) pendingDeliveryLinks.delete(ev.taskId);
      return;
    }

    if (state === "error" || state === "cancelled") {
      const reason = result || String((ev.payload as Record<string, any>)?.reason || "task error");
      log.warn(
        {
          event: ev,
          localTaskId,
          hadStream: localTaskId ? taskStreams.has(localTaskId) : false,
          reason,
        },
        `收到 turn.state.changed=${state}（任务${state === "cancelled" ? "取消" : "失败"}）`
      );
      const done = localTaskId ? failTaskStream(localTaskId, reason) : false;
      if (!done && localTaskId) {
        await persistTerminal(localTaskId, "failed", reason);
        console.log(`[WS] 事件任务 ${localTaskId} ${state} (无SSE流，直接落库): ${reason}`);
      } else {
        console.log(`[WS] 事件任务 ${localTaskId ?? ev.taskId} ${state}: ${reason}`);
      }
      return;
    }
    return;
  }

  if (ev.type === "delivery.ready") {
    const link = String(ev.payload?.firmwareLink || "");
    if (!link) return;
    rememberDeliveryLink(ev.taskId, link);
    if (localTaskId && taskStreams.has(localTaskId)) {
      pushPhaseToStream(localTaskId, {
        phase_name: "交付",
        step: "delivery_ready",
        detail: `固件已就绪: ${link}`,
      });
    }
    if (localTaskId) await updateTaskFirmwareLink(localTaskId, link).catch(() => {});
    console.log(`[WS] 事件任务 ${localTaskId ?? ev.taskId} 固件就绪: ${link}`);
    return;
  }

  if (ev.type === "user.message.created") {
    // 用户消息由 chat.ts 负责落库，这里仅参与去重/顺序，不重复插入
    return;
  }

  if (ev.type === "recovery.required") {
    console.warn(`[WS] 收到 recovery.required: ${ev.payload?.reason || ""}`);
    return;
  }

  const phase = studioEventToPhase(ev);
  if (phase && localTaskId) {
    pushPhaseToStream(localTaskId, phase);
  } else if (phase) {
    log.warn(
      {
        type: ev.type,
        eventTaskId: ev.taskId,
        eventConversationId: ev.conversationId,
        knownTaskIds: knownTaskStreamIds(),
      },
      "事件映射为阶段但无对应本地任务，已忽略"
    );
  }
}

async function handleExecutorMessage(
  ws: WebSocket,
  raw: string,
  cfg: AppConfig
): Promise<void> {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    log.warn({ bytes: raw.length, frame: raw.slice(0, 200) }, "收到无法解析的 WS 帧");
    return;
  }

  if (msg.type !== "pong") log.info(msg);

  const executor = connectedExecutors.get(ws);

  if (msg.type === "auth") {
    const pending = pendingChallenges.get(ws);
    if (!pending) {
      log.warn("收到 auth 但无待验证质询");
      sendJson(ws, { type: "auth_failed", message: "无待验证的质询" });
      ws.close(4001, "认证失败");
      return;
    }

    if (!verifySignature(cfg.wsAuthToken, pending.challenge, pending.ts, msg.signature)) {
      log.warn("执行器签名验证失败");
      sendJson(ws, { type: "auth_failed", message: "签名验证失败" });
      ws.close(4001, "认证失败");
      return;
    }

    pendingChallenges.delete(ws);
    const id = `executor-${++executorCount}`;
    connectedExecutors.set(ws, {
      ws,
      id,
      siteId: msg.siteId,
      connectedAt: new Date(),
      seenMessages: new Map(),
      lastOccurredAt: new Map(),
    });
    sendJson(ws, { type: "auth_ok" });
    log.info(
      { executorId: id, siteId: msg.siteId, online: connectedExecutors.size },
      "执行器认证通过"
    );
    return;
  }

  if (!executor) {
    sendJson(ws, { type: "auth_failed", message: "请先认证" });
    return;
  }

  // task_ack 控制帧：任务创建走 REST，这里仅接收并审计 Studio 的回执
  if (msg.type === "task_ack") {
    log.info(
      { taskId: msg.taskId, userId: msg.userId, conversationId: msg.conversationId },
      "收到 task_ack 回执"
    );
    void insertInteractionLog({
      conversationId: msg.conversationId != null ? (Number.isFinite(Number(msg.conversationId)) ? Number(msg.conversationId) : null) : null,
      userId: msg.userId != null && Number.isFinite(Number(msg.userId)) ? Number(msg.userId) : null,
      taskId: msg.taskId ?? null,
      channel: "ws",
      direction: "in",
      eventType: "task_ack",
      payload: msg,
    });
    return;
  }

  // Studio 活动事件信封（全推，不过滤）
  if (isStudioActivityEvent(msg)) {
    await handleStudioEvent(ws, executor, msg);
    return;
  }

  // 心跳应答
  if (msg.type === "pong") return;

  console.warn(`[WS] 未知消息类型: ${msg.type}`);
}

export function startWsServer(config: AppConfig): HttpServer {
  const httpServer = createServer();
  const wss = new WebSocketServer({ server: httpServer, path: "/ws/executor" });

  wss.on("connection", (ws, req) => {
    const clientIp =
      req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown";
    log.info({ clientIp }, "WS 新连接");

    const authTimeout = setTimeout(() => {
      if (!connectedExecutors.has(ws)) {
        log.warn({ clientIp }, "执行器认证超时，断开连接");
        sendJson(ws, { type: "auth_failed", message: "认证超时" });
        ws.close(4001, "认证超时");
      }
    }, 10000);

    ws.on("message", (data) => {
      const raw = typeof data === "string" ? data : data.toString();
      handleExecutorMessage(ws, raw, config).catch((err) => {
        log.error({ err: err?.message, stack: err?.stack }, "处理 WS 消息异常");
      });
    });

    ws.on("close", (code, reason) => {
      clearTimeout(authTimeout);
      pendingChallenges.delete(ws);
      const executor = connectedExecutors.get(ws);
      if (executor) {
        connectedExecutors.delete(ws);
        log.info(
          { executorId: executor.id, code, reason: reason?.toString(), online: connectedExecutors.size },
          "执行器已断开"
        );
      } else {
        log.info({ clientIp, code }, "未认证连接已关闭");
      }
    });

    ws.on("error", (err) => {
      pendingChallenges.delete(ws);
      log.error({ err: err.message }, "WS 连接错误");
    });

    const challenge = generateChallenge();
    pendingChallenges.set(ws, challenge);
    sendJson(ws, {
      type: "welcome",
      challenge: challenge.challenge,
      ts: challenge.ts,
    });
    log.debug({ clientIp }, "已下发 welcome 质询");
  });

  const interval = setInterval(() => {
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        sendJson(client, { type: "ping" });
      }
    });
  }, 30000);

  wss.on("close", () => {
    clearInterval(interval);
  });

  httpServer.listen(config.wsPort, () => {
    console.log(`  WS 执行器网关: ws://0.0.0.0:${config.wsPort}/ws/executor\n`);
  });

  return httpServer;
}
