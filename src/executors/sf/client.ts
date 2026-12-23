// Software Factory REST 客户端（统一请求层）。
//
// 所有 SF 调用都从这里出去，集中处理四件事：
//   1. 鉴权面分离：/platform/* 用 sfp_ + x-sf-provision-ingress；/web/* 用 sfu_ + x-project-id；
//   2. 幂等与重试：仅幂等方法或带 requestId 的写操作重试，退避 500/1500/4500ms；
//   3. 纪律：带 body 才设 content-type，DELETE 不带 body 时不设；**永不发送 Origin**；
//   4. 脱敏：交互日志只落脱敏后的请求体，密钥只以 maskKey 形式出现。

import { loadConfig } from "../../config";
import { insertInteractionLog } from "../../db";
import type { ExecutorBackendRow } from "../../db/executorBackends";
import type { SfBindingRow } from "../../db/sfBindings";

import { SfError, isRetryableStatus } from "./errors";
import { decodeMasterKey, decryptSecret, maskKey, redactSecrets } from "./secrets";

export type SfHttpMethod = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";

export interface SfAdminAuth {
  kind: "admin";
  provisionKey: string;
  ingressToken: string;
}

export interface SfWorkspaceAuth {
  kind: "workspace";
  apiKey: string;
}

/** /health 等公开端点不需要凭据 */
export interface SfNoAuth {
  kind: "none";
}

export type SfAuth = SfAdminAuth | SfWorkspaceAuth | SfNoAuth;

export interface SfTrace {
  conversationId?: number | null;
  userId?: number | null;
  taskId?: string | null;
}

export interface SfRequestInput {
  /** 控制面基址（带不带尾部斜杠都可以） */
  baseUrl: string;
  auth: SfAuth;
  /** 以 / 开头的路径，如 /web/tasks */
  path: string;
  method?: SfHttpMethod;
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  /** 项目级请求必填（工作区有多个项目时平台要求显式选择） */
  projectId?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  /** 幂等键：写操作带上下发，重试时复用（本函数不自动放进 body） */
  requestId?: string;
  trace?: SfTrace;
  /** 测试注入 */
  fetchImpl?: typeof fetch;
  /** 跳过交互日志（脚本/单测/健康检查） */
  skipLog?: boolean;
}

let fetchImpl: typeof fetch = (...args) => fetch(...args);

/** 仅供测试替换 fetch 实现 */
export function __setSfFetch(impl: typeof fetch | null): void {
  fetchImpl = impl || ((...args) => fetch(...args));
}

export function trimBaseUrl(url: string): string {
  return (url || "").trim().replace(/\/+$/, "");
}

export function buildQuery(query?: SfRequestInput["query"]): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

export function buildHeaders(input: SfRequestInput): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (input.auth.kind === "admin") {
    headers.authorization = `Bearer ${input.auth.provisionKey}`;
    headers["x-sf-provision-ingress"] = input.auth.ingressToken;
  } else if (input.auth.kind === "workspace") {
    headers.authorization = `Bearer ${input.auth.apiKey}`;
  }
  if (input.projectId) headers["x-project-id"] = input.projectId;
  // 只有带 body 的请求才声明 JSON；DELETE 无 body 设了会被 Fastify 判空体 400
  if (input.body !== undefined && input.body !== null) {
    headers["content-type"] = "application/json";
  }
  // 注意：绝不发送 Origin（与 Host 不一致会被平台 403 拒绝）
  return headers;
}

