---
title: "参考设计库"
description: "12 个 ESP32 教学参考 + 15 个参考块的数据模型、检索流程、使用效果统计与限制。"
type: knowledge
module: hardware
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-reference-library-doc, hardware-reference-esp32-doc, cloud-agent-hardware-reference]
reviewStatus: source-checked
---

## 已入库内容

首批为 12 个 ESP32 教学/产品模板 + 15 个可复用块：

| 类别 | 例子 |
| --- | --- |
| 整板参考 | 入门开发板、DHT22 节点、OLED 节点、按键/LED、天气钟、SG90 舵机、BME280、C3、S3、microSD、WS2812B、天气钟产品模板 |
| 参考块 | 5V→3.3V、ESP32 最小系统、DHT22、SSD1306、LED、按键、BME280、SG90、C3/S3 最小系统、microSD、WS2812B、天气钟按键 |

所有条目带来源、许可证、必需网络/器件和 TSX；均为 `verified=1`、`enabled=1`。

> 这些是**教学简化模板**，不是量产设计；USB-C CC/ESD、USB-UART 自动下载、电池充电等仍需另行设计。

## 数据模型

### 整板 `hardware_reference_designs`

```text
product_family        产品族：sensor_node / motor_driver / ai_toy / power_board / display_device
interfaces_json       接口：USB / I2C / SPI / UART / PWM
power_json            电源：{"input":"usb_5v","rails":["3v3"]}
board_json            板框：{"widthMm":50,"heightMm":40,"layers":2,"maxWidthMm":100}
component_roles_json  器件角色：mcu / sensor / display / motor / power / connector / audio / wireless
quality_score         人工质量分 0-100
embedding_json        向量
success_stats_json    历史成功率统计
tsx                   完整 TSX
```

### 参考块 `hardware_reference_blocks`

```text
reference_id, product_family, name, block_type, summary,
tags_json, capabilities_json, interfaces_json,
tsx_fragment, required_nets_json, required_components_json,
compatible_with_json, embedding_json, quality_score,
verified, enabled, sort_order
```

## 检索流程

```text
需求 + design brief
  → 结构化画像：产品族、能力、接口、电源、板框、器件角色
  → 硬过滤：产品族/接口/板框/层数
  → 打分：能力/接口/角色/电源/关键词/向量/质量分/历史成功率
  → 选主参考
  → 选 0-5 个参考块（优先主参考自带块）
  → 注入提示词
```

- 没有产品族候选时**不会跨族强行注入**，避免误导模型。
- 参考 TSX 上限 16000 字符，参考块片段上限 8000 字符。
- 向量未配置时自动降级为结构化 + 关键词检索。

## 使用效果

`hardware_reference_usage` 记录每次使用与最终结果，聚合到 `success_stats_json`：

```json
{
  "uses": 10,
  "successes": 7,
  "failures": 2,
  "drafts": 1,
  "successRate": 0.778,
  "avgDrcErrors": 1.2,
  "exports": 3,
  "sentToKicad": 2
}
```

至少 3 次成功/失败后，成功率高于 50% 的参考加分，低于 50% 降权；新参考不会因样本少被误伤。

## 后台操作

- **管理后台 → 硬件参考库**：新增/编辑整板参考，填写产品族、能力、接口、电源、板框、角色、质量分、必需网络/器件。
- **管理后台 → 硬件参考块**：新增/编辑块，关联主参考。
- **向量设置**：配置 OpenAI 兼容 `/embeddings`，保存后重建全部向量。

## 限制

- 产品族识别目前使用关键词规则；特殊产品需手动设置。
- 整板参考和参考块都需要人工审核后再启用。
- URL 导入依赖服务器外网访问。
- 参考数量在数百到数千时，MySQL + Node 内存余弦足够；更大规模再考虑独立向量库。

## 相关页面

- [设计流程与边界](/hardware/overview)
- [DRC 与制造验证](/hardware/verification)
- [示例产品](/examples)
