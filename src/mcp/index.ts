import { DynamicStructuredTool } from "@langchain/core/tools";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { z } from "zod/v3";
import {
  safeJsonArray,
  searchSoftwareKnowledge,
  searchSoftwareSkills,
} from "../db/softwareKnowledge";
import { getChipDocsTools } from "./chipDocs";
import {
  getSoftwareSkillDocsText,
  searchSoftwareDocsText,
} from "./softwareDocs";

const SEARCH_API = "https://mcp.aimachip.com/plugin/llmSearch";

async function callSearchAPI(query: string): Promise<string> {
  const url = `${SEARCH_API}?query=${encodeURIComponent(query)}`;
  const resp = await fetch(url, {
    headers: { "Accept": "application/json" },
    signal: AbortSignal.timeout(15000),
  });

  if (!resp.ok) {
    return `搜索请求失败 (HTTP ${resp.status})`;
  }

  const data = await resp.json() as any;
  if (!data.success || !data.data) {
    return `搜索失败: ${data.message || "未知错误"}`;
  }

  const content = data.data?.choices?.[0]?.message?.content;
  const usage = data.data?.usage;

  if (!content) {
    return "搜索完成，但未返回有效结果。";
  }

  let result = content;
  if (usage) {
    result += `\n\n[本次搜索消耗 ${usage.total_tokens || "?"} tokens]`;
  }

  return result;
}

const webSearchTool = new DynamicStructuredTool({
  name: "web_search",
  description:
    "联网搜索工具。当需要查询最新信息、实时数据、新闻、天气、股价、汇率等需要联网才能获取的内容时调用此工具。参数 query 为搜索关键词或问题。",
  schema: z.object({
    query: z.string().describe("搜索关键词或问题"),
  }),
  func: async ({ query }) => {
    return await callSearchAPI(query);
  },
});

const getCurrentTimeTool = new DynamicStructuredTool({
  name: "get_current_time",
  description:
    "获取当前日期和时间。当用户询问当前时间、今天日期、星期几等时间相关问题时可调用此工具。",
  schema: z.object({
    timezone: z
      .string()
      .optional()
      .describe("时区，如 Asia/Shanghai、America/New_York 等，默认为 Asia/Shanghai"),
  }),
  func: async ({ timezone }) => {
    const tz = timezone || "Asia/Shanghai";
    try {
      const now = new Date();
      const formatted = now.toLocaleString("zh-CN", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        weekday: "long",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
      return `当前时间: ${formatted} (${tz})`;
    } catch {
      const now = new Date();
      return `当前时间: ${now.toISOString()} (UTC)`;
    }
  },
});

const softwareKnowledgeTool = new DynamicStructuredTool({
  name: "search_software_knowledge",
  description:
    "检索文档站中的软件知识，例如技术选型、认证安全、验收测试、部署与可观测性、第三方集成、数据隐私、嵌入式需求。返回命中页面、route 和摘要；拿到 route 后可用 read_chip_doc 读全文。文档站不可用时回退本地缓存。",
  schema: z.object({
    query: z.string().describe("要查询的软件主题或关键词"),
    limit: z.number().int().min(1).max(5).optional().describe("返回条数，默认 3"),
  }),
  func: async ({ query, limit }) => {
    const effectiveLimit = limit ?? 3;
    const docsText = await searchSoftwareDocsText(query, effectiveLimit);
    if (docsText !== null) return docsText;

    const rows = await searchSoftwareKnowledge(query, effectiveLimit);
    if (!rows.length) {
      return "文档站不可用，本地缓存也没有找到匹配的软件知识。请稍后重试，或直接在回答中说明未覆盖。";
    }
    return [
      "文档站不可用，以下为本地缓存的软件知识（可能不是最新）：",
      ...rows.map(
        (row) =>
          `【${row.title}】(${row.category})\n标签：${row.tags}\n${row.content}`,
      ),
    ].join("\n\n");
  },
});

const softwareSkillTool = new DynamicStructuredTool({
  name: "get_software_skill",
  description:
    "获取文档站中的软件 Skill，例如项目脚手架、API 设计评审、验收清单、代码评审清单。返回步骤/清单页面正文；文档站不可用时回退本地缓存。",
  schema: z.object({
    query: z.string().describe("Skill 名称、场景或关键词"),
    limit: z.number().int().min(1).max(3).optional().describe("返回条数，默认 2"),
  }),
  func: async ({ query, limit }) => {
    const effectiveLimit = limit ?? 2;
    const docsText = await getSoftwareSkillDocsText(query, effectiveLimit);
    if (docsText !== null) return docsText;

    const rows = await searchSoftwareSkills(query, effectiveLimit);
    if (!rows.length) {
      return "文档站不可用，本地缓存也没有找到匹配的软件 Skill。请稍后重试，或直接在回答中说明未覆盖。";
    }
    return [
      "文档站不可用，以下为本地缓存的软件 Skill（可能不是最新）：",
      ...rows.map((row) => {
        const steps = safeJsonArray(row.steps_json);
        const checklist = safeJsonArray(row.checklist_json);
        return [
          `【${row.name}】`,
          row.description || "",
          steps.length ? `步骤：\n${steps.map((item, index) => `${index + 1}. ${item}`).join("\n")}` : "",
          checklist.length ? `检查清单：\n${checklist.map((item) => `- ${item}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      }),
    ].join("\n\n");
  },
});

export async function getLangChainTools(): Promise<StructuredToolInterface[]> {
  // 文档站 MCP（芯片/软件/平台/硬件/示例）：在管理后台 → 知识与工具 里开关，
  // SMARTPI_DOCS_ENABLED=0 作为老部署的兜底关闭方式
  const chipDocsTools = await getChipDocsTools();
  return [
    ...chipDocsTools,
    webSearchTool,
    getCurrentTimeTool,
    softwareKnowledgeTool,
    softwareSkillTool,
  ];
}
