# KiCad 设计“后端驱动”生成与修改方案

> 版本：**v1.0** ｜ 日期：2026-11-20 ｜ 适用：Cloud Agent（cloudAgent）
> 目标：把 KiCad 设计文件的生成与修改，从“用户机器上的小修小补”升级为“服务端可批量、可校验、可回滚的流水线”。
> 结论先行：**不要让模型直接写 s-expression**。用「Design IR + 确定性编译器 + KiCad 官方校验」；本地 KiCad 只保留最终人工编辑与验收。

> 状态：该服务端 KiCad 工程作业方案已下线并从系统移除，本文仅作历史记录。

![后端驱动架构](kicad-backend-architecture.svg)

---

## 0. 结论摘要

### 0.1 一句话方案

模型只产出 **Design IR（JSON）**；后端编译器把 IR 编译成 `.kicad_sch` / `.kicad_pcb`；再用 KiCad 官方 `kicad-cli` 做 **网表等价、ERC、DRC、BOM、渲染** 校验；通过后打包成可打开的工程草稿，必要时由连接器写回用户本机。

### 0.2 七个关键判断

| # | 判断 | 依据 |
|---|---|---|
| 1 | 现有本地连接器是“手术刀”，不是“生产线” | 它围绕“已打开的 KiCad 工程 + IPC/文件补丁”工作，只能做值/字段/删移/线宽这类原子操作；无法从需求生成整份工程，无法批量，无法无人值守 |
| 2 | KiCad 10 **没有**可编辑的服务端无头 API | 官方文档明确：IPC API 在 KiCad 9/10 只支持连接运行中的 GUI；无头 `kicad-cli api-server` 是 KiCad 11 才加入 |
| 3 | `kicad-cli` 只“检查/导出”，不“生成/修改” | `kicad-cli 10.0.8` 的子命令是 `fp/jobset/pcb/sch/sym/version`；没有 create、add symbol、add track 之类的命令 |
| 4 | 官方 `pcbnew` Python 能离线读写 PCB，但原理图没有官方 API | `pcbnew` 是 PCB 编辑器专用绑定；官方计划在 **KiCad 11.0 移除** SWIG 绑定，由 IPC 取代 |
| 5 | 原理图生成必须依赖开源库/编译器或自研 emitter | 目前可选 `kicad-sch-api`（MIT）、`kiutils`（GPLv3，最后发布于 2024-02）、`kicadts`（MIT，0.0.x）；成熟度都达不到“开箱即用” |
| 6 | 代码化 EDA（atopile / circuit-synth / tscircuit）适合“绿色项目”，不适合“改任意已有工程” | 它们从自己的 DSL/Circuit JSON 出发，要求设计在它的模型内；对存量 KiCad 工程的导入、局部修改、格式保持能力弱 |
| 7 | 质量杠杆是“模块库 + 校验门禁”，不是模型 | 让模型画线、算坐标、拼 s-expression，错误率高且难修复；让模型选模块/填参数/连网络，编译器保证合法 |

### 0.3 推荐栈（一页）

| 层 | 选型 | 说明 |
|---|---|---|
| 设计中间表示 | 自研 **Design IR v1**（JSON Schema + Zod） | 模型唯一可写的东西；可 diff、可回放、可校验 |
| 原理图生成 | 模块模板组合 + `kicad-sch-api`（或自研 emitter） | 绿色工程用模板；存量工程用 span-preserving 补丁 |
| PCB 生成 | **`pcbnew` Python API（KiCad 10.0.x）** | 建板、封装、网络、走线、过孔、覆铜、DSN/SES 导入导出 |
| 校验/产物 | **`kicad-cli`** | ERC、DRC、netlist、BOM、SVG/PDF、Gerber、STEP、IPC-2581、ODB++ |
| 布线（草稿） | **Freerouting**（可选） | `pcbnew.ExportSpecctraDSN` → Freerouting → `ImportSpecctraSES`；GPL-3.0，独立进程 |
| 运行形态 | 独立 **`eda-worker` Linux 容器 + Redis 队列** | Node 只做编排；Worker 锁 KiCad 版本；按 job 隔离 |
| 本地角色 | 连接器只做 **apply / 同步 / 预览** | 生成在云端；用户确认后写回；保留备份与回滚 |
| 下一代 | KiCad 11 headless IPC adapter | KiCad 11 发布后适配；架构预留 `PcbEngine` 接口 |

### 0.4 明确不做

- 不让 LLM 直接写 `.kicad_sch` / `.kicad_pcb` 的 s-expression 或坐标；
- 不为每个任务启动一个 `xvfb + KiCad GUI`（慢、状态脆弱，只用于 IPC 专属功能/截图验收）；
- 不自研 DRC、几何布尔、布线内核（用 KiCad 的）；
- 不承诺“一键可生产”，所有生成物默认标 **草稿**；
- 不在首期支持模拟/射频/高速/阻抗/HDI/软板。

---

## 1. 现状与差距

### 1.1 现有链路

```text
浏览器 / 工作台
  → Node API + Agent（鉴权、SSE、模型、配额、审计）
  → WSS 连接器（用户机器）
  → KiCad IPC（PCB 实时对象）
  → 文件补丁（原理图值/字段/删移/导线）
  → kicad-cli（本机 ERC/DRC/渲染）
```

现有 `src/eda/catalog.ts` 暴露 16 个工具，读多写少；写操作遵循“计划 → diff → 用户确认 → 备份 → 执行 → 校验 → 可回滚”。这套语义是对的，值得保留。

### 1.2 为什么“只能小改”

| 限制 | 具体表现 | 根因 |
|---|---|---|
| 没有工程级构建器 | 只能改已有符号的值/字段，或复制工程里已有的 `libId` | 只有节点级补丁，没有“从需求到工程”的编译器 |
| 强依赖用户环境 | 用户必须打开 KiCad、开启 API Server、保持在线 | IPC 是 GUI 进程内通道，不是服务端接口 |
| 无法批量/异步 | 一次只能处理一个已打开工程 | 连接器是单机、单工程、会话式的 |
| 没有布局/布线 | 只能移件、旋转、改线宽、删对象 | 没有 placement / router |
| 校验在本机 | ERC/DRC 依赖用户机器上的 `kicad-cli` | 后端没有 KiCad 工具链 |
| 结果不可复现 | 依赖工程当前状态与用户操作顺序 | 没有 IR、没有版本化编译、没有确定性产物 |

### 1.3 目标能力分级

| 级别 | 能力 | 典型请求 | 风险 | 上线顺序 |
|---|---|---|---|---|
| **C1** | 参数/字段/BOM 修改 | “把 U1 周围去耦改成 100nF” | 低 | 已有 |
| **C2** | **模块级生成** | “做一个 5V→3.3V、500mA 的 LDO 板，带 USB-C 输入和 LED” | 中 | **首发** |
| **C3** | 网表级自定义连接 | “把这个运放改成差分输入，增益 10 倍” | 中高 | 第二期 |
| **C4** | 局部几何编辑 | “把这两颗电容挪到芯片背面，重连 GND” | 高 | 第三期 |
| **C5** | 全板布局布线草稿 | “按这个模块图自动布局布线，2 层，板框 60×40” | 很高 | 最后，永远标草稿 |

> 首期只做 **C2 + C1**。C5 的价值是“给出可继续人工修改的草稿”，不是“替代硬件工程师”。

---

## 2. 主流路径盘点（截至 2026-11）

> 核对方式：KiCad 官方文档 + 本机 KiCad 10.0.8 实测 + npm/PyPI/GitHub 元数据；实测记录见附录 A。这里的“成熟度”指工程可用性，不是社区热度。

### 2.1 路径 A：`kicad-cli`（官方 CLI）

**能做什么**

- `sch erc`：ERC，支持 `--format json`；
- `sch export netlist`：`kicadsexpr` / `kicadxml` / `spice` / `orcadpcb2` / `pads` / `allegro`；
- `sch export bom`：字段、分组、DNP、变体；
- `sch export svg/pdf/dxf/ps/hpgl`；
- `pcb drc`：JSON/report，支持 `--schematic-parity`、`--refill-zones`、`--save-board`；
- `pcb export`：Gerber、钻孔、位置、SVG/PDF、STEP/STPZ、ODB++、IPC-2581、IPC-D-356、GenCAD、GLB/STL/PLY/VRML、3D PDF、板统计；
- `pcb import`：Altium / PADS / Eagle / CADSTAR / Fabmaster / P-CAD / SolidWorks；
- `pcb render`、`fp export svg`、`sym export svg`、`jobset run`、`sch/pcb/fp/sym upgrade`。

**不能做什么**

- 不能创建工程、不能加器件、不能加走线、不能改网络；
- 没有“设计生成”语义，只有“读取 → 检查/导出”。

**成熟度与许可**

- 官方随 KiCad 发布，版本内稳定；跨大版本参数会增减。
- GPLv3。作为独立进程调用没有问题；分发包含 KiCad 的容器需要满足 GPL（提供源码/许可证等），建议法务确认。

**结论**：**所有生成物必须过它**。它是校验与产物底座，不是生成器。

### 2.2 路径 B：`pcbnew` Python（官方 SWIG）

**能做什么**

