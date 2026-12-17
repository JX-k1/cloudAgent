# 归档文档

这里放**已停用链路/已结案材料**，只作历史留档，不要按其中的脚本、表结构或开关名操作。

## 一、tscircuit TSX 时代（硬件设计旧链）

- [hardware-mvp-plan.md](hardware-mvp-plan.md)
- [hardware-reference-candidates.md](hardware-reference-candidates.md)
- [hardware-reference-esp32.md](hardware-reference-esp32.md)
- [hardware-reference-library.md](hardware-reference-library.md)
- [kicad-tscircuit-mcp-evaluation.md](kicad-tscircuit-mcp-evaluation.md)

当前硬件链路见根目录 [readme.md](../../readme.md) 的「硬件设计（KiCad 链，现行）」；
旧表（元件库、参考设计/块/用量、消息、DRC、分享）已删除，备份见 `data/legacy-admin-backup-*.json`。

## 二、Studio / OmniHIL 执行器时代（2026-12-09 删除）

代码、`/api/v1` 路由、`sites` 表、`/ws/executor` 网关、Studio 事件协议、`EXECUTOR_BACKEND` 与 `SF_ROLLOUT_*` 灰度开关均已删除；
软件任务现在统一走 Software Factory（`plan` 主路径 + `assign` 轻量路径）。

- [执行器替换与SF平台接入方案.md](执行器替换与SF平台接入方案.md) —— 替换前的现状分析与方案取舍
- [SF接入实现方案.md](SF接入实现方案.md) —— 代码级实现蓝图（含当时的 provider 抽象与 PR 拆分）
- [SF平台对接确认单.md](SF平台对接确认单.md) —— 已结案的问题单（P0/P1/P2 均已被 0.7.23/0.7.24 解决）
- [SF计划模式对接需求.md](SF计划模式对接需求.md) —— R1–R8 已全部答复（保留对照与实测证据）
- [SF平台问题-新模板角色运行卡住.md](SF平台问题-新模板角色运行卡住.md) —— 0.7.23 新角色卡住，已在 0.7.24 修复

当前 SF 文档仍在 `docs/` 根目录：

- [SF 上线运维手册](../SF上线运维手册.md)
- [对接步骤（我方版）](../SF对接步骤-我方版.md)
- [对话执行时序图](../SF对话执行时序图.md)
- [契约备忘](../sf-contract-notes.md)
