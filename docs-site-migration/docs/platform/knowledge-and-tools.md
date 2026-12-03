---
title: "知识与工具"
description: "对话可用的只读工具、文档站 MCP、软件知识/Skill、芯片文档与工具调用审计。"
type: knowledge
module: platform
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-readme, cloud-agent-chip-docs, cloud-agent-chat-service]
reviewStatus: source-checked
---

## 当前工具

| 工具 | 用途 | 数据来源 |
| --- | --- | --- |
| `list_chip_docs` | 列出文档站页面与筛选值 | 文档站 MCP |
| `search_chip_docs` | 全文检索芯片资料 | 文档站 MCP |
| `read_chip_doc` | 按 route 读取页面全文 | 文档站 MCP |
| `search_software_knowledge` | 检索软件知识库 | 平台数据库 |
| `get_software_skill` | 获取软件 Skill 步骤/清单 | 平台数据库 |
| `web_search` | 联网搜索 | 外部搜索服务 |
| `get_current_time` | 当前日期时间 | 本地 |

所有工具都是**只读**；写入/危险级工具当前默认拒绝，等待后续接入用户确认。

## 文档站 MCP

- 端点：`SMARTPI_DOCS_MCP_URL`，默认是 SmartPi 文档站的 `/mcp`。
- 开关：`SMARTPI_DOCS_ENABLED=0` 可整体关闭芯片文档工具。
- 超时：`SMARTPI_DOCS_TIMEOUT_MS`（默认 20000）、`SMARTPI_DOCS_INIT_TIMEOUT_MS`（默认 10000）。
- 熔断：连续失败 3 次后暂停 60 秒，避免每轮对话都卡在超时上。
- 检索约定：`filters` 值区分大小写且精确匹配；`sdkVersion`、`chip` 是资料基线；`source-checked` 只表示静态来源核对，编译与硬件验证仍需另行确认。

## 工具调用审计

每次工具调用（成功、失败、拒绝）都会写入 `tool_call_audits`，可在 **管理后台 → 知识与工具 → 工具调用审计** 按工具名/状态筛选。

审计字段包括：工具名、权限、参数、结果预览、错误、耗时、用户/会话。排障时先看审计，再看服务日志。

## 检索使用建议

1. 先调用 `list_chip_docs` 确认有哪些页面和 facet 值，再检索。
2. 用 `search_chip_docs` 拿 route 和摘要，不要直接把整个文档站塞进上下文。
3. 用 `read_chip_doc` 读全文，注意 frontmatter 里的版本和核验边界。
4. 代码/配置以目标工程为准；文档只说明“适用什么、边界在哪”。

## 当前限制

- 文档站是外部服务，首次握手可能较慢；对话应设置超时和降级。
- 工具结果是文本，当前没有结构化的引用对象；页面里的来源需要人工/模型识别。
- 软件知识与芯片文档是两套工具，回答时需要自己判断用哪一个。

## 相关页面

- [对话与需求简报](/platform/chat-and-brief)
- [平台能力与边界](/platform/overview)
- [ESP32 中文知识库](/esp32)
