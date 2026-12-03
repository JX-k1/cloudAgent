import { createChildLogger } from "../logger";

const log = createChildLogger("mcp-http");

/** 当前 MCP 规范版本；服务端可在 initialize 返回其它版本，后续请求以服务端版本为准。 */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

export interface McpToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolContent {
  type: string;
  text?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  content: McpToolContent[];
  isError?: boolean;
  structuredContent?: unknown;
  [key: string]: unknown;
}

export interface McpHttpOptions {
  url: string;
  clientName?: string;
  clientVersion?: string;
  /** 单次 JSON-RPC 请求超时（含工具调用） */
  requestTimeoutMs?: number;
  /** initialize 握手超时 */
  initTimeoutMs?: number;
  /** 便于测试注入 */
  fetchImpl?: typeof fetch;
}

export class McpHttpError extends Error {
  readonly code?: number;
  readonly data?: unknown;
  readonly status?: number;

  constructor(message: string, options: { code?: number; data?: unknown; status?: number } = {}) {
    super(message);
    this.name = "McpHttpError";
    this.code = options.code;
    this.data = options.data;
    this.status = options.status;
  }
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  params?: unknown;
}

/**
 * 解析响应体。Streamable HTTP 允许服务端回 application/json，
 * 也可以回 text/event-stream（每条 data: 是一帧 JSON-RPC 消息）。
 */
export function parseMcpResponseBody(body: string, contentType = ""): JsonRpcMessage[] {
  const text = body.trim();
  if (!text) return [];

  const looksLikeSse =
    contentType.includes("text/event-stream") ||
    /^(event|data|id|retry):/.test(text.slice(0, 32));

  if (!looksLikeSse) {
    const parsed = JSON.parse(text) as JsonRpcMessage | JsonRpcMessage[];
    return Array.isArray(parsed) ? parsed : [parsed];
  }

  const messages: JsonRpcMessage[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n")
      .trim();
    if (!data || data === "[DONE]") continue;
    try {
      const parsed = JSON.parse(data) as JsonRpcMessage | JsonRpcMessage[];
      if (Array.isArray(parsed)) messages.push(...parsed);
      else messages.push(parsed);
    } catch {
      log.debug("忽略无法解析的 SSE 帧");
    }
  }
  return messages;
}

function isConnectionError(err: unknown): boolean {
  if (!(err instanceof McpHttpError)) return false;
  if (typeof err.status === "number") return err.status >= 500 || err.status === 408 || err.status === 429;
  return true; // fetch 层异常（DNS/连接/超时）
}

export { isConnectionError as isMcpConnectionError };

/**
 * 极简 MCP Streamable HTTP 客户端。
 *
 * 只实现本项目用到的方法（initialize / tools/list / tools/call），
 * 避免把完整 SDK 拉进 API 进程；实现参考 MCP 2025-06-18 传输约定：
 * - 单个 POST 端点，请求体是 JSON-RPC；
 * - 服务端可选返回 `Mcp-Session-Id`，后续请求需回传；
 * - initialize 之后带 `MCP-Protocol-Version` 头；
 * - 会话失效（400/404）时重建一次会话再重试。
 */
export class McpHttpClient {
  private readonly url: string;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly requestTimeoutMs: number;
  private readonly initTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  private nextId = 1;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private closed = false;

  constructor(options: McpHttpOptions) {
    this.url = options.url;
    this.clientName = options.clientName ?? "cloud-agent";
    this.clientVersion = options.clientVersion ?? "1.0.0";
    this.requestTimeoutMs = options.requestTimeoutMs ?? 20_000;
    this.initTimeoutMs = options.initTimeoutMs ?? 10_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get endpoint(): string {
    return this.url;
  }

  async initialize(): Promise<void> {
    if (this.initialized || this.closed) return;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        const result = (await this.rpc(
          "initialize",
          {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: this.clientName, version: this.clientVersion },
          },
          this.initTimeoutMs,
        )) as { protocolVersion?: unknown } | undefined;

        this.protocolVersion =
          typeof result?.protocolVersion === "string" ? result.protocolVersion : MCP_PROTOCOL_VERSION;
        this.initialized = true;
        await this.notify("notifications/initialized").catch(() => {
          /* 无状态服务端可能直接丢弃该通知，忽略即可 */
        });
      })().finally(() => {
        this.initPromise = null;
      });
    }
    await this.initPromise;
  }

  async listTools(): Promise<McpToolDefinition[]> {
    const result = (await this.callWithSession("tools/list", {})) as
      | { tools?: McpToolDefinition[] }
      | undefined;
    return Array.isArray(result?.tools) ? result.tools : [];
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    const result = (await this.callWithSession("tools/call", { name, arguments: args })) as
      | McpToolCallResult
      | undefined;
    if (!result || !Array.isArray(result.content)) {
      throw new McpHttpError(`MCP 工具 ${name} 返回了无法识别的结果`);
    }
    return result;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.sessionId) {
      await this.sendRequest("DELETE", null).catch(() => undefined);
    }
    this.sessionId = null;
    this.initialized = false;
  }

  private async callWithSession(
    method: string,
    params: Record<string, unknown>,
    retried = false,
  ): Promise<unknown> {
    await this.initialize();
    try {
      return await this.rpc(method, params, this.requestTimeoutMs);
    } catch (err) {
      const staleSession =
        !retried &&
        err instanceof McpHttpError &&
        (err.status === 400 || err.status === 404) &&
        Boolean(this.sessionId);
      if (!staleSession) throw err;
      log.debug(`MCP 会话失效（${(err as McpHttpError).status}），重建后重试 ${method}`);
      this.sessionId = null;
      this.initialized = false;
      return this.callWithSession(method, params, true);
    }
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
    if (this.protocolVersion) headers["mcp-protocol-version"] = this.protocolVersion;
    return headers;
  }

  private async rpc(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const response = await this.post(body, timeoutMs);
    const text = await response.text().catch(() => "");
    const messages = parseMcpResponseBody(text, response.headers.get("content-type") ?? "");
    const message =
      messages.find((item) => item.id === id) ?? messages.find((item) => item.id !== undefined);

    if (!message) {
      throw new McpHttpError(
        `MCP 服务返回空响应（${method}, HTTP ${response.status}）：${text.slice(0, 200)}`,
        { status: response.status },
      );
    }
    if (message.error) {
      throw new McpHttpError(message.error.message || `MCP 调用失败（${method}）`, {
        code: message.error.code,
        data: message.error.data,
        status: response.status,
      });
    }
    return message.result;
  }

  private async notify(method: string): Promise<void> {
    const body = JSON.stringify({ jsonrpc: "2.0", method, params: {} });
    const response = await this.post(body, this.initTimeoutMs);
    await response.text().catch(() => "");
  }

  private async post(body: string, timeoutMs: number): Promise<Response> {
    if (this.closed) throw new McpHttpError("MCP 客户端已关闭");
    let response: Response;
    try {
      response = await this.fetchImpl(this.url, {
        method: "POST",
        headers: this.buildHeaders(),
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new McpHttpError(`无法连接 MCP 服务 ${this.url}：${message}`);
    }

    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new McpHttpError(
        `MCP 服务返回 HTTP ${response.status}${detail ? `：${detail.slice(0, 200)}` : ""}`,
        { status: response.status },
      );
    }
    return response;
  }

  private async sendRequest(method: string, body: string | null): Promise<void> {
    await this.fetchImpl(this.url, {
      method,
      headers: this.buildHeaders(),
      body: body ?? undefined,
      signal: AbortSignal.timeout(this.initTimeoutMs),
    });
  }
}
