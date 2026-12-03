---
title: "ESP32 环境监测节点（BME280）"
description: "基于参考 #18 的环境监测方案：BME280 I2C、3.3V、GPIO21/22、4.7k 上拉、数据采集与验收。"
type: knowledge
module: examples
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-reference-esp32-doc]
reviewStatus: needs-review
---

> 方案示例，对应参考库 `#18`。教学/打样模板，不是量产认证设计。

## 产品定义

| 项 | 规格 |
| --- | --- |
| 主控 | ESP32-WROOM 系列 |
| 传感 | BME280（温度/湿度/气压），4-pin I2C |
| 接口 | I2C：SDA=GPIO21，SCL=GPIO22，4.7k 上拉到 3.3V |
| 供电 | 5V 输入 → AMS1117-3.3；BME280 必须 3.3V（最大 3.6V） |
| 板框 | 50×40mm，2 层，1.6mm；4×M3 |
| 场景 | 室内环境监测、数据采集节点、联网上报 |

## 系统框图

```text
5V 输入
  └─ AMS1117-3.3 ── 3.3V ── ESP32
                         ├─ GPIO21 ── BME280 SDA（4.7k 上拉）
                         ├─ GPIO22 ── BME280 SCL（4.7k 上拉）
                         └─ 3V3/GND ── BME280 VCC/GND（100nF 去耦）
```

## BOM（模板级）

| 位号 | 器件 | 封装 | 数量 | 说明 |
| --- | --- | --- | ---: | --- |
| J1 | 5V 输入 | 2-pin 端子 | 1 | 可改 USB-C/DC |
| U2 | AMS1117-3.3 | SOT-223 | 1 | 注意散热 |
| C1/C2 | 10uF | 0805 | 2 | 输入/输出 bulk |
| C3 | 100nF | 0402 | 1 | 3.3V 去耦 |
| U1 | ESP32 模块 | 8-pin 抽象 | 1 | 3V3/GND/GPIO21/22 |
| U3 | BME280 | 4-pin 模块 | 1 | 3.3V，I2C |
| R1/R2 | 4.7k | 0402 | 2 | I2C 上拉 |
| C4 | 100nF | 0402 | 1 | BME280 去耦 |
| H1–H4 | M3 安装孔 | 3.2mm | 4 | — |

> 模块引脚顺序和地址（0x76/0x77）需按实际物料核对。

## 固件要点

1. I2C 初始化（400kHz 或更低），扫描地址 0x76/0x77。
2. 读取芯片 ID，确认 BME280 而非 BMP280（后者没有湿度）。
3. 配置过采样/滤波/待机时间；每 2–10 秒读取一次。
4. 做温度补偿和单位换算；异常时返回错误码，不返回假数据。
5. 可选：Wi-Fi 上报、OLED 本地显示、低功耗休眠。

## 验收

| 项 | 方法 | 通过标准 |
| --- | --- | --- |
| 电源 | 测 3.3V 与电流 | 3.3V ±5%；BME280 不超 3.6V |
| I2C | 扫描/读 ID | 地址正确，读 ID 成功 |
| 数据 | 对比参考温湿度计 | 温度/湿度/气压在模块精度内 |
| 联网 | Wi-Fi 上报 | 可连接、断网可恢复 |
| 老化 | 连续 24h | 无死机、无跳变、无过热 |

## 限制

- BME280 必须 3.3V，不能接 5V。
- 自热和安装位置会影响温湿度；外壳需通风，远离 LDO/ESP32。
- 模块自带稳压/电平转换时，接线前确认是否可 5V 供电。
- 不是量产认证设计；EMC/安规/防护需另行设计。

## 参考库

- 条目：`#18`，产品族 `sensor_node`。
- 关联参考块：`#10 BME280 I2C 接口（GPIO21/22 + 4.7k 上拉）`。

## 相关页面

- [参考设计库](/hardware/reference-library)
- [布局与电源检查](/hardware/design-guidelines)
- [ESP32 官方资料地图](/esp32/official/esp-idf)
