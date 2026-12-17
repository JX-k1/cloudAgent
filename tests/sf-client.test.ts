import assert from "node:assert/strict";
import test from "node:test";

import {
  __setSfFetch,
  buildHeaders,
  buildQuery,
  describeAuth,
  sfMcpTool,
  sfRequest,
  trimBaseUrl,
  type SfAdminAuth,
  type SfRequestInput,
  type SfWorkspaceAuth,
} from "../src/executors/sf/client";
import { SfError, isBindingConflict, isCapacityError, readableSfError } from "../src/executors/sf/errors";
import { decodeMasterKey, decryptSecret, encryptSecret, maskKey, redactSecrets } from "../src/executors/sf/secrets";

const ADMIN: SfAdminAuth = {
  kind: "admin",
  provisionKey: "sfp_abcdefghijklmnop",
  ingressToken: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};
const WORKSPACE: SfWorkspaceAuth = { kind: "workspace", apiKey: "sfu_abcdefghijklmnop" };

function fakeFetch(handler: (url: string, init: any) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: any }> = [];
  const impl = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function baseInput(overrides: Partial<SfRequestInput> = {}): SfRequestInput {
  return {
    baseUrl: "http://sf.example.test/",
    auth: WORKSPACE,
    path: "/web/tasks",
    skipLog: true,
    maxRetries: 0,
    ...overrides,
  };
}

test.afterEach(() => {
  __setSfFetch(null);
});

/* ── 请求纪律 ── */

test("trimBaseUrl 去掉尾部斜杠", () => {
  assert.equal(trimBaseUrl("http://a.test///"), "http://a.test");
  assert.equal(trimBaseUrl("  http://a.test  "), "http://a.test");
});

test("buildQuery 跳过空值并按 URL 编码", () => {
  assert.equal(
    buildQuery({ since: 0, purpose: "analysis", agentId: "", modelTier: null, x: undefined }),
    "?since=0&purpose=analysis",
  );
  assert.equal(buildQuery({}), "");
});

test("管理面请求带 sfp_ 与入口令牌，且从不发送 Origin", () => {
  const headers = buildHeaders({ ...baseInput({ auth: ADMIN }) });
  assert.equal(headers.authorization, `Bearer ${ADMIN.provisionKey}`);
  assert.equal(headers["x-sf-provision-ingress"], ADMIN.ingressToken);
  assert.equal(headers.origin, undefined);
  assert.equal(headers["content-type"], undefined, "GET 无 body 不应声明 JSON");
});

test("工作区请求带 sfu_ 与 x-project-id", () => {
  const headers = buildHeaders({ ...baseInput({ projectId: "proj-1" }) });
  assert.equal(headers.authorization, `Bearer ${WORKSPACE.apiKey}`);
  assert.equal(headers["x-project-id"], "proj-1");
  assert.equal(headers["x-sf-provision-ingress"], undefined);
});

test("带 body 的 POST 才声明 content-type；DELETE 无 body 不声明", () => {
  const post = buildHeaders({ ...baseInput({ method: "POST", body: { a: 1 } }) });
  assert.equal(post["content-type"], "application/json");
  const del = buildHeaders({ ...baseInput({ method: "DELETE" }) });
  assert.equal(del["content-type"], undefined);
});

test("sfRequest 实际发出的请求头不含 Origin，且 GET 不带 body", async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ ok: true }));
  __setSfFetch(impl);
  await sfRequest({ ...baseInput(), path: "/web/tasks" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.body, undefined);
  assert.equal(calls[0].init.headers.origin, undefined);
  assert.match(calls[0].url, /^http:\/\/sf\.example\.test\/web\/tasks$/);
});

/* ── 错误映射 ── */

test("非 2xx 抛 SfError，且不可重试的 4xx 只请求一次", async () => {
  const { impl, calls } = fakeFetch(() =>
    jsonResponse({ error: "valid definitionId and optional agentId required" }, 400),
  );
  __setSfFetch(impl);
  const err = await sfRequest({ ...baseInput(), maxRetries: 3 }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof SfError);
  assert.equal(err.status, 400);
  assert.equal(calls.length, 1, "400 不应重试");
  assert.match(readableSfError(err), /项目未配置执行定义/);
});

