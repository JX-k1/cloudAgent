// 集成收件箱通知流（v0.7.21+）。
//
// 平台不回调对接方：用一把已开通 inboxStream 的 `sfp_` 维持**一条** WebSocket，
// 接收本集成全部客户的新通知，按 `customer.externalCustomerId` 分发到 cloudAgent 用户；
// 平台帧的 customer 实测恒为 `{}`，`issueId` 又是计划内部任务 id，此时退回按 issueId 反查，
// 再不行就限频触发一轮与定时器相同的 tick（单飞 + 逐条认领）。Run 明细仍用 `sfu_` 调 REST。
//
// 纪律：
//   - 只用 wss://（明文入口会被平台拒绝），且必须同时带入口令牌；
//   - `hello.stream` 必须是 `inbox`，否则视为连错通道并断开；
//   - 按 `eventId` 去重、按 `seq` 排序；首连不回放历史，断线重连由服务端游标补发；
//   - 只发 `{type:"ping"}`；同一密钥最多 4 条连接，这里只维持 1 条。

import WebSocket from "ws";

import { loadConfig } from "../../config";
import { createChildLogger } from "../../logger";
import { getSfTaskLinkByIssue, getSfTaskLinkByPlanId, insertInteractionLog } from "../../db";

import { resolveSfBackend } from "./backend";
import { adminAuthFrom, masterKey } from "./client";
import { pollSfLinkOnce, pollUserOnce, wakeSfPollNow } from "./poller";

const log = createChildLogger("sf-inbox");

/** 管理后台「收件箱通知流」面板用的运行时快照（不含任何密钥材料） */
export interface SfInboxStatus {
  /** 配置是否允许（SF_ENABLED + SF_INBOX_ENABLED） */
  enabled: boolean;
  /** 本进程是否在维持连接（已启动且未停止） */
  running: boolean;
  /** 已收到 hello 且通道正确 */
  connected: boolean;
  url: string;
  integrationId: string | null;
  resumeFromSeq: number | null;
  /** 最近一条通知的 seq */
  lastSeq: number | null;
  lastConnectedAt: string | null;
  lastFrameAt: string | null;
  lastNotificationAt: string | null;
  lastKind: string | null;
  lastImportance: "high" | "normal" | "low" | null;
  /** 收到的 notification.created 帧数（去重前） */
  received: number;
  duplicates: number;
  high: number;
  normal: number;
  low: number;
  /** 低重要级（low）只留痕不唤醒的次数 */
  skippedLow: number;
  userWakeups: number;
  issueWakeups: number;
  /** v0.7.26：按通知里的 planId 定向唤醒的次数 */
  planWakeups: number;
  /** 无法定向、改为整轮唤醒的次数 */
  fallbackWakeups: number;
  /** 无法归位到本地任务的通知数 */
  unmapped: number;
  reconnects: number;
  lastError: string | null;
  lastErrorAt: string | null;
}

const stats = {
  started: false,
  connected: false,
  url: "",
  integrationId: null as string | null,
  resumeFromSeq: null as number | null,
  lastSeq: null as number | null,
  lastConnectedAt: null as string | null,
  lastFrameAt: null as string | null,
  lastNotificationAt: null as string | null,
  lastKind: null as string | null,
  lastImportance: null as "high" | "normal" | "low" | null,
  received: 0,
  duplicates: 0,
  high: 0,
  normal: 0,
  low: 0,
  skippedLow: 0,
  userWakeups: 0,
  issueWakeups: 0,
  planWakeups: 0,
  fallbackWakeups: 0,
  unmapped: 0,
  reconnects: 0,
  lastError: null as string | null,
  lastErrorAt: null as string | null,
};

function nowIso(): string {
  return new Date().toISOString();
}

function noteError(message: string): void {
  stats.lastError = message.slice(0, 300);
  stats.lastErrorAt = nowIso();
}

