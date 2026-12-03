// Minimal JxAgent stand-in for end-to-end tests.
// Validates the device token, performs the handshake, then issues two RPCs.

import { WebSocketServer } from "ws";
import process from "node:process";

const PORT = Number(process.env.MOCK_PORT || 8787);
const TOKEN = process.env.MOCK_TOKEN || "dev_token";
const TIMEOUT_MS = Number(process.env.MOCK_TIMEOUT_MS || 20000);

const wss = new WebSocketServer({ port: PORT, path: "/connector" });

let finished = false;
const failTimer = setTimeout(() => {
  console.log("SMOKE_FAIL timeout");
  process.exit(1);
}, TIMEOUT_MS);

function finish(code, message) {
  if (finished) return;
  finished = true;
  clearTimeout(failTimer);
  console.log(message);
  wss.close();
  setTimeout(() => process.exit(code), 100);
}

wss.on("listening", () => {
  console.log(`MOCK_READY ws://127.0.0.1:${PORT}/connector`);
});

wss.on("connection", (ws, req) => {
  const token = req.headers["x-device-token"];
  const deviceId = req.headers["x-device-id"] || "unknown";

  if (token !== TOKEN) {
    ws.close(4001, "invalid token");
    finish(1, "SMOKE_FAIL invalid token");
    return;
  }

  console.log(`MOCK_CONNECTION device=${deviceId}`);

  ws.send(
    JSON.stringify({
      type: "hello.ok",
      sessionId: "s_mock",
      scopes: ["pcb.read", "schematic.read"],
      limits: { maxOpsPerCall: 50, timeoutMs: 30000 },
    }),
  );

  const pending = new Map();

  ws.on("message", (raw) => {
    let frame;
    try {
      frame = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (frame.type === "ping") {
      ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
      return;
    }

    if (frame.type === "hello") {
      console.log(`SMOKE_HELLO ${JSON.stringify(frame)}`);
      setTimeout(() => {
        pending.set("r1", "pcb.state");
        ws.send(
          JSON.stringify({ type: "rpc.request", id: "r1", method: "pcb.state", params: {} }),
        );
      }, 300);
      return;
    }

    if (frame.type === "rpc.response") {
      const method = pending.get(frame.id);
      if (!frame.ok) {
        finish(1, `SMOKE_FAIL ${method || frame.id} ${JSON.stringify(frame.error)}`);
        return;
      }

      if (method === "pcb.state") {
        const data = frame.data || {};
        console.log(
          `SMOKE_STATE ${JSON.stringify({
            board: data.name,
            layers: data.copperLayers,
            counts: data.counts,
          })}`,
        );
        pending.set("r2", "pcb.selection");
        ws.send(
          JSON.stringify({ type: "rpc.request", id: "r2", method: "pcb.selection", params: {} }),
        );
        return;
      }

      if (method === "pcb.selection") {
        console.log(`SMOKE_SELECTION ${JSON.stringify({ count: frame.data?.count ?? null })}`);
        finish(0, "SMOKE_OK");
      }
    }
  });

  ws.on("close", () => {
    // connector shutting down after the test; nothing to do
  });
});

console.log(`mock cloud listening on ${PORT} (device=${"any"}, token=${TOKEN})`);
