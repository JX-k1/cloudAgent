---
title: "平台指南"
description: "平台能力与边界、对话与需求简报、知识与工具、硬件工作台、模型、KiCad 与部署。"
type: knowledge
module: platform
chip: none
framework: n/a
sdkVersion: n/a
kind: overview
provenance: curated
sources: [cloud-agent-readme, cloud-agent-capability-catalog]
reviewStatus: source-checked
---

这里说明平台**现在能做什么、不能做什么、怎么用**。它面向使用平台的开发者和内部运维，不替代具体芯片资料。

## 从任务进入

| 你想了解 | 先读 |
| --- | --- |
| 平台整体能力和不支持的场景 | [平台能力与边界](/platform/overview) |
| 对话怎么分类、需求简报怎么生成 | [对话与需求简报](/platform/chat-and-brief) |
| 对话能用哪些知识/工具、怎么审计 | [知识与工具](/platform/knowledge-and-tools) |
| 硬件怎么生成、DRC 怎么修、怎么导出 | [硬件工作台](/platform/hardware-workflow) |
| 模型怎么配、Token 怎么算 | [模型与用量](/platform/models) |
| 小助手和 KiCad 后端怎么用 | [KiCad 接入](/platform/kicad) |
| 怎么部署、端口和环境变量 | [部署与运维](/platform/deployment) |

## 阅读约定

- 平台行为以当前代码和部署配置为准；页面写“未实现”的，不要按已实现使用。
- 涉及芯片/板卡的事实，以 [ESP32](/esp32)、[STM32](/stm32) 页面为准。
- 涉及硬件设计的通用约束，见[硬件设计](/hardware)。