- 离线加载/创建/保存 `.kicad_pcb`；
- 封装、焊盘、网络、走线、过孔、覆铜、板框、尺寸、文本、丝印；
- 设计规则、层叠、网络类；
- `ExportSpecctraDSN` / `ImportSpecctraSES`（接 Freerouting）；
- `ZONE_FILLER` 灌铜；
- 不需要 GUI，可在 Linux 容器里跑（部分绘图操作建议 `xvfb-run`）。

**不能做什么**

- 原理图（`pcbnew` 只覆盖 PCB）；
- API 是“raw binding”，跨 KiCad 大版本会改名/改签名；
- 官方计划在 **KiCad 11.0 移除** SWIG 绑定，由 IPC API 取代。

**成熟度与许可**

- 官方 PCB 引擎，维护多年；但“不稳定接口”是官方原话。
- GPLv3；同样建议独立进程/容器隔离。

**结论**：**现在 PCB 主引擎**，但必须锁版本、做适配层、准备 KiCad 11 迁移。

### 2.3 路径 C：s-expression 库

#### C1. `kicad-sch-api`（MIT）

- 定位：读写 `.kicad_sch`，组件/导线/标签/层次/连接性/边界框/曼哈顿布线；
- 特点：格式保持、无需安装 KiCad、自带 MCP server；
- 版本：0.5.6（2025-11-19）；
- 风险：README 声明 KiCad 7/8；对 KiCad 10 的新 token（变体、embedded fonts、新版 instances）需要实测；项目更新频率不高。

适合：服务端原理图生成、结构编辑、库符号嵌入。**建议作为首选候选，但必须先做 10.0.8 的 POC。**

#### C2. `kiutils`（GPLv3）

- 定位：KiCad 6+ 全格式 dataclass 解析（`.kicad_pcb/.kicad_sch/.kicad_sym/.kicad_mod/.kicad_pro/.kicad_dru/lib-table`）；
- 版本：1.4.8（2024-02），最后发布于 2024-02；
- 风险：对 KiCad 9/10 新 token 可能丢弃/重排；GPLv3；解析后再序列化不保证字节保持。

适合：只读投影、格式研究、导入参考。**不建议作为写入主路径。**

#### C3. `kicadts`（MIT，TypeScript）

- 定位：TS 类模型，`parseKicadSch/parseKicadPcb/parseKicadMod` + `getString()`；确定性格式；
- 版本：0.0.65（2026-11），活跃；
- 本机 POC（0.0.58）：
  - `.kicad_sch`：解析 → 改 R1 值 → 输出，`kicad-cli` 网表出现 `2.2k`，ERC 语义一致；
  - `.kicad_pcb`：解析 → 输出，`kicad-cli` 加载失败（`(generator_version 9.0)` 未加引号）。

适合：Node 侧原理图编辑/生成实验；**PCB 暂不使用**，等修复。

#### C4. 自研 span-preserving emitter

- 目标：只改目标节点，其余字节不变；对未知 token 原样保留；
- 组成：s-expression 词法/语法 + 字节偏移 + 节点选择器 + 局部替换；
- 成本：1–2 周可覆盖 C1/C4 的常用操作；
- 现连接器已经在用“只替换字符串字面量 + 备份 + 校验”的思路，可平移到服务端。

适合：存量工程的外科手术式修改；与 `kicad-sch-api` 互补。

### 2.4 路径 D：代码化 EDA

| 项目 | 形态 | 输出 | 成熟度（2026-11） | 适合 | 不适合 |
|---|---|---|---|---|---|
| **atopile** | `.ato` 声明式语言 + 编译器 | 网表、BOM、更新 `.kicad_pcb` | 0.15.9，活跃，MIT | 模块化、参数化、绿色项目 | 任意已有工程、精细布局 |
| **circuit-synth** | Python DSL（SKiDL + kicad-sch-api） | `.kicad_pro/.sch/.pcb` | 0.12.1（2026-01），依赖重 | Python 团队、快速原型 | 大规模/生产级、轻量部署 |
| **SKiDL** | Python 网表 | 网表（可转 KiCad） | 3.0.0，成熟 | 纯连接关系生成 | 布局布线、图形 |
| **tscircuit / circuit-json-to-kicad** | TSX / Circuit JSON | `.kicad_sch/.pcb/.pro` | 0.0.280，活跃，MIT；项目已用 | 简单 2 层数字板、浏览器预览、快速草稿 | 复杂工程、存量工程修改、覆铜/规则 |

**结论**：这些是“绿色项目/模块复用”的加速器，不是“改任意已有 KiCad 工程”的通用后端。可以作为 C2 的前端或备选编译器，但不要把它们当作唯一真相源。

> 对“tscircuit → KiCad → kicad-mcp”的详细评估与实测数据见 [kicad-tscircuit-mcp-evaluation.md](archive/kicad-tscircuit-mcp-evaluation.md)。

### 2.5 路径 E：IPC API

| 版本 | 能力 | 对后端的含义 |
|---|---|---|
| KiCad 9 / 10 | 只能连接运行中的 GUI；仅 PCB 编辑器；无 plot/export | 只能做本地实时编辑，不能做服务端批量 |
| KiCad 11 | `kicad-cli api-server` 无头；原理图 API；plot/export；计划移除 SWIG | 未来可作为 worker 的第二实现；现在不稳定，不押注 |

官方原文要点：

- “The IPC API in KiCad 9 and 10 only supports communication with a running instance of the KiCad GUI. Support for running in headless mode through `kicad-cli` was added for KiCad 11.”
- “KiCad 9 and 10 only support IPC API plugins in the PCB Editor. KiCad 11 adds support for plugins in the Schematic Editor.”
- “The current plan is to remove the SWIG bindings in KiCad 11.0.”

补充：`kicad-python` 0.8.0（2026-08）已经暴露 headless 模式、`get_schematic()`、`create_document()` 等接口，但这些接口对应 KiCad 11，不能在 10.0.8 上使用；这也是“现在不押注 IPC”的直接原因。

### 2.6 路径 F：商业/云

- **华秋 `gen.eda.cn` / `componentV2`**：原理图/模块生成、符号封装、器件搜索、报价。优点：快、供应链、中文生态；缺点：黑盒、数据出境、不可改任意工程、按次成本、可用性不可控。
- **JITX / Flux / Celus**：商业代码化 EDA，可作能力对标，不纳入自研栈。
- **结论**：作为“模块/器件/报价”的补充通道，不作为核心编译器；核心编译能力必须自持。

### 2.7 路径 G：导入/转换

- `kicad-cli pcb import`：Altium、PADS、Eagle、CADSTAR、Fabmaster、P-CAD、SolidWorks；
- `kicad-cli fp upgrade`：EasyEDA（标准版/专业版）、Altium、EAGLE、CADSTAR、gEDA 封装库；
- 用途：存量工程迁移、友商文件接入、立创/EasyEDA 封装入库；
- 限制：导入质量取决于源格式；必须 DRC + 人工复核；不是“生成”。

### 2.8 成熟度矩阵

| 路径 | 原理图 | PCB | 成熟度 | 许可 | 后端适配 | 结论 |
|---|---|---|---|---|---|---|
| `kicad-cli` | 导出/ERC | 导出/DRC/制造 | **高**（官方） | GPLv3 | 必须（进程） | 校验与产物底座 |
| `pcbnew` | — | 读写/几何/覆铜 | **高**（官方，计划 11 移除） | GPLv3 | 强（进程隔离） | 现在 PCB 主引擎 |
| `kicad-sch-api` | 读写 | — | 中（0.5.6，7/8 声明） | MIT | 强（Python） | 原理图首选候选，需 10 实测 |
| `kiutils` | 读写 | 读写 | 中低（2024-02 最后发布） | GPLv3 | 中 | 只读/导入参考 |
| `kicadts` | 读写 | 读写 | 低–中（0.0.x；PCB 有 bug） | MIT | 强（TS） | 原理图实验；PCB 暂缓 |
| `circuit-json-to-kicad` | 生成 | 生成 | 中（0.0.x，活跃） | MIT | 强（TS，已有） | tscircuit 草稿导出（需验收门） |
| `atopile` | 生成 | 生成骨架 | 中（0.15.9 活跃） | MIT | 中（Python DSL） | 绿色项目/模块复用 |
| `circuit-synth` | 生成 | 生成 | 中（0.12.1） | MIT | 中 | 参考/备选 |
| `SKiDL` | 网表 | — | 高（3.0） | MIT | 中 | 只做网表 |
| IPC API | 11 才有 | 9/10 GUI | 高但受限 | MIT 绑定 | 弱（现在） | KiCad 11 后适配 |
| Freerouting | — | 布线 | 中高 | GPLv3 | 强（CLI） | 可选布线 |
| 华秋云 | 生成 | 报价 | 高（商用） | 商业 | 中 | 可选补充 |

### 2.9 三个常见反问

**“已经有 tscircuit 导出了，为什么还要做？”**

- tscircuit 的输入是 TSX / Circuit JSON，只覆盖它自己的模型；不能导入/修改任意已有 KiCad 工程；
- `circuit-json-to-kicad` 仍是 0.0.x，覆铜、设计规则、层次、器件库能力有限；
- 适合“简单 2 层数字板 + 浏览器预览”，不适合“客户拿来的 KiCad 工程 + DRC 清洁 + 继续人工编辑”。

**“华秋云已经能生成原理图，为什么不自研？”**

