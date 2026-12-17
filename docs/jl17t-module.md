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

## 软件固件（产品版本 JSON）接入

硬件侧之外，JL-17T 也已接入「产品版本 JSON → 固件」生成链（`jl_ac791n`）：

| 项 | 值 |
| --- | --- |
| 平台 module_id / p_system / 芯片 | 正式服 `52`（测试服 `54`）/ `jl_ac791n` / `JL-AC7911` |
| Flash 上限（平台 `getFileMaxSize`） | 8MB |
| 语言 | 仅中文（平台 `SelectLanguage` 的 en/jp/kr 白名单不含 jl_） |
| 版本默认 mode | 2（快速发布版）；平台对 jl 有独立 appType，mode 1/2 都合法 |
| 引脚配置 | 平台前端 `PinConfigJlAc791n.vue` 的静态 25 脚表（`pin_map.pins` 为空，走 legacy 静态配置） |
| 发音人 | 云知声 7 个（`/SdkYzs/getInformant`，试听 `/static/audios/*.mp3`），默认 KiYo |
| 小程序（IoT） | **默认开启**（`iotserver=enable`，WiFi+BLE；页面/控件由平台产品模板填充并绑定语音行为），用户明确不要时 spec 里 `iot.enable=false` |

与其他模组的区别（生成器 `vendor/productjson-ts/src/normalize.ts` 已处理）：

- `comm_config` 必须是 JL 专用结构（`wifi/ble/links/trans_rules/topics/protocol_ids`），
  只写 `{protocol_ids:[]}` 会让平台版本页打不开；
- `cmd` 必须带 `cmdOnlineDisable` / `cmdPlayingDo` / `iot`（关闭态也要有「空页面」数组，
  不能是 `[]` 或 `null`）/ `agent` / `mcp`；
- 小程序机型 id 正式服是 `JX_17T`、设备名前缀 `JX-17T`（测试服是 `JL_17T`/`JL-17T`），`ble/wifi/ai` 全 enable；这些都放在能力字典 `defaults.iot.profileId` / `defaults.comm` 里，换环境改字典即可；
- MCP、大模型/智能体/翻译、屏幕（LVGL）、4G（LTE）属于平台能力，本生成器暂不自动生成；
  需要在平台版本页手工配置。

固件工具链：平台按 `p_system=jl_ac791n` 选 `jx_jl_ac791n_dev`（拷工具链 + `jl_ac791n_sdk.tar.gz`、
下发 `model.json`/配置、跑 `build.sh`），产物 `jx_jl_ac791n.fw` / `.ufw`，平台按 8MB 上限校验。

**正式服固件构建实测（2026-12-14）**：

| 阶段 | 结果 |
| --- | --- |
| 本地 build + validate | ✅ `module_id=52`、25 脚、结构完整 |
| 导入 | ✅ productId 408835 / sdkId 1552258 |
| 云端训练 `generateSdk` | ✅ status 4→2，约 **183 秒**，生成 `download_url` |
| 固件构建 | ✅ 平台自动建记录（firmware id 692776）并构建，status 1→2，约 **112 秒** |
| 产物 | ✅ 下载包 **5.84MB**：`jx_firm/jx_jl_ac791n.fw` **3.01MB**、`jx_jl_ac791n.ufw` 3.01MB、串口示例代码、`readme.txt`、IOT 协议文档、产品配置 JSON；`getFileMaxSize` 8MB 上限内 |
| 清理 | ✅ 固件记录 / 版本 / 产品全部删除，二次搜索无残留 |

> 说明：这次验证用的是「关闭小程序」的配置（避免 `upFirmware2` 往正式商城后台推测试商品），
> 构建工具链、`model.json`/配置下发、8MB 体积校验与小程序开关无关；默认开启小程序的配置已在
> 导入 + 训练阶段验证过（productId 408825）。

**生产代码链路验证（`src/software/productjson/live.ts` 的 `runProductJsonLive`）**：
同一天又用生产代码本身跑了一次完整链路（同配置），确认「登录 → 导入 → 训练 → 等平台建固件 →
拿下载链接」这条线上路径可用：

