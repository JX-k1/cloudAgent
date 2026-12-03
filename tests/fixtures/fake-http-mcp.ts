import http from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeMcpToolResult {
  text: string;
  isError?: boolean;
}

export interface FakeMcpOptions {
  /** json: 直接返回 application/json；sse: 用 text/event-stream 返回同一份 JSON-RPC 消息 */
  transport?: "json" | "sse";
  /** null 表示无状态服务端（不回 Mcp-Session-Id） */
  sessionId?: string | null;
  tools?: { name: string; description?: string }[];
  onToolCall?: (name: string, args: Record<string, unknown>) => FakeMcpToolResult;
  /** 命中后返回 404（模拟会话过期），只生效一次 */
  expireSessionOnce?: boolean;
}

export interface FakeMcpServer {
  url: string;
  requests: { method: string; sessionId: string | null; protocolVersion: string | null }[];
  close: () => Promise<void>;
}

const hasSession = (headers: http.IncomingHttpHeaders): boolean =>
  typeof headers["mcp-session-id"] === "string";

/**
 * 最小 Streamable HTTP MCP 假服务端，供 src/mcp/httpClient 的测试使用。
 */
export async function startFakeMcpServer(options: FakeMcpOptions = {}): Promise<FakeMcpServer> {
  const transport = options.transport ?? "json";
  const sessionId = options.sessionId === undefined ? "test-session" : options.sessionId;
  const tools = options.tools ?? [{ name: "echo", description: "回显参数" }];
  const requests: FakeMcpServer["requests"] = [];
  let expireArmed = Boolean(options.expireSessionOnce);

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body: any = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      requests.push({
        method: body?.method ?? req.method ?? "",
        sessionId: (req.headers["mcp-session-id"] as string) ?? null,
        protocolVersion: (req.headers["mcp-protocol-version"] as string) ?? null,
      });

      if (expireArmed && hasSession(req.headers) && body?.id !== undefined) {
        expireArmed = false;
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("session expired");
        return;
      }

      if (req.method === "DELETE") {
        res.writeHead(204);
        res.end();
        return;
      }

      const send = (message: unknown) => {
        const payload = JSON.stringify(message);
        if (sessionId) res.setHeader("mcp-session-id", sessionId);
        if (transport === "sse") {
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          res.write(`event: message\ndata: ${payload}\n\n`);
          res.end();
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(payload);
        }
      };

      if (!body || body.jsonrpc !== "2.0") {
        res.writeHead(400);
        res.end("bad request");
        return;
      }

      if (body.id === undefined) {
        // 通知（notifications/initialized）：按规范回 202
        res.writeHead(202);
        res.end();
        return;
      }

      switch (body.method) {
        case "initialize":
          send({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "fake-docs", version: "0.0.0" },
            },
          });
          return;
        case "tools/list":
          send({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: tools.map((tool) => ({ ...tool, inputSchema: { type: "object" } })) },
          });
          return;
        case "tools/call": {
          const handler = options.onToolCall;
          const result = handler
            ? handler(String(body.params?.name ?? ""), (body.params?.arguments ?? {}) as Record<string, unknown>)
            : { text: JSON.stringify(body.params?.arguments ?? {}) };
          send({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              content: [{ type: "text", text: result.text }],
              ...(result.isError ? { isError: true } : {}),
            },
          });
          return;
        }
        default:
          send({
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: `未知方法 ${body.method}` },
          });
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