- 黑盒、数据出境、按次成本、不可改任意工程、可用性不可控；
- 可作为“模块/器件/报价”的补充，不能作为核心编译器；
- 核心编译能力自持，才能做版本化、回滚、审计和私有化。

**“等 KiCad 11 无头 IPC 不就行了？”**

- KiCad 11 尚未发布/稳定；即使发布，原理图 API、生态、插件迁移都需要时间；
- KiCad 10 仍是大量用户的生产版本，生成物必须能被 10 打开；
- 现在用 `pcbnew` + `kicad-cli` 过渡，接口隔离，11 发布后替换，不影响业务层。

### 2.10 选型结论

**采用：B + A + C1/自研 + 模块库 + IR。**

- B（`pcbnew`）负责 PCB 几何与保存；
- A（`kicad-cli`）负责所有校验与制造产物；
- C1（`kicad-sch-api`）或自研 emitter 负责原理图；
- 模块库保证“生成出来就像人画的”；
- IR 保证“模型可写、机器可验、结果可复现”。

**辅助**：Freerouting（C5）、`circuit-json-to-kicad`（快速草稿）、华秋（器件/模块/报价）。

**观察**：KiCad 11 headless IPC、`atopile`、`kicadts`、`kicad-sch-api` 的 10 兼容性。

**排除**：`kiutils` 写入、LLM 直写文件、GUI-per-job、自研 DRC/几何/布线内核。

---

## 3. 目标架构

### 3.1 总览

```text
┌─────────────────────────────────────────────────────────────────────┐
│ 交互层：Web 工作台 / 聊天 / API / CLI                               │
│  - 需求、确认、预览、下载、apply                                     │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ REST + SSE
┌───────────────────────────────▼─────────────────────────────────────┐
│ 编排层：Node（现有 Express）                                        │
│  - 鉴权/配额/审计/模型配置                                          │
│  - Agent：规划 → IR → 编译 → 校验 → 修复                            │
│  - Job 管理、事件流、产物签名                                       │
└───────────────┬───────────────────────────────┬─────────────────────┘
                │ Redis Streams / Queue          │ MySQL / OSS
┌───────────────▼───────────────────────────────▼─────────────────────┐
│ EDA Worker（Linux 容器，KiCad 10.0.x 固定版本）                      │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │ Sch Compiler │  │ PCB Builder  │  │ Verifier                 │  │
│  │ 模板/模块    │  │ pcbnew       │  │ kicad-cli ERC/DRC/Netlist│  │
│  └──────┬───────┘  └──────┬───────┘  └────────────┬─────────────┘  │
│         └─────────────────┴───────────────────────┘                │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │ Router       │  │ Repair Loop  │  │ Packager                 │  │
│  │ Freerouting  │  │ 结构化错误   │  │ zip + manifest + report  │  │
│  └──────────────┘  └──────────────┘  └──────────────────────────┘  │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ 可选：人工确认后写回
┌───────────────────────────────▼─────────────────────────────────────┐
│ 本地：连接器 + KiCad 10                                              │
│  - 打开草稿、人工编辑、最终 DRC、签收                                │
│  - 连接器只做 apply / 同步 / 备份 / 冲突检测                         │
└─────────────────────────────────────────────────────────────────────┘
```

### 3.2 组件职责

| 组件 | 职责 | 不负责 |
|---|---|---|
| Web 工作台 | 需求输入、模块选择、IR/预览、确认、下载、apply | 执行 KiCad 工具 |
| Node API/Agent | 鉴权、配额、模型调用、工具编排、SSE、审计、Job 状态 | 解析/生成 KiCad 文件 |
| Job Queue | 削峰、重试、并发控制、超时 | 业务状态 |
| EDA Worker | IR 校验、原理图/PCB 编译、校验、修复、打包 | 用户鉴权、计费 |
| Object Storage | 工程 zip、预览、报告、日志 | 事务状态 |
| MySQL | Job、IR 快照、产物元数据、校验结果、模块库 | 大文件 |
| 连接器 | 工程快照上传、apply、冲突检测、备份/回滚 | 生成设计 |
| 本地 KiCad | 最终人工编辑、验收、生产前检查 | 批量生成 |

### 3.3 为什么 Worker 用 Python，API 仍用 Node

- `pcbnew` 只有 Python 绑定（官方）；`kicad-cli` 是进程调用；原理图生态（`kicad-sch-api`）也是 Python。
- Node 侧已有鉴权、SSE、模型配置、配额、审计、MySQL/Redis，重写没有收益。
- Worker 无状态、按 job 隔离、可水平扩容；Node 只投递任务和消费事件。
- 不建议在 Node 里用 `child_process` 直接跑 KiCad：容器镜像、依赖、GPL 隔离、资源限制都更难管；独立 worker 容器更干净。

### 3.4 运行环境（镜像清单）

```dockerfile
# 示意，不是最终 Dockerfile
FROM ubuntu:24.04

# KiCad 10.0.x（固定 minor/patch；用 PPA 或官方包）
# apt 源：ppa:kicad/kicad-10.0-releases
RUN apt-get update && apt-get install -y --no-install-recommends \
    kicad=10.0.8* python3-wxgtk4.0 \
    python3 python3-pip python3-venv \
    xvfb libgl1 libglu1-mesa \
    fonts-noto-cjk fonts-dejavu \
    openjdk-17-jre-headless \
    unzip zip ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Python 侧
RUN python3 -m venv /opt/eda && /opt/eda/bin/pip install --no-cache-dir \
    kicad-sch-api==0.5.6 \
    sexpdata pydantic jinja2

# Freerouting（可选，固定版本 + sha256）
COPY freerouting.jar /opt/freerouting/freerouting.jar

# 非 root、只读库、每 job 独立配置目录
RUN useradd -m eda
USER eda
ENV KICAD_CONFIG_HOME=/tmp/kicad-config \
    KICAD_USER_TEMPLATE_DIR=/opt/kicad-templates \
    PYTHONUNBUFFERED=1
WORKDIR /workspace
```

要点：

- **锁版本**：KiCad、`kicad-sch-api`、Freerouting 都固定版本 + 镜像 digest；Job 记录里存 `tool_versions`。
- **Python 绑定**：安装后必须执行 `python3 -c "import pcbnew; print(pcbnew.Version())"` 验证；若发行版把绑定拆成 `python3-pcbnew`，一并安装，或直接用 KiCad 自带 Python。
- **每 job 独立 `KICAD_CONFIG_HOME`**：避免并发写配置/库表；库表只读挂载。
- **中文字体**：`fonts-noto-cjk`，否则 PDF/SVG 里中文会变方框。
- **网络**：默认无外网；器件搜索走 Node 侧代理，或 worker 仅放行白名单。
- **资源**：单 worker 并发 1；4 vCPU / 8 GB 起步；DRC/布线任务单独限时。
- **xvfb**：`pcb render`、部分 3D/字体操作可能需要；普通 `kicad-cli export` 不需要。

### 3.5 数据流

**A. 生成（greenfield）**

```text
需求
 → Agent 检索模块库/参考设计
 → 产出 IR（模块 + 参数 + 网络 + 约束）
 → POST /kicad/jobs {mode:"generate", ir}
 → Worker: schema 校验 → 解析模块 → 展开元件/网络
 → Sch Compiler → .kicad_sch（层次化）
 → PCB Builder → .kicad_pcb（板框/封装/网络/布局[/布线]）
 → Verifier: netlist 等价 → ERC → DRC → BOM → 渲染
 → 失败：结构化错误 → IR patch → 重编译（≤3 轮）
 → 成功：打包 + manifest + report
 → 前端预览 / 下载 / 可选 apply 到本地
```

**B. 修改（existing project）**

```text
用户选择工程 + 指令
 → 连接器上传工程快照（或读取已授权快照）
 → Worker 解析 .kicad_pro/.kicad_sch/.kicad_pcb
 → Agent 产出 Ops（基于稳定选择器：uuid/ref/net/坐标）
 → 在副本上 dry-run → diff（文件级 + 语义级）
 → 用户确认
 → 连接器 apply（revision 校验 + 备份 + 原子写）
 → 重新导入/校验 → 失败自动回滚
```

**C. 修复（repair）**

```text
Verifier 输出 violations（type/severity/items/pos/uuid）
 → 确定性修复器优先（线宽、间距、丝印、位号）
 → 剩余问题 → LLM 产出 IR/Ops 补丁
 → 重编译
 → 超过 3 轮：返回“未解决”报告，不静默通过
```

### 3.6 失败与回滚

- Job 级 workspace：`/workspace/<jobId>/`，成功才原子发布到存储；
- 不产生“半份工程”：编译失败不覆盖旧版本；
- 写回前 revision hash 校验；冲突返回 `CONFLICT`；
- 备份保留 20 份/工程；一键恢复目标 < 30 s；
- 幂等键：同一 `(projectId, irHash, toolVersion)` 重跑结果一致（UUID 除外）。

---

## 4. Design IR

### 4.1 设计原则

1. **只描述“要什么”，不描述“怎么画”**：模型说“LDO 3.3V、500mA、输入 USB-C”，不说“U1 放在 (120, 80)”。
2. **稳定 ID**：`ref` / `net name` / `sheet path` 稳定；UUID 由编译器生成并持久化。
3. **确定性**：同一 IR + 同一工具版本 → 同一网表/BOM；布局可允许微小差异，但必须可重复。
4. **可验证**：每个元件、网络、约束都能映射到 KiCad 对象；不能映射的字段拒绝。
5. **可扩展**：`schema: "kicad.ir/v1"`；未知字段用 `x-` 前缀；向后兼容。

