# SU-63T 蓝牙双模语音模组（自建库器件）

机芯智能（aimachip）SU-63T 蓝牙双模智能语音 IoT 模组，已建库并录入后台器件目录。

- 库 ID：`su63t:SU-63T`
- 封装：`su63t:SU-63T`（`data/kicad-curated/su63t.pretty/SU-63T.kicad_mod`）
- 符号：`data/kicad-curated/su63t.kicad_sym`
- 后台器件：`SU-63T 蓝牙双模语音模组`（18 脚，priority 40，已试跑通过并启用）
- 资料：`SU-63T-V1.0-模组规格书.pdf`、`SU-63T-V1.1-模块原理图.pdf`、`SU-63T-V1.1-模块封装图.PcbDoc`（Altium 二进制，未解析）

![封装示意](../data/kicad-curated/su63t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 PWR | 2.5 – 5.5 V（典型 3.7 V 锂电），输入电流 ≥ 500 mA；待机约 20 mA |
| 3V3 输出 | 3.3 V，最大 150 mA（PWR 5V 输入时） |
| IO 电平 | 3.3 V（VIH 2.0 V / VIL 0.8 V），GPIO 8 mA（PB11 可 64 mA、UART1 4 mA） |
| 内核 | 32bit 240 MHz + NPU/FPU，内置 1 MB Flash |
| 蓝牙 | BT 5.1 双模（BR/EDR + BLE），Class 1/2/3，6 dBm 发射，-90 dBm 接收 |
| 音频 | 双路 16bit DAC（SNR≥95dB）+ 单路 ADC（SNR≥90dB），模拟 MIC 输入带偏置 |
| 功放 | 5V / 8Ω / THD<1%：1.1 W，4Ω：1.6 W；10% 失真时 1.6 W @8Ω / 2.4 W @4Ω |
| 接口 | 3×UART（UART0/1 支持 DMA）、1×SPI、1×I2C、SD 卡、USB2.0 OTG、9×GPIO、4×16bit 定时器/2×马达 PWM、Touch |
| 封装 | SMD18：15 × 26 mm，18 个半孔焊盘（2.5 × 1.2 mm，间距 2 mm），底部 7.5 mm 为蓝牙天线区 |

## 引脚定义

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | PWR | power_in | 电源输入 2.5–5.5 V（≥500 mA） |
| 2 | GND | power_in | 地线 1 |
| 3 | 3V3 | power_out | 3.3 V 输出（≤150 mA） |
| 4 | PB8 | bidirectional | AMUX1R / SD0DAT0B / SPI2DIA / ADC8 / CLKOUT1 |
| 5 | PB9 | bidirectional | AMUX2L / SD0CLKB / SPI2CLKA / CAP0 / UART2TXC / PWMCH3H |
| 6 | PB1 | bidirectional | ADC5 / TMR2 / UART1RXA / 长按复位 |
| 7 | NC | no_connect | 悬空 |
| 8 | M- | passive | 驻极体麦负极 |
| 9 | M+ | passive | 驻极体麦正极 |
| 10 | PA1 | bidirectional | AMUX0R / Touch1 / ADC0 / UART1RXC / PWMCH0L |
| 11 | PA0 | bidirectional | AMUX0L / Touch0 / CLKOUT0 / UART1TXC / PWMCH0H |
| 12 | PB10 | bidirectional | AMUX2R / SD0CMB / SPI2DOA / ADC9 / UART2RXC / PWMCH3L |
| 13 | PB11 | bidirectional | GPIO（驱动能力较强） |
| 14 | UART1_TX | bidirectional | UART1TXD / SPI2CLKB / I2C_SCL_A / ADC12（烧录脚） |
| 15 | UART1_RX | bidirectional | UART1RXD / SPI2DOB / I2C_SDA_A（烧录脚） |
| 16 | GND | power_in | 地线 2 |
| 17 | SPK- | output | 喇叭负极 |
| 18 | SPK+ | output | 喇叭正极 |

## 使用要点（生成设计时的约束）

- **天线净空是硬约束**：模块底部 7.5 mm 是蓝牙天线区，该区域下方及 **3 mm 范围内不得有金属**
  （不铺铜、不走线、不放电池/屏蔽罩），封装里已用虚线框标出。
- PWR 可直接接 3.7 V 锂电或 5 V；3V3 是输出（≤150 mA），可给外部小负载，不要外灌 3.3 V。
- 喇叭 BTL 差分接 SPK±，推荐 4Ω/≥2.4W 或 8Ω/≥1.6W，任一极不得接地；5V 供电时功率更足。
- 咪头用 ECM（-27±2 dB@2V，2.2 kΩ），M+/M- 差分走线、屏蔽线，远离天线区。
- 烧录走 UART1（14/15），量产预留测试点；UART0/UART2 可作通讯。
- 蓝牙天线区附近不要放置大电流走线/DC-DC，避免影响射频性能。
- 待机电流约 20 mA（3.7 V），电池产品注意整机静态功耗预算。

## 封装来源说明

`SU-63T-V1.1-模块封装图.PcbDoc` 是 Altium **二进制**格式（OLE 复合文档），无法直接解析；
封装几何按规格书 P4「推荐焊盘尺寸」图实测：15 × 26 mm、18 个 2.5 × 1.2 mm 焊盘、列距 15 mm、
行距 2 mm、顶部边距 2.5 mm、底部天线区 7.5 mm。要严格按 PcbDoc 的实际焊盘，请另存为 ASCII PCB 或提供 KiCad 封装。

## 维护

- 改焊盘/引脚后：更新 `data/kicad-curated` 下的文件 → 后台「器件目录 → 从 KiCad 库导入 → 刷新库」或重启服务；
- 后台记录在 `hardware_spec_parts`（`lib_id='su63t:SU-63T'`），改引脚后要重新「试跑」再启用；
- 试跑门禁已通过：`parts 1 / DRC 0 错误 / 未连接 0`。

## 软件固件：默认开小程序

SU-63T 走「产品版本 JSON → 固件」时**默认开启小程序**（`supports.iot=true` +
`defaults.iot.enable`）：

- 平台 `Yzs::createSdk()` 只在 `cmd.iot.iotserver=enable` 时才用
  `HB_B_BT_SDK_Generator_thirdparty`（开蓝牙）；否则用无蓝牙的 `HB_B` 生成器。
- 小程序控件不是手写的：按产品品类从平台「产品模板」整组插入（空调/风扇/…/吸顶灯 14 个，
  未命中兜底吸顶灯），并**自动绑定到已生成的语音行为**（电源按开关极性、枚举按值标签、
  滑块按控件名、显示按变量）；匹配不上的控件留空，不硬绑。
- 详见 [软件固件模组支持矩阵](软件固件模组支持矩阵.md) 的「SU-63T 默认开启小程序」一节。

