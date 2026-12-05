# SU-03T 离线语音模组（自建库器件）

机芯智能（aimachip）SU-03T 低成本离线语音识别模组，已手工建库并录入后台器件目录，可直接用于生成硬件设计。

- 库 ID：`su03t:SU-03T`
- 封装：`su03t:SU-03T`（`data/kicad-curated/su03t.pretty/SU-03T.kicad_mod`）
- 符号：`data/kicad-curated/su03t.kicad_sym`
- 后台器件：`SU-03T 离线语音模组`（18 脚，priority 40，已试跑通过并启用）
- 资料：`SU-03T1-V2.1-20230523-001模组规格书.pdf`（引脚定义 P6-7、推荐焊盘 P3）、`SU-03T-原理图.pdf`、`SU-03T-V1.6-封装.PcbDoc`（Altium 封装，未直接导入）

![封装示意](../data/kicad-curated/su03t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 VCC | 3.6 – 5.5 V（典型 5 V），输入电流 ≥ 550 mA |
| 3V3 输出 | 3.3 V，最大 150 mA（模组内部 5V→3.3V LDO） |
| 内核 | 32bit RISC 240 MHz，DSP 指令集 + FPU，FFT 加速器（1024 点复数） |
| 存储 | 242 KB SRAM，2 MB Flash |
| 音频 | 1 路模拟 MIC 输入（SNR ≥ 94 dB），Mono 输出，I2S in/out |
| 功放 | 1.6 W @ 8Ω（THD<1%）/ 2 W @ 4Ω，10% 失真时 2 W @ 8Ω / 3 W @ 4Ω |
| 接口 | UART1、I2C、SPI Master/Slave、12bit SAR-ADC（450 kHz）、2×PWM、最多 10×GPIO |
| 封装 | SMD18：15 × 21 mm，18 个半孔焊盘，焊盘 2.5 × 1.2 mm，列距 15 mm，行距 2 mm |

## 引脚定义（顶部视图）

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | VCC | power_in | 5V 电源输入（≥550 mA） |
| 2 | DGND | power_in | 数字地 |
| 3 | 3V3 | power_out | 3.3V 输出（≤150 mA） |
| 4 | B8 | bidirectional | 复用 EFUSE VDD |
| 5 | B7 | bidirectional | ADC13 / UART1_TXD / I2C_SCL |
| 6 | B6 | bidirectional | ADC12 / UART1_RXD / I2C_SDA |
| 7 | B2 | bidirectional | UART1_TXD / I2C_SCL / TIM3_PWM |
| 8 | MIC- | passive | ECM 咪头负极 |
| 9 | MIC+ | passive | ECM 咪头正极 |
| 10 | B3 | bidirectional | UART1_RXD / I2C_SDA / TIM4_PWM |
| 11 | A27 | bidirectional | ADC6 / SPIS_MOSI / SPIM_MOSI / I2S0_DO / DMIC1_CLK / TIM3_PWM |
| 12 | A26 | bidirectional | ADC5 / SPIS_CLK / SPIM_CLK / I2S0_BCLK / I2S1_BCLK / DMIC0_CLK |
| 13 | A25 | bidirectional | ADC4 / SPIS_MISO / SPIM_MISO / I2S0_LRCLK / I2S1_LRCLK / DMIC_DAT |
| 14 | B0 | bidirectional | UART1_TXD / I2C_SCL / TIM3_PWM（调试烧录口） |
| 15 | B1 | bidirectional | UART1_RXD / I2C_SDA / TIM4_PWM（调试烧录口） |
| 16 | AGND | power_in | 模拟地 |
| 17 | SPK- | output | 喇叭输出负极 |
| 18 | SPK+ | output | 喇叭输出正极 |

## 使用要点（生成设计时的约束）

- 5 V 直接进 VCC；**3V3 是输出**（≤150 mA），不要用它给整板大电流供电，也不要把外部 3.3 V 灌进来。
- 喇叭接 SPK+/SPK-（BTL 差分输出），推荐 4Ω/≥3W 或 8Ω/≥2W；不要接地或并联到 GND。
- MIC 用 ECM（-27±2 dB@2V，2.2 kΩ 偏置），MIC+ / MIC- 差分走线，屏蔽线更稳。
- 串口：B0（脚 14）=TXD、B1（脚 15）=RXD，3.3 V 电平；接 5 V MCU 必须电平转换（TXD→MCU_RX 用 N-MOS 上拉到 5 V，MCU_TX→RXD 用 1k/2k 分压）。
- 烧录：B0/B1 是调试器烧录口，量产串口烧录用 B6/B7，B2/B3 为升级狗/脱机烧录。
- AGND 与 DGND 分开铺铜，单点汇接；喇叭大电流回路不要穿过 MIC 走线。
- GPIO 为 3.3 V 电平（8 mA 驱动），外接 5 V 器件需电平转换。
- 供电去耦：VCC 就近 10 µF + 100 nF；3V3 输出 1–10 µF。

## 维护

- 改焊盘/引脚后：更新 `data/kicad-curated` 下的文件 → 后台「器件目录 → 从 KiCad 库导入 → 刷新库」或重启服务；
- 后台记录在 `hardware_spec_parts`（`lib_id='su03t:SU-03T'`），改引脚后要重新「试跑」再启用；
- 试跑门禁已通过：`parts 1 / DRC 0 错误 / 未连接 0`。
