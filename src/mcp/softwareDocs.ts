import { createChildLogger } from "../logger";
import {
  formatPage,
  formatSearchResults,
  getChipDocsGateway,
  loadChipDocsConfig,
  pickPages,
  toolResultText,
} from "./chipDocs";

const log = createChildLogger("mcp-software-docs");

const SOFTWARE_MODULE = "software";
const MAX_LIMIT = 10;

function normalizeLimit(value: number, fallback: number): number {
  const parsed = Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(MAX_LIMIT, Math.max(1, parsed));
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 软件知识/Skill 已迁移到文档站。这里直接查文档 MCP；失败时返回 null，
 * 由调用方决定是否回退本地缓存。
 */
async function searchSoftwareDocs(
  query: string,
  filters: Record<string, string>,
  limit: number,
): Promise<unknown | null> {
  const config = loadChipDocsConfig();
  if (!config.enabled) return null;

  try {
    const result = await getChipDocsGateway(config).call("search_docs", {
      query: query.trim().slice(0, 500),
      contentTypes: ["knowledge"],
      filters: { module: SOFTWARE_MODULE, ...filters },
      limit: normalizeLimit(limit, 3),
    });
    if (result.isError) {
      throw new Error(toolResultText(result) || "文档站检索失败");
    }
    const text = toolResultText(result);
    if (!text.trim()) return [];
    return JSON.parse(text);
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : err },
      "软件知识文档站检索失败，等待调用方回退",
    );
    return null;
  }
}

/** 检索软件知识页；返回可直接给模型阅读的文本，文档站失败时返回 null。 */
export async function searchSoftwareDocsText(
  query: string,
  limit = 3,
): Promise<string | null> {
  const payload = await searchSoftwareDocs(query, {}, limit);
  if (payload === null) return null;
  return formatSearchResults(payload, normalizeLimit(limit, 3));
}

/**
 * 获取软件 Skill：限定 kind=guide；命中后读取第一条正文，
 * 减少模型额外调用 read 工具。
 */
export async function getSoftwareSkillDocsText(
  query: string,
  limit = 2,
): Promise<string | null> {
  const payload = await searchSoftwareDocs(query, { kind: "guide" }, limit);
  if (payload === null) return null;

  const pages = pickPages(payload);
  if (!pages.length) return formatSearchResults(payload, normalizeLimit(limit, 2));

  const top = pages.find((page) => asText(page.route));
  const route = top ? asText(top.route) : "";
  if (!top || !route) return formatSearchResults(payload, normalizeLimit(limit, 2));

  let body = "";
  try {
    const result = await getChipDocsGateway().call("get_page", { route });
    if (!result.isError) body = formatPage(toolResultText(result));
  } catch (err) {
    log.warn(
      { err: err instanceof Error ? err.message : err },
      "读取软件 Skill 页面失败，仅返回检索结果",
    );
  }

  const others = pages
    .slice(1)
    .filter((page) => asText(page.route))
    .map((page) => {
      const title = asText(page.title) || asText(page.route);
      return `- ${title} → ${asText(page.route)}`;
    });

  return [
    `【软件 Skill】${asText(top.title) || route}`,
    `route: ${route}`,
    body,
    others.length ? `其他命中：\n${others.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** 需求简报使用的软件知识摘要；文档站失败或无命中时返回空串，由调用方回退。 */
export async function getSoftwareGuidanceFromDocs(text: string): Promise<string> {
  const payload = await searchSoftwareDocs(text, {}, 3);
  if (!payload) return "";

  const pages = pickPages(payload).slice(0, 3);
  if (!pages.length) return "";

  return pages
    .map((page) => {
      const title = asText(page.title) || asText(page.route);
      const excerpt = asText(page.excerpt) || asText(page.description);
      return `- ${title}：${excerpt}${asText(page.route) ? `（route: ${asText(page.route)}）` : ""}`;
    })
    .join("\n");
}
