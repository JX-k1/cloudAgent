import assert from "node:assert/strict";
import { test } from "node:test";
import {
  McpHttpClient,
  McpHttpError,
  parseMcpResponseBody,
} from "../src/mcp/httpClient";
import { startFakeMcpServer } from "./fixtures/fake-http-mcp";

test("parseMcpResponseBody 同时支持 JSON 与 SSE 响应体", () => {
  const json = parseMcpResponseBody('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}');
  assert.equal(json.length, 1);
  assert.deepEqual(json[0].result, { ok: true });

  const sse = parseMcpResponseBody(
    'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n',
  );
  assert.equal(sse.length, 1);
  assert.equal(sse[0].id, 2);

  const multi = parseMcpResponseBody(
    [
      'data: {"jsonrpc":"2.0","method":"notifications/message","params":{}}',
      "",
      'data: {"jsonrpc":"2.0","id":3,"result":{"value":7}}',
      "",
    ].join("\n"),
  );
  assert.equal(multi.length, 2);
  assert.equal(multi[1].id, 3);

  assert.deepEqual(parseMcpResponseBody("   "), []);
});

test("MCP HTTP 客户端完成握手、列表与工具调用（JSON 传输 + 会话头）", async () => {
  const server = await startFakeMcpServer({
    sessionId: "sess-1",
    tools: [{ name: "search_docs", description: "检索" }],
    onToolCall: (name, args) => ({ text: JSON.stringify({ name, args }) }),
  });
  const client = new McpHttpClient({ url: server.url, requestTimeoutMs: 5000 });

  try {
    const tools = await client.listTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "search_docs");

    const result = await client.callTool("search_docs", { query: "I2C" });
    assert.equal(result.isError, undefined);
    assert.equal(result.content[0].type, "text");
    assert.deepEqual(JSON.parse(result.content[0].text as string), {
      name: "search_docs",
      args: { query: "I2C" },
    });

    // 第二次请求应带上 initialize 拿到的会话与协议版本头
    const last = server.requests[server.requests.length - 1];
    assert.equal(last.sessionId, "sess-1");
    assert.equal(last.protocolVersion, "2025-06-18");
    // 通知也被发送过
    assert.ok(server.requests.some((item) => item.method === "notifications/initialized"));
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP HTTP 客户端支持 SSE 传输与无状态服务端", async () => {
  const server = await startFakeMcpServer({
    transport: "sse",
    sessionId: null,
    onToolCall: () => ({ text: "命中 1 页" }),
  });
  const client = new McpHttpClient({ url: server.url, requestTimeoutMs: 5000 });
  try {
    const result = await client.callTool("search_docs", { query: "GPIO48" });
    assert.equal(result.content[0].text, "命中 1 页");
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP HTTP 客户端在会话失效（404）后重建会话并重试一次", async () => {
  const server = await startFakeMcpServer({
    sessionId: "sess-2",
    expireSessionOnce: true,
    onToolCall: () => ({ text: "ok" }),
  });
  const client = new McpHttpClient({ url: server.url, requestTimeoutMs: 5000 });
  try {
    const result = await client.callTool("search_docs", { query: "x" });
    assert.equal(result.content[0].text, "ok");
    assert.ok(server.requests.filter((item) => item.method === "initialize").length >= 2);
  } finally {
    await client.close();
    await server.close();
  }
});

test("MCP HTTP 客户端把工具级错误与连接错误区分开", async () => {
  const server = await startFakeMcpServer({
    onToolCall: (name) => ({ text: `页面不存在: ${name}`, isError: true }),
  });
  const client = new McpHttpClient({ url: server.url, requestTimeoutMs: 5000 });
  try {
    const result = await client.callTool("get_page", { route: "/missing" });
    assert.equal(result.isError, true);
  } finally {
    await client.close();
    await server.close();
  }

  const dead = new McpHttpClient({
    url: "http://127.0.0.1:9/mcp",
    requestTimeoutMs: 800,
    initTimeoutMs: 800,
  });
  await assert.rejects(
    dead.callTool("search_docs", {}),
    (error: unknown) => error instanceof McpHttpError && /无法连接 MCP 服务/.test(error.message),
  );
});
