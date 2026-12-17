// Outbound connector gateway: devices connect to us, we never dial them.
//
// One WebSocketServer per HTTP server path (/ws/connector). The old Studio
// executor gateway (/ws/executor, port 3011) has been removed; only this
// connector listener remains.

import crypto from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { authenticateDevice, touchDevice } from "../db/edaDevices";
import type { EdaDeviceRow } from "../db/edaDevices";
import { logger } from "../logger";
import { fatalListenHandler } from "../net/ports";

export type ConnectorErrorCode =
  | "DEVICE_OFFLINE"
  | "PERMISSION_DENIED"
  | "DEADLINE_EXCEEDED"
  | "INVALID_ARGUMENT";

export class ConnectorGatewayError extends Error {
  code: ConnectorErrorCode;

  constructor(code: ConnectorErrorCode, message: string) {
    super(message);
    this.name = "ConnectorGatewayError";
    this.code = code;
  }
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

interface ConnectorSession {
  deviceId: string;
  userId: number;
  name: string;
  ws: WebSocket;
  pending: Map<string, PendingCall>;
  authenticatedAt: number;
  alive: boolean;
}

const sessions = new Map<string, ConnectorSession>();
let heartbeat: NodeJS.Timeout | null = null;

const READ_SCOPES = ["pcb.read", "schematic.read", "project.meta"];

function send(ws: WebSocket, payload: unknown): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(payload));
  return true;
}

function rejectPending(session: ConnectorSession, message: string): void {
  for (const [, call] of session.pending) {
    clearTimeout(call.timer);
    call.reject(new ConnectorGatewayError("DEVICE_OFFLINE", message));
  }
  session.pending.clear();
}

function onMessage(session: ConnectorSession, raw: string): void {
  let frame: any;
  try {
    frame = JSON.parse(raw);
  } catch {
    return;
  }
  if (!frame || typeof frame !== "object") return;

  if (frame.type === "ping") {
    send(session.ws, { type: "pong", at: Date.now() });
    return;
  }
  if (frame.type === "pong") {
    session.alive = true;
    return;
  }

  if (frame.type === "rpc.response") {
    const call = session.pending.get(String(frame.id));
    if (!call) return;
    session.pending.delete(String(frame.id));
    clearTimeout(call.timer);
    if (frame.ok) call.resolve(frame.data);
    else {
      call.reject(
        new ConnectorGatewayError(
          frame.error?.kind === "PERMISSION_DENIED" ? "PERMISSION_DENIED" : "INVALID_ARGUMENT",
          String(frame.error?.message || "连接器调用失败"),
        ),
      );
    }
    return;
  }

  if (frame.type === "hello") {
    void touchDevice(session.deviceId, {
      platform: frame.platform,
      kicadVersion: frame.kicadVersion,
      connectorVersion: frame.connectorVersion,
    }).catch((err) => logger.warn({ err }, "更新设备信息失败"));

    send(session.ws, {
      type: "hello.ok",
      sessionId: `s_${crypto.randomBytes(8).toString("hex")}`,
      scopes: READ_SCOPES,
      limits: { maxOpsPerCall: 50, timeoutMs: 30000 },
    });
    logger.info(
      { deviceId: session.deviceId, userId: session.userId, kicadVersion: frame.kicadVersion },
      "KiCad 连接器已上线",
    );
    return;
  }
}