/** 面板/运维接口读取用；只读快照，不触发任何网络动作 */
export function getInboxStatus(): SfInboxStatus {
  const cfg = loadConfig().sf;
  return {
    enabled: Boolean(cfg.enabled && cfg.inboxEnabled),
    running: stats.started && !stopped,
    connected: stats.connected,
    url: stats.url || cfg.inboxWs,
    integrationId: stats.integrationId,
    resumeFromSeq: stats.resumeFromSeq,
    lastSeq: stats.lastSeq,
    lastConnectedAt: stats.lastConnectedAt,
    lastFrameAt: stats.lastFrameAt,
    lastNotificationAt: stats.lastNotificationAt,
    lastKind: stats.lastKind,
    lastImportance: stats.lastImportance,
    received: stats.received,
    duplicates: stats.duplicates,
    high: stats.high,
    normal: stats.normal,
    low: stats.low,
    skippedLow: stats.skippedLow,
    userWakeups: stats.userWakeups,
    issueWakeups: stats.issueWakeups,
    planWakeups: stats.planWakeups,
    fallbackWakeups: stats.fallbackWakeups,
    unmapped: stats.unmapped,
    reconnects: stats.reconnects,
    lastError: stats.lastError,
    lastErrorAt: stats.lastErrorAt,
  };
}

export interface InboxCustomer {
  externalCustomerId?: string;
  userId?: string;
  factoryId?: string;
  projectId?: string;
}

export interface InboxNotification {
  eventId: string;
  seq: number;
  kind: string;
  /** v0.7.25：平台三档重要级（high/normal/low），low 按平台策略默认静默 */
  importance?: "high" | "normal" | "low";
  /** v0.7.25：更细的事件名（v0.7.26 起 14 类，如 discussion_or_comment、artifact_delivered） */
  eventType?: string;
  customer: InboxCustomer;
  /** v0.7.26：交付计划级通知带 planId（计划级通知的 issueId 可能为空，可直接打开对应计划） */
  planId?: string;
  issueId?: string;
  roomId?: string;
  messageId?: string;
  actorName?: string;
  body?: string;
  createdAt?: string;
}

/** `ca-user-42` → 42；其他命名返回 null（不是本服务开通的客户） */
export function externalCustomerIdToUserId(externalCustomerId: string | undefined | null): number | null {
  const match = /^ca-user-(\d+)$/.exec(String(externalCustomerId ?? "").trim());
  if (!match) return null;
  const userId = Number(match[1]);
  return Number.isFinite(userId) && userId > 0 ? userId : null;
}

/** 把一帧服务端消息解析成通知；非 `notification.created` 返回 null */
export function normalizeInboxFrame(msg: any): InboxNotification | null {
  if (!msg || typeof msg !== "object") return null;
  if (msg.type !== "notification.created") return null;
  const notification = msg.notification ?? msg.payload ?? msg;
  const eventId = String(notification?.eventId ?? msg.eventId ?? "").trim();
  if (!eventId) return null;
  const seq = Number(notification?.seq ?? msg.seq ?? 0);
  const customer = { ...(notification?.customer ?? {}) } as InboxCustomer;
  // v0.7.25：外部客户 ID 也可能出现在帧顶层/通知体顶层，补一次兜底
  if (!customer.externalCustomerId) {
    const external =
      notification?.externalCustomerId ??
      msg.externalCustomerId ??
      notification?.customerExternalId ??
      msg.customerExternalId;
    if (external) customer.externalCustomerId = String(external);
  }
  const importanceRaw = String(notification?.importance ?? msg.importance ?? "").toLowerCase();
  const importance = (["high", "normal", "low"] as const).find((value) => value === importanceRaw);
  const eventTypeRaw = notification?.eventType ?? msg.eventType;
  // v0.7.26：计划级通知带 planId；帧可能嵌套 notification.planId 或平铺 msg.planId，plan 对象也兜底
  const planIdRaw = notification?.planId ?? msg.planId ?? notification?.plan?.id ?? msg.plan?.id;
  return {
    eventId,
    seq: Number.isFinite(seq) ? seq : 0,
    kind: String(notification?.kind ?? "notification"),
    importance,
    eventType: eventTypeRaw ? String(eventTypeRaw) : undefined,
    customer,
    planId: planIdRaw ? String(planIdRaw) : undefined,
    issueId: notification?.issueId ? String(notification.issueId) : undefined,
    roomId: notification?.roomId ? String(notification.roomId) : undefined,
    messageId: notification?.messageId ? String(notification.messageId) : undefined,
    actorName: notification?.actorName ? String(notification.actorName) : undefined,
    body: notification?.body ? String(notification.body) : undefined,
    createdAt: notification?.createdAt ? String(notification.createdAt) : undefined,
  };
}

