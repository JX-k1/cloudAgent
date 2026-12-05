# CI-03T 离线语音模组（自建库器件）

机芯智能（aimachip）CI-03T 离线语音识别模组，已手工建库并录入后台器件目录，可直接用于生成硬件设计。

- 库 ID：`ci03t:CI-03T`
- 封装：`ci03t:CI-03T`（`data/kicad-curated/ci03t.pretty/CI-03T.kicad_mod`）
- 符号：`data/kicad-curated/ci03t.kicad_sym`
- 后台器件：`CI-03T 离线语音模组`（22 脚，priority 40，已试跑通过并启用）
- 资料：`CI-03T-V1.3-模组规格书.pdf`（引脚定义 P5-6、推荐焊盘 P2）、`CI-03T-V1.3-原理图.pdf`

![封装示意](../data/kicad-curated/ci03t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 VCC | 3.6 – 5.5 V（典型 5 V），输入电流 > 550 mA |
| IO 供电 3V3 | 3.3 V 输出（2.97–3.63 V），模组内部 LDO 输出 |
| 内核 1V1 | 1.1 V（预留低功耗输入） |
| 内核 | CI1302：32 位 220 MHz，640 KB SRAM，2 MB Flash，BNPU V3 |
| 音频 | 双路 ADC + 单路 DAC，Class-AB 功放 1.1 W@8Ω / 1.6 W@4Ω（THD<1%） |
| 接口 | 3×UART、1×IIC、1×IIS、5×PWM、10bit SAR ADC、9×GPIO |
| 封装 | 25 × 15 mm，22 个半孔焊盘，焊盘 3 × 1.2 mm，列距 15 mm，行距 2 mm |

## 引脚定义

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | VCC | power_in | 3.6–5.5 V 电源输入（>550 mA） |
| 2 | GND | power_in | 地 |
| 3 | 3V3 | power_out | 3.3 V 输出（可给外部小电流负载） |
| 4 | 1V1 | power_in | 1.1 V 电源口 / 预留低功耗输入 |
| 5 | PA1 | bidirectional | GPIO PA1 |
| 6 | PA0 | bidirectional | GPIO PA0 / PWM5 |
| 7 | PC4 | bidirectional | GPIO PC4 / PWM0 / SAR ADC2（上电默认状态保留） |
| 8 | M1- | passive | ECM1 电容咪负极 |
| 9 | M1+ | passive | ECM1 电容咪正极 |
| 10 | B1 | power_out | 硅咪电源 1 |
| 11 | B2 | power_out | 硅咪电源 2 |
| 12 | M2+ | passive | 双咪版 ECM2 正极；单咪 AEC 版空脚 |
| 13 | M2- | passive | 双咪版 ECM2 负极；单咪 AEC 版空脚 |
| 14 | PA2 | bidirectional | GPIO / IIS_SDI / IIC_SDA / UART1_TX / PWM0 |
| 15 | PA3 | bidirectional | GPIO / IIS_LRCLK / IIC_SCL / UART1_RX / PWM1 |
| 16 | PA5 | bidirectional | GPIO / IIS_SCLK / PDM_DAT / UART2_TX / PWM3 |
| 17 | PA4 | bidirectional | GPIO / IIS_SDO / PWM2；上电高电平进编程模式（PG_EN） |
| 18 | PB5/TX | bidirectional | GPIO / UART0_TX / IIC_SDA / PWM1（烧录口） |
| 19 | PB6/RX | bidirectional | GPIO / UART0_RX / IIC_SCL / PWM2（烧录口） |
| 20 | GND | power_in | 地 |
| 21 | SPK- | output | 喇叭负极 |
| 22 | SPK+ | output | 喇叭正极 |

## 使用要点（生成设计时的约束）

- 5 V 直接进 VCC，模组内部有 LDO，**不要**外加 3.3 V 稳压去供 VCC；3V3 是输出，只能带小负载（<20 mA）。
- 喇叭接 SPK+/SPK-（差分），4Ω/8Ω 均可；MIC 用 ECM/硅咪：B1/B2（10/11 脚）是硅咪偏置输出（power_out），ECM 偏置端经 2.2kΩ 接 B1，信号接 M1±（双咪再加 B2/M2±）。
- 1V1（4 脚）是内核电源口/预留低功耗输入，正常设计放 nc，**不要**外接电源。
- UART0（PB5/TX、PB6/RX）是烧录口，量产时预留测试点/排针；与外部 MCU 通信建议用 UART1（PA2=14 TX、PA3=15 RX，3.3 V 电平，5 V MCU 要电平转换）。
- 上电时 PA4 为高会进入编程模式，作普通 GPIO 时要避免上电被拉高。
- 供电去耦：VCC 就近放 10 µF + 100 nF（大电流瞬时），喇叭输出串联 33–100 µH/磁珠可选做 EMC。
- IO 是 3.3 V 电平；部分 GPIO 可耐 5 V，但外接 5 V 器件前按规格书确认。

## 维护

- 改焊盘/引脚后需要：`data/kicad-curated` 文件更新 → 管理后台「器件目录 → 库数据 → 刷新」或重启服务重建索引；
- 后台该器件记录：`hardware_spec_parts`（`lib_id='ci03t:CI-03T'`），改引脚后要重新「试跑」再启用；
- 试跑门禁（最小板编译 + DRC）已通过：`parts 1 / DRC 0 错误 / 未连接 0`。
