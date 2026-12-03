---
title: "设计流程与边界"
description: "从需求到 design brief、TSX、DRC、保存和制造文件的流程，以及 2 层板/100mm 的硬约束。"
type: knowledge
module: hardware
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-mvp-plan-doc, cloud-agent-hardware-prompt]
reviewStatus: source-checked
---

## 流程

```text
需求
  → design brief（板框/电源/接口/器件/约束/验收）
  → 检索参考设计
  → 生成 TSX
  → 浏览器渲染
  → 服务端 DRC
  → 修复循环（最多 3 轮）
  → 保存 / 导出
```

## 输入要写清楚

| 项 | 示例 | 为什么重要 |
| --- | --- | --- |
| 产品目标 | 桌面温湿度天气钟 | 决定产品族和参考 |
| 供电 | USB-C 5V / 3.3V | 决定电源树和保护 |
| 接口 | I2C、UART、PWM、USB | 决定引脚和连接器 |
| 板框 | 90 × 60mm，4×M3 | 决定布局和安装 |
| 关键器件 | ESP32-S3、DHT22、SSD1306 | 决定封装和引脚 |
| 环境 | 室内、电池/适配器 | 决定电源和防护 |
| 验收 | 上电、显示、联网、DRC 0 error | 决定什么叫完成 |

## 硬约束

- 仅 2 层板。
- 板框不超过 100mm × 100mm。
- 生成只使用内置元件/受控元件库；不编造料号。
- 网络名必须以字母/下划线开头，不能写 `net.5V`，要写 `net.V5`。

## 交付物

- design brief（结构化 JSON）
- tscircuit TSX
- circuit JSON / 预览
- DRC 结果
- BOM / Gerber / 坐标文件（ZIP）
- 设计说明与未验证项

## 边界

- 教学简化模板不是厂商开发板逐器件复刻。
- 没有经过编译/烧录/硬件实测的，不要在页面写“已验证”。
- 复杂电源、USB-C、电池充电、EMC 需要单独设计。

## 相关页面

- [参考设计库](/hardware/reference-library)
- [布局与电源检查](/hardware/design-guidelines)
- [DRC 与制造验证](/hardware/verification)
