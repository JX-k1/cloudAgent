import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getDocsSettingsSync,
  normalizeDocsInitTimeoutMs,
  normalizeDocsMcpUrl,
  normalizeDocsRequestTimeoutMs,
  normalizeDocsSiteUrl,
} from "../src/db/docsSettings";
import {
  createChipDocsTools,
  loadChipDocsConfig,
  probeDocsMcp,
  resolveDocsSiteUrl,
  type ChipDocsConfig,
} from "../src/mcp/chipDocs";
import { startFakeMcpServer } from "./fixtures/fake-http-mcp";

const ENV = {
  SMARTPI_DOCS_MCP_URL: "http://localhost:4322/mcp",
  SMARTPI_DOCS_ENABLED: "1",
  SMARTPI_DOCS_TIMEOUT_MS: "15000",
  SMARTPI_DOCS_INIT_TIMEOUT_MS: "8000",
} as NodeJS.ProcessEnv;

const PAGES = [
  { contentType: "knowledge", route: "/esp32/troubleshooting", title: "ESP32 常见问题排查" },
  { contentType: "doc", route: "/platform/knowledge-and-tools", title: "知识与工具" },
];

function config(url: string): ChipDocsConfig {
  return { enabled: true, url, requestTimeoutMs: 5000, initTimeoutMs: 5000 };
}

test("MCP 地址校验：去空白与末尾斜杠，只接受 http/https", () => {
  assert.equal(normalizeDocsMcpUrl(" http://localhost:4322/mcp/ "), "http://localhost:4322/mcp");
  assert.equal(normalizeDocsMcpUrl("https://docs.example.com/mcp"), "https://docs.example.com/mcp");
  // 空值表示跟随 .env
  assert.equal(normalizeDocsMcpUrl(""), "");
  assert.equal(normalizeDocsMcpUrl(null), "");

  assert.throws(() => normalizeDocsMcpUrl("docs.example.com/mcp"), /不是合法 URL/);
  assert.throws(() => normalizeDocsMcpUrl("ftp://docs.example.com/mcp"), /http\/https/);
  assert.throws(() => normalizeDocsSiteUrl("ws://docs.example.com"), /http\/https/);
});

test("超时校验：留空回落到环境变量，非法值报错，超范围夹到边界", () => {
  assert.equal(normalizeDocsRequestTimeoutMs(""), null);
  assert.equal(normalizeDocsRequestTimeoutMs(null), null);
  assert.equal(normalizeDocsRequestTimeoutMs(1500), 1500);
  assert.equal(normalizeDocsRequestTimeoutMs("500"), 1000);
  assert.equal(normalizeDocsRequestTimeoutMs(999_999), 120_000);
  assert.equal(normalizeDocsInitTimeoutMs(999_999), 60_000);
  assert.throws(() => normalizeDocsRequestTimeoutMs("abc"), /必须是正整数/);
  assert.throws(() => normalizeDocsInitTimeoutMs(-1), /必须是正整数/);
});

test("生效配置：后台覆盖 > .env > 内置默认", () => {
  // 没有后台覆盖时完全跟随 .env
  const fromEnv = loadChipDocsConfig(ENV, {});
  assert.deepEqual(fromEnv, {
    enabled: true,
    url: "http://localhost:4322/mcp",
    requestTimeoutMs: 15000,
    initTimeoutMs: 8000,
  });

  // 后台填了地址就覆盖 .env，其余字段继续跟随 .env
  const overridden = loadChipDocsConfig(ENV, {
    url: "https://docs.example.com/mcp",
    requestTimeoutMs: 30000,
  });
  assert.equal(overridden.url, "https://docs.example.com/mcp");
  assert.equal(overridden.requestTimeoutMs, 30000);
  assert.equal(overridden.initTimeoutMs, 8000);
  assert.equal(overridden.enabled, true);

  // 后台把覆盖项清空（空串）时回落到 .env
  const cleared = loadChipDocsConfig(ENV, { url: "", siteUrl: "" });
  assert.equal(cleared.url, "http://localhost:4322/mcp");

  // 后台停用优先于 .env 的启用
  const disabled = loadChipDocsConfig(ENV, { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.deepEqual(createChipDocsTools(disabled), []);

  // 服务未初始化数据库时，默认 override 为空对象，等价于只读 .env
  assert.deepEqual(getDocsSettingsSync(), {});
  assert.deepEqual(loadChipDocsConfig(ENV), fromEnv);
});

test("文档站页面地址：后台配置 > SMARTPI_DOCS_SITE_URL > 由 MCP 地址推导", () => {
  const previous = process.env.SMARTPI_DOCS_SITE_URL;
  delete process.env.SMARTPI_DOCS_SITE_URL;
  try {
    assert.equal(
      resolveDocsSiteUrl(config("http://localhost:4322/mcp"), ""),
      "http://localhost:4322",
    );
    assert.equal(
      resolveDocsSiteUrl(config("http://localhost:4322/mcp/"), ""),
      "http://localhost:4322",
    );
    // 后台覆盖优先
    assert.equal(
      resolveDocsSiteUrl(config("http://localhost:4322/mcp"), "https://docs.example.com/"),
      "https://docs.example.com",
    );

    process.env.SMARTPI_DOCS_SITE_URL = "https://env-docs.example.com/";
    assert.equal(
      resolveDocsSiteUrl(config("http://localhost:4322/mcp"), ""),
      "https://env-docs.example.com",
    );
    // 后台配置仍然优先于环境变量
    assert.equal(
      resolveDocsSiteUrl(config("http://localhost:4322/mcp"), "https://docs.example.com"),
      "https://docs.example.com",
    );
  } finally {
    if (previous === undefined) delete process.env.SMARTPI_DOCS_SITE_URL;
    else process.env.SMARTPI_DOCS_SITE_URL = previous;
  }
});

test("测试连接：握手成功返回工具与页面样例，失败返回可读错误", async () => {
  const server = await startFakeMcpServer({
    tools: [
      { name: "list_pages", description: "列出页面" },
      { name: "search_docs", description: "检索" },
    ],
    onToolCall: (name, args) => {
      if (name === "list_pages") {
        assert.deepEqual(args, {});
        return { text: JSON.stringify(PAGES) };
      }
      return { text: "unexpected", isError: true };
    },
  });

  try {
    const probe = await probeDocsMcp(server.url, { requestTimeoutMs: 5000, initTimeoutMs: 5000 });
    assert.equal(probe.ok, true);
    assert.equal(probe.pageCount, 2);
    assert.deepEqual(probe.samples, ["ESP32 常见问题排查", "知识与工具"]);
    assert.deepEqual(probe.tools, ["list_pages", "search_docs"]);
    assert.equal(probe.error, undefined);
  } finally {
    await server.close();
  }

  const dead = await probeDocsMcp("http://127.0.0.1:9/mcp", {
    requestTimeoutMs: 1500,
    initTimeoutMs: 1500,
  });
  assert.equal(dead.ok, false);
  assert.ok(dead.error, "连接失败时应有错误说明");
});
