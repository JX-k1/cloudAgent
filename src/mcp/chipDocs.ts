import { DynamicStructuredTool } from "@langchain/core/tools";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod/v3";
import {
  getDocsSettingsSync,
  type DocsSettingsOverride,
} from "../db/docsSettings";
import { createChildLogger } from "../logger";
import {
  McpHttpClient,
  McpHttpError,
  isMcpConnectionError,
  type McpToolCallResult,
} from "./httpClient";

const log = createChildLogger("mcp-chip-docs");

/**
 * 默认指向 SmartPi Code Documentation 的 MCP 端点（文档站 /mcp）。
 * 本地开发可用 http://localhost:4321/mcp，Docker 部署默认 http://localhost:4322/mcp。
 * 运行时可被管理后台（docs_settings 表）覆盖；SMARTPI_DOCS_* 环境变量仅作为默认值兜底。
 */
export const DEFAULT_CHIP_DOCS_MCP_URL = process.env.SMARTPI_DOCS_MCP_URL || "https://jxdocs--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/mcp";
export const DEFAULT_CHIP_DOCS_REQUEST_TIMEOUT_MS = 20_000;
export const DEFAULT_CHIP_DOCS_INIT_TIMEOUT_MS = 10_000;

const MAX_PAGE_CHARS = 20_000;
const MAX_LISTED_PAGES = 50;
const COOLDOWN_MS = 60_000;
const COOLDOWN_THRESHOLD = 3;

const FACET_ORDER = [
  "module",
  "chip",
  "framework",
  "sdkVersion",
  "kind",
  "provenance",
  "reviewStatus",
];

export const CHIP_DOCS_TOOL_NAMES = [
  "list_chip_docs",
  "search_chip_docs",
  "read_chip_doc",
] as const;

export interface ChipDocsConfig {
  enabled: boolean;
  url: string;
  requestTimeoutMs: number;
  initTimeoutMs: number;
}

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(value.trim().toLowerCase());
}

