import { http } from "./client";
import { API_BASE, TOKEN_KEY } from "@/config";

export interface EdaDevice {
  id: string;
  name: string;
  platform: string | null;
  kicadVersion: string | null;
  connectorVersion: string | null;
  status: "active" | "revoked";
  online: boolean;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface EdaPairing {
  code: string;
  expiresAt: string;
}

export interface ConnectorRelease {
  version: string;
  url: string;
  sha256: string;
  minNode?: string;
  notes?: string;
}

/** 小助手（KiCad 连接器）安装包清单；后端未发布安装包时返回 404 */
export async function getConnectorRelease(): Promise<ConnectorRelease> {
  const { data } = await http.get<ConnectorRelease>("/eda/connector/latest");
  return data;
}

export interface EdaProbeResult {
  kicadVersion?: string;
  apiVersion?: string;
  board?: string | null;
  schematic?: string | null;
}

export async function listEdaDevices(): Promise<EdaDevice[]> {
  const { data } = await http.get<{ devices: EdaDevice[] }>("/eda/devices");
  return data.devices;
}

export async function createEdaPairing(name: string): Promise<EdaPairing> {
  const { data } = await http.post<EdaPairing>("/eda/devices/pair", { name });
  return data;
}

export async function revokeEdaDevice(id: string): Promise<void> {
  await http.delete(`/eda/devices/${id}`);
}

export async function deleteEdaDevice(id: string): Promise<void> {
  await http.delete(`/eda/devices/${id}/permanent`);
}

export async function rpcEdaDevice<T = unknown>(
  id: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const { data } = await http.post<{ ok: boolean; data: T }>(`/eda/devices/${id}/rpc`, {
    method,
    params,
  });
  return data.data;
}

export interface EdaLocalProject {
  name: string;
  pathHash: string;
  mtime: string | null;
}

export interface EdaProjectSummary {
  id: string;
  name: string;
  deviceId: string;
  productId?: number | null;
  autoApply?: boolean;
  kicadVersion: string | null;
  counts: { sheets: number; components: number; nets: number };
  lastOpenedAt: string | null;
  createdAt: string;
}

export interface EdaProjection {
  counts?: { sheets?: number; components?: number; nets?: number; bomLines?: number };
  sheets?: Array<{ number: string; name: string; title?: string | null; revision?: string | null }>;
  components?: Array<{
    ref: string;
    value: string;
    footprint: string;
    lib?: string | null;
    part?: string | null;
    sheet?: string | null;
  }>;
  nets?: Array<{ name: string; code: string; nodeCount?: number; nodes: Array<{ ref: string; pin: string }> }>;
  bom?: Array<{ value: string; footprint: string; qty: number; refs: string[] }>;
  truncated?: boolean;
}

export interface EdaCheckResult {
  kind: "erc" | "drc";
  durationMs: number;
  summary: { error: number; warning: number; exclusion: number; total: number; unconnected?: number };
  violations: Array<{
    sheet?: string;
    severity: string;
    type: string;
    description: string;
    items?: Array<{ description?: string; pos?: { x: number; y: number } }>;
  }>;
  unconnected?: unknown[];
  advice?: Array<{ type: string; count: number; advice: string }>;
}

export async function listDeviceProjects(
  deviceId: string,
): Promise<{ count: number; projects: EdaLocalProject[] }> {
  const { data } = await http.get<{ count: number; projects: EdaLocalProject[] }>(
    `/eda/devices/${deviceId}/projects`,
  );
  return data;
}

export async function listEdaProjects(deviceId?: string): Promise<EdaProjectSummary[]> {
  const { data } = await http.get<{ projects: EdaProjectSummary[] }>("/eda/projects", {
    params: deviceId ? { deviceId } : undefined,
  });
  return data.projects;
}

export async function importEdaProject(
  deviceId: string,
  pathHash: string,
  productId?: number,
): Promise<{ project: EdaProjectSummary; projection: EdaProjection }> {
  const { data } = await http.post<{ project: EdaProjectSummary; projection: EdaProjection }>(
    "/eda/projects/import",
    { deviceId, pathHash, productId },
    { timeout: 200000 },
  );
  return data;
}

export async function linkEdaProjectProduct(
  projectId: string,
  productId: number | null,
): Promise<void> {
  await http.patch(`/eda/projects/${projectId}/product`, { productId });
}

export async function setEdaProjectAutoApply(
  projectId: string,
  autoApply: boolean,
): Promise<void> {
  await http.patch(`/eda/projects/${projectId}/auto-apply`, { autoApply });
}

export async function getEdaProject(
  id: string,
): Promise<{ project: EdaProjectSummary; projection: EdaProjection | null }> {
  const { data } = await http.get<{ project: EdaProjectSummary; projection: EdaProjection | null }>(
    `/eda/projects/${id}`,
  );
  return data;
}

export async function openEdaProjectInKicad(id: string): Promise<void> {
  await http.post(`/eda/projects/${id}/open-in-kicad`, {}, { timeout: 30000 });
}

export async function refreshEdaProject(
  id: string,
): Promise<{ project: EdaProjectSummary; projection: EdaProjection }> {
  const { data } = await http.post<{ project: EdaProjectSummary; projection: EdaProjection }>(
    `/eda/projects/${id}/refresh`,
    {},
    { timeout: 200000 },
  );
  return data;
}

export async function runEdaCheck(id: string, kind: "erc" | "drc"): Promise<EdaCheckResult> {
  const { data } = await http.post<{ result: EdaCheckResult }>(
    `/eda/projects/${id}/${kind}`,
    {},
    { timeout: 360000 },
  );
  return data.result;
}

export interface EdaPlanDiff {
  kind?: "track" | "footprint" | "delete" | "zone_refill" | string;
  action?: string;
  ref?: string;
  field?: string;
  before?: string | null;
  after?: string;
  blocks?: number;
  net?: string;
  beforeMm?: number;
  afterMm?: number;
  beforeX?: number;
  beforeY?: number;
  afterX?: number;
  afterY?: number;
  beforeDeg?: number;
  afterDeg?: number;
  type?: string;
  id?: string;
  zones?: number;
}

export interface EdaPlan {
  planId: string;
  revision: string;
  diff: EdaPlanDiff[];
  warnings: Array<{ ref: string; message: string }>;
  expiresAt: string;
}

export interface EdaApplyResult {
  backupId: string | null;
  diff: EdaPlanDiff[];
  warnings: Array<{ ref: string; message: string }>;
  revision: string;
  verification: {
    ok: boolean;
    code?: number;
    error?: string | null;
    drc?: {
      before: { error: number; warning: number; total: number } | null;
      after: { error: number; warning: number; total: number; unconnected?: number };
      added: Array<{ severity: string; type: string; description: string }>;
      removed: Array<{ severity: string; type: string; description: string }>;
      addedCount: number;
      removedCount: number;
      unchangedCount: number;
    } | null;
    drcError?: string | null;
  };
  channel?: "schematic" | "pcb";
  summary?: {
    changed: number;
    drcAdded: number | null;
    drcRemoved: number | null;
  };
}

export async function createProjectPlan(
  projectId: string,
  ops: Array<Record<string, unknown>>,
): Promise<EdaPlan> {
  const { data } = await http.post<EdaPlan>(`/eda/projects/${projectId}/plans`, { ops }, {
    timeout: 120000,
  });
  return data;
}

export async function applyProjectPlan(
  projectId: string,
  planId: string,
): Promise<EdaApplyResult> {
  const { data } = await http.post<EdaApplyResult>(
    `/eda/projects/${projectId}/plans/${planId}/apply`,
    {},
    { timeout: 200000 },
  );
  return data;
}

export async function restoreProjectBackup(
  projectId: string,
  backupId: string,
  channel: "schematic" | "pcb" = "schematic",
): Promise<{ id: string; restored: string[]; revision: string }> {
  const { data } = await http.post<{ id: string; restored: string[]; revision: string }>(
    `/eda/projects/${projectId}/backups/${backupId}/restore`,
    { channel },
    { timeout: 120000 },
  );
  return data;
}

export async function listProjectBackups(
  projectId: string,
): Promise<
  Array<{
    id: string;
    channel?: "schematic" | "pcb";
    createdAt: string;
    files: Array<{ name: string }>;
  }>
> {
  const { data } = await http.get<{
    backups: Array<{
      id: string;
      channel?: "schematic" | "pcb";
      createdAt: string;
      files: Array<{ name: string }>;
    }>;
  }>(`/eda/projects/${projectId}/backups`);
  return data.backups;
}

export async function deleteEdaProject(id: string): Promise<void> {
  await http.delete(`/eda/projects/${id}`);
}

export interface EdaPart {
  manufacturerId: string;
  manufacturer: string;
  mpn: string;
  package: string | null;
  description: string | null;
  category: string | null;
  huaqiuPn: string | null;
  datasheetUrl: string | null;
  imageUrl: string | null;
  hasSymbol: boolean;
  hasFootprint: boolean;
}

export async function searchEdaParts(
  query: string,
  limit = 10,
): Promise<{ total: number; parts: EdaPart[] }> {
  const { data } = await http.get<{ total: number; parts: EdaPart[] }>("/eda/parts/search", {
    params: { q: query, limit },
  });
  return data;
}

export interface EdaBomSuggestion {
  value: string;
  footprint: string;
  qty: number;
  refs: string[];
  query: string;
  candidates: EdaPart[];
  error?: string;
}

export async function completeBom(projectId: string): Promise<{
  lines: EdaBomSuggestion[];
  truncated: boolean;
}> {
  const { data } = await http.post<{ lines: EdaBomSuggestion[]; truncated: boolean }>(
    `/eda/projects/${projectId}/bom/complete`,
    {},
    { timeout: 120000 },
  );
  return data;
}

export interface EdaChatMessage {
  id?: number;
  role: "human" | "ai";
  content: string;
  createdAt?: string;
}

export async function listProjectMessages(id: string): Promise<EdaChatMessage[]> {
  const { data } = await http.get<{ messages: EdaChatMessage[] }>(`/eda/projects/${id}/messages`);
  return data.messages;
}

export async function getProjectGrants(id: string): Promise<string[]> {
  const { data } = await http.get<{ scopes: string[] }>(`/eda/projects/${id}/grants`);
  return data.scopes;
}

export async function updateProjectGrants(id: string, patch: Record<string, boolean>): Promise<string[]> {
  const { data } = await http.put<{ scopes: string[] }>(`/eda/projects/${id}/grants`, patch);
  return data.scopes;
}

export interface EdaModelOption {
  id: number;
  displayName: string;
  modelName: string;
  isDefault: boolean;
}

export interface EdaModelOptions {
  models: EdaModelOption[];
  defaultModelId: number | null;
}

export async function getEdaModelOptions(): Promise<EdaModelOptions> {
  return http.get<EdaModelOptions>("/eda/models").then((r) => r.data);
}

export interface EdaChatPlan {
  planId: string;
  channel?: "schematic" | "pcb";
  diff: EdaPlanDiff[];
  warnings: Array<{ ref: string; message: string }>;
  expiresAt: string;
}

export interface ProjectChatHandlers {
  onText: (text: string) => void;
  onTool?: (names: string[]) => void;
  onPlan?: (plan: EdaChatPlan) => void;
  onError?: (message: string) => void;
}

export interface ProjectChatOptions {
  signal?: AbortSignal;
  modelConfigId?: number | null;
}

/** Streams a project-scoped answer over SSE (POST + fetch reader). */
export async function streamProjectChat(
  projectId: string,
  message: string,
  handlers: ProjectChatHandlers,
  options: ProjectChatOptions = {},
): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch(`${API_BASE}/eda/projects/${projectId}/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-auth-token": token } : {}),
    },
    body: JSON.stringify({
      message,
      ...(options.modelConfigId ? { modelConfigId: options.modelConfigId } : {}),
    }),
    signal: options.signal,
  });

  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || `请求失败（HTTP ${response.status}）`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");

      for (const line of block.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        const payload = line.slice(6);
        if (payload === "[DONE]") return;
        try {
          const frame = JSON.parse(payload) as {
            text?: string;
            tool?: string[];
            plan?: EdaChatPlan;
            error?: string;
          };
          if (frame.text) handlers.onText(frame.text);
          else if (frame.tool) handlers.onTool?.(frame.tool);
          else if (frame.plan) handlers.onPlan?.(frame.plan);
          else if (frame.error) handlers.onError?.(frame.error);
        } catch {
          // ignore malformed frame
        }
      }
    }
  }
}
