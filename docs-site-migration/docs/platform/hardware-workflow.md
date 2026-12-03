---
title: "硬件工作台"
description: "从需求到 design brief、TSX 生成、浏览器渲染、DRC、自动修复、保存与制造文件导出的完整流程。"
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

## 流程总览

```text
需求描述
  → design brief（结构化 JSON）
  → 检索参考设计/参考块
  → 生成 tscircuit TSX
  → 浏览器 RunFrame 渲染 circuit JSON
  → 服务端 DRC
  → 有 error：AI 修复 → 重新渲染 → 再 DRC（最多 3 轮）
  → 保存设计 / 导出制造文件
```

## 两段式生成

1. **design brief**：把需求整理成板框、电源、接口、器件、约束、验收、待确认问题。
2. **TSX 生成**：把 brief、原始需求、受控元件库、参考设计一起给模型，输出 `circuit.add(<board>...)`。

模型只负责输出 TSX；真正的执行发生在浏览器的 `@tscircuit/runframe` Web Worker，服务端做 circuit JSON 的 DRC 与制造文件导出。

## 参考设计注入

生成前会按产品族、接口、电源、板框、器件角色检索参考库：

- 产品族/接口/板框不匹配的整板参考会被硬过滤掉。
- 选中的主参考 TSX + 最多 5 个参考块会注入提示词。
- 没有匹配参考时不会跨族强行注入，避免误导模型。

参考库的模型和限制见[参考设计库](/hardware/reference-library)。

## 受控元件库

元件目录按以下顺序构建：

1. `component_library` 中由官方查料缓存的条目；
2. 内置 `starter` 兜底元件（只含类别/封装/通用参数，不含编造料号）；
3. 对 design brief 中的关键器件调用 DigiKey/Mouser 查料服务（可在后台关闭）。

没有料号的条目只用于选型和结构参考，模型不应编造供应商料号。

## 自动 DRC 修复

- 只有 `error` 会触发下一轮；`warning` 不阻塞，但会保留在结果里。
- 最多 3 轮；每轮显示“渲染/DRC/AI 修复”状态，可停止。
- 达到上限仍有 error 时自动打开 DRC 面板。
- 自动修复不自动保存；通过后仍需用户检查并保存正式版本。

## 保存与导出

- 保存设计后生成正式版本，记录 DRC 状态。
- 制造文件（Gerber/BOM/坐标等）由服务端导出为 ZIP，存放在配置的产物目录。
- 导出前仍需人工复核封装、极性、BOM 料号和制造参数。

## 运行限制

- 仅支持 2 层板，板框不超过 100mm × 100mm。
- 每日生成/修复次数受后台“每日生成上限”限制（默认 10，0 表示不限）。
- Token 用量会记录到生成日志，可在后台按用户/模型统计。
- 教学参考模板不是量产设计；USB-C CC/ESD、自动下载、电池充电等需另行设计。

## 相关页面

- [参考设计库](/hardware/reference-library)
- [DRC 与制造验证](/hardware/verification)
- [示例产品](/examples)