### 4.2 Schema 结构

| 字段 | 必填 | 说明 |
|---|---|---|
| `schema` | 是 | `kicad.ir/v1` |
| `project` | 是 | 名称、版本、目标 KiCad 版本、层数 |
| `sheets` | 否 | 层次页；默认单页 |
| `modules` | 否 | 模块实例（推荐）；与 `components` 二选一或混用 |
| `components` | 否 | 显式元件（ref/lib_id/value/footprint/fields/dnp） |
| `nets` | 是 | 网络名、网络类、电源/地标记 |
| `connections` | 是 | `net -> pins[]`；pin 格式 `REF.PIN` |
| `constraints` | 否 | 板框、层数、线宽/间距、阻抗（首期不支持） |
| `placement` | 否 | 区域/边/相对位置/固定坐标 |
| `routing` | 否 | `none` / `partial` / `autoroute`；网络类线宽 |
| `power` | 否 | 电源树、上电顺序、PWR_FLAG 策略 |
| `metadata` | 否 | 需求来源、假设、风险、模型版本 |

### 4.3 示例：5V→3.3V LDO 板

```json
{
  "schema": "kicad.ir/v1",
  "project": {
    "name": "ldo_3v3_usbc",
    "version": "0.1.0",
    "kicad": "10.0",
    "layers": 2
  },
  "sheets": [
    { "id": "root", "title": "Root", "file": "ldo_3v3_usbc.kicad_sch" }
  ],
  "modules": [
    {
      "id": "J1",
      "module": "connector.usb_c_power",
      "sheet": "root",
      "params": { "vbus": "VBUS", "gnd": "GND" }
    },
    {
      "id": "U1",
      "module": "power.ldo_3v3",
      "sheet": "root",
      "params": { "vin": "VBUS", "vout": "3V3", "gnd": "GND", "iout": "0.5A" }
    },
    {
      "id": "D1",
      "module": "indicator.led_power",
      "sheet": "root",
      "params": { "net": "3V3", "gnd": "GND", "color": "green" }
    }
  ],
  "nets": [
    { "name": "VBUS", "class": "power" },
    { "name": "3V3", "class": "power" },
    { "name": "GND", "class": "ground" }
  ],
  "connections": [
    { "net": "VBUS", "pins": ["J1.VBUS", "U1.VIN"] },
    { "net": "3V3", "pins": ["U1.VOUT", "D1.VCC"] },
    { "net": "GND", "pins": ["J1.GND", "U1.GND", "D1.GND"] }
  ],
  "constraints": {
    "board": { "width": 40, "height": 30, "corner_radius": 2 },
    "min_track": 0.2,
    "min_clearance": 0.2,
    "mounting_holes": [{ "x": 3, "y": 3, "d": 3.2 }]
  },
  "placement": {
    "J1": { "edge": "left", "offset": 2 },
    "U1": { "near": "J1", "dx": 12 },
    "D1": { "near": "U1", "dx": 8 }
  },
  "routing": {
    "mode": "autoroute",
    "net_classes": {
      "power": { "width": 0.5 },
      "ground": { "width": 0.5 }
    }
  },
  "metadata": {
    "source": "chat",
    "assumptions": ["USB-C 只取 5V，不含 PD", "负载 < 500mA"],
    "risks": ["LDO 功耗与散热需人工复核"]
  }
}
```

### 4.4 模块库（关键）

**为什么是模块库，而不是“让模型画”**

- 每个模块是人工验证过的“最佳实践”子电路：ERC 清洁、封装可选、布局有约束、BOM 有替代料；
- 模型只做“选模块 + 填参数 + 连网络”，错误空间从“几何/语法”降到“选型/参数”；
- 复用带来一致性：同一 LDO 模块在 100 个项目里长得一样，便于审查和维修。

**模块条目**

```json
{
  "id": "power.ldo_3v3",
  "version": "1.2.0",
  "category": "power",
  "title": "3.3V LDO, 0.5A, SOT-223",
  "params": {
    "vin": { "type": "net", "required": true },
    "vout": { "type": "net", "required": true },
    "gnd": { "type": "net", "required": true },
    "iout": { "type": "string", "default": "0.5A" }
  },
  "sch": {
    "template": "modules/power/ldo_3v3/ldo_3v3.kicad_sch",
    "ports": ["VIN", "VOUT", "GND"]
  },
  "pcb": {
    "placement": "modules/power/ldo_3v3/placement.json",
    "area_mm2": 60,
    "thermal": "copper_pour_on_vout"
  },
  "bom": {
    "alternates": ["AMS1117-3.3", "TLV1117-33", "AP2112K-3.3"],
    "min_stock": 1000
  },
  "verified": {
    "kicad": "10.0.8",
    "erc": "clean",
    "drc": "clean",
    "golden": "tests/golden/ldo_3v3"
  }
}
```

**首批 8 个模块**

| 模块 | 说明 | 优先级 |
|---|---|---|
| `connector.usb_c_power` | USB-C 5V 取电 + CC 电阻 + ESD | P0 |
| `power.ldo_3v3` | 3.3V LDO，SOT-223/SOT-23-5 | P0 |
| `power.buck_5v_3v3` | 5V→3.3V 降压，2A | P0 |
| `mcu.stm32f103_min` | STM32F103 最小系统（复位/晶振/SWD） | P0 |
| `mcu.esp32c3_min` | ESP32-C3 最小系统 | P1 |
| `interface.usb_uart` | CH340/CP2102 USB-UART | P1 |
| `interface.rs485` | MAX485/SP3485 + 保护 | P1 |
| `indicator.led_power` | 电源指示 LED + 限流 | P0 |

> 模块模板本身是 `.kicad_sch` 片段（含 `lib_symbols`、导线、标签、电源符号、PWR_FLAG）。组合时实例化、偏移、重命名网络、加层次页脚。

### 4.5 命名与引用规则

- `ref`：`U/R/C/D/J/L/Y/SW/F/TP` + 数字；模块内部用局部 ref，展开时统一重编号；
- `net`：`VBUS/3V3/5V/GND` 等语义名；自动网络用 `N$` 前缀不允许进入 IR；
- `sheet path`：`/root/power/`；层次页文件名稳定；
- `UUID`：由编译器生成；同一 IR 重编译时复用（IR 可携带 `uuid` 提示，但以编译器为准）；
- 多单元符号：`REF` + `unit`；IR 里显式 `unit`，不支持“只改一个 unit”的隐式行为。

---

## 5. 生成器

### 5.1 原理图生成

**总体策略：层次化 + 模板组合，不做“整页自动布线”。**

1. **根页**：标题栏、板名、版本、电源入口、页间连接器；
2. **模块页**：每个模块一个子页（或同页分区），通过 hierarchical label / sheet pin 连接；
3. **模板内容**：
   - `lib_symbols` 子集（从 `.kicad_sym` 复制，保证离线可开）；
   - 符号实例（`at`、`unit`、`mirror`、`uuid`、`instances`）；
   - 导线、结点、标签、电源符号、PWR_FLAG、no-connect；
   - 文本注释（模块名、参数、注意事项）；
4. **组合算法**：
   - 读取模板 → 计算包围盒 → 在子页网格上排版（避免重叠）；
   - 端口重命名（`VIN` → `VBUS`）并替换标签；
   - 生成 `sheet` 节点 + `sheet pin` + `instances`；
   - 根页与子页的 `sheet_instances`/`symbol instances` path 对齐；
5. **自定义 glue**（C3）：
   - 网格放置符号；
   - 每个引脚拉一小段导线 + 网络标签（label-based connectivity）；
   - 不追求“点对点美观走线”，优先 ERC 正确与可读；
   - 复杂网络用 bus/label，减少交叉。

**格式与版本**

- 目标输出 KiCad 10 格式（version token 以 10.0.8 实际写出的为准）；
- 若用 `kicad-sch-api` 生成旧格式，统一跑 `kicad-cli sch upgrade` 归一；
- 所有写出的文件必须能被 `kicad-cli sch export netlist` 解析，否则视为编译失败。

**ERC 友好要点**

- 电源输入加 `PWR_FLAG`，避免 `power_pin_not_driven`；
- 未用引脚加 no-connect，避免“未连接”；
- 多单元符号的 `unit` 与 `instances` 对齐；
- 层次页的 `sheet pin` 电气类型与内部标签一致；
- 全局标签/电源符号的作用域要明确（本地 vs 全局）。

### 5.2 PCB 生成

**步骤**

1. **建板**：`pcbnew.BOARD()`；层数、板厚、层叠、设计规则；
2. **板框**：`PCB_SHAPE` 直线/圆弧，`Edge.Cuts`；圆角、安装孔（NPTH）；
3. **封装**：
   - 解析 IR 的 `footprint`（`Lib:Name`）；
   - 项目库 → KiCad 官方库 → 供应商库（EasyEDA/立创导入）；
   - `pcbnew.FootprintLoad(libPath, name)`；设置 `Reference/Value/Footprint` 字段；