test("GET 遇到 429 会退避重试并最终成功", async () => {
  let count = 0;
  const { impl, calls } = fakeFetch(() => {
    count += 1;
    return count === 1
      ? jsonResponse({ error: "quota exceeded" }, 429)
      : jsonResponse({ status: "ok" });
  });
  __setSfFetch(impl);
  const data = await sfRequest({ ...baseInput(), maxRetries: 2, retryBaseMs: 1 });
  assert.deepEqual(data, { status: "ok" });
  assert.equal(calls.length, 2);
});

test("没有 requestId 的 POST 失败不重试（避免重复下单）", async () => {
  const { impl, calls } = fakeFetch(() => jsonResponse({ error: "boom" }, 500));
  __setSfFetch(impl);
  await assert.rejects(() => sfRequest({ ...baseInput({ method: "POST", body: { a: 1 } }), maxRetries: 2, retryBaseMs: 1 }));
  assert.equal(calls.length, 1);
});

test("带 requestId 的 POST 可安全重试", async () => {
  let count = 0;
  const { impl } = fakeFetch(() => {
    count += 1;
    return count === 1 ? jsonResponse({ error: "boom" }, 503) : jsonResponse({ id: "t1" });
  });
  __setSfFetch(impl);
  const data = await sfRequest({
    ...baseInput({ method: "POST", body: { title: "x" } }),
    requestId: "ca-1-start",
    maxRetries: 2,
    retryBaseMs: 1,
  });
  assert.deepEqual(data, { id: "t1" });
});

test("网络错误包装为 status=0 的 SfError，并提示不可达", async () => {
  const { impl } = fakeFetch(() => {
    throw new Error("ECONNREFUSED");
  });
  __setSfFetch(impl);
  const err = await sfRequest({ ...baseInput(), maxRetries: 0 }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof SfError);
  assert.equal(err.status, 0);
  assert.match(err.message, /不可达/);
});

test("错误文案映射：缺 scope / 项目未选 / 客户不存在 / 密码通道", () => {
  const cases: Array<[SfError, RegExp]> = [
    [new SfError({ status: 403, message: "API key is missing the issues:write scope" }), /缺少权限：issues:write/],
    [new SfError({ status: 400, message: "project selection required" }), /需要显式指定 SF 项目/],
    [new SfError({ status: 404, message: "customer not found" }), /集成域内不存在该客户/],
    [new SfError({ status: 401, message: "platform sign-in required" }), /鉴权失败/],
    [new SfError({ status: 403, message: "cross-origin request rejected" }), /Origin 不匹配/],
    [new SfError({ status: 401, message: "provision key required" }), /开通密钥/],
  ];
  for (const [err, pattern] of cases) {
    assert.match(readableSfError(err), pattern, err.message);
  }
});

test("实测口径：task definition not found 指向缺执行定义，而非“入口未开放”", () => {
  const err = new SfError({ status: 404, message: "task definition not found" });
  assert.match(readableSfError(err), /没有可用的执行定义/);
  assert.doesNotMatch(readableSfError(err), /入口/);
  // 纯 not found（机对机入口未开）仍然按入口提示
  assert.match(readableSfError(new SfError({ status: 404, message: "not found" })), /未开放该入口/);
});

test("容量类与绑定冲突类错误可区分", () => {
  assert.equal(isCapacityError(new SfError({ status: 429, message: "too many" })), true);
  assert.equal(isCapacityError(new SfError({ status: 400, message: "valid definitionId required" })), false);
  assert.equal(isBindingConflict(new SfError({ status: 409, message: "binding revision conflict" })), true);
  assert.equal(isBindingConflict(new SfError({ status: 409, message: "project key already exists" })), false);
});

/* ── 密钥与脱敏 ── */

test("AES-256-GCM 加解密往返，密文每次不同", () => {
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
  const plain = "sfu_abcdefghijklmnopqrstuvwxyz";
  const a = encryptSecret(plain, key);
  const b = encryptSecret(plain, key);
  assert.notDeepEqual(a, b, "IV 随机，密文应不同");
  assert.equal(decryptSecret(a, key), plain);
  assert.equal(decryptSecret(b, key), plain);
});

