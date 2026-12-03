import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatOpenAI } from "@langchain/openai";
import {
  createChipDocsTools,
  formatPageList,
  formatSearchResults,
  getChipDocsGateway,
  loadChipDocsConfig,
  resetChipDocsGateways,
  type ChipDocsConfig,
} from "../src/mcp/chipDocs";
import { startFakeMcpServer } from "./fixtures/fake-http-mcp";

const PAGES = [
  {
    contentType: "knowledge",
    route: "/esp32/troubleshooting",
    title: "ESP32 常见问题排查",
    description: "围绕版本、GPIO、串口、I2C 给出排查顺序。",
    facets: { module: "esp32", chip: "esp32-family", reviewStatus: "source-checked" },
  },
  {
    contentType: "changelog",
    route: "/changelog/v0-1-0",
    title: "SmartPi Code Documentation v0.1.0",
  },
];

const SEARCH_HITS = [
  {
    contentType: "knowledge",
    route: "/esp32/troubleshooting",
    title: "ESP32 常见问题排查",
    excerpt: "围绕版本、GPIO、串口、I2C、按键和 BOX 依赖给出有来源的排查顺序。",
    facets: {
      module: "esp32",
      chip: "esp32-family",
      framework: "mixed",
      sdkVersion: "mixed",
      kind: "troubleshooting",
      reviewStatus: "source-checked",
    },
  },
  {
    contentType: "knowledge",
    route: "/esp32/official/esp-idf",
    title: "ESP-IDF 官方资料地图",
    excerpt: "固定提交的 API 头文件与示例入口。",
    facets: { module: "esp32", framework: "esp-idf", sdkVersion: "v5.5.4" },
  },
];

const PAGE_MARKDOWN = [
  "---",
  'title: "ESP32 常见问题排查"',
  "type: knowledge",
  "reviewStatus: source-checked",
  "---",
  "",
  "## 排查顺序",
  "",
  "先确认版本，再看 GPIO 复用。",
].join("\n");

function config(url: string): ChipDocsConfig {
  return { enabled: true, url, requestTimeoutMs: 5000, initTimeoutMs: 5000 };
}

function findTool(tools: ReturnType<typeof createChipDocsTools>, name: string) {
  const tool = tools.find((item) => item.name === name);
  assert.ok(tool, `缺少工具 ${name}`);
  return tool!;
}

test("格式化：检索结果包含 route、摘要与 facets", () => {
  const text = formatSearchResults(SEARCH_HITS, 5);
  assert.match(text, /命中 2 页/);
  assert.match(text, /route: \/esp32\/troubleshooting/);
  assert.match(text, /module=esp32/);
  assert.match(text, /摘要: 围绕版本/);
  assert.match(text, /read_chip_doc/);

  const empty = formatSearchResults([], 5);
  assert.match(empty, /没有命中/);
});

