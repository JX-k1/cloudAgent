# tscircuit + kicad-mcp 方案评估

> 评估对象：**tscircuit 定义/迭代电路 → 导出 KiCad 项目/库 → kicad-mcp 让 AI 做最终布局微调/制造文件**
> 对比基线：[kicad-backend-driven-plan.md](../kicad-backend-driven-plan.md)（IR + KiCad 官方工具链后端）
> 日期：2026-11-20 ｜ 环境：KiCad 10.0.8 ｜ `circuit-json-to-kicad` 0.0.252
> 选型更新：已确定使用 **mixelpixx/KiCAD-MCP-Server v2.9.0**；headless SWIG POC 与接入计划见 [mixelpixx-kicad-integration-p0.md](../mixelpixx-kicad-integration-p0.md)。

---

## 0. 结论

**这套方案适合做“绿色项目”的快速 P0，不适合作为通用 KiCad 后端。**

| 判断 | 说明 |
|---|---|
| **可行** | tscircuit 的 TSX/Circuit JSON 很适合 LLM 迭代；导出 KiCad 工程/库有官方 CLI 支持；kicad-mcp 能提供丰富的读写/DRC/制造工具 |
| **快** | 复用现有 tscircuit 工作台，2–3 周可做出“自然语言 → TSX → KiCad 工程 → 局部调整 → Gerber”的演示 |
| **但不干净** | 实测 3 个官方测试电路导出后：ERC 12/14/92 条（其中 error 5/12/17），DRC error 0/7/0，原理图一致性 8/17/37 条（含 `net_conflict`） |
| **且有断层** | TSX 是逻辑源，KiCad 是布局产物；AI 在 KiCad 里的布局微调，下一次重新导出会被覆盖。没有“布局 overlay / 回写策略”，迭代闭环不成立 |
| **建议** | **tscircuit 当逻辑前端，mixelpixx 当 KiCad 工具层（本地/容器均可），中间补“导出验收门 + 布局 overlay”；后端仍用 IR/官方工具链做权威校验与制造** |

一句话：**这不是“替代”现有后端方案，而是给它加一个更快的绿色项目入口。**

---

## 1. 方案拆解

### 1.1 三段链路

```text
① tscircuit 定义/迭代
   TSX / Circuit JSON
   → 浏览器预览、DRC、autoroute、BOM
        ↓
② 导出 KiCad 项目/库
   tsci export -f kicad_zip / kicad-library
   → .kicad_pro / .kicad_sch / .kicad_pcb / .kicad_sym / .kicad_mod
        ↓
③ kicad-mcp 做最终布局微调 / 制造文件
   AI 读写 PCB/原理图、跑 ERC/DRC、移动器件、改线、导出 Gerber/STEP
```

### 1.2 “kicad-mcp”不是单一产品

这个名字至少对应四个项目，能力/许可差别很大：

