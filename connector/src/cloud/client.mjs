// Outbound-only WebSocket client. The connector never listens.

import WebSocket from "ws";
import {
  CONNECTOR_VERSION,
  helloFrame,
  isRpcRequest,
  rpcResponse,
  toErrorPayload,
} from "../protocol.mjs";

export class CloudClient {
  constructor({ url, deviceId, token, handler, heartbeatMs = 20000, logger, kicadVersion }) {
    this.url = url;
    this.deviceId = deviceId;
    this.token = token;
    this.handler = handler;
    this.heartbeatMs = heartbeatMs;
    this.logger = logger;
    this.kicadVersion = kicadVersion || null;

    this.ws = null;
    this.stopped = true;
    this.ready = false;
    this.attempt = 0;
    this.heartbeat = null;
    this.reconnectTimer = null;
  }

  start() {
    this.stopped = false;
    this.#connect();
  }

  stop() {
    this.stopped = true;
    this.ready = false;
    this.#stopHeartbeat();
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.close(1000, "client shutdown");
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  #connect() {
    if (this.stopped) return;

    this.logger?.info(
      { url: this.url, deviceId: this.deviceId, attempt: this.attempt },
      "connecting to cloud",
    );

    const ws = new WebSocket(this.url, {
      headers: {
        "x-device-token": this.token,
        "x-device-id": this.deviceId,
      },
    });
    this.ws = ws;

    ws.on("open", () => {
      this.attempt = 0;
      this.#send(
        helloFrame({
          deviceId: this.deviceId,
          platform: process.platform,
          kicadVersion: this.kicadVersion,
          capabilities: ["pcb.read", "schematic.read", "project.meta"],
        }),
      );
      this.logger?.info({ connectorVersion: CONNECTOR_VERSION }, "connected; hello sent");
    });

    ws.on("message", (data) => {
      this.#onMessage(data);
    });

    ws.on("close", (code, reason) => {
      this.ready = false;
      this.#stopHeartbeat();
      this.ws = null;

      // 4001 invalid credentials, 4002 replaced, 4004 revoked: retrying cannot help.
      if ([4001, 4002, 4004].includes(code)) {
        this.stopped = true;
        this.logger?.warn(
          { code, reason: reason?.toString() },
          code === 4004 ? "设备已被吊销，停止重连" : "连接被服务端拒绝，停止重连",
        );
        return;
      }

      this.logger?.warn({ code, reason: reason?.toString() }, "cloud connection closed");
      this.#scheduleReconnect();
    });

    ws.on("error", (err) => {
      this.logger?.debug({ err: err.message }, "cloud socket error");
    });
  }

  #scheduleReconnect() {
    if (this.stopped) return;
    const delay = Math.min(30000, 1000 * 2 ** this.attempt);
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => this.#connect(), delay);
    this.logger?.info({ delay }, "reconnect scheduled");
  }

  #onMessage(raw) {
    let frame;
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      this.logger?.warn("received non-JSON frame");
      return;
    }

    if (!frame || typeof frame !== "object") return;

    if (frame.type === "hello.ok") {
      this.ready = true;
      this.#startHeartbeat();
      this.logger?.info({ sessionId: frame.sessionId }, "handshake complete");
      return;
    }

    if (frame.type === "ping") {
      this.#send({ type: "pong", at: Date.now() });
      return;
    }

    if (isRpcRequest(frame)) {
      void this.#dispatch(frame);
      return;
    }

    this.logger?.debug({ type: frame.type }, "ignored frame");
  }

  async #dispatch(frame) {
    const started = Date.now();
    try {
      const data = await this.handler(frame.method, frame.params ?? {});
      this.#send(rpcResponse(frame.id, { ok: true, data }));
      this.logger?.info(
        { method: frame.method, id: frame.id, ms: Date.now() - started },
        "rpc ok",
      );
    } catch (err) {
      const error = toErrorPayload(err);
      this.#send(rpcResponse(frame.id, { ok: false, error }));
      this.logger?.warn(
        { method: frame.method, id: frame.id, kind: error.kind, ms: Date.now() - started },
        error.message,
      );
    }
  }

  #send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (!this.#send({ type: "ping", at: Date.now() })) return;
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
  }

  #stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }
}