test("格式化：页面列表按内容类型分组并支持截断", () => {
  const text = formatPageList(PAGES, 50);
  assert.match(text, /共 2 页/);
  assert.match(text, /## knowledge/);
  assert.match(text, /## changelog/);
  assert.match(text, /ESP32 常见问题排查 → \/esp32\/troubleshooting/);

  const truncated = formatPageList(PAGES, 1);
  assert.match(truncated, /仅列出前 1 页/);
});

test("芯片文档工具调用 MCP 并输出可读文本", async () => {
  resetChipDocsGateways();
  const server = await startFakeMcpServer({
    onToolCall: (name, args) => {
      if (name === "list_pages") return { text: JSON.stringify(PAGES) };
      if (name === "search_docs") {
        assert.equal(args.query, "I2C 超时");
        assert.deepEqual(args.filters, { module: "esp32" });
        assert.equal(args.limit, 2);
        assert.deepEqual(args.contentTypes, ["knowledge"]);
        return { text: JSON.stringify(SEARCH_HITS) };
      }
      if (name === "get_page") {
        assert.equal(args.route, "/esp32/troubleshooting");
        return { text: PAGE_MARKDOWN };
      }
      return { text: "unknown", isError: true };
    },
  });

  const tools = createChipDocsTools(config(server.url));
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["list_chip_docs", "search_chip_docs", "read_chip_doc"],
  );

  try {
    const listed = await findTool(tools, "list_chip_docs").invoke({});
    assert.match(String(listed), /ESP32 常见问题排查/);

    const searched = await findTool(tools, "search_chip_docs").invoke({
      query: "I2C 超时",
      contentType: "knowledge",
      filters: { module: "esp32" },
      limit: 2,
    });
    assert.match(String(searched), /\/esp32\/official\/esp-idf/);

    // route 缺少前导斜杠时自动补全
    const page = await findTool(tools, "read_chip_doc").invoke({ route: "esp32/troubleshooting" });
    assert.match(String(page), /## 排查顺序/);
    assert.match(String(page), /reviewStatus: source-checked/);
  } finally {
    resetChipDocsGateways();
    await server.close();
  }
});

test("工具级错误与不可用服务返回提示文本而不是抛异常", async () => {
  resetChipDocsGateways();
  const server = await startFakeMcpServer({
    onToolCall: () => ({ text: "页面不存在", isError: true }),
  });
  try {
    const tools = createChipDocsTools(config(server.url));
    const text = String(await findTool(tools, "read_chip_doc").invoke({ route: "/nope" }));
    assert.match(text, /读取 \/nope 失败：页面不存在/);
  } finally {
    resetChipDocsGateways();
    await server.close();
  }

  resetChipDocsGateways();
  const dead = config("http://127.0.0.1:9/mcp");
  const tools = createChipDocsTools(dead);
  const text = String(await findTool(tools, "search_chip_docs").invoke({ query: "x" }));
  assert.match(text, /芯片文档服务不可用/);
  resetChipDocsGateways();
});

test("连续失败后熔断，避免每轮对话都等待超时", async () => {
  resetChipDocsGateways();
  const gateway = getChipDocsGateway({
    enabled: true,
    url: "http://127.0.0.1:9/mcp",
    requestTimeoutMs: 500,
    initTimeoutMs: 500,
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(gateway.call("list_pages", {}));
  }
  const started = Date.now();
  await assert.rejects(gateway.call("list_pages", {}), /秒内不再重试/);
  assert.ok(Date.now() - started < 200, "熔断后应立即返回");
  resetChipDocsGateways();
});

test("SMARTPI_DOCS_ENABLED=0 时不注册任何工具", async () => {
  const fromEnv = loadChipDocsConfig({
    SMARTPI_DOCS_ENABLED: "0",
    SMARTPI_DOCS_MCP_URL: "http://127.0.0.1:9/mcp",
  } as NodeJS.ProcessEnv);
  assert.equal(fromEnv.enabled, false);
  assert.deepEqual(createChipDocsTools(fromEnv), []);

  const defaults = loadChipDocsConfig({} as NodeJS.ProcessEnv);
  assert.equal(defaults.enabled, true);
  assert.match(defaults.url, /\/mcp$/);
  assert.equal(defaults.requestTimeoutMs, 20000);
});

test("三个工具能绑定成 ChatOpenAI 的函数调用 schema", async () => {
  const tools = createChipDocsTools(config("http://127.0.0.1:9/mcp"));
  const model = new ChatOpenAI({ apiKey: "test-key", model: "test-model" });
  // ChatOpenAI 把绑定后的工具放在 defaultOptions.tools 上（内部结构，注意版本升级）
  const bound = model.bindTools(tools) as unknown as {
    defaultOptions?: { tools?: any[] };
  };
  const serialized = bound.defaultOptions?.tools;
  assert.ok(Array.isArray(serialized), "bindTools 应产出 tools 数组");
  assert.deepEqual(
    serialized!.map((item) => item.function.name).sort(),
    ["list_chip_docs", "read_chip_doc", "search_chip_docs"],
  );

  const search = serialized!.find((item) => item.function.name === "search_chip_docs");
  assert.deepEqual(search.function.parameters.required, ["query"]);
  assert.equal(search.function.parameters.properties.query.type, "string");
  assert.ok(search.function.parameters.properties.filters, "filters 应暴露为可传对象");
  assert.equal(search.function.parameters.properties.limit.type, "integer");
});