/** 唤醒目标：优先按客户映射到用户；平台帧缺 customer 时按 planId（v0.7.26）/ issueId 归位 */
export type InboxWakeTarget =
  | { kind: "user"; userId: number }
  | { kind: "plan"; planId: string }
  | { kind: "issue"; issueId: string };

export function resolveInboxWakeTarget(notification: InboxNotification): InboxWakeTarget | null {
  const userId = externalCustomerIdToUserId(notification.customer?.externalCustomerId);
  if (userId != null) return { kind: "user", userId };
  // v0.7.26：计划级通知带 planId，比 issueId（计划内部任务 id，与本地映射对不上）更可靠
  const planId = String(notification.planId ?? "").trim();
  if (planId) return { kind: "plan", planId };
  const issueId = String(notification.issueId ?? "").trim();
  if (issueId) return { kind: "issue", issueId };
  return null;
}

const seenEventIds = new Map<string, number>();
const SEEN_MAX = 5000;

function markSeen(eventId: string): boolean {
  if (seenEventIds.has(eventId)) return false;
  seenEventIds.set(eventId, Date.now());
  if (seenEventIds.size > SEEN_MAX) {
    const remove = Math.floor(SEEN_MAX * 0.1);
    let i = 0;
    for (const key of seenEventIds.keys()) {
      seenEventIds.delete(key);
      if (++i >= remove) break;
    }
  }
  return true;
}

const WAKE_ALL_MIN_INTERVAL_MS = 5_000;
let unmappedSinceLog = 0;
let lastWakeAllAt = 0;

/**
 * 通知归位失败时的兜底：限频整轮唤醒。
 *
 * 平台实测帧的 `customer` 恒为 `{}`（165/165），`issueId` 是计划内部任务 id（与 `sf_task_links`
 * 对不上），单条通知无法定位到本地任务。但收件箱本身是"这个集成有变化"的信号，立刻跑一轮
 * `tick` 仍比等下一个 5s 周期快；`tick` 自带单飞与逐条认领，不会重复拉同一任务。
 */
async function handleUnmapped(notification: InboxNotification, reason: string): Promise<void> {
  stats.unmapped += 1;
  unmappedSinceLog += 1;
  const now = Date.now();
  if (now - lastWakeAllAt < WAKE_ALL_MIN_INTERVAL_MS) return;
  lastWakeAllAt = now;
  stats.fallbackWakeups += 1;
  try {
    await wakeSfPollNow();
    log.info(
      {
        unmapped: unmappedSinceLog,
        reason,
        kind: notification.kind,
        issueId: notification.issueId,
        seq: notification.seq,
      },
      "收件箱通知无法定向到本地任务，已触发整轮轮询（限频 5s）",
    );
  } catch (err) {
    log.warn({ err: err instanceof Error ? err.message : err }, "收件箱通知触发的整轮轮询失败");
  }
  unmappedSinceLog = 0;
}

let socket: WebSocket | null = null;
let stopped = false;
let backoffMs = 1000;

export function startInboxStream(): void {
  const cfg = loadConfig().sf;
  if (!cfg.enabled || !cfg.inboxEnabled) {
    log.info({ enabled: cfg.inboxEnabled }, "SF 收件箱流未启用，跳过");
    return;
  }
  stopped = false;
  stats.started = true;
  stats.connected = false;
  stats.url = cfg.inboxWs;
  void connect();
}

