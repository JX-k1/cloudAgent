/**
 * 芯片文档 MCP（SmartPi 文档站）真实服务冒烟测试。
 *
 * 用法：
 *   npm run docs:smoke
 *   SMARTPI_DOCS_MCP_URL=http://localhost:4322/mcp npm run docs:smoke
 *
 * 不需要 MySQL/Redis：只验证握手、list_pages、search_docs、get_page 四个调用，
 * 并打印每步耗时与结果摘要，方便排查远程端点的可用性。
 */
// 该脚本不经过 src/config.ts，需显式加载 .env；进程环境变量优先于 .env。
import "dotenv/config";
import { loadChipDocsConfig } from "../src/mcp/chipDocs";
import { McpHttpClient, type McpToolCallResult } from "../src/mcp/httpClient";

const config = loadChipDocsConfig();
if (!config.enabled) {
  console.error(
    "文档站 MCP 未启用（管理后台关闭，或 SMARTPI_DOCS_ENABLED=0），跳过冒烟测试。",
  );
  process.exit(2);
}

const client = new McpHttpClient({
  url: config.url,
  clientName: "cloud-agent-smoke",
  clientVersion: "1.0.0",
  requestTimeoutMs: config.requestTimeoutMs,
  initTimeoutMs: config.initTimeoutMs,
});

function textOf(result: McpToolCallResult): string {
  return (result.content || []).map((item) => item.text ?? "").join("\n").trim();
}

async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    const value = await run();
    console.log(`✓ ${label} (${Date.now() - started}ms)`);
    return value;
  } catch (err) {
    console.error(`✗ ${label} (${Date.now() - started}ms)`);
    throw err;
  }
}

try {
  console.log(`endpoint: ${config.url}`);

  const tools = await step("tools/list", () => client.listTools());
  console.log(`  tools: ${tools.map((tool) => tool.name).join(", ")}`);

  const pages = await step("list_pages", () => client.callTool("list_pages", {}));
  const pageList = JSON.parse(textOf(pages)) as Array<{ route: string; contentType: string }>;
  console.log(`  页面数: ${pageList.length}`);
  const byType = new Map<string, number>();
  for (const page of pageList) {
    byType.set(page.contentType, (byType.get(page.contentType) ?? 0) + 1);
  }
  console.log(
    `  按类型: ${[...byType.entries()].map(([type, count]) => `${type}=${count}`).join(" ")}`,
  );

  const knowledge = pageList.filter((page) => page.contentType === "knowledge");
  console.log(
    `  knowledge: ${knowledge.slice(0, 5).map((page) => page.route).join(", ")}${
      knowledge.length > 5 ? " …" : ""
    }`,
  );

  const hits = await step("search_docs", () =>
    client.callTool("search_docs", {
      query: "I2C 超时",
      contentTypes: ["knowledge"],
      limit: 3,
    }),
  );
  const hitList = JSON.parse(textOf(hits)) as Array<{ route: string; title: string }>;
  for (const hit of hitList) console.log(`  命中: ${hit.title} → ${hit.route}`);

  const route = hitList[0]?.route ?? knowledge[0]?.route ?? "/";
  const page = await step(`get_page ${route}`, () => client.callTool("get_page", { route }));
  const body = textOf(page);
  const title = /^title:\s*"?(.*?)"?$/m.exec(body)?.[1] ?? "(无 frontmatter 标题)";
  console.log(`  标题: ${title}`);
  console.log(`  正文长度: ${body.length} 字符`);
  if (!body.trim()) throw new Error("页面正文为空");

  console.log("\n冒烟测试通过。");
} catch (err) {
  console.error(`\n冒烟测试失败：${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await client.close();
}