4. **网络**：`NETINFO_ITEM`；逐 pad 绑定；校验“IR 中每个 pin 都有 net，且没有多余 net”；
5. **布局**：
   - 连接器靠板边、留插拔方向；
   - 去耦电容靠近电源 pin（< 3 mm）；
   - 电源路径短而宽；晶振远离高速/电源；
   - 简单网格/力导向 packer + courtyard 重叠检测；
6. **布线**（可选）：
   - 先按网络类设线宽/间距；
   - `ExportSpecctraDSN` → Freerouting → `ImportSpecctraSES`；
   - 失败/超时 → 回退“只布局不布线”草稿；
7. **覆铜**：GND zone + `ZONE_FILLER`；避免孤岛；
8. **丝印**：位号避让焊盘；必要时旋转/隐藏；
9. **保存 + DRC**：`pcbnew.SaveBoard` → `kicad-cli pcb drc --format json`。

**关键 API（示意）**

```python
import pcbnew

board = pcbnew.BOARD()
board.SetCopperLayerCount(2)

# 板框
edge = pcbnew.PCB_SHAPE(board)
edge.SetShape(pcbnew.SHAPE_T_SEGMENT)
edge.SetStart(pcbnew.VECTOR2I_MM(0, 0))
edge.SetEnd(pcbnew.VECTOR2I_MM(40, 0))
edge.SetLayer(pcbnew.Edge_Cuts)
edge.SetWidth(pcbnew.FromMM(0.1))
board.Add(edge)

# 封装
fp = pcbnew.FootprintLoad(r"/usr/share/kicad/footprints/Resistor_SMD.pretty",
                          "R_0603_1608Metric")
fp.SetReference("R1")
fp.SetValue("10k")
fp.SetPosition(pcbnew.VECTOR2I_MM(10, 10))
board.Add(fp)

# 网络 + 走线
net = pcbnew.NETINFO_ITEM(board, "3V3")
board.Add(net)
pad = fp.FindPadByNumber("1")
pad.SetNet(net)

track = pcbnew.PCB_TRACK(board)
track.SetStart(pad.GetPosition())
track.SetEnd(pcbnew.VECTOR2I_MM(20, 10))
track.SetWidth(pcbnew.FromMM(0.3))
track.SetLayer(pcbnew.F_Cu)
track.SetNet(net)
board.Add(track)

pcbnew.SaveBoard("/workspace/out/board.kicad_pcb", board)
```

> 这是 POC 验证过的最小路径（见附录 A）；生产代码要加封装解析、规则、异常和日志，不要照抄。

### 5.3 布局策略

| 规则 | 说明 | 检查方式 |
|---|---|---|
| 连接器靠边 | 距板边 2 mm，插拔方向朝外 | 坐标 + 人工 |
| 去耦靠近 | 电源 pin ≤ 3 mm，回路短 | 坐标距离 |
| 电源路径 | 输入→保护→转换→负载，尽量直线 | 网络顺序 + 人工 |
| 热 | LDO/功率器件铺铜/散热过孔 | 面积 + 人工 |
| 晶振 | 远离板边/高速/电源，包地 | 区域规则 |
| 安装孔 | 距板边 ≥ 3 mm，避开走线 | keepout |
| 丝印 | 不压焊盘，位号可读 | DRC |
| 拼板 | 首期不做 | — |

### 5.4 布线策略

- **优先级**：电源/地 → 复位/时钟 → 普通信号；
- **层**：2 层优先；4 层在 IR 明确要求时；
- **网络类**：电源 0.5 mm、普通 0.2–0.3 mm、地铺铜；
- **Freerouting**：
  - `pcbnew.ExportSpecctraDSN(board, dsn)`；
  - `java -jar freerouting.jar -de board.dsn -do board.ses -mp 100`；
  - `pcbnew.ImportSpecctraSES(board, ses)`；
- **质量门**：DRC errors=0；未连接=0；允许部分网络未布，但必须在报告中列出；
- **不做**：差分、阻抗、长度匹配、射频、盲埋孔。

### 5.5 产物清单

```text
out/
  <project>.kicad_pro
  <project>.kicad_sch
  <project>.kicad_pcb
  fp-lib-table / sym-lib-table        # 如使用项目库
  reports/
    erc.json / erc.rpt
    drc.json / drc.rpt
    netlist.xml
    bom.csv / cpl.csv
    parity.json
    manifest.json                     # 工具版本/哈希/时间/输入 IR
    report.md                         # 假设、风险、未解决项
  preview/
    schematic.svg / schematic.pdf
    pcb.svg / pcb.png
    board.step (可选)
  <project>.zip
```

`manifest.json` 至少包含：

```json
{
  "jobId": "kj_...",
  "irHash": "sha256:...",
  "kicad": "10.0.8",
  "pcbnew": "10.0.8",
  "kicadSchApi": "0.5.6",
  "freerouting": "2.x",
  "artifacts": [{ "name": "board.kicad_pcb", "sha256": "..." }],
  "verification": { "netlist": "pass", "erc": "pass", "drc": "pass" }
}
```

---

## 6. 修改已有工程

### 6.1 两种模式

| 模式 | 做法 | 适用 | 风险 |
|---|---|---|---|
| **外科手术**（推荐） | 只改目标节点；保留 UUID/布局/布线/字段；span patch | 改值、改字段、加去耦、换封装、加测试点 | 低 |
| **重建**（受限） | 导入 IR → 重新生成 | 新工程、废弃工程重构 | 高；不覆盖原工程 |

> 默认只做“外科手术”。重建必须新建工程/新版本，绝不静默覆盖。

### 6.2 工程快照

1. 连接器检查 KiCad 是否打开、是否有未保存修改、文件 mtime/hash；
2. 复制工程到 worker workspace（含 `.kicad_pro/.kicad_sch/.kicad_pcb` + 库表 + 项目库）；
3. 解析 `.kicad_pro`：网络类、设计规则、层叠、DRC 排除项；
4. 解析原理图：页、符号（ref/lib_id/value/footprint/uuid/位置）、导线、标签、层次；
5. 解析 PCB：封装、网络、走线、过孔、覆铜、板框、规则；
6. 建立投影（projection）缓存，供 Agent 查询。

### 6.3 支持的操作（首期）

| 类别 | Op | 说明 |
|---|---|---|
| 字段 | `set_value` / `set_field` / `set_dnp` | 值、MPN、LCSC、Description、DNP |
| 封装 | `replace_footprint` | 同 pin 数/同 pin 定义的封装替换；否则拒绝 |
| 符号 | `add_symbol` / `delete_symbol` / `move_symbol` / `rotate_symbol` | 仅限工程库已有的 `lib_id` |
| 导线 | `add_wire` / `move_wire` / `delete_wire` | 坐标/节点；不自动重连 |
| 标签 | `add_label` / `rename_net` | 网络重命名需全工程一致 |
| 层次 | `add_module_sheet` | 插入已验证模块页 |
| PCB | `move_footprint` / `rotate_footprint` / `set_track_width` / `add_via` / `delete_track` | 原子操作 |
| 测试点 | `add_test_point` | 指定网络/位置 |
| 规则 | `set_net_class` | 线宽/间距/过孔 |

**首期不做**：自动重布线、跨页大迁移、改层次结构、改符号库定义、批量替换不同 pin 定义的封装。

### 6.4 实现要点

- **原理图**：
  - 简单字段/值：span-preserving 字面量替换（保留其余字节）；
  - 结构操作（增删符号/导线/页）：`kicad-sch-api` 加载 → 修改 → 保存；或自研 AST；
  - 写入后强制 `kicad-cli sch export netlist` 校验，失败回滚。
- **PCB**：
  - `pcbnew.LoadBoard` → 按 UUID/ref 定位 → 修改 → `SaveBoard`；
  - 走线/过孔用 `PCB_TRACK/PCB_VIA`；覆铜用 `ZONE`；
  - 写入后 `kicad-cli pcb drc`，失败回滚。
- **Diff**：
  - 文件级 unified diff（给用户看“改了什么”）；
  - 语义级：netlist/BOM/封装字段 diff（给机器判定“是否等价”）。
- **并发**：
  - 一个工程同时只允许一个写 job；
  - 文件锁 + revision hash；冲突返回 `CONFLICT`，不自动合并。

### 6.5 备份、回滚、审计

- 每次写回前：备份工程目录 + SHA-256 清单；
- 备份保留 20 份/工程；恢复 < 30 s；
- 审计记录：谁、何时、哪个 job、改了哪些对象、校验结果、备份 ID；
- 失败自动回滚；成功也保留“上一版”直到用户确认。

---

## 7. 校验与修复闭环

### 7.1 六道门

| 门 | 检查 | 工具 | 通过标准 |
|---|---|---|---|
| **G0** | IR schema | Zod/JSON Schema | 100% 合法；未知字段拒绝 |
| **G1** | 文件可解析 | `kicad-cli` / `pcbnew` | 退出码 0；无加载错误 |
| **G2** | 网表等价 | `kicad-cli sch export netlist --format kicadxml` | 与 IR 的 pin-set 完全一致 |
| **G3** | ERC | `kicad-cli sch erc --format json` | errors=0；warnings 分类/豁免 |
| **G4** | DRC + 原理图一致性 | `kicad-cli pcb drc --format json --schematic-parity` | errors=0；unconnected=0 |
| **G5** | 制造产物 | `kicad-cli pcb export gerbers/drill/pos`、BOM | 文件齐全；可解析 |
| **G6** | 可视化 | SVG/PDF/PNG/STEP | 生成成功；人工/VLM 抽查 |

