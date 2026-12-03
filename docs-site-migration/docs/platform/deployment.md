---
title: "部署与运维"
description: "Docker Compose 部署、端口与反向代理、前端产物、环境变量、健康检查、备份与升级。"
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

## 架构

```text
浏览器
  → 宿主机 Nginx（443）
      ├─ /        → frontend 容器 :8080（Nginx + dist）
      ├─ /api/    → app :3000
      ├─ /ws/executor  → app :3011
      └─ /ws/connector → app :3012
app → MySQL / Redis
```

- `frontend` 容器只有 Nginx + 构建产物，不在 Docker 里构建。
- `app` 只提供 API，不托管静态资源。
- `mysql`、`redis` 只在 Compose 网络内使用。

## 前端构建

`vite build` 峰值内存约 2.5GB，2GB ECS 会 OOM。因此在本地/CI 构建，再同步 `frontend/dist`：

```bash
cd frontend
npm ci
npm run build
rsync -avz --delete dist/ root@<服务器>:/www/wwwroot/cloudAgent/frontend/dist/
```

`VITE_*` 变量是**打包时写入**的；生产打包前确认 `frontend/.env` 的 `VITE_API_BASE_URL=/api`。

## 启动

```bash
docker compose up -d --build
docker compose up -d --build app       # 只重建后端
docker compose up -d --build frontend  # 只重建前端（需先同步 dist）
```

端口默认只绑定宿主机 `127.0.0.1`；需要执行器/连接器直连时再改为 `0.0.0.0` 并放行安全组。

## 关键环境变量

| 变量 | 用途 |
| --- | --- |
| `MYSQL_*` / `REDIS_*` | 数据库/缓存连接 |
| `FRONTEND_PORT` | 前端容器映射端口，默认 8080 |
| `SMARTPI_DOCS_*` | 文档站 MCP 开关、地址、超时 |
| `KICAD_*` | KiCad 后端路径与工作区 |
| `CORS_ORIGINS` / `RATE_LIMIT_*` | 跨域与限流 |
| `LOG_LEVEL` | 日志级别 |

模型、短信、平台品牌、硬件运行参数等不再从 `.env` 读取，统一在管理后台维护。

## 健康检查与日志

- `GET /health`：MySQL/Redis 状态；失败返回 503。
- 日志结构化输出；容器日志用 `docker compose logs -f app` 查看。
- 反向代理要关闭 `/api` 的响应缓冲以支持 SSE，并为长连接设置足够超时。

## 备份与升级

- 定期备份 MySQL；备份文件加密并限制访问。
- 上传的硬件产物、连接器安装包在数据卷中，升级前确认卷映射。
- 升级顺序：备份 → 构建/同步 → `docker compose up -d` → 健康检查 → 冒烟。
- 数据库迁移必须可重复执行；破坏性变更分两次发布。

## 常见问题

| 现象 | 排查 |
| --- | --- |
| `COPY failed: dist: not found` | 服务器 `frontend/dist` 不存在或为空 |
| 前端 404 | Nginx SPA 回退或 `/api` 代理配置错误 |
| SSE 卡住/一次性返回 | 代理缓冲未关闭、超时太短 |
| 连接器连不上 | 3012 未映射/未放行，或 `wss` 路径不对 |
| 文档工具全超时 | 文档站不可达或 `SMARTPI_DOCS_MCP_URL` 配错 |

## 相关页面

- [平台能力与边界](/platform/overview)
- [KiCad 接入](/platform/kicad)
- [知识与工具](/platform/knowledge-and-tools)
