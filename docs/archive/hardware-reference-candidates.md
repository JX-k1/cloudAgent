# 可用的硬件设计参考候选

> 目标：给硬件参考库挑选可合法使用、产品类型匹配、格式可转换的开源设计。
>
> 结论先说：当前系统只能直接导入 **tscircuit TSX**；大多数高质量开源硬件是 **KiCad**，需要先转 Circuit JSON/人工整理成 TSX。下面的清单按“可直接整理使用 / 需转换 / 不建议”分级。

---

## A. 优先候选

### 1. Watchy（ESP32 电子墨水手表）

- 来源：https://github.com/sqfmi/watchy-hardware
- 许可证：MIT
- 格式：KiCad 工程、BOM、原理图 PDF、Gerber、3D
- 产品族：`display_device` / 可穿戴
- 适用点：
  - ESP32 + 电子墨水屏
  - 电池供电
  - USB 充电
  - 按键、RTC、传感器接口
- 用途：
  - 做“低功耗显示设备”主参考
  - 抽取 ESP32 最小系统、电池充电、屏幕接口、按键块
- 注意：
  - 不是温湿度传感器板，但可以替换传感器块
  - 需要 KiCad → Circuit JSON → TSX/结构化参考

### 2. Stack-chan（M5Stack 桌面机器人）

- 来源：https://github.com/stack-chan/stack-chan
- 许可证：Apache-2.0
- 格式：KiCad 原理图/板卡、结构件、固件
- 产品族：`ai_toy`
- 适用点：
  - M5Stack / ESP32
  - 舵机、屏幕、音频、外壳
  - 完整机器人产品参考
- 用途：
  - AI 桌宠主参考
  - 抽取舵机电源、屏幕、音频、主控块
- 注意：
  - 结构件和固件也开源，适合做产品模板背景
  - 需要确认具体板卡版本

### 3. Framework Expansion Cards（USB-C 扩展卡）

- 来源：https://github.com/FrameworkComputer/ExpansionCards
- 许可证：CC-BY-4.0
- 格式：KiCad 模板、机械图、原理图
- 产品族：`power_board` / 连接器
- 适用点：
  - USB-C 接口
  - 扩展卡外形
  - 电源/显示/存储类参考
- 用途：
  - USB-C 电源板、接口板主参考
  - 抽取 USB-C、保护、连接器布局块
- 注意：
  - CC-BY 需要署名
  - 不是完整产品，更像接口参考

### 4. tscircuit schematic-corpus（小电路原理图集）

- 来源：https://github.com/tscircuit/schematic-corpus
- 许可证：MIT
- 格式：TSX（但使用 `export default` + `import`，不是当前运行时的 `circuit.add` 格式）
- 产品族：通用电路块
- 适用点：
  - 90 个左右的小型原理图布局
  - 适合做电阻、电容、芯片、网络标签、连接关系参考
- 用途：
  - 参考块库
  - 弱模型的“局部电路写法”示例
- 注意：
  - 不能直接 URL 导入；需要去掉 `import`/`export`，改成 `circuit.add(<board>...</board>)`
  - 很多是纯原理图，不含完整 PCB 布局

### 5. tscircuit core benchmarks（LED 矩阵 / RP2040 去耦）

- 来源：https://github.com/tscircuit/core/tree/main/benchmarking/benchmarks
- 许可证：MIT
- 格式：TSX（含 `import`、函数、`grid()`，不能直接导入）
- 产品族：LED 阵列、MCU 去耦
- 适用点：
  - LED 矩阵布局
  - RP2040 去耦电容和电源网络
- 用途：
  - LED/显示块参考
  - MCU 电源去耦块参考
- 注意：
  - 需要改写成静态 `circuit.add` TSX
  - benchmark 不是完整产品

---

## B. 可用但要谨慎

### 6. Racer（Apache-2.0）

- 来源：https://github.com/StuckAtPrototype/Racer
- 许可证：Apache-2.0
- 产品族：`motor_driver` / 机器人
- 适用点：
  - 电机、驱动、控制、电源
- 注意：
  - 需先确认仓库中硬件/KiCad 目录和具体版本
  - 适合做机器人/电机控制候选，不建议直接当整板模板

### 7. AM32 ESC 开发板（GPL-3.0）

- 来源：https://github.com/VimDrones/AM32_esc_development_board
- 许可证：GPL-3.0
- 产品族：`motor_driver`
- 适用点：
  - 无刷电机 ESC、栅极驱动、电流采样
- 注意：
  - GPL 有传染性，不建议直接进入商用生成参考
  - 只适合内部研究或经过法务确认

---

## C. 不建议直接导入

| 项目 | 问题 |
|---|---|
| https://github.com/rbaron/b-parasite | 仓库未声明许可证 |
| https://github.com/AnaviTechnology/anavi-thermometer | 未声明许可证 |
| https://github.com/AntonioMR/ATMEGA328-Motor-Board | 未声明许可证 |
| https://github.com/scottbez1/smartknob | GitHub 识别为 NOASSERTION，需确认实际许可 |
| https://github.com/esp-rs/esp-rust-board | GitHub 识别为 NOASSERTION，需检查 LICENSE |
| tscircuit.com 上大量项目 | license 常为 unset，不能直接入库 |

没有明确许可证的设计只能做人工学习，不要进入参考库，更不要让模型生成时引用。

---

## 推荐的第一批入库

按当前系统能力，建议先做：

1. **Watchy**：KiCad 结构化参考 + 手动整理 ESP32/显示/电池块
2. **Stack-chan**：AI 桌宠主参考 + 舵机/音频块
3. **Framework Expansion Cards**：USB-C 电源/接口块
4. **tscircuit schematic-corpus**：MIT 小电路块，人工改写成 `circuit.add`

不建议第一批就收 Racer/AM32，因为一个需要确认目录，一个是 GPL。

---

## 导入前的处理流程

### tscircuit TSX

1. 下载源文件；
2. 去掉 `import`、`export default`、函数/变量；
3. 改成：

```tsx
circuit.add(
  <board width="..." height="...">
    ...
  </board>
);
```

4. 确保所有网络名合法；
5. 在后台预览；
6. 审核启用。

### KiCad

当前后台 URL 导入只接受 TSX，KiCad 不能直接导入。需要：

1. 用 KiCad 打开工程确认版本；
2. `kicad-to-circuit-json` 转 Circuit JSON；
3. 提取 BOM、网表、板框、坐标；
4. 人工/模型整理成 TSX 或参考块；
5. DRC/预览后入库。

---

## 许可证记录模板

每个参考至少记录：

```text
source_url
source_commit
license_spdx
license_url
attribution
```

CC-BY / Apache-2.0 需要保留署名；GPL 不建议进入生成参考；无许可证直接拒绝。

---

## 参考发现入口

- Awesome KiCad Projects：https://github.com/way2pramil/awesome-kicad-projects
- tscircuit 官方仓库：https://github.com/tscircuit/tscircuit
- tscircuit schematic-corpus：https://github.com/tscircuit/schematic-corpus
- tscircuit core benchmarks：https://github.com/tscircuit/core/tree/main/benchmarking/benchmarks