> G2 是“硬门”：网表不等价，说明生成/修改改变了电气连接，必须拒绝。G3/G4 的 warning 可以带理由豁免，但必须出现在报告里。

### 7.2 网表等价算法

1. 从 IR 生成 canonical pin-set：`{net -> sorted(ref.pin)}`；
2. 从 `kicad-cli` 导出的 `kicadxml` 解析 `<nets><net><node ref pin>`；
3. 忽略自动网络名（`Net-(R1-Pad2)`），按 **pin 集合** 比较，而不是按名字；
4. 同时比较元件集合：`ref -> (value, footprint)`；
5. 输出差异：多/少 pin、网络合并/拆分、值/封装变化。

```text
IR:      {GND: [C1.2, C2.2, J1.GND], 3V3: [U1.VOUT, C2.1]}
Netlist: {GND: [C1.2, C2.2, J1.GND], 3V3: [U1.VOUT, C2.1]}  → PASS
Netlist: {GND: [C1.2, J1.GND], 3V3: [U1.VOUT, C2.1, C2.2]}  → FAIL（C2.2 接错）
```

### 7.3 ERC/DRC 策略

**ERC 常见问题与处理**

| 类型 | 处理 |
|---|---|
| `power_pin_not_driven` | 加 `PWR_FLAG`；或确认电源来自连接器并标注 |
| `lib_symbol_issues`（库缺失） | 工程内嵌 `lib_symbols`；库表用 `${KIPRJMOD}` 相对路径 |
| `pin_not_connected` | 加 no-connect 或补连接；不允许静默豁免 |
| 电源输入未被驱动（`power_pin_not_driven` 的变体） | 同电源驱动；检查电源树 |
| 层次标签 / sheet pin 类型不一致 | 对齐名称与电气类型；必要时改用全局标签 |

**DRC 常见问题与处理**

| 类型 | 确定性修复 |
|---|---|
| 线宽 < 规则 | 改到网络类最小线宽 |
| 间距不足 | 移线/加间距；不改规则 |
| 丝印压焊盘 | 移位号/隐藏/旋转 |
| courtyard 重叠 | 移动元件；不缩小 courtyard |
| 未连接 | 补走线/过孔；或标“故意未布” |
| 板边间距 | 移元件/走线；不扩板框 |

**豁免**：必须带 `reason`、`owner`、`expires`；在报告中单列；不能用于“短路/间距”这类硬错误。

### 7.4 修复循环

```text
compile → verify
  ├─ pass → package
  └─ fail → classify
       ├─ deterministic fixer（线宽/间距/丝印/位号/NC）
       ├─ LLM patch（IR/Ops，带结构化 violations）
       └─ 无法修复 → 返回报告（不假装成功）
```

约束：

- 最多 3 轮；每轮记录 token/耗时；
- 修复只能改 IR/Ops，不能直接改文件；
- 修复不得删除功能元件、断开网络、缩小板框来“消除” DRC；
- 每轮都重新跑 G2/G3/G4，不能只看“violations 数量下降”。

### 7.5 验收指标

| 指标 | 目标 |
|---|---|
| 支持模块的生成成功率 | ≥ 90% |
| G2 网表等价 | 100% |
| ERC errors=0 | ≥ 95% |
| DRC errors=0（布局后/布线后） | ≥ 90% / ≥ 70% |
| 生成耗时 p95（不含布线） | < 60 s |
| 生成耗时 p95（含布线） | < 5 min |
| 回滚成功率 | 100% |
| 同一 IR 重编译一致性 | 网表/BOM 100%；文件哈希除 UUID/时间外一致 |

---

## 8. 与现有系统集成

### 8.1 复用清单

| 现有 | 复用方式 |
|---|---|
| Express 5 + TS | 新增 `/api/kicad/*` 路由、Job 服务 |
| MySQL | 新增 `kicad_*` 表；复用用户/产品/项目关联 |
| Redis | Job 队列/Streams、进度缓存、分布式锁 |
| SSE | 复用现有流式事件模式 |
| 模型配置/配额/审计 | 直接复用 `model_configs`、`tool_audits`（原 `usage_events` 已随增长分析下线） |
| `eda_projects` / 授权 | 工程来源与权限复用；新增 `write` 授权校验 |
| 连接器 | 复用配对/心跳/备份/冲突检测；新增 `kicad.apply` |
| 前端 | 复用工作台布局、任务进度、diff 卡片、下载鉴权 |

### 8.2 新增数据表

```sql
CREATE TABLE kicad_jobs (
  id            VARCHAR(32) PRIMARY KEY,
  user_id       BIGINT NOT NULL,
  project_id    BIGINT NULL,
  mode          ENUM('generate','modify','verify') NOT NULL,
  status        ENUM('queued','running','succeeded','failed','canceled') NOT NULL,
  ir_json       JSON NULL,
  ops_json      JSON NULL,
  tool_versions JSON NULL,
  error_code    VARCHAR(64) NULL,
  error_message TEXT NULL,
  created_at    DATETIME NOT NULL,
  started_at    DATETIME NULL,
  finished_at   DATETIME NULL,
  KEY idx_user_status (user_id, status, created_at)
);

CREATE TABLE kicad_artifacts (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  job_id     VARCHAR(32) NOT NULL,
  kind       VARCHAR(32) NOT NULL,   -- project/erc/drc/netlist/bom/preview/zip
  filename   VARCHAR(255) NOT NULL,
  sha256     CHAR(64) NOT NULL,
  size       BIGINT NOT NULL,
  storage_key VARCHAR(512) NOT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_job (job_id)
);

CREATE TABLE kicad_verifications (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  job_id     VARCHAR(32) NOT NULL,
  stage      VARCHAR(32) NOT NULL,   -- g1/g2/g3/g4/g5/g6
  status     ENUM('pass','fail','waived') NOT NULL,
  report_json JSON NULL,
  created_at DATETIME NOT NULL,
  KEY idx_job_stage (job_id, stage)
);

CREATE TABLE kicad_modules (
  id          VARCHAR(64) PRIMARY KEY,
  version     VARCHAR(32) NOT NULL,
  category    VARCHAR(32) NOT NULL,
  title       VARCHAR(128) NOT NULL,
  manifest_json JSON NOT NULL,
  sch_template_key VARCHAR(512) NOT NULL,
  verified_kicad VARCHAR(32) NOT NULL,
  erc_clean   TINYINT(1) NOT NULL DEFAULT 0,
  drc_clean   TINYINT(1) NOT NULL DEFAULT 0,
  enabled     TINYINT(1) NOT NULL DEFAULT 1,
  created_at  DATETIME NOT NULL,
  updated_at  DATETIME NOT NULL
);
```

### 8.3 API 草案

```http
POST   /api/kicad/ir/validate          # 只校验 IR，快速反馈
POST   /api/kicad/jobs                 # {mode, projectId?, ir?, ops?, options?}
GET    /api/kicad/jobs/:id             # 状态 + 摘要
GET    /api/kicad/jobs/:id/events      # SSE：stage/progress/message/violations
GET    /api/kicad/jobs/:id/artifacts   # 产物列表
GET    /api/kicad/jobs/:id/artifacts/:name  # 下载（签名/鉴权）
POST   /api/kicad/jobs/:id/cancel
POST   /api/kicad/jobs/:id/apply       # 写回本地工程（需确认 + write 授权）
GET    /api/kicad/modules              # 模块库
GET    /api/kicad/modules/:id          # 模块详情/参数/样例
```

**SSE 事件**

```json
{ "type": "stage", "stage": "ir_validated", "progress": 0.1 }
{ "type": "stage", "stage": "schematic_built", "progress": 0.35 }
{ "type": "stage", "stage": "pcb_built", "progress": 0.55 }
{ "type": "violation", "stage": "erc", "severity": "error", "type": "power_pin_not_driven", "items": [...] }
{ "type": "repair", "round": 1, "changes": 3 }
{ "type": "result", "jobId": "kj_...", "status": "succeeded", "artifacts": [...] }
{ "type": "error", "code": "NETLIST_MISMATCH", "message": "..." }
```

### 8.4 Agent 工具（LLM 可见）

| 工具 | 作用 | 写？ |
|---|---|---|
| `kicad_plan_design` | 需求 → 模块图 + IR 骨架 | 否 |
| `kicad_validate_ir` | schema + 语义校验 | 否 |
| `kicad_compile` | IR → Job | 是（生成 Job） |
| `kicad_get_report` | 读取 ERC/DRC/网表差异 | 否 |
| `kicad_patch_ir` | 结构化修复补丁 | 是（仅 IR） |
| `kicad_render` | 生成/读取预览 | 否 |
| `kicad_propose_ops` | 修改已有工程的计划 | 是（仅计划） |
| `kicad_apply` | 写回本地（人工确认） | 是 |

**不暴露**：`write_file`、`run_python`、`run_shell`、任意路径读写。

### 8.5 前端交互

1. **新建设计**：需求 → 模块选择/参数 → IR 预览（模块图 + BOM + 电源树）→ 生成 → 进度 → 结果；
2. **结果页**：原理图 SVG、PCB SVG/3D、ERC/DRC 列表（可定位）、diff、下载；
3. **修改工程**：选择工程 → 指令 → 计划（diff）→ 确认 → apply → 结果；
4. **草稿标识**：所有 AI 生成工程显示“草稿 + 工具版本 + 未解决项”；
5. **失败可解释**：显示失败门（G2/G3/G4）、violations、修复轮次，不显示“未知错误”。