function sleep(ms: number): Promise<void> {
  // 不能 unref：CLI/脚本里退避期间事件循环会直接排空，导致请求“悬空”退出
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isIdempotent(method: SfHttpMethod, requestId?: string): boolean {
  return method === "GET" || Boolean(requestId);
}

async function readBody(resp: Response): Promise<unknown> {
  const text = await resp.text().catch(() => "");
  if (!text) return null;
  const type = resp.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function messageOf(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (typeof record.error === "string") return record.error;
    if (typeof record.message === "string") return record.message;
    const rpc = record.error as Record<string, unknown> | undefined;
    if (rpc && typeof rpc.message === "string") return rpc.message;
  }
  if (typeof data === "string" && data.trim()) return data.trim().slice(0, 300);
  return `HTTP ${status}`;
}

export function summarizeSfResponse(method: SfHttpMethod, status: number, data: unknown, sample = Math.random()) {
  const rpc = data as { error?: unknown; result?: { isError?: boolean; content?: { text?: unknown }[] } } | null;
  const ok = status >= 200 && status < 300 && !rpc?.error && !rpc?.result?.isError;
  // 只采样成功的 GET，变更操作和失败请求全部留痕。
  if (ok && method === "GET" && sample >= 0.1) return null;
  if (ok) return { ok, statusCode: status };
  const detail = rpc?.result?.isError && rpc.result.content?.[0]?.text;
  const error = typeof detail === "string" ? detail : messageOf(data, status);
  return { ok, statusCode: status, error: error.slice(0, 300) };
}

function logCall(input: SfRequestInput, payload: Record<string, unknown>): void {
  const { statusCode, ok, ...summary } = payload;
  if (typeof summary.error === "string") {
    summary.error = summary.error.replace(/\bsf(?:p|u|a|w|pa)_[\w-]+/g, "***");
  }
  if (input.path === "/web/mcp") {
    const tool = (input.body as { params?: { name?: unknown } } | undefined)?.params?.name;
    if (typeof tool === "string") summary.tool = tool.slice(0, 100);
  }
  void insertInteractionLog({
    conversationId: input.trace?.conversationId ?? null,
    userId: input.trace?.userId ?? null,
    taskId: input.trace?.taskId ?? null,
    channel: "sf",
    // 我方发往 SF 的请求：direction=out（收件箱通知才是 in）
    direction: "out",
    eventType: `${input.method || "GET"} ${input.path}`,
    method: input.method || "GET",
    path: input.path,
    statusCode: typeof statusCode === "number" ? statusCode : null,
    ok: ok === true,
    payload: redactSecrets(summary),
  }).catch(() => {});
}

/**
 * 发一次 SF 请求。非 2xx 一律抛 SfError；网络错误/超时以 status=0 抛出。
 * 重试策略：幂等方法或带 requestId 的写操作；遇到 429/5xx/网络错误才重试。
 */
export async function sfRequest<T = any>(input: SfRequestInput): Promise<T> {
  const cfg = loadConfig().sf;
  const method: SfHttpMethod = input.method || "GET";
  const url = `${trimBaseUrl(input.baseUrl)}${input.path}${buildQuery(input.query)}`;
  const headers = buildHeaders(input);
  const timeoutMs = input.timeoutMs ?? cfg.requestTimeoutMs;
  const maxRetries = Math.max(0, input.maxRetries ?? cfg.maxRetries);
  const retryBase = input.retryBaseMs ?? 500;
  const doFetch = input.fetchImpl || fetchImpl;
  const retryable = isIdempotent(method, input.requestId);

  let lastError: SfError | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const startedAt = Date.now();
    let resp: Response;
    try {
      resp = await doFetch(url, {
        method,
        headers,
        body:
          input.body === undefined || input.body === null ? undefined : JSON.stringify(input.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (raw) {
      const err = raw as Error;
      const isTimeout =
        err?.name === "TimeoutError" || err?.name === "AbortError" || /timeout|aborted/i.test(err?.message || "");
      lastError = new SfError({
        status: 0,
        message: isTimeout ? `SF 请求超时（${timeoutMs}ms）` : `SF 不可达：${err?.message || err}`,
        method,
        path: input.path,
        code: isTimeout ? "SF_TIMEOUT" : "SF_UNREACHABLE",
      });
      if (!input.skipLog) {
        logCall(input, {
          attempt,
          error: lastError.message.slice(0, 300),
        });
      }
      if (!retryable || attempt === maxRetries) throw lastError;
      await sleep(retryBase * Math.pow(3, attempt));
      continue;
    }

    const elapsed = Date.now() - startedAt;
    const data = await readBody(resp);

    if (!input.skipLog) {
      const summary = summarizeSfResponse(method, resp.status, data);
      if (summary) logCall(input, { ...summary, elapsed, attempt });
    }

    if (resp.ok) return data as T;

    lastError = new SfError({
      status: resp.status,
      message: messageOf(data, resp.status),
      body: data,
      method,
      path: input.path,
    });
    if (!isRetryableStatus(resp.status) || !retryable || attempt === maxRetries) throw lastError;
    await sleep(retryBase * Math.pow(3, attempt));
  }

  throw lastError || new SfError({ status: 0, message: "SF 请求失败", method, path: input.path });
}

/* ────────────────────────── 二进制下载 ────────────────────────── */

export interface SfDownloadResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

/**
 * 下载产物原始字节（固件等）。与 sfRequest 共用鉴权头与超时，
 * 但不做 JSON 解析、不重试（产物可能较大，避免重复传输）。
 */
export async function sfDownload(
  input: Omit<SfRequestInput, "method" | "body"> & { filenameHint?: string },
): Promise<SfDownloadResult> {
  const cfg = loadConfig().sf;
  const url = `${trimBaseUrl(input.baseUrl)}${input.path}${buildQuery(input.query)}`;
  const headers = buildHeaders({ ...input, method: "GET" });
  const doFetch = input.fetchImpl || fetchImpl;

  let resp: Response;
  try {
    resp = await doFetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(input.timeoutMs ?? Math.max(cfg.requestTimeoutMs, 60_000)),
    });
  } catch (raw) {
    const err = raw as Error;
    throw new SfError({
      status: 0,
      message: `SF 产物下载失败：${err?.message || err}`,
      method: "GET",
      path: input.path,
      code: "SF_DOWNLOAD_FAILED",
    });
  }

  if (!resp.ok) {
    const data = await readBody(resp);
    throw new SfError({
      status: resp.status,
      message: messageOf(data, resp.status),
      body: data,
      method: "GET",
      path: input.path,
    });
  }

  const disposition = resp.headers.get("content-disposition") || "";
  const matched = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition);
  const filename = decodeURIComponent(matched?.[1] || matched?.[2] || input.filenameHint || "artifact.bin");

  const arrayBuffer = await resp.arrayBuffer();
  return {
    buffer: Buffer.from(arrayBuffer),
    filename,
    contentType: resp.headers.get("content-type") || "application/octet-stream",
  };
}

/* ────────────────────────── 客户 MCP 通道 ────────────────────────── */

export interface SfMcpInput {
  baseUrl: string;
  auth: SfWorkspaceAuth;
  /** 多项目工作区必带；单项目可省略 */
  projectId?: string;
  /** 工具名，如 initialize_project */
  name: string;
  args?: Record<string, unknown>;
  trace?: SfTrace;
  timeoutMs?: number;
}

/**
 * 调一次客户面 MCP 工具（`POST /web/mcp`，JSON-RPC 2.0）。
 *
 * 为什么保留这条通道：`initialize_project`（挂工厂模板 + 建讨论区 + 指向总指挥）
 * **只有 MCP 面**，REST 没有等价路由（`POST /web/projects/:id/initialize` 实测 404）。
 * 其余读写仍走 REST：错误文案与字段校验更直观。
 *
 * 纪律：MCP 的失败藏在 HTTP 200 的 `result.isError` 里，必须显式翻成异常，
 * 否则会“看似成功、其实什么都没做”。
 */
export async function sfMcpTool<T = any>(input: SfMcpInput): Promise<T> {
  const requestId =
    typeof input.args?.requestId === "string" ? String(input.args.requestId) : `ca-mcp-${input.name}`;

  const payload = await sfRequest<Record<string, any>>({
    baseUrl: input.baseUrl,
    auth: input.auth,
    projectId: input.projectId,
    method: "POST",
    path: "/web/mcp",
    body: { jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: input.name, arguments: input.args ?? {} } },
    requestId,
    trace: input.trace,
    timeoutMs: input.timeoutMs,
  });

  if (payload?.error) {
    const err = payload.error as Record<string, unknown>;
    throw new SfError({
      status: 200,
      code: `SF_MCP_${String(err.code ?? "error")}`,
      message: `MCP ${input.name} 失败：${String(err.message ?? JSON.stringify(err)).slice(0, 300)}`,
      method: "POST",
      path: "/web/mcp",
    });
  }

  const result = payload?.result;
  if (result?.isError) {
    const text = Array.isArray(result.content)
      ? result.content.map((item: any) => item?.text ?? "").join("\n")
      : JSON.stringify(result).slice(0, 500);
    throw new SfError({
      status: 200,
      code: "SF_MCP_ISERROR",
      message: `MCP ${input.name} 返回错误：${String(text).slice(0, 500)}`,
      method: "POST",
      path: "/web/mcp",
    });
  }

  if (result?.structuredContent !== undefined) return result.structuredContent as T;
  const textItem = Array.isArray(result?.content)
    ? result.content.find((item: any) => item?.type === "text")
    : null;
  if (textItem?.text) {
    try {
      return JSON.parse(String(textItem.text)) as T;
    } catch {
      return String(textItem.text) as unknown as T;
    }
  }
  return result as T;
}

