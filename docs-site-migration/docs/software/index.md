---
title: "软件知识"
description: "软件技术选型、安全、验收、部署、集成与嵌入式软件需求基线，以及可执行 Skill。"
type: knowledge
module: software
chip: none
framework: n/a
sdkVersion: n/a
kind: overview
provenance: curated
sources: [cloud-agent-software-knowledge]
reviewStatus: source-checked
---

这里把平台在软件方案、评审和交付时使用的基线整理成可引用的页面。它不替代团队规范；当团队规范更严格时，以团队规范为准。

## 从任务进入

| 你要做的事 | 先读 | 读完应能确定 |
| --- | --- | --- |
| 选技术栈、定架构 | [软件技术选型基线](/software/knowledge/software-stack) | 前端/后端/数据库/缓存的默认选择与反例 |
| 设计登录、权限、密钥 | [认证、权限与安全基线](/software/knowledge/auth-security) | 认证方式、权限边界、密钥与审计要求 |
| 写验收标准 | [验收标准与测试](/software/knowledge/acceptance-testing) | 正常/异常/权限/边界场景与证据 |
| 准备上线 | [部署与可观测性](/software/knowledge/deployment-observability) | 配置、健康检查、日志、回滚 |
| 接第三方 API/短信/支付 | [第三方集成](/software/knowledge/third-party-integration) | 凭据、超时、重试、幂等、降级 |
| 处理用户数据 | [数据与隐私](/software/knowledge/data-privacy) | 采集范围、脱敏、保留与删除 |
| 做嵌入式软件需求 | [嵌入式软件需求澄清](/software/knowledge/embedded-software-clarification) | 芯片、外设、资源、OTA、功耗与验证 |

## 可执行 Skill

Skill 是“按步骤做 + 按清单检查”的页面，适合直接放进任务流程：

| Skill | 用途 |
| --- | --- |
| [软件项目脚手架](/software/skills/software-project-scaffold) | 从零搭一个可运行、可测试、可部署的项目 |
| [API 设计与评审](/software/skills/api-design-review) | 设计稳定的 HTTP API |
| [软件验收清单](/software/skills/acceptance-checklist) | 把需求转成可执行验收 |
| [代码评审清单](/software/skills/code-review) | 交付前检查正确性、安全与可维护性 |
| [嵌入式固件开发清单](/software/skills/embedded-firmware-development) | 从目标板到可烧录固件 |

## 使用约定

- 这些页面是**平台基线**，不是法规或行业标准的替代；涉及医疗、汽车、支付、实名等场景时，必须单独做合规评估。
- 页面中的命令、目录和字段以当前平台实现为准；平台升级后，先核对对应页面再执行。
- 与芯片相关的事实（引脚、SDK 版本、外设限制）以 [ESP32](/esp32)、[STM32](/stm32) 资料为准，本模块不重复维护。
