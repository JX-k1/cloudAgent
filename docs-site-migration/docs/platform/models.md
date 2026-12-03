---
title: "模型与用量"
description: "对话/硬件模型配置、默认模型、API Key、历史 Token 上限与用量统计。"
type: knowledge
module: platform
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-readme]
reviewStatus: source-checked
---

## 配置位置

**管理后台 → 平台配置 → 模型配置**。模型不再从 `.env` 读取；对话与硬件共用同一套已启用模型。

## 字段说明

| 字段 | 作用 |
| --- | --- |
| 显示名称 | 后台和硬件工作台下拉框展示 |
| 模型标识 | 传给 OpenAI 兼容接口的 `model` |
| API Key | 每个模型单独配置，仅保存在服务端，不回传明文 |
| Base URL | OpenAI 兼容接口地址 |
| Temperature | 0–2 |
| 系统提示词 | 对话使用 |
| 历史 Token 上限 | 发送给模型的历史消息上限，默认 64000 |
| 启用/排序/默认 | 控制可用模型与默认选择 |

## 行为

- 对话使用默认模型；硬件生成的模型下拉复用已启用模型，默认模型也作为硬件默认。
- 保存后新请求立即生效；运行中的对话助手会在下一次请求时自动重建模型。
- 未配置可用模型或默认模型缺少 API Key 时，对话接口返回明确提示。
- 首次启动会从旧版 `model_settings` 和 `hardware_models` 迁移；新部署默认创建一个模型，需要补 API Key。

## 用量统计

- 每次对话/简报/分类/意图识别都会记录 Token 用量。
- 硬件每次生成/修复记录输入、输出、总计和 `usage_json`。
- 后台 **Token 用量** 支持近 7/30/90 天：今日 Token、任务数、每日趋势、按模型、按用户、最近记录。
- 概览页显示“今日 AI Token”卡片。

## 常见问题

- **保存后没生效？** 新请求才生效；运行中的请求不会中断。
- **为什么硬件模型列表和对话一样？** 复用同一套模型配置，避免两处维护。
- **API Key 能看到吗？** 管理接口不回传明文；编辑其它字段时留空表示不修改。

## 相关页面

- [对话与需求简报](/platform/chat-and-brief)
- [硬件工作台](/platform/hardware-workflow)
- [部署与运维](/platform/deployment)