export function stopInboxStream(): void {
  stopped = true;
  stats.started = false;
  stats.connected = false;
  try {
    socket?.close(1000, "shutdown");
  } catch {
    // ignore
  }
  socket = null;
  log.info("SF 收件箱流已停止");
}

async function connect(): Promise<void> {
  if (stopped) return;
  const cfg = loadConfig().sf;
  let headers: Record<string, string>;
  try {
    const backend = await resolveSfBackend();
    const auth = adminAuthFrom(backend, masterKey());
    headers = {
      authorization: `Bearer ${auth.provisionKey}`,
      "x-sf-provision-ingress": auth.ingressToken,
    };
  } catch (err) {
    noteError(`缺少凭据：${err instanceof Error ? err.message : String(err)}`);
    log.warn({ err: err instanceof Error ? err.message : err }, "收件箱流缺少凭据，10s 后重试");
    scheduleReconnect();
    return;
  }

  const url = cfg.inboxWs;
  stats.url = url;
  const ws = new WebSocket(url, { headers });
  socket = ws;

  ws.on("open", () => {
    backoffMs = 1000;
    log.info({ url }, "SF 收件箱流已连接，等待 hello");
  });

  ws.on("message", (raw) => {
    stats.lastFrameAt = nowIso();
    void handleFrame(raw.toString());
  });

  ws.on("ping", () => {
    try {
      ws.pong();
    } catch {
      // ignore
    }
  });

  ws.on("close", (code, reason) => {
    socket = null;
    stats.connected = false;
    log.warn({ code, reason: reason?.toString() }, "SF 收件箱流断开");
    // 4001 = 密钥已吊销/过期，平台明确要求停止重连
    if (code === 4001) {
      stopped = true;
      stats.started = false;
      noteError("密钥已失效（close 4001）：请更换 sfp_ 后重启服务");
      log.error("收件箱流密钥已失效（close 4001），停止重连；请更换 sfp_ 后重启服务");
      return;
    }
    scheduleReconnect();
  });

  ws.on("error", (err) => {
    noteError(`连接错误：${err.message}`);
    log.warn({ err: err.message }, "SF 收件箱流错误");
  });
}

