# CI-73T 离线语音模组（自建库器件）

机芯智能（aimachip）CI-73T 离线语音识别模组（CI1324x 内核），已手工建库并录入后台器件目录。

- 库 ID：`ci73t:CI-73T`
- 封装：`ci73t:CI-73T`（`data/kicad-curated/ci73t.pretty/CI-73T.kicad_mod`）
- 符号：`data/kicad-curated/ci73t.kicad_sym`
- 后台器件：`CI-73T 离线语音模组`（22 脚，priority 40，已试跑通过并启用）
- 资料：`CI-73T-V1.1模组规格书.pdf`、`CI-73T-V1.1电气原理图.pdf`、`CI-73T-封装图.PCB`

![封装示意](../data/kicad-curated/ci73t-preview.png)

## 电气参数

| 项目 | 值 |
|---|---|
| 供电 VCC | 3.6 – 5.5 V（典型 5 V），输入电流 > 550 mA |
| 内核 | BNPU V3.5 + 32bit 210 MHz CPU（DSP 扩展） |
| 存储 | 288 KB SRAM，256bit eFuse，1 MB Flash（CI-73T1）/ 2 MB（CI-73T2） |
| 音频 | 单路 ADC + 单路 DAC，ALC，PA 功放 1.1 W @ 8Ω（THD<1%） |
| 功放 | 1.1 W @ 8Ω / 1.6 W @ 4Ω（THD<1%），10% 失真时 1.6 W @ 8Ω / 2.4 W @ 4Ω |
| 接口 | 3×UART（最高 3 Mbps）、1×IIC、4×PWM、12×GPIO |
| 封装 | 22 脚半孔焊盘，15 × 25 mm，焊盘 3 × 1.2 mm，列距 15 mm，行距 2 mm |

## 引脚定义

| 脚 | 名称 | 类型 | 功能 |
|---|---|---|---|
| 1 | VCC | power_in | 3.6–5.5 V 电源输入（>550 mA） |
| 2 | GND | power_in | 地 |
| 3 | PB7 | bidirectional | GPIO PB7 |
| 4 | 1V1 | power_in | 1.1 V 内核电源口 / 预留低功耗输入 |
| 5 | PA1 | bidirectional | 上电默认 XOUT；可复用 GPIO PA1 |
| 6 | PA0 | bidirectional | 上电默认 XIN；可复用 GPIO PA0 / PWM2 |
| 7 | PC3 | bidirectional | 上电默认保留；GPIO PC3 / SDA / PWM1 |
| 8 | M1- | passive | ECM1 电容咪负极 |
| 9 | M1+ | passive | ECM1 电容咪正极 |
| 10 | NC | no_connect | 悬空 |
| 11 | NC | no_connect | 悬空 |
| 12 | PC1 | bidirectional | 上电默认保留；GPIO PC1 / TX2 / PWM3 |
| 13 | PA6 | bidirectional | GPIO PA6 / IIS_MCLK / UART2_RX / PWM0 |
| 14 | PA2 | bidirectional | GPIO PA2 / IIS_SDI / IIC_SDA / UART1_TX / PWM0 / PWMP |
| 15 | PA3 | bidirectional | GPIO PA3 / IIS_LRCLK / IIC_SCL / UART1_RX / PWM1 / PWMN |
| 16 | PA5 | bidirectional | GPIO PA5 / IIS_SCLK / UART2_TX / PWM3 / PWMN |
| 17 | PA4 | bidirectional | GPIO PA4 / PG_EN（上电高电平进编程）/ IIS_SDO / PWM2 / PWMP |
| 18 | PB5/TX | bidirectional | GPIO PB5 / UART0_TX / IIC_SDA / PWM1 / PWMP（烧录口） |
| 19 | PB6/RX | bidirectional | GPIO PB6 / UART0_RX / IIC_SCL / PWM2 / PWMN（烧录口） |
| 20 | GND | power_in | 地 |
| 21 | SPK- | output | 喇叭输出负极 |
| 22 | SPK+ | output | 喇叭输出正极 |

## 使用要点（生成设计时的约束）

- 5 V 直接进 VCC（3.6–5.5 V），模块内部 PMU 完成 1.1 V/3.3 V 转换；**本模组没有 3V3 输出脚**
  （与 CI-03T 不同，3 脚是 PB7 不是 3V3），板上需要 3.3 V 时要另加 LDO。
- 1V1（4 脚）是内核电源口/预留低功耗输入，正常使用**不要外部供电**。
- 10/11 脚必须悬空（符号里已标 no_connect）。
- 5/6 脚上电默认是 XOUT/XIN，作普通 GPIO 需固件配置；7/12 脚上电默认保留状态，复用前确认固件。
- 17 脚（PA4）上电为高会进入编程模式，作普通 GPIO 时避免上电被拉高。
- 烧录走 UART0（PB5/TX、PB6/RX）；量产预留测试点/排针。与外部 MCU 通信建议用 UART1（PA2=14 TX、PA3=15 RX，3.3 V 电平）。
- 10/11 脚是 NC（符号里是 no_connect），必须悬空。
- PA4（17 脚）是 PG_EN：上电高电平会进入编程/烧录模式，不要用作按键上拉/常高网络。
- 单麦方案：ECM 接 M1+/M1-（差分），按厂家典型应用电路加偏置与 RC 滤波。
- 喇叭 BTL 差分接 SPK+/SPK-，4Ω/≥2.4W 或 8Ω/≥1.6W，禁止任一极接地。
- 供电去耦：VCC 就近 10 µF + 100 nF；大电流回路（喇叭）与 MIC 走线分开。

## 资料一致性说明（重要）

- `CI-73T-封装图.PCB` 与 `CI-03T-封装图.PCB` **MD5 完全相同**（`2BBD32FB…`），即厂家给的是同一个
  Protel 4.0 二进制封装；规格书第 2 页的推荐焊盘图也与 CI-03T **完全相同**（22 脚、3 × 1.2 mm、
  15 mm 列距、25 mm 高），所以本器件复用同一封装几何是**正确**的，只有引脚名称不同。
- `CI-73T-V1.1电气原理图.pdf` 里的 22 脚连接器仍写着 CI-03T 的引脚名（PWR/3V3/B1/B2/M2±/PC4），
  应是模板未更新；**本库以规格书 V1.1 的引脚表为准**（PB7/1V1/PC3/PC1/PA6/NC…）。
  如果实际模组丝印是 3V3/B1/B2，请告知，我按原理图再出一版符号。

## 维护

- 改焊盘/引脚后：更新 `data/kicad-curated` 下的文件 → 后台「器件目录 → 从 KiCad 库导入 → 刷新库」或重启服务；
- 后台记录在 `hardware_spec_parts`（`lib_id='ci73t:CI-73T'`），改引脚后要重新「试跑」再启用；
- 试跑门禁已通过：`parts 1 / DRC 0 错误 / 未连接 0`。
