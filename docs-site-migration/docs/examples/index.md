---
title: "示例产品"
description: "基于平台参考库的 5 个 ESP32 产品方案示例：天气钟、环境节点、显示节点、舵机控制、WS2812B 灯带。"
type: knowledge
module: examples
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: example-index
provenance: curated
sources: [hardware-product-weather-clock-doc, hardware-reference-esp32-doc]
reviewStatus: needs-review
---

这些页面是**方案示例**，用于说明“需求 → 参考设计 → BOM → 固件 → 验收”的完整链路。它们基于平台参考库中的教学简化模板，不是量产认证设计。

## 示例列表

| 示例 | 核心器件 | 产品族 | 参考库条目 |
| --- | --- | --- | --- |
| [桌面温湿度天气钟](/examples/esp32-weather-clock) | ESP32 + DHT22 + SSD1306 | `display_device` | #25（派生自 #16） |
| [环境监测节点](/examples/esp32-env-sensor) | ESP32 + BME280 | `sensor_node` | #18 |
| [OLED 显示节点](/examples/esp32-display-node) | ESP32 + SSD1306 | `display_device` | #14 |
| [SG90 舵机控制板](/examples/esp32-servo-controller) | ESP32 + SG90 | `motor_driver` | #17 |
| [WS2812B 灯带控制器](/examples/esp32-ws2812-controller) | ESP32 + 74AHCT125 + WS2812B | `display_device` | #24 |

## 统一说明

- 所有示例默认 2 层板、板框 ≤100×100mm、5V 输入 → 3.3V LDO。
- BOM 为模板级，封装/料号需按实际物料核对；不要直接下单。
- 固件行为是建议，不是已交付代码；需要按目标芯片/框架实现。
- 未经编译、烧录、硬件实测的项，页面会明确标注；不要把“DRC 通过”当成“实物通过”。

## 怎么用这些示例

1. 选一个最接近的产品，读“产品定义/方案/BOM/引脚”。
2. 对照[参考设计库](/hardware/reference-library)确认参考条目和必需网络/器件。
3. 在[硬件工作台](/platform/hardware-workflow)生成，按 DRC 修复，保存版本。
4. 用页面里的验收表做静态/DRC/实物验证，记录证据等级。

## 相关页面

- [硬件设计](/hardware)
- [参考设计库](/hardware/reference-library)
- [DRC 与制造验证](/hardware/verification)
