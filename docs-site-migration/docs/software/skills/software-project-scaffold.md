---
title: "软件项目脚手架"
description: "从零搭建可运行、可测试、可部署的软件项目：结构、配置、日志、健康检查与交付说明。"
type: knowledge
module: software
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-software-knowledge]
reviewStatus: source-checked
---

## 适用场景

- 新建 Web 应用、后端服务、内部工具。
- 需要一条命令启动、一条命令构建、一条命令测试。

## 步骤

1. **确认技术栈、运行环境和部署目标**：Node/Python/Java 版本、数据库、部署方式、域名/端口。
2. **初始化项目结构与依赖管理**：锁定版本；区分 `dependencies` 和 `devDependencies`；提交 lockfile。
3. **建立配置、日志、错误处理和健康检查**：配置从环境变量读取，启动时校验必填项。
4. **建立数据库/接口层与最小可运行页面**：先打通一条端到端路径，再扩展。
5. **补充启动、构建、测试和部署说明**：README 写清命令、环境变量、目录结构。
6. **加入最小 CI**：安装依赖 → 类型检查/测试 → 构建；失败阻止合并。

## 推荐结构

```text
project/
├── src/
│   ├── config/        # 环境变量解析与校验
│   ├── db/            # 连接、迁移、查询
│   ├── routes/        # HTTP 路由
│   ├── services/      # 业务逻辑
│   └── index.ts       # 启动入口
├── tests/
├── scripts/
├── .env.example
├── README.md
└── package.json
```

## 检查清单

- [ ] 本地一条命令可以启动。
- [ ] 配置项通过环境变量注入，有 `.env.example`。
- [ ] 有健康检查接口。
- [ ] 有基础测试或冒烟脚本。
- [ ] README 包含启动、构建、测试步骤。
- [ ] 日志结构化，错误不静默吞掉。
- [ ] 依赖版本锁定，构建可重复。

## 常见失败

- 先写业务，最后才补配置和日志，导致无法部署。
- 把密钥写进代码或提交 `.env`。
- 没有健康检查，容器“活着”但依赖已断。
- 测试依赖本地数据库，CI 跑不起来。

## 相关页面

- [软件技术选型基线](/software/knowledge/software-stack)
- [部署与可观测性](/software/knowledge/deployment-observability)
- [代码评审清单](/software/skills/code-review)
