---
title: "ESP32 桌面温湿度天气钟"
description: "基于参考 #25 的桌面天气钟方案：DHT22 + SSD1306、90×60mm、5V→3.3V、按键交互与验收。"
type: knowledge
module: examples
chip: esp32-family
framework: tscircuit
sdkVersion: n/a
kind: guide
provenance: curated
sources: [hardware-product-weather-clock-doc, hardware-reference-esp32-doc]
reviewStatus: needs-review
---

> 方案示例，对应参考库 `#25`（派生自 `#16`）。教学/打样模板，不是量产认证设计。

## 产品定义

| 项 | 规格 |
| --- | --- |
| 主控 | ESP32-WROOM 系列（模板用 8-pin 抽象模块） |
| 传感 | DHT22 / AM2302，3-pin 模块 |
| 显示 | SSD1306 128×64，4-pin I2C OLED |
| 交互 | 1 个 GPIO5 按键，切换显示页/温度单位 |
| 联网 | Wi-Fi / BLE（ESP32 内置） |
| 供电 | 5V 输入 → AMS1117-3.3；3.3V 逻辑 |
| 板框 | 90×60mm，2 层，1.6mm；4×M3，孔距 80×50mm |
| 场景 | 桌面/墙面温湿度显示、入门 IoT 产品原型 |

## 系统框图

```text
5V 输入（2-pin）
  └─ AMS1117-3.3 ── 3.3V ── ESP32
                         ├─ GPIO4  ── DHT22 DATA（10k 上拉）
                         ├─ GPIO21 ── OLED SDA（4.7k 上拉）
                         ├─ GPIO22 ── OLED SCL（4.7k 上拉）
                         ├─ GPIO5  ── 按键（10k 上拉 + 100nF）
                         ├─ EN     ── 10k 上拉 + 1uF
                         └─ BOOT   ── 10k 上拉
```

## BOM（模板级）

| 位号 | 器件 | 封装 | 数量 | 说明 |
| --- | --- | --- | ---: | --- |
| J1 | 5V 输入 | 2-pin 端子/排针 | 1 | 模板抽象；量产可改 USB-C/DC |
| U2 | AMS1117-3.3 | SOT-223 | 1 | 注意散热 |
| C1/C2 | 10uF | 0805 | 2 | 输入/输出 bulk |
| C3 | 100nF | 0402 | 1 | 3.3V 高频去耦 |
| U1 | ESP32 模块 | 8-pin 抽象 | 1 | 3V3/GND/GPIO4/21/22/5/EN/BOOT |
| R1 | 10k | 0402 | 1 | EN 上拉 |
| C4 | 1uF | 0402 | 1 | EN 复位 |
| R3 | 10k | 0402 | 1 | BOOT 上拉 |
| U3 | DHT22/AM2302 | 3-pin 模块 | 1 | 温湿度 |
| R4 | 10k | 0402 | 1 | DHT DATA 上拉 |
| C5 | 100nF | 0402 | 1 | DHT 去耦 |
| J2 | SSD1306 OLED | 4-pin 模块 | 1 | VCC/GND/SDA/SCL |
| R5/R6 | 4.7k | 0402 | 2 | I2C 上拉 |
| C6 | 100nF | 0402 | 1 | OLED 去耦 |
| SW1 | 轻触按键 | 2-pin | 1 | GPIO5 对地 |
| R7 | 10k | 0402 | 1 | 按键上拉 |
| C7 | 100nF | 0402 | 1 | 按键去抖 |
| H1–H4 | M3 安装孔 | 3.2mm | 4 | ±40 / ±25mm |

> 模块引脚顺序、安装尺寸、连接器型号需按实际物料核对；`pinrow` 是抽象封装，不代表可直接采购。

## 固件要点

1. 初始化 OLED（地址 0x3C/0x3D）和 DHT22。
2. 每 2 秒读取温湿度；失败显示 `--` 并重试。
3. 主页面显示温度（°C/°F）和湿度（%RH）。
4. 按键短按切换页面或单位；50ms 消抖；长按 3 秒配网/恢复出厂（可选）。
5. Wi-Fi 连接后用 NTP 更新时间；离线显示 `--:--`。

## 验收

| 项 | 方法 | 通过标准 |
| --- | --- | --- |
| 电源 | 5V 输入，测 3.3V/电流 | 3.3V ±5%；峰值不超 LDO 额定 |
| DRC | tscircuit/KiCad 检查 | 无 error；warning 已评审 |
| 显示 | 上电 | OLED 正常点亮、无花屏 |
| 传感器 | 对比参考温湿度计 | 温度 ±0.5°C、湿度 ±3%RH 内（DHT22 典型） |
| 按键 | 短按/长按 | 切换正确，无抖动误触 |
| 联网 | Wi-Fi/NTP | 可连接、时间更新；断网可恢复 |
| 老化 | 连续 24h | 无死机/花屏/过热 |

## 限制

- 不是量产认证设计，没有 EMC/安规/可靠性认证。
- 5V 输入是 2-pin 抽象，**没有 USB-C CC/ESD/反接保护**。
- 没有 USB-UART/自动下载电路；生产烧录需夹具/排针。
- DHT22 精度有限、易受自热影响；产品化可评估 SHT3x/BME280。
- OLED 模块自带上拉时，外部 4.7k 可省略。
- 外壳未建模；显示窗、按键孔、通风孔需结构细化。

## 参考库

- 条目：`#25`，产品族 `display_device`，90×60mm。
- 关联参考块：`#20 天气钟产品按键（GPIO5 + 10k + 100nF）`。
- 检索“桌面温湿度天气钟”会命中 #25，注入产品 TSX + 按键块。

## 相关页面

- [参考设计库](/hardware/reference-library)
- [硬件工作台](/platform/hardware-workflow)
- [DRC 与制造验证](/hardware/verification)