### 8.6 连接器的新角色

| 现在 | 之后 |
|---|---|
| 执行 IPC 原子操作 | 上传工程快照 / 应用云端产物 |
| 本机跑 ERC/DRC | 可选本机复核；云端为准 |
| 备份/回滚 | 保留；写回前强制备份 |
| 本地文件读写 | 保留；增加 `kicad.apply` 白名单 |

连接器不再承担“生成”，只承担“最后一公里”：

- 把云端 zip 解压到临时目录；
- 校验 revision/hash；
- 备份原工程；
- 原子替换/合并；
- 通知用户“已更新，请在 KiCad 中重新加载”。

### 8.7 与 tscircuit 硬件工作台的关系

| 场景 | 走哪条 |
|---|---|
| 简单 2 层数字板、浏览器实时预览、快速 Gerber | 现有 tscircuit 工作台 |
| 真实 KiCad 工程、模块化生成、ERC/DRC 清洁、可继续人工编辑 | 新 KiCad 后端 |
| 需要华秋器件/报价 | 两条都可接，器件搜索共用 |

中期可以把 tscircuit 的 Circuit JSON 作为 IR 的一个“前端”，但不要在第一期做双向转换；先让两条流水线各自稳定。

> 对“tscircuit → KiCad → kicad-mcp”组合的详细评估（含 3 个导出实测）见 [kicad-tscircuit-mcp-evaluation.md](archive/kicad-tscircuit-mcp-evaluation.md)。结论：可作 C2 的快速前端，但必须加“导出验收门 + 布局 overlay”，不能替代本方案的存量工程/批量链路。
> 选型已确定 **mixelpixx/KiCAD-MCP-Server v2.9.0**；headless SWIG POC 与 2 周接入计划见 [mixelpixx-kicad-integration-p0.md](mixelpixx-kicad-integration-p0.md)。

---

## 9. 实施计划

### 9.1 阶段

| 阶段 | 周期 | 目标 | 关键产出 | 验收 |
|---|---|---|---|---|
| **P0** | 2 周 | 证明“服务端能生成可被 KiCad 打开/检查的工程” | Worker 镜像、pcbnew POC、kicad-cli 校验、IR v0、3 个 golden 板 | 5 个简单 IR → 工程；DRC 0；可重复 |
| **P1** | 3 周 | C2 模块级生成 | 模块库 v1（8 个）、层次原理图、网表等价、预览、API/UI | 10 个模块组合工程；ERC errors=0；KiCad 10 可开 |
| **P2** | 4 周 | C4 局部修改 + C5 布线草稿 | span patch、pcbnew 编辑、Freerouting、修复循环、apply | 20 个修改案例；回滚 100%；DRC 0（布局） |
| **P3** | 3 周 | 硬化/上量 | 配额、审计、可观测、限流、版本升级流程、KiCad 11 spike | 100 job/日；p95 达标；无 P0 事故 |

总计约 **12 周**（2 名工程师 + 外部硬件评审 5–8 人日）。

### 9.2 P0 任务拆解

| # | 任务 | 产出 |
|---|---|---|
| 1 | Worker 镜像（Ubuntu + KiCad 10.0.8 + Python + fonts + freerouting） | `deploy/eda-worker/Dockerfile` |
| 2 | `pcbnew` 建板脚本（板框/封装/网络/走线/覆铜/保存） | `worker/pcb_builder.py` |
| 3 | `kicad-cli` 封装（ERC/DRC/netlist/BOM/SVG/STEP，超时/重试/JSON） | `worker/kicad_cli.py` |
| 4 | IR v0 + Zod schema + 示例 | `src/kicad/ir/*` |
| 5 | 3 个 golden 板（LDO、USB-C、LED） | `tests/golden/*` |
| 6 | Job 队列 + SSE | `src/kicad/jobs.ts` |
| 7 | 端到端 demo：IR → zip → 下载 → KiCad 打开 | 录屏/报告 |

### 9.3 P1 任务拆解

- 模块模板规范 + 8 个模块（原理图片段 + 布局约束 + BOM 替代料）；
- 层次化组合器（sheet/pin/instances）；
- 网表等价器；
- 原理图/PCB 预览（SVG/PNG）；
- 工作台 UI（需求 → 模块 → 生成 → 结果）；
- 配额/审计接入。

### 9.4 P2 任务拆解

- span-preserving 解析器 + 常用 Ops；
- `pcbnew` 编辑器（移动/旋转/线宽/过孔/删除）；
- Freerouting 集成（DSN/SES、超时、回退）；
- 修复循环（确定性 + LLM）；
- apply 链路（连接器、备份、冲突、回滚）；
- 20 个真实工程回归。

### 9.5 人力与预算

| 项 | 数量 | 说明 |
|---|---|---|
| 后端/EDA 工程师 | 1 | Python、pcbnew、kicad-cli、IR、校验 |
| 全栈工程师 | 1 | Node API、队列、SSE、UI、连接器 |
| 硬件评审 | 5–8 人日 | 模块模板、golden 板、风险边界 |
| 计算 | 2–4 worker | 4 vCPU/8 GB；按 job 弹性 |
| 存储 | 对象存储 | 工程/预览/报告；按量 |
| LLM | 按量 | 生成 + 修复；设每 job token 上限 |

### 9.6 里程碑

| 周 | 里程碑 | 可演示 |
|---|---|---|
| W2 | P0 | 一句话 IR → KiCad 工程 → DRC 0 |
| W5 | P1 | 选模块/填参数 → 完整工程 + ERC 0 + 预览 |
| W9 | P2 | 改真实工程 + 自动布线草稿 + 一键回滚 |
| W12 | P3 | 100 job/日、配额/审计/告警、升级流程 |

---

## 10. 风险与对策

| 风险 | 影响 | 概率 | 对策 |
|---|---|---|---|
| KiCad 10.x 文件格式漂移 | 生成物打不开/丢字段 | 中 | 锁 10.0.8；每次升级跑 golden 回归；CI 用固定镜像 |
| `pcbnew` 按计划在 KiCad 11 移除 | PCB 引擎失效 | 高（KiCad 11） | `PcbEngine` 接口；KiCad 11 发布前完成 IPC adapter POC；不把 pcbnew 调用散落在业务代码 |
| `kicad-sch-api` 不支持 10 格式 | 原理图生成失败 | 中 | P0 首日验证；失败则切自研 emitter；不把库 API 暴露给业务层 |
| 自动布线质量差 | 草稿不可用 | 高 | 只做 C5 草稿；允许“只布局不布线”；Freerouting 超时回退；人工评审 |
| ERC 假阳性/库缺失 | 误判失败 | 中 | 工程内嵌 `lib_symbols`；库表相对路径；warning 分类豁免；报告透明 |
| GPL 合规 | 分发风险 | 中 | KiCad/Freerouting 独立容器/进程；源码与许可证随镜像；法务评审 |
| 恶意/畸形工程 | Worker 崩溃/逃逸 | 中 | 容器隔离、非 root、只读库、超时、文件大小/zip 深度限制、路径校验 |
| LLM 乱改 | 电气错误 | 高 | IR schema + G2 网表等价 + 禁止删功能件/断网；人工确认 |
| 成本/延迟 | 体验差 | 中 | 模板缓存、确定性修复优先、每 job 轮次/token 上限、worker 池 |
| 用户不信任 | 不敢用 | 高 | 草稿标识、报告、可回滚、可下载、可人工编辑；不承诺生产 |
| 供应链/器件缺货 | BOM 不可用 | 中 | 模块替代料；华秋/立创查询；BOM 标“待确认” |

---

## 11. 测试与基准

### 11.1 Golden Corpus

| # | 设计 | 规模 | 覆盖 |
|---|---|---|---|
| 1 | USB-C 5V → LDO 3.3V | 8–12 器件 | 连接器、电源、LED |
| 2 | 5V → Buck 3.3V 2A | 10–15 | 开关电源、布局 |
| 3 | STM32F103 最小系统 | 20–30 | MCU、晶振、复位、SWD |
| 4 | ESP32-C3 传感器节点 | 15–25 | 无线、去耦、天线 keepout |
| 5 | USB-UART | 8–12 | 接口、ESD |
| 6 | RS485 隔离/非隔离 | 10–15 | 差分、保护 |
| 7 | 运放缓冲/滤波 | 8–12 | 模拟布局 |
| 8 | LED 阵列 | 10–20 | 重复模块、电流 |
| 9 | 电源多路分配 | 15–25 | 电源树、上电顺序 |
| 10 | 真实客户工程（脱敏） | 50–200 | 修改/回滚/性能 |

每个用例包含：IR、期望网表、ERC/DRC 基线、渲染快照、BOM、运行时间。

### 11.2 测试层次

| 层 | 内容 | 工具 |
|---|---|---|
| 单元 | IR schema、命名、网表 canonical、diff | Vitest/node:test、pytest |
| 组件 | Sch emitter、PCB builder、CLI wrapper | pytest + golden |
| 集成 | IR → 编译 → 校验 → 打包 | Docker + job runner |
| 端到端 | API/SSE/UI/下载/apply | Playwright/脚本 |
| 回归 | 20 个真实工程、100 次随机修改 | CI 夜跑 |
| 安全 | 畸形 zip/路径穿越/超时/资源 | fuzz + 限制测试 |