function envTimeoutMs(value: string | undefined, fallback: number): number {
  const parsed = parseInt(value || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 生效配置 = 管理后台保存的覆盖项（docs_settings 表）> .env > 内置默认。
 * 后台保存后进程内缓存立即刷新；测试可显式传 override 或 {} 只读环境变量。
 */
export function loadChipDocsConfig(
  env: NodeJS.ProcessEnv = process.env,
  override: DocsSettingsOverride | null = getDocsSettingsSync(),
): ChipDocsConfig {
  const envUrl = (env.SMARTPI_DOCS_MCP_URL || "").trim() || DEFAULT_CHIP_DOCS_MCP_URL;
  const url = (override?.url || envUrl).trim();
  return {
    enabled: (override?.enabled ?? envFlag(env.SMARTPI_DOCS_ENABLED, true)) && Boolean(url),
    url,
    requestTimeoutMs:
      override?.requestTimeoutMs ??
      envTimeoutMs(env.SMARTPI_DOCS_TIMEOUT_MS, DEFAULT_CHIP_DOCS_REQUEST_TIMEOUT_MS),
    initTimeoutMs:
      override?.initTimeoutMs ??
      envTimeoutMs(env.SMARTPI_DOCS_INIT_TIMEOUT_MS, DEFAULT_CHIP_DOCS_INIT_TIMEOUT_MS),
  };
}

/**
 * 文档站页面地址：后台配置 > SMARTPI_DOCS_SITE_URL > 从 MCP 地址去掉 /mcp。
 */
export function resolveDocsSiteUrl(
  config: ChipDocsConfig = loadChipDocsConfig(),
  siteUrlOverride: string | undefined = getDocsSettingsSync().siteUrl,
): string {
  const explicit = String(siteUrlOverride || process.env.SMARTPI_DOCS_SITE_URL || "").trim();
  const base = explicit || config.url.replace(/\/mcp\/?$/i, "");
  return base.replace(/\/+$/, "");
}

export interface ChipDocPageSummary {
  route?: unknown;
  title?: unknown;
  contentType?: unknown;
  description?: unknown;
  excerpt?: unknown;
  facets?: unknown;
  lastModified?: unknown;
}

export class ChipDocsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChipDocsUnavailableError";
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatFacets(facets: unknown): string {
  if (!facets || typeof facets !== "object") return "";
  const record = facets as Record<string, unknown>;
  const keys = [...FACET_ORDER, ...Object.keys(record).filter((key) => !FACET_ORDER.includes(key))];
  return keys
    .filter((key) => asString(record[key]))
    .map((key) => `${key}=${asString(record[key])}`)
    .join(" ");
}

export function pickPages(payload: unknown): ChipDocPageSummary[] {
  if (Array.isArray(payload)) return payload as ChipDocPageSummary[];
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    for (const key of ["pages", "results", "matches", "items"]) {
      if (Array.isArray(record[key])) return record[key] as ChipDocPageSummary[];
    }
  }
  return [];
}

export function formatSearchResults(payload: unknown, limit: number): string {
  const pages = pickPages(payload).filter((page) => asString(page.route));
  if (!pages.length) {
    return "没有命中任何文档页。可以换关键词，或先调用 list_chip_docs 查看有哪些页面和筛选值。";
  }
  const shown = pages.slice(0, limit);
  const lines = shown.map((page, index) => {
    const title = asString(page.title) || asString(page.route);
    const type = asString(page.contentType);
    const facets = formatFacets(page.facets);
    const excerpt = asString(page.excerpt) || asString(page.description);
    return [
      `${index + 1}. ${title}${type ? ` · ${type}` : ""}${facets ? ` · ${facets}` : ""}`,
      `   route: ${asString(page.route)}`,
      excerpt ? `   摘要: ${excerpt}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  });

  const header =
    `命中 ${pages.length} 页` +
    (pages.length > shown.length ? `（仅列出前 ${shown.length} 页）` : "") +
    "：";
  return [
    header,
    "",
    lines.join("\n"),
    "",
    "需要正文时用 read_chip_doc 按 route 读取；filters 区分大小写且精确匹配。",
  ].join("\n");
}

export function formatPageList(payload: unknown, limit: number): string {
  const pages = pickPages(payload).filter((page) => asString(page.route));
  if (!pages.length) return "文档站没有返回任何页面。";

  const grouped = new Map<string, ChipDocPageSummary[]>();
  for (const page of pages) {
    const type = asString(page.contentType) || "unknown";
    const bucket = grouped.get(type);
    if (bucket) bucket.push(page);
    else grouped.set(type, [page]);
  }

  const lines: string[] = [`共 ${pages.length} 页：`];
  let remaining = limit;
  for (const [type, bucket] of grouped) {
    lines.push("", `## ${type}`);
    for (const page of bucket) {
      if (remaining <= 0) break;
      remaining -= 1;
      const title = asString(page.title) || asString(page.route);
      const facets = formatFacets(page.facets);
      const description = asString(page.description) || asString(page.excerpt);
      lines.push(
        `- ${title} → ${asString(page.route)}${facets ? ` · ${facets}` : ""}${
          description ? ` · ${description}` : ""
        }`,
      );
    }
    if (remaining <= 0) break;
  }
  if (pages.length > limit) lines.push("", `（仅列出前 ${limit} 页，可用 filters 缩小范围）`);
  return lines.join("\n");
}

export function formatPage(payload: unknown): string {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  if (!text.trim()) return "该页面没有内容。";
  if (text.length <= MAX_PAGE_CHARS) return text;
  return `${text.slice(0, MAX_PAGE_CHARS)}\n\n…（正文超过 ${MAX_PAGE_CHARS} 字符，已截断）`;
}

/** 把 MCP tools/call 结果里的文本内容拼起来。 */
export function toolResultText(result: McpToolCallResult): string {
  return (result.content || [])
    .filter((item) => item && typeof item.text === "string" && item.text.trim())
    .map((item) => (item.text as string).trim())
    .join("\n\n");
}

export interface DocsMcpProbeResult {
  ok: boolean;
  url: string;
  /** 服务端暴露的工具名（最多 20 个） */
  tools: string[];
  /** list_pages 返回的页面数 */
  pageCount: number;
  /** 样例页面标题，方便确认连的是哪个文档站 */
  samples: string[];
  /** 握手成功但页面列表不可用时的提示 */
  warning?: string;
  error?: string;
}

/**
 * 管理后台「测试连接」：握手 + list_pages。
 * 只用于校验后台填写的地址，不进入对话链路，也不写熔断状态。
 */
export async function probeDocsMcp(
  url: string,
  options: { requestTimeoutMs?: number; initTimeoutMs?: number } = {},
): Promise<DocsMcpProbeResult> {
  const result: DocsMcpProbeResult = { ok: false, url, tools: [], pageCount: 0, samples: [] };
  const client = new McpHttpClient({
    url,
    clientName: "cloud-agent-admin",
    clientVersion: "1.0.0",
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_CHIP_DOCS_REQUEST_TIMEOUT_MS,
    initTimeoutMs: options.initTimeoutMs ?? DEFAULT_CHIP_DOCS_INIT_TIMEOUT_MS,
  });
  try {
    const tools = await client.listTools();
    result.tools = tools
      .map((tool) => asString(tool?.name))
      .filter(Boolean)
      .slice(0, 20);
    result.ok = true;

    try {
      const text = toolResultText(await client.callTool("list_pages", {}));
      let payload: unknown = text;
      try {
        payload = JSON.parse(text);
      } catch {
        /* 保留原始文本，pickPages 会返回空数组 */
      }
      const pages = pickPages(payload).filter((page) => asString(page.route));
      result.pageCount = pages.length;
      result.samples = pages
        .map((page) => asString(page.title) || asString(page.route))
        .filter(Boolean)
        .slice(0, 3);
    } catch (err) {
      result.warning = `已连接，但读取页面列表失败：${describeError(err)}`;
    }
    return result;
  } catch (err) {
    result.error = describeError(err);
    return result;
  } finally {
    await client.close().catch(() => undefined);
  }
}

interface GatewayState {
  failures: number;
  blockedUntil: number;
}

/**
 * 文档站是外部服务：调用失败时不要在对话里卡 20 秒 × N。
 * 连续失败 3 次后短路 60 秒，直接返回可读提示。
 */
export class ChipDocsGateway {
  private client: McpHttpClient | null = null;
  private state: GatewayState = { failures: 0, blockedUntil: 0 };

  constructor(private readonly config: ChipDocsConfig) {}

  get url(): string {
    return this.config.url;
  }

  private getClient(): McpHttpClient {
    if (!this.client) {
      this.client = new McpHttpClient({
        url: this.config.url,
        clientName: "cloud-agent",
        clientVersion: "1.0.0",
        requestTimeoutMs: this.config.requestTimeoutMs,
        initTimeoutMs: this.config.initTimeoutMs,
      });
    }
    return this.client;
  }

  async call(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    const now = Date.now();
    if (now < this.state.blockedUntil) {
      const seconds = Math.max(1, Math.ceil((this.state.blockedUntil - now) / 1000));
      throw new ChipDocsUnavailableError(
        `芯片文档服务刚连续失败，${seconds} 秒内不再重试；请先继续作答或稍后重试。`,
      );
    }

    try {
      const result = await this.getClient().callTool(name, args);
      this.state = { failures: 0, blockedUntil: 0 };
      return result;
    } catch (err) {
      if (isMcpConnectionError(err)) {
        this.state.failures += 1;
        if (this.state.failures >= COOLDOWN_THRESHOLD) {
          this.state.blockedUntil = Date.now() + COOLDOWN_MS;
          this.state.failures = 0;
          log.warn(`文档 MCP 连续失败，暂停 ${COOLDOWN_MS / 1000}s：${(err as Error).message}`);
        }
      }
      throw err;
    }
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.state = { failures: 0, blockedUntil: 0 };
    await client?.close().catch(() => undefined);
  }
}

const gateways = new Map<string, ChipDocsGateway>();

export function getChipDocsGateway(config: ChipDocsConfig = loadChipDocsConfig()): ChipDocsGateway {
  const key = `${config.url}|${config.requestTimeoutMs}|${config.initTimeoutMs}`;
  const existing = gateways.get(key);
  if (existing) return existing;
  const created = new ChipDocsGateway(config);
  gateways.set(key, created);
  return created;
}

/** 仅供测试使用：清空缓存的连接与熔断状态。 */
export function resetChipDocsGateways(): void {
  gateways.clear();
}

function describeError(err: unknown): string {
  if (err instanceof ChipDocsUnavailableError) return err.message;
  if (err instanceof McpHttpError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function facetsSchema() {
  return z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "可选筛选项，多键需同时满足，值大小写敏感且精确匹配。常见键：module(esp32/stm32)、" +
        "chip(如 esp32-s3)、framework(如 esp-idf)、sdkVersion(如 v5.5.4)、reviewStatus(source-checked)。",
    );
}

export function createChipDocsTools(
  config: ChipDocsConfig = loadChipDocsConfig(),
): StructuredToolInterface[] {
  if (!config.enabled) return [];
  const gateway = getChipDocsGateway(config);

  const listTool = new DynamicStructuredTool({
    name: "list_chip_docs",
    description:
      "列出 SmartPi 文档站的页面与筛选值（route、标题、内容类型、facets），覆盖芯片、软件、平台、硬件与示例。" +
      "查询任何模块前可先调用它确认有哪些页面与可用的 facet 值。" +
      "contentType=knowledge 为技术资料，doc 为使用指南，changelog 为项目发布记录。",
    schema: z.object({
      contentType: z
        .enum(["knowledge", "doc", "changelog"])
        .optional()
        .describe("只列出某一类页面；不填则列出全部"),
      filters: facetsSchema(),
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe(`最多列出多少页，默认 ${MAX_LISTED_PAGES}`),
    }),
    func: async ({ contentType, filters, limit }) => {
      const args: Record<string, unknown> = {};
      if (contentType) args.contentTypes = [contentType];
      if (filters && Object.keys(filters).length) args.filters = filters;
      try {
        const result = await gateway.call("list_pages", args);
        const text = toolResultText(result);
        if (result.isError) return `列出文档页失败：${text || "文档服务返回错误"}`;
        let payload: unknown = text;
        try {
          payload = JSON.parse(text);
        } catch {
          /* 保留原始文本 */
        }
        return formatPageList(payload, limit ?? MAX_LISTED_PAGES);
      } catch (err) {
        return `芯片文档服务不可用：${describeError(err)}`;
      }
    },
  });

  const searchTool = new DynamicStructuredTool({
    name: "search_chip_docs",
    description:
      "全文检索 SmartPi 文档站（芯片、软件、平台、硬件与示例），返回命中的页面、route 和摘要。" +
      "涉及芯片型号、SDK/框架、平台限制、软件基线或硬件设计时优先调用；" +
      "拿到 route 后用 read_chip_doc 读全文。",
    schema: z.object({
      query: z.string().describe("检索关键词或问题，例如「I2C 超时」「GPIO48 WS2812」「Cube HAL 版本」"),
      contentType: z
        .enum(["knowledge", "doc", "changelog"])
        .optional()
        .describe("只检索某一类页面；技术资料用 knowledge"),
      filters: facetsSchema(),
      limit: z.number().int().min(1).max(10).optional().describe("返回条数，默认 5"),
    }),
    func: async ({ query, contentType, filters, limit }) => {
      const effectiveLimit = limit ?? 5;
      const args: Record<string, unknown> = { query, limit: effectiveLimit };
      if (contentType) args.contentTypes = [contentType];
      if (filters && Object.keys(filters).length) args.filters = filters;
      try {
        const result = await gateway.call("search_docs", args);
        const text = toolResultText(result);
        if (result.isError) return `检索芯片文档失败：${text || "文档服务返回错误"}`;
        let payload: unknown = text;
        try {
          payload = JSON.parse(text);
        } catch {
          /* 保留原始文本 */
        }
        return formatSearchResults(payload, effectiveLimit);
      } catch (err) {
        return `芯片文档服务不可用：${describeError(err)}`;
      }
    },
  });

  const readTool = new DynamicStructuredTool({
    name: "read_chip_doc",
    description:
      "按 route 读取 SmartPi 文档站的单个页面全文（芯片、软件、平台、硬件、示例均可；含 frontmatter、来源与适用范围）。" +
      "route 来自检索工具的结果；读完仍需核对目标项目的实际 API 与版本。",
    schema: z.object({
      route: z.string().describe("页面路由，以 / 开头，例如 /esp32/troubleshooting"),
    }),
    func: async ({ route }) => {
      const normalized = route.trim().startsWith("/") ? route.trim() : `/${route.trim()}`;
      try {
        const result = await gateway.call("get_page", { route: normalized });
        const text = toolResultText(result);
        if (result.isError) return `读取 ${normalized} 失败：${text || "文档服务返回错误"}`;
        return formatPage(text);
      } catch (err) {
        return `芯片文档服务不可用：${describeError(err)}`;
      }
    },
  });

  return [listTool, searchTool, readTool];
}

export async function getChipDocsTools(): Promise<StructuredToolInterface[]> {
  return createChipDocsTools(loadChipDocsConfig());
}
