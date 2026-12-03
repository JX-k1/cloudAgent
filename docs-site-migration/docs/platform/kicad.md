---
title: "KiCad 接入"
description: "本地小助手（连接器）与服务端 KiCad 后端的能力、配对、限制和安全边界。"
type: knowledge
module: platform
chip: none
framework: n/a
sdkVersion: n/a
kind: guide
provenance: curated
sources: [cloud-agent-readme, cloud-agent-kicad-service]
reviewStatus: source-checked
---

平台提供两条路径：

1. **本地小助手（连接器）**：让网页读取/修改本机 KiCad 10 工程。
2. **服务端 KiCad 后端**：在隔离工作区分析/修改/导出 KiCad 工程。

## 本地小助手

### 使用

1. 打开 **我的设备 → 下载小助手**，或 **使用说明 → 我要改已有的 KiCad 设计 → 下载小助手**。
2. 解压后双击“启动小助手”，粘贴网页上的配对码，点“配对并启动”。
3. 窗口保持打开；网页通过 `wss://your-domain.example/ws/connector` 连接（把示例域名替换为实际站点域名）。

Windows 包已内置 Node 运行环境，不需要另装 Node。高级用法：

```bash
jxagent-kicad pair --api=<站点地址> --code=<配对码>
jxagent-kicad run
```

配置在 `%USERPROFILE%\.jxagent-connector\config.json` 的 `apiUrl` / `cloudUrl`；也可用 `API_URL`、`CLOUD_URL` 环境变量。

### 边界

- 只操作本机 KiCad 工程；不上传整机文件到云端（除非用户显式操作）。
- 需要本机安装 KiCad 10。
- 连接器网关默认只绑定宿主机 `127.0.0.1:3012`，公网需反向代理。

## 服务端 KiCad 后端（P0）

- 依赖：KiCad 10.0.x + `kicad-cli` + `mixelpixx/KiCAD-MCP-Server` v2.9.0。
- 必填环境变量：`KICAD_PROJECT_ROOTS`、`KICAD_WORK_ROOT`、`KICAD_MCP_ENTRY`、`KICAD_CLI_PATH`。
- 每次写操作先备份，再执行一个语义 op，随后用 `kicad-cli` 做权威 DRC；新增 error 自动回滚。
- 制造文件由 `kicad-cli` 直出，不依赖 MCP 包装。

### P0 限制

- `modify` 仅支持 `move_component`，每 job ≤ 3 个。
- 单进程；没有 Vue 工作台/连接器回写。
- 复杂布线、器件替换、原理图重构不在 P0 范围。

## 安全边界

- 只允许配置的项目根目录；工作区隔离。
- 写操作有备份和回滚；不直接改用户原始工程。
- 不在日志中输出工程敏感内容；连接器配对码短期有效。

## 相关页面

- [部署与运维](/platform/deployment)
- [硬件工作台](/platform/hardware-workflow)
- [平台能力与边界](/platform/overview)
