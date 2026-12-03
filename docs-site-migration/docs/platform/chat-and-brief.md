---
title: "对话与需求简报"
description: "对话如何识别任务、生成需求简报、使用能力目录推荐配置，并把未覆盖能力记成缺口。"
type: knowledge
module: platform
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-capability-catalog, cloud-agent-readme]
reviewStatus: source-checked
---

## 对话流程

```text
用户输入
  → 任务分类（none / chat / code）
  → chat：直接回答
  → code：生成需求简报 → 用户确认 → 派发执行器 → SSE 回传
```

- `chat` 类问题不创建执行任务，直接由对话模型回答。
- `code` 类问题先做一次独立的需求简报生成，再等待用户确认/补充。
- 正在澄清的简报会优先处理用户补充信息，避免被误判为新任务。

## 需求简报包含什么

| 字段 | 用途 |
| --- | --- |
| 摘要/目标 | 对齐要解决的问题 |
| 约束/假设 | 明确边界和未确认项 |
| 问题 | 最多 5 条，只问会显著改变方案的问题 |
| 计划/交付物 | 后续任务拆解 |
| 验收标准 | 可观察、可执行 |
| 推荐配置 | 来自平台能力目录或 AI 补充 |
| 能力缺口 | 平台未覆盖的能力及影响 |

## 推荐配置的两种来源

| 来源 | 含义 | 展示 |
| --- | --- | --- |
| `catalog` | 平台能力目录中已配置的芯片/模组/云服务/模板 | “平台已配置” |
| `ai` | 模型补充推荐，目录中没有 | “AI 补充” |

AI 补充项会同时生成能力缺口（`capability_gaps`），后台可以据此补齐目录。**不要把 AI 推荐当成平台已验证能力。**

## 简报确认后

- 纯软件/固件任务派发给执行器（Studio / OmniHIL），通过 WebSocket 回传任务阶段和结果。
- 硬件任务进入生成工作台，见[硬件工作台](/platform/hardware-workflow)。
- 任务、阶段、结果会持久化，刷新/切换会话后仍可见。

## 常见问题

- **为什么一直问我问题？** 简报只问会显著改变方案的问题；如果信息已足够，可以直接确认。
- **为什么推荐了一个目录里没有的方案？** 那是 AI 补充，页面会标注；它没有经过平台目录验证。
- **为什么没有推荐某个云服务？** 可能未在能力目录配置，或当前需求被判定为能力缺口。

## 相关页面

- [平台能力与边界](/platform/overview)
- [知识与工具](/platform/knowledge-and-tools)
- [硬件工作台](/platform/hardware-workflow)
