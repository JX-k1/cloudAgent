# JL-17T 机械小狗 V1.5 只读分析

日期：2026-11-19

## 文件

- `ProPrj_JL-17T机械小狗-V1.5_2026-11-19.epro2`
- `SCH_JL_17T-机械小狗-V1.5_2026-11-19.pdf`
- `ReuseBlock_JL_17T-机械小狗-V1.5_2026-11-19.epro2`

## 工程包结构

`.epro2` 是 ZIP 包，内部是 EasyEDA Pro 工程数据：

- `ProPrj`：`.epru` 约 3.3MB，含 1 个 SCH、1 个 PCB、29 个 DEVICE、20 个 FOOTPRINT、1 个 BOARD
- `ReuseBlock`：`.epru` 约 2.9MB，含 3 个 SCH、3 个 PCB，看起来是主工程的复用块/变体
- 两个包都带 `project2.json` 和预览图

## 只读统计

从 `ProPrj` 工程数据中统计：

- 原理图页面：1
- 原理图 COMPONENT 记录：89
- PCB COMPONENT 记录：38
- PCB NET 记录：33
- DEVICE：29
- FOOTPRINT：20
- 原理图 PDF：408KB

初步识别到的关键器件/接口：

- `U11`：ETA9741E8A（锂电池充电/升压管理）
- `U1`：QFN40 主控（需进 KiCad 后确认型号）
- `U2/U3/U4/U7`：SOT23 / SOT23-5 类电源或接口器件
- `U6`：SOIC8
- `J1`：USB-C 连接器
- `J2`：8 pin 显示接口
- `J3`：3 pin 舵机接口
- `J4`：2 pin 电池接口
- 5V 舵机电源轨、3.3V 逻辑电源轨、VBAT/VBUS 网络

这些是记录级识别，不是最终 BOM；器件 Value/Footprint 有一部分在 DEVICE 文档里，需要进 KiCad 后再核对。

## 参考块建议

建议拆成：

1. 电源输入与充电
   - USB-C / VBUS
   - ETA9741 充电/升压
   - VBAT / 5V 舵机 / 3.3V LDO
2. 主控最小系统
   - QFN40 主控
   - 去耦、复位、BOOT
3. 显示接口
   - J2 8 pin
   - 背光控制
4. 舵机接口
   - J3
   - 5V 舵机电源、PWM
5. 传感器/扩展
   - 触摸、ADC、其他 I/O
6. 电池与按键
   - J4、充电指示、待机指示

## 为什么还没有 ERC/DRC 结果

1. `.epro2` 是 EasyEDA Pro 格式，不是 KiCad 工程。
2. EasyEDA Pro 的 **原理图导入 KiCad 目前是 GUI 步骤**；`epro2kicad` 主要解决 PCB headless 转换。
3. 当前连接器设备记录 `DESKTOP-7CJ7EO5` 状态为 active，但 `last_seen_at` 是 2026-11-10，当前未在线。
4. 因此这次只做了工程包只读分析，没有修改任何工程，也没有跑 ERC/DRC。

## 下一步

1. 用 EasyEDA Pro 打开 `ProPrj`，或直接在 KiCad 执行：
   `File → Import Non-KiCad Project → EasyEDA (JLCEDA) Pro Project`
2. 保存为本地 KiCad 工程。
3. 启动连接器并在产品页「本地 KiCad 工程」关联工程。
4. 由 EDA 小助手执行只读：
   - 工程概览
   - BOM
   - 网表
   - ERC
   - DRC
5. 基线确认后再提出修改计划。