| 阶段 | 结果 |
| --- | --- |
| 导入 | ✅ productId 408839 / sdkId 1552276 |
| 云端训练 | ✅ status 4→2，耗时 **15 分 27 秒**（正式服训练队列当时在排队；前一次同配置只要 183s） |
| 固件构建 | ✅ 平台自动建记录（firmware id 692796），status 1→2，约 **112 秒** |
| 产物链接 | ✅ `https://api.smartpi.cn/home/download/getFirmware?name=1797239408_692796` |
| 清理 | ✅ 固件记录 / 版本 / 产品全部删除，二次搜索无残留 |

> 这次也修了 `live.ts` 的一个隐患：平台 `SdkFirmware::getFirmwareList()` 的分页参数只认 `size`
> （前端传的 `limit` 被忽略），不传 `p_id` 时固定只返回账号下最新 1 条——多产品并发时会
> 查到别的产品的固件记录，导致本产品一直等到超时。现在按 `p_id` + `size` 过滤后再按
> `product_id` 匹配。另外训练超时不要调小：正式服排队时见过 15 分钟+，默认 1800s 是合理的。

**开启小程序（`iotserver=enable`，默认口径）的固件构建验证（2026-12-14）**：

| 阶段 | 结果 |
| --- | --- |
| 导入 / 提交训练 | ✅ productId 408852 / sdkId 1552315（`cmd.iot.iotserver=enable`、机型 `JX_17T`） |
| 云端训练 | ✅ status 4→2，耗时 **29 分 51 秒**（1791s，正式服队列高峰；离默认 1800s 上限只差 9 秒） |
| 平台建固件记录 | ✅ 自动创建 firmware id 692818 —— 说明 `upFirmware2()` → `upIotConfig()` 往正式商城推送 IOT 设备/控件/ASR 模型返回 200，我们的 `ui_data` + 绑定被商城接受 |
| 固件构建 | ✅ status 1→2，约 **122 秒** |
| 产物 | ✅ 下载包 **6.30MB**：`jx_jl_ac791n.fw` **3.24MB**、`.ufw` 3.24MB、配置 JSON 28.6KB（含 1 个「设备页」4 个控件、`switch_1`「打开」→`TurnOn` 的 oprMode=2 绑定、`iot_profile.id=JX_17T`、ble/wifi/ai=enable）、`properties_action_map.txt`（`switch_1 1 TurnOn`）、串口示例、IOT 协议文档 |
| 清理 | ✅ 平台侧固件/版本/产品已删、搜索 0 条；⚠️ 正式商城后台会留一条 IOT 产品（productKey=408852，无管理接口可删） |

> 体积对比：**开小程序**包 6.30MB / `.fw` 3.24MB；**关小程序**包 5.84MB / `.fw` 3.01MB——都在
> 平台 8MB 上限内。开小程序时多出来的是产品模板的页面/控件资源。
>
> ⚠️ **训练超时建议**：三次正式服实测 183s / 927s / 1791s，最后一次离后台默认
> `PRODUCTJSON_TRAIN_TIMEOUT_SECONDS=1800` 只差 9 秒。建议把后台「训练超时」调到 **3600**，
> 否则高峰期正常产品会被误判超时失败。

详见 [软件固件模组支持矩阵](软件固件模组支持矩阵.md)。

> 关于「示例 JSON」的环境差异：示例就是**正式服**（`https://api.smartpi.cn`，实际导入环境）的取值：
> `module_id=52`、`iot_profile.id=JX_17T`、`comm_config.wifi/ble.name=JX-17T`。测试服
> （`https://demoapi.aimachip.com`）对应的是 `54` / `JL_17T` / `JL-17T`。能力字典默认按正式服取，
> 切测试服要改 `defaults.iot.profileId` / `defaults.comm` / `module_id`。导入时平台会用
> `_module_name_ + _p_system_` 校正 `module_id`，设备名/机型 id 可在平台产品详情里改。
>
> 2026-12-14 正式服实测：本地 build+validate 通过 → 导入成功（productId 408825 / sdkId 1552237）→
> `generateSdk` 训练 status 4→2、约 141 秒完成并生成 `download_url`；验证后测试产品已删除。
> 同日去掉小程序再做了一次**全链路（含固件构建）**验证：导入 → 训练 183s → 固件构建 112s →
> 下载 3.01MB 的 `jx_jl_ac791n.fw`（详见上面「固件工具链」一节）。