export function attachConnectorGateway(httpServer: Server): WebSocketServer {
  const wss = new WebSocketServer({ server: httpServer, path: "/ws/connector" });

  wss.on("connection", (ws, req) => {
    const deviceId = String(req.headers["x-device-id"] || "");
    const token = String(req.headers["x-device-token"] || "");

    let session: ConnectorSession | null = null;
    let closed = false;
    const queued: string[] = [];

    const authTimer = setTimeout(() => {
      if (!session) {
        ws.close(4008, "auth timeout");
      }
    }, 15000);

    authenticateDevice(deviceId, token)
      .then((device: EdaDeviceRow | null) => {
        if (closed) return;
        if (!device) {
          ws.close(4001, "invalid device credentials");
          return;
        }

        const existing = sessions.get(device.id);
        if (existing && existing.ws !== ws) {
          existing.ws.close(4002, "replaced by a newer connection");
        }

        session = {
          deviceId: device.id,
          userId: device.user_id,
          name: device.name,
          ws,
          pending: new Map(),
          authenticatedAt: Date.now(),
          alive: true,
        };
        sessions.set(device.id, session);

        for (const raw of queued.splice(0)) onMessage(session, raw);
      })
      .catch((err) => {
        logger.warn({ err: err?.message, deviceId }, "连接器认证失败");
        ws.close(4003, "authentication error");
      });

    ws.on("message", (data) => {
      const raw = data.toString();
      if (!session) {
        queued.push(raw);
        return;
      }
      onMessage(session, raw);
    });

    ws.on("pong", () => {
      if (session) session.alive = true;
    });

    ws.on("close", () => {
      closed = true;
      clearTimeout(authTimer);
      if (!session) return;
      if (sessions.get(session.deviceId) === session) sessions.delete(session.deviceId);
      rejectPending(session, "连接器已断开");
      logger.info({ deviceId: session.deviceId }, "KiCad 连接器已离线");
    });

    ws.on("error", (err) => {
      logger.warn({ err: err.message, deviceId }, "连接器 WebSocket 错误");
    });
  });

  if (!heartbeat) {
    heartbeat = setInterval(() => {
      for (const session of sessions.values()) {
        if (!session.alive) {
          session.ws.terminate();
          continue;
        }
        session.alive = false;
        try {
          session.ws.ping();
        } catch {
          // close handler cleans up
        }
      }
    }, 30000);
    heartbeat.unref?.();
  }

  wss.on("close", () => {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
  });

  return wss;
}

export function isDeviceOnline(deviceId: string): boolean {
  return sessions.has(deviceId);
}

export function onlineDeviceIds(userId?: number): string[] {
  return [...sessions.values()]
    .filter((session) => (userId === undefined ? true : session.userId === userId))
    .map((session) => session.deviceId);
}

export async function requestDevice(
  userId: number,
  deviceId: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15000,
): Promise<unknown> {
  const session = sessions.get(deviceId);
  if (!session) {
    throw new ConnectorGatewayError("DEVICE_OFFLINE", "设备不在线，请确认连接器已启动");
  }
  if (session.userId !== userId) {
    throw new ConnectorGatewayError("PERMISSION_DENIED", "无权访问该设备");
  }

  const id = `r_${crypto.randomBytes(6).toString("hex")}`;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      session.pending.delete(id);
      reject(new ConnectorGatewayError("DEADLINE_EXCEEDED", "设备响应超时"));
    }, timeoutMs);
    timer.unref?.();

    session.pending.set(id, { resolve, reject, timer });

    const sent = send(session.ws, { type: "rpc.request", id, method, params });
    if (!sent) {
      session.pending.delete(id);
      clearTimeout(timer);
      reject(new ConnectorGatewayError("DEVICE_OFFLINE", "设备连接已关闭"));
    }
  });
}

export function closeDeviceConnection(deviceId: string, reason = "revoked"): void {
  const session = sessions.get(deviceId);
  if (!session) return;
  sessions.delete(deviceId);
  rejectPending(session, "设备已被吊销");
  try {
    session.ws.close(4004, reason);
  } catch {
    // ignore
  }
}

/**
 * Dedicated listener for connectors.
 *
 * It must not share a server with the executor gateway: `ws` aborts upgrades
 * whose path does not match the first WebSocketServer attached to a server.
 */
export function startConnectorGateway(port: number): Server {
  const httpServer = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const onListenError = fatalListenHandler({
    port,
    label: "KiCad 连接器网关",
    env: "CONNECTOR_WS_PORT",
  });
  const connectorWss = attachConnectorGateway(httpServer);
  connectorWss.on("error", onListenError);
  httpServer.on("error", onListenError);

  httpServer.listen(port, () => {
    logger.info({ port }, "KiCad 连接器网关已启动");
  });

  return httpServer;
}
