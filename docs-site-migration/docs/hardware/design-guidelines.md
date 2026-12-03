---
title: "布局与电源检查"
description: "2 层板常用的电源树、去耦、接口、布局和网络命名检查，避免最常见的设计错误。"
type: knowledge
module: hardware
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-reference-esp32-doc, cloud-agent-hardware-prompt]
reviewStatus: source-checked
---

## 电源树

```text
输入（USB 5V / 端子 / 电池）
  → 保护（保险丝/TVS/反接）
  → 稳压（LDO/DCDC）
  → 3V3 / 5V 等电源轨
  → 各器件去耦
```

检查项：

- 输入电压、极性和最大电流是否明确。
- LDO/DCDC 的压差、效率、发热和最大输出是否满足峰值电流。
- 每颗芯片电源引脚旁有 100nF 去耦；电源入口有 10uF 以上 bulk 电容。
- 5V 器件与 3.3V 器件共地；需要电平转换的地方不要直连。
- 电机/舵机/灯带等大电流负载单独走线，必要时独立供电并共地。

## 接口检查

| 接口 | 检查 |
| --- | --- |
| I2C | SDA/SCL 上拉到 **3.3V**（不是 5V）；地址不冲突；总线电容不要过大 |
| SPI | CS 每器件独立；时钟/数据方向正确；长线降速 |
| UART | TX/RX 交叉；电平匹配；调试口留测试点 |
| USB | D+/D- 差分；CC/ESD 保护；VBUS 电容 |
| PWM | 舵机/电机供电与信号共地；续流/滤波 |
| WS2812 | 5V 灯带数据需电平转换（如 74AHCT125）；330Ω 串联；1000uF 储能 |

## 布局

- 连接器放板边，方向与外壳一致；安装孔避开走线和器件。
- 天线区域做 keepout，远离金属、电池和大电流走线。
- 晶振靠近芯片，下面不走线；高速线短而直。
- 发热器件（LDO、DCDC、电机驱动）留铜箔/散热空间。
- 2 层板优先保证地平面连续；不要用细线割裂地。

## 网络命名

- 必须以字母或下划线开头，只能包含字母、数字、下划线。
- 禁止 `net.5V`、`net.3V3`、`net.1V8`；写成 `net.V5`、`net.V3_3`、`net.V1_8`、`net.VBUS`。
- 每个命名网络至少连接两个引脚，或连接电源输入/测试点；禁止单端网络。

## 常见错误

- 把 5V 直接接到 3.3V 器件/上拉。
- I2C 上拉接到 5V，导致 3.3V 器件过压。
- 舵机/电机与 MCU 共用细线，启动瞬间复位。
- 只有 100nF 没有 bulk 电容，插拔/启动时掉压。
- 天线下面铺地/走线，Wi-Fi 距离变短。
- 为了消 DRC 删除器件或断开网络。

## 检查清单

- [ ] 电源轨、电流、去耦、bulk 电容完整。
- [ ] 电平匹配和共地正确。
- [ ] 连接器方向、安装孔、板框合理。
- [ ] 天线 keepout、晶振、发热器件布局合理。
- [ ] 网络命名合法且无单端网络。
- [ ] 大电流负载单独供电/走线。

## 相关页面

- [设计流程与边界](/hardware/overview)
- [DRC 与制造验证](/hardware/verification)
- [ESP32 硬件设计资料](/esp32/official/esp-idf)