### 11.3 性能目标

- 单 worker：IR→sch 1–3 s；sch→PCB 2–5 s；ERC 2–10 s；DRC 5–30 s；布线 30–120 s；
- 100 个 2 层小板/天：2–4 worker 足够；
- 大工程（200 器件）：DRC < 2 min；超时 10 min；
- 存储：每个 job 5–30 MB（含预览）；保留 90 天。

---

## 12. 明确不做（写进产品与合同）

- 不承诺电气正确、不承诺可生产；
- 不做电源/安规/EMC/高速/射频/阻抗/HDI/软板的自动设计；
- 不自动下单/付款；
- 不隐藏“AI 生成/修改”属性；
- 不在未备份时执行批量删除/替换；
- 不用“删除元件/断开网络/缩小板框”来消除 DRC；
- 不把 warning 静默清零；豁免必须留痕。

---

## 13. 下一步（建议本周启动）

### 13.1 需要拍板的三件事

| # | 决策 | 建议 | 不接受的后果 |
|---|---|---|---|
| 1 | 产品边界：只承诺“可校验草稿”，不承诺生产 | 接受 | 销售/合同承诺过度，后续无法交付 |
| 2 | 技术路线：Python EDA Worker + Node 编排 | 接受 | 在 Node 里重造 PCB 几何/DRC，周期翻倍 |
| 3 | 版本策略：锁 KiCad 10.0.8，预留 11 迁移预算 | 接受 | 格式漂移导致生成物打不开，或 11 发布后停摆 |

### 13.2 P0 第一周清单

1. 批准本方案与“明确不做”清单；
2. 搭 `eda-worker` 镜像，跑通 `pcbnew` 建板 + `kicad-cli` DRC；
3. 用 KiCad 10.0.8 验证 `kicad-sch-api`（新建 / 读取 / 改值 / ERC）；
4. 定 IR v0（Zod schema）与 3 个 golden 板（LDO、USB-C、LED）；
5. 用一份真实工程跑“只读投影 → 修改计划 → dry-run diff”，确认写回/回滚链路。

### 13.3 P0 成功标准

- 5 个 IR 生成 5 个工程，KiCad 10 可打开；
- 布局后 DRC errors=0；G2 网表等价 100%；
- 同一 IR 重跑，网表/BOM 一致（UUID/时间除外）；
- 一份 2 页报告：耗时、失败点、风险与下一步。

> 若 P0 发现 `kicad-sch-api` 不兼容 10，立即切“自研 emitter + `kicadts` 参考”的备选，不阻塞 PCB 主线。

---

## 附录 A：POC 记录（2026-11-20）

### A.1 环境

| 项 | 值 |
|---|---|
| OS | Windows 11 |
| KiCad | 10.0.8（`F:\KiCad`） |
| `kicad-cli` | 10.0.8 |
| `pcbnew` Python | 3.11.5 / `pcbnew 10.0.8` |
| Node | 22.23.3 |
| `kicadts` | 0.0.58（项目依赖） |

### A.2 实验与结果

| # | 实验 | 方法 | 结果 |
|---|---|---|---|
| 1 | 官方 `pcbnew` 生成 PCB | 创建 30×20 板框、2 个 0603 电阻、3 个网络、1 条走线，`SaveBoard` | **通过**；`kicad-cli pcb drc --format json`：**0 violations / 0 unconnected**；SVG 导出成功 |
| 2 | `kicad-cli` 能力边界 | `--help` / 子命令 help | 无 create/generate；有 ERC/DRC/netlist/BOM/Gerber/STEP/ODB++/IPC-2581/import/upgrade/jobset |
| 3 | `kicadts` 原理图 round-trip | 解析 KiCad demo `up-down-c.kicad_sch` → `getString()` | 文件增大 17%，但 `kicad-cli sch erc` 结果与原文件**完全一致**（7 条：1 error + 6 warning） |
| 4 | `kicadts` 原理图改值 | `rectifier.kicad_sch` R1 `1k` → `2.2k` | **通过**；导出网表出现 `<value>2.2k</value>`；ERC 语义一致（6 条库缺失 warning 因脱离工程目录） |
| 5 | `kicadts` PCB round-trip | 解析 `microwave.kicad_pcb` → `getString()` | **失败**；`kicad-cli` 报“电路板加载失败：应为 'symbol'”，输出把 `(generator "pcbnew")`/`(generator_version "9.0")` 写成未加引号的 token |
| 6 | IPC 版本边界 | 官方 dev-docs | KiCad 9/10 仅 GUI；KiCad 11 才有无头 `api-server`、原理图 API；SWIG 计划 11 移除 |
| 7 | `pcbnew` 布线接口 | `dir(pcbnew)` | `ExportSpecctraDSN` / `ImportSpecctraSES` 存在，可接 Freerouting |

### A.3 结论

- **PCB 生成用官方 `pcbnew` 是当前最稳的路径**；POC 已证明“脚本建板 → DRC 0”。
- **原理图已实测 `kicadts` 的解析/改值/输出可用**，但必须用 `kicad-cli` 做最终裁决；`kicadts` 的 PCB 序列化在 0.0.x 不可用于生产。
- `kicad-sch-api` 的 10 兼容性仍需 P0 首日验证（本次因网络/依赖安装未完成，未做生成实测）。
- **不要押注“KiCad 10 无头 IPC”**；现在没有，KiCad 11 才有。

### A.4 复现命令（节选）

> 以下为本次 POC 的临时脚本调用方式；脚本未入库，仅示意参数与命令。

```powershell
# 1) pcbnew 建板
& 'F:\KiCad\bin\python.exe' .\gen_pcb.py

# 2) DRC
& 'F:\KiCad\bin\kicad-cli.exe' pcb drc --format json `
  -o .\poc-drc.json .\poc-board.kicad_pcb

# 3) kicadts round-trip（Node）
node .\roundtrip.mjs sch <in.kicad_sch> <out.kicad_sch>
node .\roundtrip.mjs pcb <in.kicad_pcb> <out.kicad_pcb>

# 4) ERC / 网表
& 'F:\KiCad\bin\kicad-cli.exe' sch erc --format json -o erc.json <in.kicad_sch>
& 'F:\KiCad\bin\kicad-cli.exe' sch export netlist --format kicadxml -o net.xml <in.kicad_sch>
```

---

## 附录 B：IR 最小示例（可直接用于 P0）

```json
{
  "schema": "kicad.ir/v1",
  "project": { "name": "poc_ldo", "version": "0.1.0", "kicad": "10.0", "layers": 2 },
  "components": [
    { "ref": "R1", "lib_id": "Device:R", "value": "10k",
      "footprint": "Resistor_SMD:R_0603_1608Metric" },
    { "ref": "C1", "lib_id": "Device:C", "value": "1uF",
      "footprint": "Capacitor_SMD:C_0603_1608Metric" }
  ],
  "nets": [
    { "name": "VIN", "class": "power" },
    { "name": "VOUT", "class": "power" },
    { "name": "GND", "class": "ground" }
  ],
  "connections": [
    { "net": "VIN", "pins": ["R1.1"] },
    { "net": "VOUT", "pins": ["R1.2", "C1.1"] },
    { "net": "GND", "pins": ["C1.2"] }
  ],
  "constraints": { "board": { "width": 30, "height": 20 }, "min_track": 0.2 },
  "routing": { "mode": "none" }
}
```

---

## 附录 C：参考

**KiCad 官方**

- CLI 参考（10.0）：https://docs.kicad.org/10.0/zh/cli/cli.html
- IPC API（9/10 仅 GUI；11 无头）：https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/index.html
- PCB Python Bindings（计划 11 移除）：https://dev-docs.kicad.org/en/apis-and-binding/pcbnew/index.html
- 文件格式：https://dev-docs.kicad.org/en/file-formats/
- HTTP Libraries（可选，中心器件库）：https://dev-docs.kicad.org/en/apis-and-binding/http-libraries/index.html

**开源库/工具**

- `kicad-sch-api`（MIT）：https://github.com/circuit-synth/kicad-sch-api
- `kicadts`（MIT）：https://github.com/tscircuit/kicadts
- `circuit-json-to-kicad`（MIT）：https://github.com/tscircuit/circuit-json-to-kicad
- `kiutils`（GPLv3）：https://github.com/mvnmgrx/kiutils
- `atopile`（MIT）：https://github.com/atopile/atopile ｜ https://docs.atopile.io
- `circuit-synth`：https://github.com/circuit-synth/circuit-synth
- `SKiDL`（MIT）：https://github.com/devbisme/skidl
- `kicad-python`（IPC 绑定）：https://gitlab.com/kicad/code/kicad-python
- `Freerouting`（GPL-3.0）：https://github.com/freerouting/freerouting
- `KiKit`（MIT，拼板/自动化）：https://github.com/yaqwsx/KiKit

**实践文章**

- 用 IPC API 在 CI 里跑 KiCad（xvfb 方案与限制）：https://adamws.github.io/using-the-new-kicad-ipc-api-in-a-ci-environment/

**商业/云**

- 华秋 EDA：https://gen.eda.cn
- JITX：https://www.jitx.com
- Flux：https://www.flux.ai
