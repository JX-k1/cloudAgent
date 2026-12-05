# SU-23T 超低功耗离线语音模组（自建库器件）

机芯智能（aimachip）SU-23T 亚毫瓦级超低功耗离线语音识别模组，已建库并录入后台器件目录。

- 库 ID：`su23t:SU-23T`
- 封装：`su23t:SU-23T`（`data/kicad-curated/su23t.pretty/SU-23T.kicad_mod`）
- 符号：`data/kicad-curated/su23t.kicad_sym`
- 后台器件：`SU-23T 超低功耗离线语音模组`（18 脚，priority 40，已试跑通过并启用）
- 资料：`SU-23T-V1.1-模组规格书.pdf`、`SU-23T-V1.1-模组原理图.pdf`、`SU-23T-V1.1-模组封装图.PcbDoc`（Altium ASCII，焊盘坐标已解析）

![封装示意](../data/kicad-curated/su23t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 VCC（3V3 脚） | **2.2 – 3.6 V（典型 3.3 V）**，输入电流 > 300 mA；待机约 1 mA |
| IO 电平 | 3.3 V（VIH 2.0 V / VIL 0.8 V），驱动 8 mA |
| 内核 | 32bit 低功耗 RISC（最高 50 MHz，带 FPU/DSP）+ 语音 NPU（DNN/TDNN/LSTM） |
| 存储 | 208 KB SRAM，1 MB Flash |
| 音频 | 单路模拟 MIC 输入，内置功放直接驱动喇叭 |
| 功放 | 3.3 V / 8Ω / THD<1%：0.31 W；3.3 V / 4Ω / THD<10%：0.62 W |
| 接口 | 2×UART、2×I2C（400 kHz）、11×GPIO（可配 PWM，最多 2 路） |
| 封装 | SMD18 / DIP18：15 × 21 mm，18 个半孔焊盘（模块本体 2.8 × 1.2 mm，推荐 land 2.5 × 1.2 mm，间距 2 mm） |

## 引脚定义

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | 3V3 | power_in | **电源输入** 2.2–3.6 V（>300 mA）——注意是输入，不是输出 |
| 2 | GND | power_in | 地线 1 |
| 3 | IO8 | bidirectional | SPI_MOSI_M / SPI_MOSI_S / DAC_OUT_R / UART0_RTS / PWM |
| 4 | IO9 | bidirectional | I2C1_SDA / SPI_CSN_M / SPI_CSN_S / UART1_CTS / PWM |
| 5 | IO10 | bidirectional | I2C1_SCL / SPI_MISO_M / SPI_MISO_S / UART1_RTS / PWM |
| 6 | IO2 | bidirectional | GPIO_02 / PWM |
| 7 | IO0 | bidirectional | SPI_CSN_M / SPI_CSN_S / PWM |
| 8 | M- | passive | 咪头负极 |
| 9 | M+ | passive | 咪头正极 |
| 10 | IO5 | bidirectional | UART0_TX / I2C1_SDA / DAC_OUT_L / PWM |
| 11 | IO6 | bidirectional | UART0_RX / I2C1_SCL / DAC_OUT_R / PWM |
| 12 | IO3 | bidirectional | I2C0_SDA / PWM |
| 13 | IO4 | bidirectional | I2C0_SCL / PWM |
| 14 | TX1 | bidirectional | UART1_TX / SPI_SCLK_M / SPI_SCLK_S / DAC_OUT_L / PWM |
| 15 | RX1 | bidirectional | UART1_RX / SPI_MOSI_M / SPI_MOSI_S / DAC_OUT_R / PWM |
| 16 | GND | power_in | 地线 2 |
| 17 | SPK- | output | 喇叭负极 |
| 18 | SPK+ | output | 喇叭正极 |

## 使用要点（生成设计时的约束）

- **3.3 V 供电**（2.2–3.6 V），不要按 SU-03T 的 5 V 设计；板上必须有 3.3 V LDO/电池直接供电。
- **1 脚 3V3 是电源输入**（SU-03T 的 3 脚 3V3 是输出，别照搬）。模块内部 LDO 产生内核电压，无需外接。5 V 输入必须先降到 3.3 V 再接这个脚，不能当 3.3 V 输出去给别的器件供电。
- 电流能力：整板 3.3 V 至少留 300 mA 余量（功放峰值），电源走线按 500 mA 设计。
- 喇叭：4Ω/≥1W 或 8Ω/≥0.5W，BTL 差分接 SPK±，任一极不得接地；3.3 V 供电时输出功率较小（0.31 W @8Ω）。
- 咪头：ECM（-27±3 dB@2V，2.2 kΩ 偏置），M+/M- 差分走线并加屏蔽。
- 烧录：UART0（IO5/IO6）或 UART1（TX1/RX1）都可以做串口烧录，量产预留测试点。
- 低功耗设计：待机 1 mA，适合电池/86 盒单火线场景；外围不要加常亮 LED，MCU 不用的 IO 设成下拉/高阻。

## 与 SU-03T 的关系

两者**封装完全兼容**（15 × 21 mm、18 脚、2.0 mm 间距、同编号顺序），规格书第 2 页推荐焊盘图也是同一张。
差别在电气：SU-23T 是 3.3 V 超低功耗（1 脚 3V3 输入），SU-03T 是 5 V（3 脚 3V3 输出）、带 B1/B2 硅咪偏置。
换料时注意电源与引脚定义不同。

## 封装来源

- 模块本体尺寸与焊盘位置取自 `SU-23T-V1.1-模组封装图.PcbDoc`（Altium **ASCII**，实测板 15.01 × 21.01 mm、
  18 个边缘焊盘 2.8 × 1.2 mm、间距 2.0 mm、半孔 0.7 mm）；
- 本库封装使用规格书推荐的 **2.5 × 1.2 mm** land（与 SU-03T 一致），间距 2.0 mm，行距 2 mm。

## 维护

- 改焊盘/引脚后：更新 `data/kicad-curated` 下的文件 → 后台「器件目录 → 从 KiCad 库导入 → 刷新库」或重启服务；
- 后台记录在 `hardware_spec_parts`（`lib_id='su23t:SU-23T'`），改引脚后要重新「试跑」再启用；
- 试跑门禁已通过：`parts 1 / DRC 0 错误 / 未连接 0`。
