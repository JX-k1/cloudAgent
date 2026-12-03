---
title: "ESP32 SG90 舵机控制板"
description: "基于参考 #17 的舵机控制方案：独立 5V 供电、GPIO13 PWM、470uF 母线电容、共地与验收。"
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

> 方案示例，对应参考库 `#17`。教学/打样模板，不是量产认证设计。

## 产品定义

| 项 | 规格 |
| --- | --- |
| 主控 | ESP32-WROOM 系列 |
| 执行器 | SG90 舵机（5V，PWM 控制） |
| 信号 | GPIO13 → PWM（50Hz，0.5–2.5ms 脉宽） |
| 供电 | 5V 独立端子给舵机；ESP32 由 5V→3.3V LDO 供电 |
| 母线电容 | 470uF 以上，靠近舵机供电端 |
| 板框 | 60×40mm，2 层，1.6mm；4×M3 |
| 场景 | 云台、门锁、小型机械结构、教学演示 |

## 系统框图

```text
5V 输入（舵机电源端子）
  ├─ 470uF ── SG90 VCC
  ├─ SG90 GND ── 共地
  └─ AMS1117-3.3 ── 3.3V ── ESP32
                         └─ GPIO13 ── SG90 PWM
```

## BOM（模板级）

| 位号 | 器件 | 封装 | 数量 | 说明 |
| --- | --- | --- | ---: | --- |
| J1 | 5V 舵机电源 | 2-pin 端子 | 1 | 独立供电，不要只靠 USB |
| C1 | 470uF | 电解/固态 | 1 | 舵机母线储能 |
| C2 | 100nF | 0402 | 1 | 高频去耦 |
| U2 | AMS1117-3.3 | SOT-223 | 1 | 给 ESP32 |
| C3/C4 | 10uF | 0805 | 2 | LDO 输入/输出 |
| U1 | ESP32 模块 | 8-pin 抽象 | 1 | 3V3/GND/GPIO13 |
| J2 | SG90 接口 | 3-pin | 1 | 5V/GND/PWM |
| R1 | 330Ω | 0402 | 1 | PWM 串联（可选） |
| H1–H4 | M3 安装孔 | 3.2mm | 4 | — |

> SG90 堵转/启动电流可能超过 500mA，USB 5V 或小 LDO 不一定够；量产应独立供电并核算线径。

## 固件要点

1. 用 LEDC/PWM 输出 50Hz，脉宽 0.5–2.5ms 对应角度。
2. 上电先回中位，避免突然大幅摆动。
3. 限制角度范围和速度，避免堵转。
4. 堵转/过流保护：检测电源跌落或加限流，必要时断电重试。
5. 可选：按键/串口/联网控制。

## 验收

| 项 | 方法 | 通过标准 |
| --- | --- | --- |
| 电源 | 空载/堵转测 5V | 电压跌落可接受，LDO 不过热 |
| PWM | 示波器/逻辑分析仪 | 50Hz，脉宽范围正确 |
| 动作 | 0°/90°/180° | 角度正确，无抖动 |
| 堵转 | 手动阻挡 | 不烧舵机/不导致 ESP32 复位 |
| 老化 | 连续 1h 往复 | 无丢步/过热/复位 |

## 限制

- 不要用 3.3V LDO 给舵机供电。
- 舵机与 MCU 必须共地；长线加滤波/屏蔽。
- 堵转电流和反向电动势可能干扰 MCU；独立供电 + 母线电容 + 必要时 TVS。
- 不是量产认证设计；EMC/安规/可靠性需另行设计。

## 参考库

- 条目：`#17`，产品族 `motor_driver`。
- 关联参考块：`#13 SG90 舵机接口（5V + GPIO13 PWM + 470uF）`。

## 相关页面

- [参考设计库](/hardware/reference-library)
- [布局与电源检查](/hardware/design-guidelines)
- [ESP32 官方资料地图](/esp32/official/esp-idf)
