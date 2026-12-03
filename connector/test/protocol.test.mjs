import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONNECTOR_VERSION,
  ConnectorError,
  RPC_METHODS,
  helloFrame,
  isKnownMethod,
  isRpcRequest,
  rpcResponse,
  toErrorPayload,
} from "../src/protocol.mjs";
import { hashPath, createHandler } from "../src/local/methods.mjs";

test("hello frame carries identity and capabilities", () => {
  const frame = helloFrame({
    deviceId: "dev_1",
    platform: "win32",
    kicadVersion: "10.0.7",
    capabilities: ["pcb.read"],
  });
  assert.equal(frame.type, "hello");
  assert.equal(frame.deviceId, "dev_1");
  assert.equal(frame.connectorVersion, CONNECTOR_VERSION);
  assert.equal(frame.kicadVersion, "10.0.7");
  assert.deepEqual(frame.capabilities, ["pcb.read"]);
});

test("rpc responses keep the request id", () => {
  const ok = rpcResponse("r1", { ok: true, data: { a: 1 } });
  assert.deepEqual(ok, { type: "rpc.response", id: "r1", ok: true, data: { a: 1 } });

  const bad = rpcResponse("r2", { ok: false, error: { kind: "UNAVAILABLE", message: "x" } });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.kind, "UNAVAILABLE");
});

test("rpc request validation rejects malformed frames", () => {
  assert.equal(isRpcRequest({ type: "rpc.request", id: "r1", method: "ping" }), true);
  assert.equal(isRpcRequest({ type: "rpc.request", id: 1, method: "ping" }), false);
  assert.equal(isRpcRequest({ type: "rpc.request", method: "ping" }), false);
  assert.equal(isRpcRequest(null), false);
});

test("errors map to the wire envelope and unknown kinds are INTERNAL", () => {
  assert.deepEqual(toErrorPayload(new ConnectorError("CONFLICT", "busy")), {
    kind: "CONFLICT",
    message: "busy",
  });
  assert.equal(toErrorPayload(new ConnectorError("NOPE", "x")).kind, "INTERNAL");
});

test("method allow-list is closed", () => {
  assert.equal(RPC_METHODS.includes("pcb.state"), true);
  assert.equal(isKnownMethod("pcb.state"), true);
  assert.equal(isKnownMethod("pcb.delete_everything"), false);
});

test("path hashes are stable and case-insensitive on Windows", () => {
  const a = hashPath("C:\\Work\\Board.kicad_pro");
  const b = hashPath("c:\\work\\board.kicad_pro");
  assert.equal(a, b);
  assert.equal(a.length, 32);
  assert.notEqual(a, hashPath("C:\\Work\\Other.kicad_pro"));
});

test("project.list cannot widen the scan beyond locally configured roots", async () => {
  const { handler } = createHandler({
    python: null,
    projectRoots: ["C:\\allowed"],
    requestTimeoutMs: 1000,
  });

  await assert.rejects(
    () => handler("project.list", { roots: ["C:\\Windows"] }),
    (err) => err.kind === "PERMISSION_DENIED",
  );
});

test("unknown methods are rejected, not silently ignored", async () => {
  const { handler } = createHandler({
    python: null,
    projectRoots: ["C:\\allowed"],
    requestTimeoutMs: 1000,
  });

  await assert.rejects(
    () => handler("pcb.delete_everything", {}),
    (err) => err.kind === "INVALID_ARGUMENT",
  );
});