| 项目 | 能力 | 许可 | 对这套方案的含义 |
|---|---|---|---|
| [`lamaalrajih/kicad-mcp`](https://github.com/lamaalrajih/kicad-mcp)（537★） | 项目列表、网表、BOM、DRC、预览、电路模式识别；**只读分析** | MIT | README 把“制造文件生成”列为 **Future Development Ideas**，目前不能承担第③段 |
| [`mixelpixx/KiCAD-MCP-Server`](https://github.com/mixelpixx/KiCAD-MCP-Server)（3.4k★） | 250+ 工具：原理图/PCB 读写、ERC/DRC、Freerouting、Gerber/STEP/BOM、JLCPCB；SWIG + 实验 IPC | MIT | **已选**；SWIG 文件后端可无头运行，POC 通过；仍需自建队列/隔离/白名单 |
| [`Huaqiu-Electronics/kicad-mcp`](https://github.com/Huaqiu-Electronics/kicad-mcp)（26★） | 薄 IPC 封装，`--editor-type schematic/pcb/symbol/footprint`；要求 KiCad 已运行 | MIT | KiCad 9/10 的 IPC **没有 plot/export**，制造文件仍要另调 `kicad-cli` |
| [`oaslananka/kicad-mcp-pro`](https://github.com/oaslananka/kicad-mcp-pro)（228★） | 读写、ERC/DRC、DFM、制造导出、只读/写入分级、人工放行 | **AGPL-3.0** | 安全设计较好，但 AGPL 对商业 SaaS 是硬约束；需法务/商业许可 |

**选型结论：使用 `mixelpixx/KiCAD-MCP-Server` v2.9.0。** 其余项目的差异如下，供备选/对照：
- 如果是 `lamaalrajih/kicad-mcp`：第③段的“制造文件生成”目前没有；
- 如果是华秋版：只能走 IPC，KiCad 10 下不能导出制造文件；
- 如果是 `mixelpixx`：**已选**；SWIG 文件后端可无头运行，但仍不是任务引擎/多租户后端；
- 如果是 `kicad-mcp-pro`：能力/安全较好，但 AGPL 需要单独决策。

> 下面的评估以**能力最全的 `mixelpixx/KiCAD-MCP-Server`** 为主；其他版本的差异已在表中标注。

### 1.3 这套方案真正的价值

- **逻辑表达是代码**：TSX 可 diff、可 review、可参数化、可被 LLM 读写；
- **迭代快**：浏览器里就能看原理图/PCB/DRC/BOM；
- **边界干净**：导出的是标准 KiCad 文件，用户不被锁死；
- **不重复造工具**：kicad-mcp 已经把“读 DRC、移器件、加过孔、导 Gerber”包装成 MCP 工具，省掉大量工具开发。

这些都是我的 IR 后端方案在 P0 阶段比较弱的地方。

---

## 2. 实测：导出的 KiCad 工程“干净”吗？

### 2.1 方法

- 用 `circuit-json-to-kicad` 0.0.252 直接跑仓库自带的 3 个测试电路：
  - `simple-circuit.json`（42 个元素）
  - `usb.json`（104 个元素）
  - `555-timer-circuit.json`（275 个元素）
- 生成 `.kicad_sch/.kicad_pcb/.kicad_pro`；
- 用 KiCad 10.0.8 的 `kicad-cli sch erc --format json`、`kicad-cli pcb drc --format json --severity-all --schematic-parity` 校验。

> 注意：这些是 converter 仓库的测试资产，其中一部分可能用于复现已知问题，不能代表所有设计；但足以说明“导出即可用”不成立。另：本次直接调用 converter，未走 `tsci export -f kicad_zip` 的完整打包，后者可能附带库表。

### 2.2 结果

| 电路 | 元素 | ERC 总数 | ERC error | ERC warning | DRC error | DRC warning | 原理图一致性 |
|---|---:|---:|---:|---:|---:|---:|---:|
| simple | 42 | 12 | **5**（4 pin_not_connected + 1 wire_dangling） | 7 | 0 | 4 | **8**（4 net_conflict） |
| usb | 104 | 14 | **12**（pin_not_connected） | 2 | **7**（4 clearance + 3 solder_mask_bridge） | 7 | **17**（12 net_conflict） |
| 555 timer | 275 | 92 | **17**（15 pin_not_connected + 2 power_pin_not_driven） | 75（55 off-grid） | 0 | 15 | **37**（18 net_conflict） |

### 2.3 这些数字说明什么

1. **ERC 不是“少量警告”**：simple 有 5 个 error，USB 有 12 个，555 有 17 个。主要类型：
   - `pin_not_connected`：未用引脚没有 no-connect；
   - `wire_dangling` / `unconnected_wire_endpoint`：导线端点没落到引脚；
   - `power_pin_not_driven`：电源输入没有 PWR_FLAG/驱动；
   - `endpoint_off_grid`：555 有 55 条，对应 converter 的坐标取整问题（issue #921）。
2. **DRC 不是“零错误”**：USB 有 4 个 `clearance`、3 个 `solder_mask_bridge` **error**，直接阻断制造；simple/555 虽然 0 error，但有 `lib_footprint_issues`、`text_height` 等 warning。
3. **原理图/PCB 一致性有 net_conflict**：simple 4 条、USB 12 条、555 18 条，说明 PCB 的网络与原理图导出的网络不一致。这类问题 AI 在布局阶段“挪器件”是修不好的，必须回到逻辑/导出层。
4. **库表缺失**：PCB 里的封装引用 `tscircuit:resistor_0402` 等库，但直接导出没有 `fp-lib-table`/`.pretty`；KiCad 仍能显示内嵌封装，但 DRC 会报 `lib_footprint_issues`，后续编辑/复用也不干净。
5. **格式是 KiCad 9**：sch `(version 20250114)`、pcb `(version 20241229)`，KiCad 10 能打开，但应统一 `kicad-cli sch/pcb upgrade` 归一，避免 9/10 混合。

### 2.4 结论

> **tscircuit 导出的是“可打开的草稿”，不是“可交给 AI 做最终布局的干净工程”。**

如果跳过验收门，直接让 kicad-mcp 在 USB/555 这种工程上“微调布局”，AI 会在一个有 ERC error、net conflict、clearance error 的基线上工作，越调越乱，而且很难判断是导出问题还是布局问题。

### 2.5 mixelpixx 侧补充实测

- v2.9.0 在 **SWIG 文件后端 + 无 GUI** 下启动成功，暴露 250 个工具；
- `open_project`、`get_component_list`、`run_erc`、`run_drc`、`export_gerbers`、`move_component`、`save_board`、`get_board_2d_view`、`lint_offgrid` 均通过；
- 对 tscircuit 导出工程，mixelpixx 的 ERC（12 条 / 5 error）与 DRC（12 条 / 0 error）与 `kicad-cli` 一致；
- 但一次 `move_component` +2 mm 就让干净 demo 板新增 **5 个 DRC error**（1 short、1 clearance、2 mask bridge、1 unconnected）——逐 op DRC 门禁是硬要求；
- 中文 Windows 需要 `PYTHONUTF8=1`，否则 Python 子进程读 kicad-cli 输出会报 GBK `UnicodeDecodeError`；
- `refill_zones` 在 SWIG 下有 segfault 风险，灌铜改用 `kicad-cli pcb drc --refill-zones --save-board`。

详细记录见 [mixelpixx-kicad-integration-p0.md](../mixelpixx-kicad-integration-p0.md)。

---

## 3. 与“IR + 官方工具链后端”方案对比

| 维度 | tscircuit + kicad-mcp | IR + `pcbnew`/`kicad-cli` 后端（我的方案） |
|---|---|---|
| **逻辑表达** | TSX，LLM/人类都易读；参数化、复用强 | JSON IR + 模块库；LLM 只能选模块/填参数，表达力弱一些，但更受控 |
| **绿色项目速度** | **快**：2–3 周可出演示 | 慢：P0 2 周 + P1 3 周才有模块化生成 |
| **存量 KiCad 工程** | **弱**：tscircuit 目前不能完整导入 `.kicad_pro/.kicad_sch`；只能导入 `.kicad_pcb` 作 subcircuit、单个 `.kicad_sym/.kicad_mod` | **强**：span-preserving 补丁 + pcbnew 编辑，支持真实工程 |
| **导出干净度** | **弱**：实测 ERC/DRC/parity 均有问题；converter 0.0.x，264 个 open issues | 中：由自己的 emitter 控制，但原理图仍需 P0 验证 `kicad-sch-api` |
| **布局/布线** | tscircuit 自带 autorouter，简单 2 层板快；复杂板弱 | pcbnew 布局 + Freerouting，复杂板可控；但需自己实现 placement |
| **校验闭环** | tscircuit checks + kicad-mcp DRC；**没有网表等价硬门** | 六道门：schema → parse → netlist 等价 → ERC → DRC/parity → 产物 |
| **可复现** | 依赖 tscircuit core + converter + MCP + KiCad 四层版本；AI 直接改文件 | 依赖 IR + 固定 worker 镜像；改动可回放、可 diff |
| **多租户/队列** | MCP 是本地单用户工具，不是任务引擎 | 独立 worker + Redis 队列 + 多租户隔离 |
| **布局迭代闭环** | **缺**：重新导出会覆盖 KiCad 里的 AI 调整 | 也缺，但可设计 layout overlay；架构上更容易加 |
| **许可** | tscircuit MIT；mixelpixx MIT；pro AGPL；华秋 MIT | KiCad/pcbnew/kicad-cli GPLv3（进程隔离）；自研代码可控 |
| **首版周期** | **2–3 周** | **10–12 周** |
| **长期维护** | converter 迭代快、breaking 多；MCP 正向商业版迁移 | 自研代码多，但边界清晰、可控 |

### 3.1 结论

- **在“绿色项目 + 简单 2 层数字板 + 快速演示”上，你的方案优于我的 P0。**
- **在“存量工程 + 复杂板 + 批量/多租户 + 可复现交付”上，我的方案更合适。**
- 两者不是二选一：**tscircuit 可以作为我方案里 C2 的前端**，mixelpixx 可以作为本地/容器的 KiCad 工具层。

---

## 4. 优点（值得吸收）

1. **LLM 友好的逻辑层**：TSX 比 s-expression/JSON IR 更接近模型训练分布，生成/修改成功率高。
2. **已有投资复用**：项目里已经有 `circuit-json-to-kicad`、`circuit-json`、`@tscircuit/checks`，改造成本低。
3. **即时反馈**：浏览器原理图/PCB/DRC/BOM/3D，比“后端排队编译”体验好。
4. **MCP 工具面丰富**：不用为“读 DRC、移器件、加过孔、导 Gerber”逐个造工具；mixelpixx 的 250+ 工具覆盖很全。
5. **标准文件边界**：导出的是 KiCad 原生文件，用户可以拿走继续编辑，不被平台锁死。
6. **制造链路现成**：Freerouting、Gerber/STEP/BOM/位置文件都有现成工具；华秋/JLCPCB 器件搜索也能接。

---

## 5. 缺点与风险

### 5.1 语义断层：TSX 与 KiCad 谁是真相源？

这是**最严重**的问题，比导出 bug 更根本。

```text
TSX（逻辑源）
  → 导出 KiCad（布局产物）
  → AI 在 KiCad 里挪器件/改线/加测试点
  → 用户改了一个参数，重新导出
  → AI/人工的布局改动全部丢失
```

目前 tscircuit **不能完整导入** `.kicad_pro/.kicad_sch` 工程（官方文档：KiCad 导入还在建设中；只能导入 `.kicad_pcb` 作为 subcircuit、单个符号/封装）。所以：

- 要么 **TSX 永远是逻辑源**，KiCad 布局是一次性的，每次导出重来；
- 要么 **导出后 KiCad 成为真相源**，TSX 冻结，不再重新生成；
- 要么做 **layout overlay**：把布局/布线/约束作为独立层，按稳定 ref/net 重新应用。

没有这个策略，“迭代电路逻辑”和“最终布局微调”会互相打架。

### 5.2 导出保真度不够

- `circuit-json-to-kicad` 0.0.280（项目里 0.0.252），**260+ 个 open issue/PR**；
- 已知问题包括：覆铜被导成“每个三角形一个岛”（#933）、DNP 丢失（#941）、桥接焊盘被导成无网络走线（#932）、底层封装属性放错层（#934）、坐标未取整（#921）、KiCad 9 格式兼容（#922）；
- 实测 ERC/DRC/parity 数字见第 2 节；
- 对复杂板（多层、阻抗、差分、覆铜、keepout、变体）覆盖不足。

### 5.3 kicad-mcp 不是“设计内核”

- 它是 **Agent 工具层**：把 KiCad 的 Python/IPC/CLI 包成 MCP 工具；
- **不提供**：布局引擎、约束求解、网表等价、版本化编译、队列/多租户；
- **写入是自由格式**：AI 可以移动任意器件/走线，缺少“语义 op + 约束 + 审批”的强约束；
- **本地桌面导向**：mixelpixx 需要 KiCad + Python；但 SWIG 文件后端**可以无头容器化**（POC 已证实），只是队列/隔离/多租户仍要自己包；
- **版本风险**：SWIG 在 KiCad 11 计划移除；mixelpixx 已衍生出闭源商业版 Konnect-EDA，长期维护重心存在不确定性；
- **许可风险**：kicad-mcp-pro 是 AGPL-3.0，商业 SaaS 需法务/商业许可；华秋版是薄 IPC，KiCad 10 下不能导出制造文件；lamaalrajih 版只读。

### 5.4 制造文件不应依赖 MCP 包装

- `kicad-cli` 才是权威导出引擎；
- MCP 的 `export_gerber` 等工具只是包装，历史上还出现过“报告成功但没写文件”的 bug（mixelpixx changelog 有修）；
- 生产链路应直接调用固定版本 `kicad-cli`，用 manifest/哈希/回读校验；MCP 只负责触发和解释。

### 5.5 版本矩阵变长

tscircuit core + `circuit-json-to-kicad` + kicad-mcp + KiCad + Node/Python，五层版本。任何一层升级都可能改变导出结果；没有 golden corpus 就会“今天能开、明天打不开”。

### 5.6 存量工程仍然无解

客户拿来的 `.kicad_pro` 工程，tscircuit 不能完整导入；kicad-mcp 只能在 KiCad 里局部改。**“从需求生成”与“改已有工程”是两条不同的产品线**，这套方案只覆盖前者。

---

## 6. 改进建议

### P0：在让 AI 碰布局之前，先加“导出验收门”（1–2 周）

1. **明确 kicad-mcp 选型**：已选定 `mixelpixx` v2.9.0；POC 通过，接入计划见 [mixelpixx-kicad-integration-p0.md](../mixelpixx-kicad-integration-p0.md)。
2. **导出后强制四道检查**：
   - **G1 可解析**：`kicad-cli sch export netlist` / `pcb drc` 退出码 0；
   - **G2 网表等价**：Circuit JSON 的连接关系 vs KiCad 导出网表，按 pin-set 比较（不是只看 DRC）；
   - **G3 ERC**：error=0；`pin_not_connected` 必须有 no-connect，电源必须有 PWR_FLAG；
   - **G4 DRC + parity**：error=0；`net_conflict=0`；`clearance`/`solder_mask_bridge` 必须修。
3. **归一化工程**：
   - `kicad-cli sch upgrade` / `pcb upgrade` 统一到 KiCad 10；
   - 生成 `sym-lib-table` / `fp-lib-table`，附带 `tscircuit` 符号/封装库；
   - 嵌入 `lib_symbols`；封装不要只留 `tscircuit:xxx` 引用；
   - 补齐 `.kicad_pro` 的网络类/规则/层叠。
4. **修 off-grid 与 no-connect**：
   - 导出前/后把坐标 snap 到 1.27 mm（或 0.635 mm）栅格；
   - 未用引脚自动加 no-connect；电源输入加 PWR_FLAG；
   - 这两类问题不修，AI 布局阶段会被 ERC 噪音淹没。
5. **把“导出失败”当一等公民**：给用户显示 G1–G4 的具体 violations，支持“回到 TSX 修”或“确定性后处理”，不要让 AI 在脏工程上继续。

### P1：定义“布局 overlay / 回写策略”（1–2 周）

三选一，必须明确写进产品：

| 策略 | 做法 | 适用 |
|---|---|---|
| **A. TSX 为唯一真相** | KiCad 布局是一次性产物；每次重导出重布局；布局改动不保留 | 简单板、快速迭代 |
| **B. KiCad 为最终真相** | 导出后冻结 TSX；后续只在 KiCad 改；新需求新建版本 | 接近生产的板 |
| **C. Layout overlay（推荐）** | 布局/布线/约束存为独立 overlay，按 `ref`/`net`/`uuid` 重放到新导出上 | 需要持续迭代 + 保留布局 |

Overlay 最小字段：

```json
{
  "baseExport": "sha256:...",
  "placements": [{ "ref": "U1", "x": 32.5, "y": 18.0, "rot": 90, "layer": "top" }],
  "routes": [{ "net": "USB_D+", "layer": "F.Cu", "width": 0.2, "points": [[1,2],[3,4]] }],
  "constraints": { "keepouts": [], "netclasses": {} },
  "provenance": { "source": "ai|human", "jobId": "...", "timestamp": "..." }
}
```

### P2：把 MCP 关进笼子

1. **默认只读/制造模式**：mixelpixx 支持 `readonly` / `manufacturing` 运行模式；先只读分析 + 导出，确认稳定后再开写。
2. **写入只走语义 op**：`move_footprint`、`add_via`、`set_track_width`，不要 `write_file`/任意 s-expr 编辑；每个 op 前 dry-run、后 DRC。
3. **一次一个 writer**：工程锁 + revision hash；AI/人工/后台不能同时写。
4. **审批 + 备份**：写前备份，写后 diff + DRC；不可逆操作（删除、批量替换）必须人工确认。
5. **MCP 进程隔离**：每 job 独立 workspace/进程，限制文件系统、网络、超时；不要让 MCP 直接接触用户主目录。
6. **制造直连 `kicad-cli`**：固定版本 + `jobset` + 回读校验；MCP 只做“触发/解释”。

### P3：版本与质量工程

1. **锁版本**：tscircuit core、`circuit-json-to-kicad`、kicad-mcp、KiCad 全部 pin；Job 记录 `tool_versions`；
2. **Golden corpus**：至少 10 个电路（LDO/USB/555/MCU/传感器/电源），每次升级跑导出门禁；
3. **导出回归**：记录 ERC/DRC/parity 基线，任何一项变差就阻断升级；
4. **安全**：MCP 工具输出可能含 prompt injection；AI 读到的是不可信数据；写入必须审批；
5. **许可**：AGPL 的 `kicad-mcp-pro` 先做法务评估，未通过不采用；mixelpixx 的 MIT 可用，但关注 Konnect-EDA 的维护重心变化。

### P4：存量工程单独做

不要指望 tscircuit 覆盖存量工程。存量工程继续走我的 IR/span-patch + pcbnew 路线，或者只把 kicad-mcp 当“本地修改器”。两条产品线分开命名、分开验收。

---

## 7. 推荐的落地形态

```text
┌────────────────────────────────────────────────────────────┐
│ ① 逻辑层：tscircuit（TSX / Circuit JSON）                   │
│    - 绿色项目、参数化、浏览器预览、autoroute（简单板）       │
└───────────────────────────┬────────────────────────────────┘
                            │ tsci export / circuit-json-to-kicad
┌───────────────────────────▼────────────────────────────────┐
│ ② 导出验收门（后端 Node/Python，不是 MCP）                  │
│    G1 可解析 → G2 网表等价 → G3 ERC → G4 DRC/parity         │
│    归一化：upgrade / lib tables / embed symbols / grid      │
│    失败：回到 TSX 或确定性后处理；不进入布局                 │
└───────────────────────────┬────────────────────────────────┘
                            │ 干净 KiCad 工程
┌───────────────────────────▼────────────────────────────────┐
│ ③ 布局层                                                   │
│    - 简单板：tscircuit autorouter                           │
│    - 复杂板：pcbnew 布局 + Freerouting                      │
│    - AI 微调：mixelpixx（只读/语义 op/DRC/审批）             │
└───────────────────────────┬────────────────────────────────┘
                            │
┌───────────────────────────▼────────────────────────────────┐
│ ④ 制造与回写                                                │
│    - kicad-cli 直出 Gerber/STEP/BOM/CPL（固定版本）          │
│    - layout overlay 持久化，下一次导出重放                   │
│    - 人工签收；云端不是设计真相                              │
└────────────────────────────────────────────────────────────┘
```

**角色分工**

| 层 | 角色 | 是否核心 |
|---|---|---|
| tscircuit | 绿色项目逻辑前端、快速草稿 | 是（C2 前端） |
| 导出验收门 | 网表/ERC/DRC/库归一化 | **是（关键新增）** |
| mixelpixx | KiCad 工具层（本地/容器）、局部微调、制造触发 | 可选（体验层） |
| `kicad-cli` | 权威校验与制造产物 | **是** |
| IR 后端 | 存量工程、复杂板、批量/多租户 | **是（长期主线）** |

**分期**

| 阶段 | 周期 | 内容 | 退出标准 |
|---|---|---|---|
| A | 1–2 周 | 导出验收门 + 归一化 + 3 个 golden | 3 个电路 G2 100%、ERC error=0、net_conflict=0 |
| B | 2–3 周 | 只读 MCP + 布局建议 + overlay v0 | AI 不改文件也能给出可执行布局建议 |
| C | 2–3 周 | MCP 写入（语义 op）+ DRC + 备份 | 20 次写入零损坏、可回滚 |
| D | 2–4 周 | 复杂板 pcbnew/Freerouting + 制造直连 | DRC error=0、Gerber/STEP 可回读 |

---

## 8. 最终判断

| 问题 | 回答 |
|---|---|
| 这套方案能跑通吗？ | **能**，作为绿色项目 P0；2–3 周可演示 |
| 能直接当生产后端吗？ | **不能**：导出不干净、无网表硬门、无布局回写策略、MCP 非多租户 |
| 应该放弃我的 IR 方案吗？ | **不应该**：存量工程、复杂板、批量/可复现仍需要 IR + 官方工具链 |
| 最好的组合是什么？ | **tscircuit 前端 + 导出验收门 + mixelpixx 工具层 + kicad-cli/pcbnew 后端** |
| 最先做什么？ | **导出验收门**：G1–G4 + 库归一化 + golden corpus；在它通过前，不让 AI 碰布局 |

---

## 附录：实测命令

```powershell
# 1) 下载 converter 仓库的测试电路（GitHub API，避免 raw 域名问题）
#    tests/assets/simple-circuit.json

# 2) 直接转换
node export.mjs simple-circuit.json .\out\simple
#    → simple.kicad_sch / simple.kicad_pcb / simple.kicad_pro

# 3) 校验
& 'F:\KiCad\bin\kicad-cli.exe' sch erc --format json -o simple-erc.json .\out\simple.kicad_sch
& 'F:\KiCad\bin\kicad-cli.exe' sch export netlist --format kicadxml -o simple-net.xml .\out\simple.kicad_sch
& 'F:\KiCad\bin\kicad-cli.exe' pcb drc --format json --severity-all --schematic-parity `
    -o simple-drc.json .\out\simple.kicad_pcb

# 4) 归一化（建议加到导出后处理）
& 'F:\KiCad\bin\kicad-cli.exe' sch upgrade .\out\simple.kicad_sch
& 'F:\KiCad\bin\kicad-cli.exe' pcb upgrade .\out\simple.kicad_pcb
```

## 参考

- tscircuit 导出格式（含 `kicad_sch`/`kicad_pcb`/`kicad_zip`/`kicad-library`）：https://docs.tscircuit.com/command-line/tsci-export
- tscircuit 从 KiCad 导入的限制：https://docs.tscircuit.com/guides/importing-modules-and-chips/importing-from-kicad
- `circuit-json-to-kicad`：https://github.com/tscircuit/circuit-json-to-kicad
- `mixelpixx/KiCAD-MCP-Server`：https://github.com/mixelpixx/KiCAD-MCP-Server
- `lamaalrajih/kicad-mcp`（只读）：https://github.com/lamaalrajih/kicad-mcp
- `Huaqiu-Electronics/kicad-mcp`（IPC）：https://github.com/Huaqiu-Electronics/kicad-mcp
- `oaslananka/kicad-mcp-pro`（AGPL）：https://github.com/oaslananka/kicad-mcp-pro
- KiCad IPC 9/10 仅 GUI、11 无头：https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/index.html
- `kicad-cli` 10：https://docs.kicad.org/10.0/zh/cli/cli.html