/* ────────────────────────── 凭据构造 ────────────────────────── */

export function masterKey(): Buffer {
  return decodeMasterKey(loadConfig().sf.keyEncSecret);
}

export function adminAuthFrom(backend: ExecutorBackendRow, key: Buffer = masterKey()): SfAdminAuth {
  if (!backend.api_key_cipher) throw new Error("执行后端未配置集成开通密钥");
  if (!backend.ingress_token_cipher) throw new Error("执行后端未配置机对机入口令牌");
  return {
    kind: "admin",
    provisionKey: decryptSecret(backend.api_key_cipher, key),
    ingressToken: decryptSecret(backend.ingress_token_cipher, key),
  };
}

export function workspaceAuthFrom(binding: SfBindingRow, key: Buffer = masterKey()): SfWorkspaceAuth {
  if (!binding.key_cipher) throw new Error("SF 绑定未持有工作区密钥");
  return { kind: "workspace", apiKey: decryptSecret(binding.key_cipher, key) };
}

/** 诊断输出用：绝不返回明文 */
export function describeAuth(auth: SfAuth): Record<string, string> {
  if (auth.kind === "admin") {
    return {
      kind: "admin",
      provisionKey: maskKey(auth.provisionKey),
      ingressToken: maskKey(auth.ingressToken),
    };
  }
  if (auth.kind === "workspace") return { kind: "workspace", apiKey: maskKey(auth.apiKey) };
  return { kind: "none" };
}
