// Stable protocol vocabulary shared by the connector, the mock cloud and tests.

export const CONNECTOR_VERSION = "0.1.13";

export const ERROR_KINDS = Object.freeze({
  FAILED_PRECONDITION: "FAILED_PRECONDITION",
  UNAVAILABLE: "UNAVAILABLE",
  DEADLINE_EXCEEDED: "DEADLINE_EXCEEDED",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  CONFLICT: "CONFLICT",
  INTERNAL: "INTERNAL",
});

export class ConnectorError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "ConnectorError";
    this.kind = ERROR_KINDS[kind] ? kind : "INTERNAL";
  }
}

export function toErrorPayload(err) {
  if (err instanceof ConnectorError) {
    return { kind: err.kind, message: err.message };
  }
  return { kind: "INTERNAL", message: err?.message || String(err) };
}

export function helloFrame({ deviceId, platform, kicadVersion, capabilities }) {
  return {
    type: "hello",
    deviceId,
    platform,
    connectorVersion: CONNECTOR_VERSION,
    kicadVersion: kicadVersion || null,
    capabilities: capabilities || [],
  };
}

export function rpcResponse(id, { ok, data, error }) {
  return ok
    ? { type: "rpc.response", id, ok: true, data }
    : { type: "rpc.response", id, ok: false, error };
}

export function isRpcRequest(frame) {
  return Boolean(
    frame &&
      typeof frame === "object" &&
      frame.type === "rpc.request" &&
      typeof frame.id === "string" &&
      typeof frame.method === "string",
  );
}

export const RPC_METHODS = Object.freeze([
  "ping",
  "probe",
  "pcb.state",
  "pcb.selection",
  "schematic.state",
  "project.list",
]);

export function isKnownMethod(method) {
  return RPC_METHODS.includes(method);
}
