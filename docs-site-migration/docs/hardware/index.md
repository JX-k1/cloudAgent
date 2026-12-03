---
title: "硬件设计"
description: "2 层板设计流程、参考设计库、布局与电源约束、DRC 与制造文件验证边界。"
type: knowledge
module: hardware
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: overview
provenance: curated
sources: [hardware-reference-library-doc, hardware-mvp-plan-doc]
reviewStatus: source-checked
---

本模块面向平台内的硬件生成与评审，重点不是教电路理论，而是说明**平台怎么设计、哪些能做、哪些不能承诺**。

## 从任务进入

| 你要做的事 | 先读 |
| --- | --- |
| 了解平台硬件设计流程和边界 | [设计流程与边界](/hardware/overview) |
| 查参考设计、参考块和检索规则 | [参考设计库](/hardware/reference-library) |
| 检查电源、去耦、接口和布局 | [布局与电源检查](/hardware/design-guidelines) |
| 做 DRC、导出制造文件、判断验证边界 | [DRC 与制造验证](/hardware/verification) |
| 看具体产品方案 | [示例产品](/examples) |

## 当前范围

- 2 层板，板框不超过 100mm × 100mm。
- 常用 MCU/模组、传感器、显示、按键/LED、电机、电源、存储、灯带。
- tscircuit TSX 生成，浏览器 RunFrame 渲染，服务端 DRC + 制造文件导出。

## 明确不承诺

- 不是量产设计：USB-C CC/ESD、USB-UART 自动下载、电池充电、EMC/安规通常需要另行设计。
- 不做结构件可制造性保证；外壳只给建议。
- 不替代人工评审：打样前仍需核对封装、极性、BOM、制造参数。
