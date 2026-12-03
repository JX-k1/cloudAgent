---
title: "软件技术选型基线"
description: "平台默认的软件技术栈选择原则：团队熟悉、生态成熟、部署简单，避免为先进而先进。"
type: knowledge
module: software
chip: none
framework: n/a
sdkVersion: n/a
kind: standard
provenance: curated
sources: [cloud-agent-software-knowledge]
reviewStatus: source-checked
---

## 适用条件

- 新建 Web 应用、后端服务、内部工具或嵌入式配套软件。
- 团队规模小、交付周期短、需要自己部署和运维。
- 不适用于已有强制技术栈、强合规或极端性能场景。

## 结论

1. **优先团队熟悉、生态成熟、部署简单的技术栈**，不要为了“先进”引入无法维护的中间件。
2. Web 应用默认：前端 Vue/React，后端 Node.js/TypeScript 或团队已有栈；数据库优先 PostgreSQL/MySQL；缓存按需引入 Redis。
3. 先定义核心用户路径，再决定架构；不要先画微服务图。
4. 能单体先单体；只有在团队边界、部署边界或性能边界明确时才拆服务。
5. 依赖要锁版本；构建、启动、测试、部署尽量各一条命令。

## 默认选型矩阵

| 层 | 默认 | 何时换 |
| --- | --- | --- |
| 前端 | Vue 3 + Vite 或 React + Vite | 团队已有框架、需要 SSR、需要特定生态 |
| 后端 | Node.js + TypeScript（Express/Fastify） | CPU 密集、已有 Java/Go/Python 团队 |
| 数据库 | PostgreSQL 或 MySQL | 需要文档型、时序、图、全文检索等专用能力 |
| 缓存 | 先不引入；需要会话/限流/热点缓存时用 Redis | 无明确收益时不要加 |
| 队列 | 先同步；确需削峰/重试时再加 | 引入前先定义失败与重试语义 |
| 部署 | 单容器/单进程 + 反向代理 | 需要多实例、弹性伸缩、隔离时再演进 |

## 常见反例

- 为了“云原生”引入 Kubernetes、服务网格、消息队列，但团队没有人会运维。
- 一个业务库拆成多个数据库，事务和一致性成本远高于收益。
- 在需求还没稳定时做微服务拆分，最后每个服务都要改。
- 只看 GitHub star 选型，不看许可证、维护频率、升级成本和社区支持。
- 把“能跑 demo”当成“能上线”，没有健康检查、日志、备份和回滚。

## 验收清单

- [ ] 本地一条命令可以启动。
- [ ] 依赖版本已锁定，构建可重复。
- [ ] 配置通过环境变量注入，不写死在代码里。
- [ ] 有健康检查接口。
- [ ] 有最小测试或冒烟脚本。
- [ ] README 包含启动、构建、测试、部署步骤。
- [ ] 明确数据库备份与恢复方式。

## 边界

本页只给默认方向，不覆盖高并发、强合规、跨地域部署和成本优化；这些场景需要单独的容量与合规评估。与硬件/固件相关的选型见[嵌入式软件需求澄清](/software/knowledge/embedded-software-clarification)和[嵌入式固件开发清单](/software/skills/embedded-firmware-development)。

## 相关页面

- [认证、权限与安全基线](/software/knowledge/auth-security)
- [部署与可观测性](/software/knowledge/deployment-observability)
- [软件项目脚手架](/software/skills/software-project-scaffold)