test("decodeMasterKey 校验长度与 base64", () => {
  const good = Buffer.alloc(32, 7).toString("base64");
  assert.equal(decodeMasterKey(good).length, 32);
  assert.throws(() => decodeMasterKey(""), /未配置/);
  assert.throws(() => decodeMasterKey(Buffer.alloc(16).toString("base64")), /32 字节/);
});

test("maskKey 只保留前缀，短串直接打码", () => {
  assert.match(maskKey("sfu_abcdefghijklmnop"), /^sfu_abcdefgh…$/);
  assert.equal(maskKey("short"), "***");
  assert.equal(maskKey(null), "");
});

test("redactSecrets 抹掉密钥字段与 sf 前缀明文", () => {
  const input = {
    authorization: "Bearer sfu_secret",
    nested: { apiKey: "sfp_secret", note: "sfu_plaintextvalue" },
    list: [{ token: "t" }],
    keep: 1,
  };
  const out = redactSecrets(input) as any;
  assert.equal(out.authorization, "***");
  assert.equal(out.nested.apiKey, "***");
  assert.match(out.nested.note, /^sfu_plaintex…$/);
  assert.equal(out.list[0].token, "***");
  assert.equal(out.keep, 1);
});

test("describeAuth 不泄露明文", () => {
  assert.deepEqual(describeAuth(ADMIN).provisionKey, "sfp_abcdefgh…");
  assert.equal(describeAuth(WORKSPACE).apiKey, "sfu_abcdefgh…");
  assert.deepEqual(describeAuth({ kind: "none" }), { kind: "none" });
});

/* ── 客户 MCP 通道（v0.7.23：initialize_project 只有 MCP 面）── */

function mcpInput(overrides: Partial<Parameters<typeof sfMcpTool>[0]> = {}) {
  return {
    baseUrl: "http://sf.example.test",
    auth: WORKSPACE,
    projectId: "p1",
    name: "initialize_project",
    args: { projectId: "p1", bundleTemplate: "fullstack-software-delivery", requestId: "r1" },
    skipLog: true,
    ...overrides,
  } as any;
}

test("sfMcpTool 走 tools/call，带 x-project-id，优先取 structuredContent", async () => {
  const { impl, calls } = fakeFetch(() =>
    jsonResponse({ jsonrpc: "2.0", id: "r1", result: { structuredContent: { intakeAgentId: "a1", roomReady: true } } }),
  );
  __setSfFetch(impl);
  const out = await sfMcpTool(mcpInput());
  assert.deepEqual(out, { intakeAgentId: "a1", roomReady: true });
  assert.equal(calls[0].url, "http://sf.example.test/web/mcp");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.method, "tools/call");
  assert.equal(body.params.name, "initialize_project");
  assert.equal(body.params.arguments.bundleTemplate, "fullstack-software-delivery");
  assert.equal(calls[0].init.headers["x-project-id"], "p1");
});

test("sfMcpTool 兼容 content[].text 的 JSON 回执", async () => {
  const { impl } = fakeFetch(() =>
    jsonResponse({
      jsonrpc: "2.0",
      id: "r1",
      result: { content: [{ type: "text", text: JSON.stringify({ ok: 1, roles: ["coordinator"] }) }] },
    }),
  );
  __setSfFetch(impl);
  assert.deepEqual(await sfMcpTool(mcpInput()), { ok: 1, roles: ["coordinator"] });
});

test("sfMcpTool 把 HTTP 200 里的 result.isError 翻成异常（不能静默成功）", async () => {
  const { impl } = fakeFetch(() =>
    jsonResponse({
      jsonrpc: "2.0",
      id: "r1",
      result: { isError: true, content: [{ type: "text", text: "project selection required" }] },
    }),
  );
  __setSfFetch(impl);
  await assert.rejects(() => sfMcpTool(mcpInput()), (err: any) => {
    assert.ok(err instanceof SfError);
    assert.equal(err.code, "SF_MCP_ISERROR");
    assert.match(err.message, /project selection required/);
    return true;
  });
});

test("sfMcpTool 把 JSON-RPC error 翻成异常", async () => {
  const { impl } = fakeFetch(() =>
    jsonResponse({ jsonrpc: "2.0", id: "r1", error: { code: -32602, message: "project selection required" } }),
  );
  __setSfFetch(impl);
  await assert.rejects(() => sfMcpTool(mcpInput()), /project selection required/);
});
