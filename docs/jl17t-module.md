# JL-17T1 离线语音 + 大模型（云端）模组（自建库器件）

机芯智能（aimachip）JL-17T1 离线语音 + AI 大模型（云端）模组，已手工建库并录入后台器件目录，可直接用于生成硬件设计。

- 库 ID：`jl17t:JL-17T1`
- 封装：`jl17t:JL-17T1`（`data/kicad-curated/jl17t.pretty/JL-17T1.kicad_mod`）
- 符号：`data/kicad-curated/jl17t.kicad_sym`
- 后台器件：`JL-17T1 离线语音+大模型模组`（36 脚，priority 40，已试跑通过并启用）
- 资料：`JL-17T1-V1.3-模组规格书.pdf`、`JL-17T-V1.2_电器原理图.pdf`、
  `JL-17T模块封装.pcbdoc`（Altium **ASCII** PCB，焊盘坐标直接解析）、`JL-17T-V1.2模块封装.epro2`

![封装示意](../data/kicad-curated/jl17t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 VCC | 2.5 – 5.5 V（典型 3.7 V 锂电，工作电流 800 mA） |
| 3V3 输出 | 3.3 V，最大 200 mA（内部 PMU 输出） |
| 内核 | 双核 32bit RISC，最高 320 MHz，FPU/DSP，24KB D-Cache / 32KB I-Cache |
| 存储 | 片内 Flash + SRAM（以固件版本为准） |
| 无线 | WiFi 802.11b/g/n（1×1，20/40MHz）+ BT 5.0（BR/EDR/BLE），+15dBm |
| 音频 | 16bit ADC、双路 MIC 放大、IIS/SPDIF 接口 |
| 功放 | 1.1 W @ 8Ω / 1.6 W @ 4Ω（THD<1%），10% 失真时 1.6 W @ 8Ω / 2.4 W @ 4Ω |
| 接口 | USB1.1 OTG、UART、IIC、SPI、PWM、16×GPIO、触摸通道 |
| 封装 | SMD36：19 × 36 mm，36 个半孔焊盘，焊盘 2.4 × 1.2 mm，间距 2 mm |

## 引脚定义

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | GND | power_in | 地 |
| 2 | VCC | power_in | 电源输入 2.5–5.5 V（>800 mA） |
| 3 | IO_VDD | no_connect | 预留 IO 供电脚（本版本空脚） |
| 4 | PC10 | bidirectional | SPI1DOB / UART2RXB / ADC9 / TMR5CK / PWM3 / TOUCH10 |
| 5 | PC9 | bidirectional | SPI1CLKB / ISPCLKB / UART2TXB / ADC8 / TOUCH9 |
| 6 | PC8 | bidirectional | SPI1DIB / SPDIFB / PWMCH2L / TOUCH8 |
| 7 | PC7 | bidirectional | SPDIFA / PWMCH2H / TOUCH7 |
| 8 | PC6 | bidirectional | ALNK0DAT3A / ALNK1DAT3A / TMR3CK / PWM5 / TOUCH6 |
| 9 | PC5/PC2 | bidirectional | ALNK0DAT2A / TMR2CK / PWM4 / TOUCH5 / IICSDAC |
| 10 | PC1 | bidirectional | IICSCLC / ALNK0SCLKA / SD1CLKB / ADC7 / PWM1 / Wakeup11 / TOUCH1 |
| 11 | PC0 | bidirectional | CLKOUT0 / ALNK0MCKA / SD1CMDB / ADC6 / PWMCH4H / Wakeup10 / TOUCH0 |
| 12 | PB1 | bidirectional | ISPDO / UART0TXB / ADC3 / 长按复位 / TMR1 / Wakeup8 |
| 13 | M2+ | passive | ECM2 电容咪正极 |
| 14 | M2- | passive | ECM2 电容咪负极 |
| 15 | M1- | passive | ECM1 电容咪负极 |
| 16 | M1+ | passive | ECM1 电容咪正极 |
| 17 | NC | no_connect | 空脚 |
| 18 | NC | no_connect | 空脚 |
| 19 | NC | no_connect | 空脚 |
| 20 | DL_L | input | 下载固件脚（低电平有效） |
| 21 | USB_DM | bidirectional | UART1RXD / ISPDIA / SPI2DOB / IICSDAA / ADC12 |
| 22 | USB_DP | bidirectional | UART1TXD / ISPCLKA / SPI2CLKB / IICSCLA / ADC13 |
| 23 | SPK- | output | 喇叭输出负极 |
| 24 | SPK+ | output | 喇叭输出正极 |
| 25 | PA10 | bidirectional | SD0DAT1B / ALNK0DAT3B1 / ADC2 / TMR7CK |
| 26 | PA9 | bidirectional | SD0DAT0B / ALNK0DAT2B1 / TMR6CK |
| 27 | PA8 | bidirectional | IICSDAB / SD0CLKB / SPDIFD / ADC1 / PWMCH1L / Wakeup4 |
| 28 | PA7 | bidirectional | IICSCLB / SD0CMDB / SPDIFC / ADC0 / PWMCH1H / TMR0 / Wakeup3 |
| 29 | PA6 | bidirectional | UART0RXA / SD0DAT3B / ALNK0LRCKB1 / FPIN0 |
| 30 | PA5 | bidirectional | UART0TXA / SD0DAT2B / AMUX2 / ALNK0SCLKB1 / CAP3 |
| 31 | NC | no_connect | 预留，必须外部悬空 |
| 32 | NC | no_connect | 预留，必须外部悬空 |
| 33 | PA0 | no_connect | 预留，必须外部悬空 |
| 34 | PH6 | bidirectional | MIC3P / UART1TXA / FPIN3 / PWM2 |
| 35 | 3V3 | power_out | 内部 3.3 V 输出（≤200 mA） |
| 36 | GND | power_in | 地 |

## 使用要点（生成设计时的约束）

- 典型 3.7 V 锂电供电，VCC 允许 2.5–5.5 V；瞬时电流可达 800 mA，电源走线/电感要按 1 A 设计。
- **天线区域（左上角 17.6 × 6.8 mm）下方 3 mm 内不得有金属**，模块下方不要铺铜/走线，外壳避开。
- 3V3 是输出（≤200 mA），可给传感器/电平转换供电，不要外灌 3.3 V。
- 喇叭 BTL 差分输出 SPK±，推荐 4Ω/≥2.4W 或 8Ω/≥1.6W，禁止任一极接地。
- MIC 用 ECM（-32±3 dB@2V，2.2 kΩ），M1±/M2± 差分走线并加屏蔽；双咪注意灵敏度与相位配对。
- 固件烧录走 USB_DM/USB_DP（21/22），DL_L 低有效进入下载；量产预留 USB 测试点。
- 31/32/33 必须悬空，不要接任何网络（符号里已标为 no_connect）。
- 模块数字地与 SPK 大电流回路分开铺铜，单点汇接；天线端远离喇叭磁体。

## 封装来源说明

焊盘几何取自厂家 Altium 封装 `JL-17T模块封装.pcbdoc`（ASCII 格式，直接解析出 36 个焊盘的精确坐标：
2.4 × 1.2 mm，列/行间距 2.0 mm，模块 19 × 36 mm）。规格书第 3 页推荐焊盘图标注的焊盘长度为 2.5 mm，
与本封装差 0.1 mm（在 ±0.05 mm 公差外，但焊接兼容）；如需严格按推荐焊盘，可把 `PAD_W` 改为 2.5 重新生成。

## 维护

- 改焊盘/引脚后：更新 `data/kicad-curated` 下的文件 → 后台「器件目录 → 从 KiCad 库导入 → 刷新库」或重启服务；
- 后台记录在 `hardware_spec_parts`（`lib_id='jl17t:JL-17T1'`），改引脚后要重新「试跑」再启用；
- 试跑门禁已通过：`parts 1 / DRC 0 错误 / 未连接 0`。