/** hello 之后才能确认通道正确；消息处理只认 notification.created / pong */
async function handleFrame(raw: string): Promise<void> {
  let msg: any;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "hello") {
    if (msg.stream !== "inbox") {
      noteError("握手通道不是 inbox，已断开");
      log.error({ hello: msg }, "收件箱流 hello.stream 不是 inbox，断开以免连错通道");
      try {
        socket?.close(4001, "wrong stream");
      } catch {
        // ignore
      }
      return;
    }
    stats.connected = true;
    stats.integrationId = msg.integrationId ? String(msg.integrationId) : null;
    const resume = Number(msg.resumeFromSeq);
    stats.resumeFromSeq = Number.isFinite(resume) ? resume : null;
    stats.lastConnectedAt = nowIso();
    log.info(
      { integrationId: msg.integrationId, resumeFromSeq: msg.resumeFromSeq, heartbeat: msg.heartbeatIntervalMs },
      "SF 收件箱流握手完成",
    );
    return;
  }
  if (msg.type === "pong") return;

  const notification = normalizeInboxFrame(msg);
  if (!notification) return;
  stats.received += 1;
  stats.lastKind = notification.kind;
  stats.lastSeq = notification.seq;
  stats.lastNotificationAt = nowIso();
  if (notification.importance === "high") stats.high += 1;
  else if (notification.importance === "normal") stats.normal += 1;
  else if (notification.importance === "low") stats.low += 1;
  stats.lastImportance = notification.importance ?? null;
  if (!markSeen(notification.eventId)) {
    stats.duplicates += 1;
    return;
  }

  const userId = externalCustomerIdToUserId(notification.customer.externalCustomerId);
  void insertInteractionLog({
    conversationId: null,
    userId: userId ?? null,
    taskId: notification.issueId ?? null,
    channel: "sf",
    direction: "in",
    eventType: `notification.${notification.kind}`,
    statusCode: null,
    ok: true,
    payload: {
      eventId: notification.eventId,
      seq: notification.seq,
      customer: notification.customer,
      importance: notification.importance ?? null,
      eventType: notification.eventType ?? null,
      planId: notification.planId ?? null,
      actorName: notification.actorName,
      body: notification.body,
      createdAt: notification.createdAt,
    },
  }).catch(() => {});

  // v0.7.25 三档重要级：low 按平台策略是"静默"，只留痕不唤醒，避免把轮询打爆
  if (notification.importance === "low") {
    stats.skippedLow += 1;
    return;
  }

  const target = resolveInboxWakeTarget(notification);
  if (!target) {
    await handleUnmapped(notification, "no-customer-or-issue");
    return;
  }

  if (target.kind === "user") {
    stats.userWakeups += 1;
    try {
      const count = await pollUserOnce(target.userId);
      log.info(
        { userId: target.userId, kind: notification.kind, issueId: notification.issueId, planId: notification.planId, polled: count },
        "收件箱通知已触发定向轮询",
      );
    } catch (err) {
      log.warn({ userId: target.userId, err: err instanceof Error ? err.message : err }, "收件箱通知触发的轮询失败");
    }
    return;
  }

  // v0.7.26：计划级通知带 planId，直接归位到该交付计划对应的本地任务（不再整轮唤醒）
  if (target.kind === "plan") {
    try {
      const link = await getSfTaskLinkByPlanId(target.planId);
      if (!link) {
        // 计划还没映射到本地（或历史数据缺失）：再看 issueId，仍不行就走限频整轮唤醒
        const issueId = String(notification.issueId ?? "").trim();
        const byIssue = issueId ? await getSfTaskLinkByIssue(issueId).catch(() => null) : null;
        if (!byIssue) {
          await handleUnmapped(notification, "plan-not-linked");
          return;
        }
        if (byIssue.poll_state === "done") return;
        stats.issueWakeups += 1;
        await wakeLink(notification, byIssue, { issueId });
        return;
      }
      if (link.poll_state === "done") return;
      stats.planWakeups += 1;
      await wakeLink(notification, link, { planId: target.planId });
    } catch (err) {
      log.warn(
        { planId: target.planId, err: err instanceof Error ? err.message : err },
        "收件箱通知按 planId 唤醒失败",
      );
    }
    return;
  }

  // issueId 兜底：平台帧缺 customer（实测 `customer: {}`）时，按通知里的 issueId 找本地任务
  try {
    const link = await getSfTaskLinkByIssue(target.issueId);
    if (!link) {
      await handleUnmapped(notification, "issue-not-linked");
      return;
    }
    if (link.poll_state === "done") return;
    stats.issueWakeups += 1;
    await wakeLink(notification, link, { issueId: target.issueId });
  } catch (err) {
    log.warn(
      { issueId: target.issueId, err: err instanceof Error ? err.message : err },
      "收件箱通知按 issueId 唤醒失败",
    );
  }
}

/** 对已归位的本地任务做一次定向轮询（plan/issue 两条归位路径共用） */
async function wakeLink(
  notification: InboxNotification,
  link: { task_id: string },
  ref: { planId?: string; issueId?: string },
): Promise<void> {
  const result = await pollSfLinkOnce(link.task_id);
  if (result.ok) {
    log.info(
      { taskId: link.task_id, ...ref, kind: notification.kind },
      `收件箱通知已按 ${ref.planId ? "planId" : "issueId"} 定向唤醒`,
    );
  } else {
    log.debug({ taskId: link.task_id, detail: result.detail }, "收件箱通知定向唤醒未执行");
  }
}

function scheduleReconnect(): void {
  if (stopped) return;
  const delay = Math.min(30_000, backoffMs);
  backoffMs = Math.min(30_000, Math.round(backoffMs * 1.8));
  stats.reconnects += 1;
  const timer = setTimeout(() => {
    void connect();
  }, delay);
  timer.unref?.();
  log.info({ delay }, "SF 收件箱流将在退避后重连");
}
