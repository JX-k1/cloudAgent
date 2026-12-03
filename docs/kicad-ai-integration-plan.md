# KiCad "AI 画图"实现拆解与 Cloud Agent 本地优先接入方案

> 版本：**v2.0** ｜ 日期：2026-11-06 ｜ 适用范围：Cloud Agent（cloudAgent）硬件设计方向
> 分析对象：华秋 KiCad 发行版 10.0.7-2（KiCad 10.0.7 + DSH 0.2.1-rc.2）

## 0. 决策记录与结论

### 0.1 本版锁定的三个决策

| # | 决策 | 对方案的直接影响 |
|---|---|---|
| D-1 | **产品定位：本地 KiCad 工程** | KiCad 桌面成为权威源；**连接器**成为主通道；服务端不做"以文件为中心"的重服务，只做编排、协作与校验 |
| D-2 | **允许接入华秋云** | 器件搜索、符号/封装生成、原理图生成、报价可直接复用，**砍掉自研封装生成与云端画图引擎**；用适配层隔离依赖 |
| D-3 | **没有专职硬件验收人** | 产品必须"可自动验证"：能力分级发布、ERC/DRC 硬门禁、每步可回滚、生成物强制标注草稿；**禁止承诺电气正确**；引入里程碑外部评审 |

### 0.2 结论

1. **KiCad 上游没有内置 AI**。能"AI 画图"的是华秋发行版：KiCad 提供宿主与工程，DSH 提供 Agent 运行时与插件，`gen.eda.cn` / `componentV2` 提供云能力。我们不需要复刻 DSH，只需要复刻它的**分工方式**。
2. **"AI 画图"= 模型规划 + 确定性执行 + 权威校验 + 人工确认**。模型不直接写 s-expression；PCB 改动由 IPC 原子工具执行；原理图由构建脚本/云端生成；ERC/DRC 由 KiCad 裁决。
3. 本地优先后，架构重心从"服务端文档服务"移到"**桌面连接器 + 云端大脑**"：
   - **连接器**：出站 WSS、设备配对、KiCad IPC、本地文件读写、备份/回滚、策略执行；
   - **云端**：鉴权、多租户、Agent 编排、工具代理、审计、配额、协作与分享；
   - **华秋云**：按能力调用，失败可降级，不作为唯一路径。
4. **没有验收人不是"少一道流程"，而是产品约束**：只做能自动检查的事；只放开可回滚的写操作；整页/整板生成永远标"草稿"，且禁止一键下单。详见第 8 章。
5. **排期**：P0–P4 约 **13–14 周**，2 名工程师（1 全栈/桌面 + 1 EDA/工具链）+ 外部硬件顾问 6–9 人日（按里程碑）。首批可用版本（只读 + 检查）约 **5 周**。

![目标架构](kicad-ai-architecture.svg)

---

## 1. 事实核对：这次发布到底是什么

| 层 | 组件 | 说明 |
|---|---|---|
| 上游 | KiCad 10.0.7 | 官方 EDA，GPLv3；本身不含 AI |
| 发行版 | 华秋 KiCad 10.0.7-2 | 基于上游构建，预装插件、中文环境、供应链入口 |
| 智能体运行时 | DSH 0.2.1-rc.2 | DeepSeek Harness，插件化 Agent 宿主（Node + 浏览器双端） |
| 宿主桥接 | hq-edge | 本地运行时，把工程、选中对象、CLI 路径、Python 解释器交给 DSH |
| 插件集 | `dsh-pcb-eda`（MIT） | 认证、产物、器件搜索、符号/封装、原理图生成、KiCad IPC 工具 |
| 云端服务 | `gen.eda.cn`、`wss://www.eda.cn/componentV2/chat`、`kiapi.eda.cn` | 原理图/系统方案生成、符号封装生成、器件搜索 |
| 账号 | eda.cn | 专业智能体与供应链功能需登录；模型 Key 另配 |

> 结论：这是"发行版 + 插件 + 云服务"的产品组合。**升级 KiCad 不会自动获得 AI**，能力必须自己组合出来。

本次 10.0.7-2 新增插件也印证了能力边界：`dsh-eda-selection`（上下文注入）、`dsh-kicad-drc`（`kicad-cli pcb drc`）、`dsh-tool-freerouting`（外挂自动布线）、`dsh-tool-quote`（商城报价）。官方明确"当前没有内置自动布局、自动布线插件"。

---

## 2. 它是怎么实现的：五层拆解

### 2.1 一次"画图"的完整链路

```text
用户在 KiCad 的 AI 面板输入需求
  → hq-edge 提供工程目录、KiCad CLI 路径、器件库路径
  → DSH 组织 systemPrompt（含选中对象、工程信息）+ 可用工具
  → 模型分步调用工具
      ├─ search_hqsch_parts / eda_module_rag_search     找器件与可复用模块
      ├─ get_kicad_component_models / get_kicad_datasheet
      ├─ import_kicad_symbol / import_kicad_component   落到 project/libraries
      ├─ create_kicad_hierarchy / edit_kicad_flat_schematic
      └─ render_kicad_module_preview                    kicad-cli 渲染
  → ERC 检查 / 预览卡片
  → 用户确认 → 保存 / 打包 ZIP
```

关键：**模型每步只做一个小决策，文件写入由工具背后的确定性代码完成。**

### 2.2 宿主与运行时

- AI 面板是内嵌浏览器视图，指向本地 DSH Web 服务；DSH 是 **cordis 插件容器**，profile 由多层插件叠加，插件通过 `cordis.patch.yml` 声明注入 `tools` / `skills` / `webServer` / `jobs`。
- 插件两种形态：**Node-only**（只注册工具，返回 JSON）与 **Dual-face**（Node 注册工具/服务/路由，浏览器注册 React `tool.call.toolview` 卡片）。
- 插件可自带 **skills**：`SKILL.md` + `references/` + `scripts/`，注册时给 `resourceBase`，模型按需读取——把操作规范写成文档给模型看。

### 2.3 "画图"的四条实现路径

#### A. 原理图：规划 + 构建脚本 + 模块复用

不是逐行生成 s-expression，而是：

1. 模型产出设计计划（模块、器件、连接、页面划分）；
2. `create_kicad_hierarchy` / `edit_kicad_flat_schematic` 由确定性构建器按模板生成 `.kicad_sch`；
3. 器件符号/封装从项目库导入，库表用 `${KIPRJMOD}` 相对路径；
4. 复用已验证模块（`eda_module_*`），减少"从零画"；
5. `render_kicad_module_preview` 调 kicad-cli 出预览；
6. `deliveryStatus` 门禁：`ready` 才给正式概览。

> 本质：**LLM 决定"设计什么"，脚本决定"怎么画得合法"**。

#### B. PCB：KiCad IPC + 10 个原子工具

`kicad_ipc_diagnose`、`verify_live`、`create_track`、`create_via`、`create_copper_zone`、`add_footprint_from_template`、`move_rotate_footprint`、`update_selected_track_width`、`refill_zones`、`remove_selected_items`。

值得直接抄的工程约束：

- 统一信封：`{ ok, effect: read|mutate|probe, output | error:{kind,message} }`；
- 错误分类：`FAILED_PRECONDITION`（IPC 不可用，别重试）、`UNAVAILABLE`（KiCad 没开）、`DEADLINE_EXCEEDED`、`INVALID_ARGUMENT`（板子没动）、`INTERNAL`（脚本失败，事务丢弃）；
- mutate 要么提交、要么回滚；
- **KiCad 是唯一真相**，插件不维护第二份板子状态；
- 脚本内置，模型只能调工具，**不能生成 Python 执行**。

#### C. 符号/封装：视觉 + 尺寸确认

图片/Datasheet → 云端 WebSocket → `.kicad_sym` / `.kicad_mod` → 尺寸 `needs_confirmation` → 用户确认 → 再生成。

#### D. 上下文：选中对象 + 工程目录 + skills

`dsh-eda-selection` 注入 `hqEdge` 与 `systemPrompt`；工程目录即工作目录；skills 提供"何时该停、哪些不能猜"。

### 2.4 人工确认点

| 场景 | 形式 | 原因 |
|---|---|---|
| eda.cn 登录 | 内嵌 iframe | 凭据不能由模型代持 |
| 封装尺寸 | 尺寸编辑器 | 猜错代价高 |
| 删除对象 | 显式 `confirm` | 不可逆 |
| 生成结果采用 | 预览 + 下载/重生成 | 设计责任在人 |
| 长任务 | 日志 + 可中断 | 单次 9–12 分钟 |

### 2.5 值得继承的五条设计哲学

1. 规划与几何分离；2. 工具即契约；3. 权威校验在外部（ERC/DRC 用 KiCad）；4. 不可逆操作必须人确认；5. 复用优于生成。

---

## 3. 能力边界（官方口径）

| 能力 | 现状 | 限制 |
|---|---|---|
| 自然语言生成原理图 | 可用 | 层次图组织；需人工检查 |
| 围绕图纸问答/修改 | 可用 | 依赖选中对象与工程上下文 |
| 符号/封装生成 | 可用 | 需尺寸确认；Datasheet 文本可能截断 |
| BOM + 华秋询价 | 可用 | 需登录；价格以服务端为准 |
| PCB 就地编辑 | 可用 | KiCad 9+、开启 API 服务、PCB 编辑器打开 |
| 自动布局/布线 | **无内置** | FreeRouting 为外挂适配器，仅 Windows + KiCad 10 |
| 单次生成耗时 | 9–12 分钟 | 必须作业化 |

定位是"高级设计助手"，不是"一键出板"。本方案的产品预期必须与此一致。

---

## 4. "本地优先"到底改变了什么

### 4.1 三个真相源的划分

| 真相源 | 内容 | 谁能改 |
|---|---|---|
| KiCad 内存状态 | 当前打开工程的实时对象 | 只能通过 IPC（PCB） |
| 本地工程文件 | `.kicad_pro/.kicad_sch/.kicad_pcb` + 库表 | 连接器（带备份） |
| 云端快照 | 可选上传的投影/预览/版本 | 用户显式授权后 |

原则：**云端永远不是设计真相**，最多是"某一刻的快照"。这决定了断网时产品仍应可用（只读 + 本地检查），在线时才有 AI 与协作。

### 4.2 什么能实时改，什么只能离线改

这是本地优先最容易踩坑的地方：

| 对象 | 通道 | 实时性 | 说明 |
|---|---|---|---|
| PCB（器件、走线、过孔、覆铜） | KiCad IPC | **实时** | KiCad 9+ IPC API 覆盖 PCB，事务语义好 |
| 原理图读取 / 放符号 / 标题栏 | KiCad IPC（部分） | **实时** | KiCad 10 的 kipy 已提供 `get_schematic`、`get_items`、`get_netlist`、`place_symbol_from_library`、`set_title_block` |
| 原理图连线 / 批量编辑 | 文件级 | **离线** | IPC 尚未覆盖；走 S1/S2/S3，改前备份 |
| 工程元数据（名称、层叠、规则） | 文件级 | 离线 | 需 KiCad 重载 |
| 库（符号/封装） | 文件级 | 离线 | 可直接写库文件 |
| 检查（ERC/DRC/导出） | kicad-cli | 实时（只读） | 不影响编辑状态 |

因此本方案对原理图采取三种策略，按风险从低到高：

- **S1 批量文本类修改**（改值、改字段、批量重命名网络标签）：工程关闭时改文件，改前备份，改后提示重开；
- **S2 生成新页并追加**（新增功能模块）：生成独立 `.kicad_sch`，用户在 KiCad 里追加为子页，不碰现有页；
- **S3 整份草稿工程**（新项目）：云端/本地生成完整工程，作为新版本导入，原工程不动。

> P0 实测（见 §15）：KiCad 10 的 kipy 已经暴露原理图读取与部分写入接口，S1 因此只作为"批量编辑 + 兼容旧版本"的兜底，不再假设原理图完全离线。

### 4.3 隐私边界（本地优先的核心卖点）

默认策略：

| 数据 | 默认 | 何时上传 |
|---|---|---|
| 项目路径/名称 | 只上报**哈希 + 名称** | 始终可关闭 |
| 工程内容 | **不上传** | 用户对"该项目"授权后 |
| 投影（页/器件/网络/BOM） | 不上传 | 打开项目并授权 |
| 原始文件 | 不上传 | 分享/备份/云端生成时单独确认 |
| 遥测 | 关闭 | 用户开启 |

这条边界既是合规要求，也是与企业客户谈单的差异点。

### 4.4 与"云端生成"的关系

允许接华秋云后，生成能力不必自研：

```text
需求 → 云端生成（华秋 CopilotKit 或本地模板）→ 工程 ZIP
  → 连接器导入为"草稿版本"（不覆盖原工程）
  → 本地 ERC/DRC + 自动体检
  → 用户在 KiCad 中打开检查
```

生成是"**导入草稿**"，不是"在线画板"。

---

## 5. 目标架构

### 5.1 分层

```text
本地（用户电脑）                         云端（Cloud Agent）
┌─────────────────────────────┐        ┌──────────────────────────────┐
│ 浏览器 Web 工作台            │◀──────▶│ 接入层：WSS 网关 / HTTPS API  │
│  对话 · 预览 · 确认 · 版本   │  HTTPS │ 编排层：Agent 工具循环        │
├─────────────────────────────┤        │ 治理层：权限 · 审计 · 配额    │
│ KiCad 10 桌面  ◀── IPC ──┐  │        │ 协作层：快照 · 分享 · 评论    │
│  工程文件 / 库           │  │        └──────────┬───────────────────┘
│                          ▼  │                   │
│ 连接器：IPC 客户端 · kicad-cli│                   ▼
│  文件读写 · 备份/回滚 · 策略 │        ┌──────────────────────────────┐
└─────────────────────────────┘        │ LLM 提供方（OpenAI 兼容）     │
                                       │ 华秋云（器件/符号/生成/报价） │
                                       │ 可选：kicad-cli 容器（分享）  │
                                       └──────────────────────────────┘
```

### 5.2 组件职责

| 组件 | 职责 | 不做什么 |
|---|---|---|
| 连接器（桌面） | 设备配对、IPC、文件读写、Ops 执行、备份/回滚、本地检查、策略 | 不存模型 Key、不做推理、不上传未授权文件 |
| 云端 Agent | 鉴权、多租户、会话、工具代理、审计、配额、快照/分享 | 不直接访问用户磁盘 |
| 华秋适配层 | 器件搜索、符号/封装、原理图生成、报价、DFM | 不作为唯一依赖，必须可降级 |
| 可选容器 | 分享页渲染、CI 批量检查 | 不参与实时编辑 |

### 5.3 关键设计决策

| # | 决策 | 理由 |
|---|---|---|
| K1 | **Ops 在本地执行，云端只产计划** | 隐私 + 低延迟 + 断网可解释 |
| K2 | **连接器出站连接，不开入站端口** | 穿透 NAT/防火墙，攻击面最小 |
| K3 | **写操作先备份，再执行，再校验** | 无验收人时的唯一兜底 |
| K4 | **ERC/DRC 由 KiCad 裁决** | 不用 LLM 自评 |
| K5 | **生成物一律标"草稿"** | 没有验收人，不能暗示可直接投产 |
| K6 | **云能力适配层 + feature flag + 降级** | 第三方服务随时可能变更 |
| K7 | **默认不上传原始工程** | 信任与合规 |
| K8 | **支持版本只做 KiCad 10（9 尽力）** | 控制测试矩阵 |

### 5.4 三条数据流

**只读问答**：`project.open → 本地解析投影 → 云端存投影 → 模型按需读取 → 回答带对象引用`

**写操作**：`模型提 Ops → 云端校验 schema → 浏览器 diff 确认 → 连接器备份 → 执行（IPC/文件）→ ERC/DRC → 结果回传`

**生成导入**：`需求 → 华秋云生成 ZIP → 连接器解压到新目录 → 本地体检 → 作为草稿版本登记`

---

## 6. 现状与复用

### 6.1 可直接复用

| 能力 | 位置 | 用法 |
|---|---|---|
| 鉴权/用户/多租户 | `src/server/middleware.ts`、`src/db/users.ts` | 直接复用 |
| LLM 工具循环 | `src/server/services/chatService.ts` | 扩展工具与超时 |
| 工具权限/审计 | `src/mcp/policy.ts`、`src/db/toolAudits.ts` | 增加 write/dangerous |
| 模型配置 | `src/db/modelConfigs.ts` | 直接复用 |
| SSE | `src/server/routes/chat.ts`、`frontend/src/api/sse.ts` | 复用事件模型 |
| WS 网关 | `src/ws/server.ts` | **新增 connector 角色**，不复用 Studio 任务语义 |
| 配额/Token | `src/db/hardwareTokenUsage.ts` | 扩展为作业计量 |
| 管理后台 | `frontend/src/views/admin/*` | 增加设备/审计页 |
| KiCad 导出 | `src/hardware/eda/export.ts` | 生成/导入场景复用 |

### 6.2 缺口

| 缺口 | 影响 | 归属阶段 |
|---|---|---|
| 桌面连接器 | 无法触达本地工程 | P0 |
| KiCad IPC 适配 | 无法实时改 PCB | P0/P2 |
| 工程解析（sch/pcb） | 无法理解工程 | P1 |
| 本地 ERC/DRC 封装 | 无法自动校验 | P1 |
| 写操作确认/备份/回滚 | 不敢放开写 | P2 |
| 华秋账号与适配层 | 用不上云能力 | P3 |
| 生成草稿导入 | 无生成能力 | P4 |
| 设备/授权数据模型 | 无法管理连接器 | P0 |

### 6.3 为什么不引入 DSH

DSH 是"单机 Agent 宿主 + 插件生态"，本平台是"多租户 SaaS + 桌面执行端"。引入 DSH 会带来两套运行时、两套前端、两套权限模型。**只借模式**：工具契约、skills 文档、HIT 卡片、错误分类、事务语义。

---

## 7. 华秋云接入设计

### 7.1 可用能力与接口

| 能力 | 接口 | 认证 | 用途 |
|---|---|---|---|
| 器件搜索 | `kiapi.eda.cn`（公开） | 无 | 选型、BOM 补全 |
| 符号/封装生成 | `wss://www.eda.cn/componentV2/chat` | eda.cn 账号 | 图片/Datasheet → 库文件 |
| 原理图/系统方案生成 | `gen.eda.cn/api/copilotkit`（SSE）+ `export-zip` | eda.cn 账号 | 整份草稿工程 |
| 报价 | 华秋商城接口 | 账号 | BOM 询价 |
| DFM | 华秋 DFM 服务 | 待确认 | 生产前检查 |

### 7.2 账号绑定

- 复用其 iframe + `postMessage` 流程（`update_access_token` / `logout` / `close_dialog`，`category: 1` 信封）；
- token 只存服务端，加密（KMS/KEK），按用户隔离；
- 提供"解除绑定"与"仅用公开能力"两种模式；
- 用户未绑定时，工具返回 `needs_auth` 并弹登录卡片，不硬失败。

### 7.3 适配层

```text
src/eda/vendors/huaqiu/
  auth.ts       账号绑定、token 刷新
  parts.ts      器件搜索（公开，可缓存）
  component.ts  符号/封装 WebSocket 客户端
  schematic.ts  CopilotKit SSE + zip 导出
  quote.ts      报价
  types.ts      统一 DTO（与内部模型解耦）
```

规则：**所有第三方 DTO 不进入核心模型**；超时、重试、熔断、降级；错误映射到内部错误码。

### 7.4 上线前置

- 商务：接口稳定性、调用配额、数据使用范围、SLA、是否允许商用；
- 合规：账号体系与用户授权文案；跨境/数据出境评估（若涉及）；
- 技术：接口变更监控 + 契约测试（每日跑一次真实调用）。

---

## 8. 没有验收人，怎么保证不出事

> 这是本方案最重要的章节。没有硬件工程师签字，就不能把"正确性"寄托在模型或流程上，只能寄托在**可自动验证的边界**上。

### 8.1 能力分级发布

| 级别 | 能力 | 风险 | 上线门槛 |
|---|---|---|---|
| T0 | 只读问答、ERC/DRC、BOM、预览 | 低 | ERC/DRC 可用；回答带对象引用 |
| T1 | 可逆批量修改（改值/字段/网络名/线宽/丝印/灌铜） | 中 | 备份 + diff + 一键回滚；回滚演练通过 |
| T2 | 结构性修改（增删器件/连线/布线） | 高 | 逐项确认 + 执行后 ERC/DRC + 备份；灰度 |
| T3 | 生成草稿（整页/整板） | 很高 | 标注"草稿"；禁止下单；强制复核清单 |

**发布规则**：T(n) 未通过自动门禁，不得开放 T(n+1)。T3 永远不作为默认入口。

### 8.2 自动体检清单（每次写操作/生成后必跑）

| # | 检查 | 级别 |
|---|---|---|
| 1 | KiCad ERC（未连接引脚、电源冲突、驱动冲突） | blocker |
| 2 | KiCad DRC（间距、线宽、孔径、铜到边） | blocker |
| 3 | 电源引脚是否都有网络 | blocker |
| 4 | 单引脚网络 / 悬空网络 | blocker |
| 5 | 位号重复或缺失 | blocker |
| 6 | 封装无法解析 / 封装缺失 | blocker |
| 7 | 符号引脚与封装焊盘编号不一致 | blocker |
| 8 | BOM 关键字段缺失（MPN/封装/数量） | warn |
| 9 | 去耦电容与电源引脚距离（启发式） | warn |
| 10 | 网络类覆盖（电源/差分/普通） | warn |
| 11 | 板框闭合、安装孔 | warn |
| 12 | 丝印压焊盘 | info |
| 13 | 测试点覆盖（可选） | info |
| 14 | 差分对等长（若声明） | warn |
| 15 | 层叠/阻抗规则（若声明） | warn |

### 8.3 "置信报告"

每次 AI 动作结束，返回结构化报告：

```json
{
  "checked": ["ERC", "DRC", "power_pins", "footprint_mapping", "bom_completeness"],
  "notChecked": ["电气应力", "EMC", "热设计", "安规", "可制造性细节"],
  "blockers": 0, "warnings": 3,
  "confidence": "medium",
  "humanReview": ["U2 的输入电容布局需目视确认", "R7 阻值按典型应用选型，未按你的供应链核价"],
  "rollback": { "backupId": "bk_...", "expiresAt": "..." }
}
```

### 8.4 外部评审机制（必须预算）

| 里程碑 | 时间 | 评审内容 | 人日 |
|---|---|---|---|
| M1 | P1 结束 | 工具语义、检查规则是否合理 | 3 |
| M2 | P2 结束 | 写操作安全、Ops 语义、回滚设计 | 3 |
| M3 | P4 前 | 生成草稿的可用性与声明 | 2–3 |

- 预算：6–9 人日，约 ¥15k–30k；
- 备选：华秋 FAE/DFM 审核服务（与云接入一起谈，可能置换）；
- 评审人只做"规则与边界"评审，不签每个设计 —— 这正好匹配"无专职验收人"。

### 8.5 明确不做（写进产品与合同）

- 不承诺电气正确、不承诺可生产；
- 不做电源/安规/EMC/高速/射频的自动设计；
- 不自动下单、不自动付款；
- 不隐藏"AI 生成/修改"属性（版本记录可追溯）；
- 不在未备份时执行批量删除/替换。

---

## 9. 实施计划

### P0：连接器打通（2 周）

**目标**：证明"云端能安全地读到一个真实本地工程"。

| 任务 | 产出 |
|---|---|
| 设备配对（6 位码 + 用户确认） | 云端 `eda_devices` + 连接器激活流程 |
| 出站 WSS + 心跳 + 重连 | `connector/src/cloud.ts` |
| KiCad IPC 适配（kipy，走 KiCad 自带 Python） | `connector/src/kicad/ipc.ts` |
| 项目发现与元数据上报（路径哈希） | `project.list` / `project.open` |
| PCB 快照 + 选中对象 | `pcb.state` / `pcb.selection` |
| kicad-cli 调用（DRC/渲染） | `cli.run` |
| 桌面壳与安装包 | Electron + 签名 + 自动更新骨架 |

**验收（自动）**：Win10/11 + KiCad 10 实机；连接 < 3 s；断线重连 < 10 s；越权路径 100% 拒绝；进程崩溃不影响 KiCad。

**风险**：IPC 的 Python 解释器与 `kipy` 版本匹配是最大不确定项；P0 第一天就要验证。

### P1：只读助手（3 周）

| 任务 | 产出 |
|---|---|
| 本地解析 `.kicad_sch/.kicad_pcb` | 投影：页/器件/网络/BOM/板框 |
| ERC/DRC 结构化 | 问题列表 + 定位（页/坐标） |
| 预览渲染 | SVG/PNG + 缓存 |
| 工具：overview / netlist / bom / erc / drc / render / selection | `src/eda/tools/local.ts` |
| 工程级会话 + 对象引用 | Web 工作台 v1 |
| 授权与隐私面板 | 每项目授权、可撤回 |

**验收**：10 MB/50 页工程 < 5 s；20 个基准问答准确率 ≥ 80%；所有回答可定位到对象。

### P2：安全写操作（3 周）

| 任务 | 产出 |
|---|---|
| 备份/回滚 | 项目级快照，保留 N 份，一键恢复 |
| 计划 → diff → 确认 → 执行 | `eda_plans` + 确认卡 |
| PCB 原子操作 | 移件/旋转、线宽、删对象、灌铜 |
| 原理图 S1（离线批量） | 改值/字段/网络名；工程关闭校验 |
| 审计 | 每次操作可追溯（谁、何时、改了什么） |

**验收**：100 次随机操作回滚成功率 100%；ERC/DRC 不因 AI 操作变差；误删可在 30 s 内恢复。

### P3：华秋云能力（2–3 周）

| 任务 | 产出 |
|---|---|
| 账号绑定 | iframe 登录 + token 托管 |
| 器件搜索 | 选型/替代料/BOM 补全 |
| 符号/封装生成 | 图片 → 尺寸确认 → 写入项目库 |
| 报价 | BOM 询价卡片 |
| 降级 | 未绑定时只用公开能力 |

**验收**：绑定流程 < 60 s；符号/封装 20 个样本通过引脚数核对；第三方超时不阻塞主流程。

### P4：生成草稿与分发（3 周）

| 任务 | 产出 |
|---|---|
| 原理图/系统方案生成 | 华秋 CopilotKit 或本地模板 → 草稿工程 |
| 草稿导入与体检 | 不覆盖原工程；生成置信报告 |
| 分享/协作 | 快照分享、评论（可选） |
| 计费 | 作业级配额、失败不计费 |
| 安装包/签名/更新 | Win 首发，macOS 次之 |

**验收**：草稿工程 100% 可在 KiCad 打开；全部标注草稿；ERC 结果如实呈现。

### 9.6 里程碑

| 周 | 里程碑 | 可演示 |
|---|---|---|
| W2 | P0 | 云端看到本地工程 + 选中对象 |
| W5 | P1 | 围绕工程问答 + ERC/DRC + 预览 |
| W8 | P2 | 选中对象批量修改 + 一键回滚 |
| W11 | P3 | 图片生成封装并入库 |
| W14 | P4 | 一句话生成草稿工程并体检 |

### 9.7 人力与预算

| 项 | 数量 | 说明 |
|---|---|---|
| 全栈/桌面 | 1 | Electron + Node + Vue |
| EDA/工具链 | 1 | s-expr、kicad-cli、IPC、Ops |
| 外部硬件顾问 | 6–9 人日 | 里程碑评审 |
| 基础设施 | 2 vCPU/4 GB | 云端 + 可选容器 |
| 主要成本 | 模型调用 + 顾问 + 签名证书 | 按量 |

---

## 10. 接口与数据

### 10.1 连接器协议（WSS，出站）

```jsonc
// 连接器 → 云端
{ "type": "hello", "deviceId": "dev_...", "token": "...", "platform": "win32",
  "kicadVersion": "10.0.7", "connectorVersion": "0.1.0",
  "capabilities": ["project.meta", "project.projection", "pcb.read", "pcb.write", "sch.file", "cli.run"] }

// 云端 → 连接器
{ "type": "hello.ok", "sessionId": "s_...", "scopes": ["pcb.read"],
  "limits": { "maxOpsPerCall": 50, "timeoutMs": 30000 } }

// RPC
{ "type": "rpc.request", "id": "r1", "method": "pcb.apply_ops",
  "params": { "projectId": "p_...", "ops": [/* ... */] },
  "meta": { "planId": "plan_...", "userId": 42 } }
{ "type": "rpc.response", "id": "r1", "ok": false,
  "error": { "kind": "PERMISSION_DENIED", "message": "项目未授权写操作" } }

// 事件
{ "type": "event", "event": "selection.changed",
  "payload": { "kind": "footprint", "ref": "U1", "layer": "F.Cu" } }
```

方法白名单：

| 方法 | 权限 | 说明 |
|---|---|---|
| `project.list` | meta | 只返回名称 + 路径哈希 + mtime |
| `project.open` / `project.close` | meta | 打开/关闭本地工程 |
| `project.projection` | projection | 页/器件/网络/BOM 投影 |
| `pcb.state` / `pcb.selection` | read | 板级状态/选中 |
| `pcb.apply_ops` | write | 事务执行 |
| `pcb.drc` | read | 调 kicad-cli |
| `sch.read` / `sch.apply_ops` | read/write | 文件级（离线） |
| `cli.run` | cli | 仅允许白名单命令与参数 |
| `backup.create` / `restore` | write | 备份/回滚 |

错误码：`FAILED_PRECONDITION`、`UNAVAILABLE`、`DEADLINE_EXCEEDED`、`INVALID_ARGUMENT`、`PERMISSION_DENIED`、`CONFLICT`、`INTERNAL`。

### 10.2 工具清单（LLM 可见）

**本地只读**：`kicad_project_overview`、`kicad_get_selection`、`kicad_read_netlist`、`kicad_read_bom`、`kicad_run_erc`、`kicad_run_drc`、`kicad_render`。

**本地写入（需确认）**：`kicad_propose_ops`、`kicad_apply_ops`、`kicad_backup`、`kicad_restore`。

**云端能力**：`hq_part_search`、`hq_generate_symbol`、`hq_generate_footprint`、`hq_generate_schematic`、`hq_quote`。

**危险（二次确认）**：`kicad_delete_objects`、`kicad_replace_library`、`kicad_rebuild_zones`。

### 10.3 Ops IR 示例

```json
{
  "planId": "plan_01H...",
  "projectId": "p_01H...",
  "baseRevision": 12,
  "channel": "pcb",
  "ops": [
    { "op": "move_footprint", "ref": "U1", "to": { "x": 42.5, "y": 31.0 }, "rotation": 90 },
    { "op": "set_track_width", "ids": ["trk_1", "trk_2"], "widthMm": 0.3 },
    { "op": "delete_objects", "ids": ["via_9"], "cascade": false }
  ]
}
```

约束：`baseRevision` 乐观锁；`ops` 数量上限；未知 op 拒绝；执行前自动备份；执行后自动 ERC/DRC。

### 10.4 云端 REST/SSE

| 方法 | 路径 | 说明 |
|---|---|---|
| `POST` | `/api/eda/devices/pair` | 生成配对码 |
| `POST` | `/api/eda/devices/claim` | 连接器兑换设备 token |
| `GET` | `/api/eda/devices` | 设备列表/在线状态 |
| `GET` | `/api/eda/projects` | 本地项目（经连接器） |
| `POST` | `/api/eda/projects/:id/grant` | 授权范围（meta/projection/files） |
| `POST` | `/api/eda/sessions` | 工程级会话 |
| `POST` | `/api/eda/sessions/:id/messages` | SSE 对话 |
| `POST` | `/api/eda/plans` | 提交计划（生成 diff） |
| `POST` | `/api/eda/plans/:id/apply` | 确认执行 |
| `POST` | `/api/eda/backups/:id/restore` | 回滚 |
| `POST` | `/api/eda/snapshots` | 上传快照（可选） |
| `GET` | `/api/eda/share/:token` | 分享页 |

SSE 事件：`session.step`、`tool.call`、`tool.result`、`confirm.required`、`job.progress`、`job.done`、`job.error`。

### 10.5 数据表

```sql
CREATE TABLE eda_devices (
  id CHAR(26) PRIMARY KEY,
  user_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  platform VARCHAR(40) NOT NULL,
  kicad_version VARCHAR(20),
  connector_version VARCHAR(20),
  token_hash CHAR(64) NOT NULL,
  status ENUM('pending','active','revoked') DEFAULT 'pending',
  last_seen_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_user (user_id)
);

CREATE TABLE eda_device_projects (
  id CHAR(26) PRIMARY KEY,
  device_id CHAR(26) NOT NULL,
  path_hash CHAR(64) NOT NULL,        -- 不上传明文路径
  name VARCHAR(200) NOT NULL,
  kicad_version VARCHAR(20),
  file_mtime DATETIME,
  last_opened_at DATETIME,
  UNIQUE KEY uk_device_path (device_id, path_hash)
);

CREATE TABLE eda_grants (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  project_id CHAR(26) NOT NULL,
  user_id BIGINT NOT NULL,
  scope ENUM('meta','projection','files','write') NOT NULL,
  granted_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  UNIQUE KEY uk_project_scope (project_id, user_id, scope)
);

CREATE TABLE eda_sessions (
  id CHAR(26) PRIMARY KEY,
  project_id CHAR(26) NOT NULL,
  user_id BIGINT NOT NULL,
  title VARCHAR(200),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE eda_plans (
  id CHAR(26) PRIMARY KEY,
  session_id CHAR(26) NOT NULL,
  project_id CHAR(26) NOT NULL,
  base_revision INT NOT NULL,
  channel ENUM('pcb','schematic') NOT NULL,
  ops_json JSON NOT NULL,
  diff_json JSON,
  status ENUM('proposed','confirmed','applied','rejected','failed') DEFAULT 'proposed',
  expires_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE eda_ops (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  plan_id CHAR(26),
  project_id CHAR(26) NOT NULL,
  user_id BIGINT NOT NULL,
  channel ENUM('pcb','schematic') NOT NULL,
  ops_json JSON NOT NULL,
  result_json JSON,
  backup_id CHAR(26),
  status ENUM('applied','failed','rolled_back') NOT NULL,
  duration_ms INT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_project (project_id, created_at)
);

CREATE TABLE eda_backups (
  id CHAR(26) PRIMARY KEY,
  project_id CHAR(26) NOT NULL,
  device_id CHAR(26) NOT NULL,
  kind ENUM('full','files') NOT NULL,
  path VARCHAR(500) NOT NULL,
  bytes BIGINT,
  sha256 CHAR(64),
  expires_at DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE eda_huaqiu_accounts (
  user_id BIGINT PRIMARY KEY,
  access_token_cipher VARBINARY(2048) NOT NULL,
  token_expires_at DATETIME,
  account_label VARCHAR(120),
  status ENUM('active','expired','revoked') DEFAULT 'active',
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

CREATE TABLE eda_audit (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id BIGINT,
  device_id CHAR(26),
  project_id CHAR(26),
  action VARCHAR(80) NOT NULL,
  args_json JSON,
  result VARCHAR(40),
  error TEXT,
  duration_ms INT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_project_time (project_id, created_at)
);
```

### 10.6 前端改动

| 文件 | 改动 |
|---|---|
| `frontend/src/views/eda/EdaWorkspace.vue` | 工作台：对话 / 预览 / 确认 / 版本 |
| `frontend/src/components/eda/ConnectorStatus.vue` | 设备在线、工程绑定、授权 |
| `frontend/src/components/eda/SchematicViewer.vue` | SVG + 页切换 + 对象定位 |
| `frontend/src/components/eda/PcbViewer.vue` | 层切换 + 选中联动 |
| `frontend/src/components/eda/OpsDiffCard.vue` | 计划 diff |
| `frontend/src/components/eda/ConfirmCard.vue` | 写操作确认（含回滚入口） |
| `frontend/src/components/eda/ConfidenceReport.vue` | 置信报告 |
| `frontend/src/api/eda.ts` | REST + SSE |
| `frontend/src/router/index.ts` | `/eda/:projectId` |

---

## 11. 安全、合规与成本

### 11.1 安全

| 面 | 措施 |
|---|---|
| 设备 | 配对码一次性、设备 token 哈希存储、可远程吊销 |
| 连接 | 出站 WSS + TLS；心跳与断线重连；消息签名（可选） |
| 权限 | 项目级授权（meta/projection/files/write）；RPC 方法白名单 |
| 文件 | 只允许工程目录内路径；禁止符号链接逃逸；大小/数量限制 |
| 命令 | 只允许白名单 kicad-cli 子命令与固定参数，不接受模型拼参 |
| 写操作 | 备份 → 执行 → 校验 → 可回滚；并发锁；幂等键 |
| 凭据 | 华秋 token 加密存储；模型 Key 仅服务端 |
| 审计 | 全量记录，保留 180 天，可导出 |
| 供应链 | 安装包签名、自动更新校验哈希、依赖锁定 |

### 11.2 合规

- **KiCad GPLv3**：独立进程调用 `kicad-cli` 不构成链接；不随连接器分发 KiCad 二进制；
- **插件 MIT**：借鉴 `dsh-pcb-eda` 代码需保留版权声明；
- **华秋云**：商用需协议；用户数据上传需明示同意；账号 token 属于用户，需可解绑；
- **AI 声明**：生成/修改结果标注来源，版本记录保留。

### 11.3 成本

| 项 | 估算 |
|---|---|
| Token/次 | brief 2k + 规划 8k + 修复 3×6k ≈ 30k，约 ¥0.1–0.5 |
| 连接器分发 | 代码签名证书（¥2k–5k/年）+ 更新带宽 |
| 顾问 | ¥15k–30k（6–9 人日） |
| 云资源 | 2 vCPU/4 GB 起 |
| 计费建议 | 按"设计作业/会话"计费，Token 内部核算 |

---

## 12. 测试

| 层级 | 内容 |
|---|---|
| 连接器单元 | 协议编解码、路径校验、策略、备份/恢复 |
| IPC 集成 | mock IPC + 真机（Win/macOS）；KiCad 被杀/断线/版本不匹配 |
| Ops | 属性测试：apply→backup→restore 幂等；随机 ops 不破坏文件 |
| 解析 | 黄金工程（KiCad demo + 自建）解析一致性 |
| 体检 | ERC/DRC 基线快照；规则误报率统计 |
| 安全 | 路径穿越、超大文件、恶意工程、越权 RPC |
| 端到端 | 配对→打开→问答→改→回滚→关闭 |
| 真实用户 | 内部 dogfooding ≥ 5 个真实工程，2 周 |

**发布门槛**：T1 回滚成功率 100%；黄金工程 ERC 不退化；无 P0 安全问题；崩溃率 < 0.5%。

---

## 13. 风险

| 风险 | 概率 | 影响 | 应对 |
|---|---|---|---|
| 原理图连线缺少 IPC 接口 | 中 | 中 | 读取/放符号走 IPC，连线走 S1/S2/S3；P0 已验证读路径 |
| kipy/解释器版本不匹配 | 高 | 高 | 用 KiCad 自带 Python；版本探测 + 明确报错 |
| 无验收人导致"能跑但不对" | 高 | 极高 | 能力分级 + 自动体检 + 草稿标注 + 外部评审 |
| 连接器安全事件 | 中 | 极高 | 最小权限、白名单、备份、审计、吊销 |
| 华秋接口变更/限流 | 高 | 中 | 适配层 + 契约测试 + 降级 |
| 用户不信任上传 | 中 | 高 | 默认不上传、项目级授权、可撤回 |
| 安装包分发与签名成本 | 中 | 中 | Win 首发，后续 macOS |
| 长任务体验差 | 中 | 中 | 作业化 + 进度 + 可取消 |

---

## 14. 待确认

1. **连接器形态**：独立安装包（Electron，推荐）还是 KiCad 插件（Python，受 UI 线程限制）？
2. **KiCad 版本**：只支持 10，还是兼容 9？（影响 IPC 与测试矩阵）
3. **华秋云商务**：是否已有对接人？能否接受"账号绑定 + 调用配额"的合作方式？
4. **外部评审预算**：¥15k–30k 的顾问评审是否可批？若不可，需要把 T2/T3 延后。
5. **计费**：按会话、按作业，还是会员包？

---

## 15. P0 进展（2026-11-06）

### 15.1 环境实测

| 项 | 结果 |
|---|---|
| KiCad | 华秋 10.0.7（`F:\KiCad`），`kicad-cli` 10.0.7 可用 |
| 自带 Python | 3.11.5，已带 `kipy` |
| IPC | **可用**：正在运行的 PCB 编辑器已连上，读到当前板 `1.kicad_pcb` |
| 原理图 API | `kipy.schematic` 存在：`get_items` / `get_netlist` / `place_symbol_from_library` / `set_title_block` |
| 附带组件 | 发行版自带 `kicad-mcp`（stdio MCP）、`edge-headless`（DSH 运行时 + 华秋插件）可作参考实现 |

### 15.2 已交付代码

```text
connector/
  src/index.mjs          CLI：pair / probe / list / run / config
  src/config.mjs         KiCad Python 与 CLI 自动发现（读 kicad_common.json）
  src/protocol.mjs       帧与错误码
  src/ipc/bridge.py      kipy 只读桥接（probe / board_summary / selection / schematic_state）
  src/ipc/bridge.mjs     子进程封装：超时、输出上限、错误映射
  src/local/methods.mjs  方法白名单 + 工程发现（路径哈希 + 根目录收敛）
  src/cloud/client.mjs   出站 WSS、hello、心跳、重连、RPC 分发
  scripts/mock-cloud.mjs 本地假云端
  scripts/smoke.mjs      端到端冒烟
  test/protocol.test.mjs 单元测试

src/db/edaDevices.ts     设备 / 配对码表与事务
src/ws/connector.ts      独立 WSS 网关（/ws/connector）+ 在线注册表 + requestDevice
src/server/routes/eda.ts 配对、设备列表、吊销、只读 RPC 代理
scripts/eda-connector-e2e.ts  网关端到端脚本
frontend/src/views/eda/DevicesView.vue  「我的设备」页面
```

### 15.3 验证结果

| 验证 | 命令 | 结果 |
|---|---|---|
| 真机只读探针 | `node src/index.mjs probe` | 通过：KiCad 10.0.7 / 2 层 / 1 器件 |
| 工程发现 | `node src/index.mjs list --roots ...` | 通过：36 个工程，0.37 s |
| 连接器端到端 | `node scripts/smoke.mjs` | 通过：握手 → `pcb.state` → `pcb.selection` |
| 连接器单测 | `node --test` | 8/8 通过 |
| 网关端到端 | `npx tsx scripts/eda-connector-e2e.ts` | 通过：建用户 → 配对 → 设备上线 → `pcb.state` |
| 平台 HTTP 全链路 | 登录 → 生成配对码 → `pair` → `run` → `GET /devices` → `POST /rpc` | 通过：在线状态 true，RPC 返回板名/层数/器件数 |

### 15.4 对方案的修正

1. **原理图不再假设"只能离线"**：KiCad 10 的 kipy 已支持读取与部分写入，S1 只做批量编辑兜底。
2. **连接器不必从零写 IPC 适配**：可参考发行版自带的 `dsh-kicad` 脚本与 `kicad-mcp`，但仍保留自研薄桥接（可控、可审计）。
3. **`kicad-cli` 可直接用于 ERC/DRC/导出**，不需要常驻容器；容器只用于云端/CI。
4. **连接器网关必须独立端口**（默认 3012）：`ws` 在多 WebSocketServer 共享同一 HTTP server 时，会按首个 path 直接拒绝不匹配的升级请求，不能与执行器网关共用 3011。Docker 部署需在 compose 中映射该端口（已配置）并在安全组/防火墙放行；公网使用 wss 时由宿主机反向代理终止 TLS。

### 15.5 P1 进展（工程导入、投影、ERC/DRC）

已完成：

| 项 | 实现 | 验证 |
|---|---|---|
| 工程列表 | 连接器 `project.list`（名称 + 路径哈希） | demo 目录 36 个工程 |
| 工程投影 | `project.open`：`kicad-cli sch export netlist` → 页 / 器件 / 网络 / BOM | `ecc83-pp`：1 页 / 15 器件 / 13 网络 / 11 BOM 行，约 1.1 s |
| ERC | `kicad-cli sch erc --format json`，结构化违规 | 0 违规，约 4.8 s |
| DRC | `kicad-cli pcb drc --format json`，含 `unconnected_items` | 2 warning（丝印压边），约 8.1 s |
| 云端存储 | `eda_projects`（按 device + path_hash 唯一），投影 JSON 快照 | 导入 / 列表 / 详情 / 删除 |
| API | `GET /devices/:id/projects`、`POST /projects/import`、`GET /projects`、`GET /projects/:id`、`POST /projects/:id/{refresh,erc,drc}`、`DELETE /projects/:id` | HTTP 全链路通过 |
| Web | 设备页「工程」→ 本地工程、导入、投影详情（器件/网络/BOM/页面）、ERC/DRC 结果 | Vite 编译通过 |

关键取舍：

- **投影而非上传**：网表由本机 `kicad-cli` 生成并解析，云端只存投影；原始 `.kicad_sch/.kicad_pcb` 不出本机。
- **不做自研连通性算法**：网络表直接取 KiCad 的网表导出，避免"自己算网络"导致误报。
- **检查异步化**：ERC/DRC 走长超时（260 s / 320 s），接口层直接返回结构化结果，后续再升级为作业队列。

### 15.6 下一步（P2）

1. **快照与差异**：投影版本化，回答里可引用"第 N 版的 U1"；
2. **P2 写操作**：备份 → Ops → 确认 → 执行 → 校验 的闭环（授权体系已在 §16 就位）。

---

## 16. P1 收尾：工程授权与工程对话（2026-11-06）

### 16.1 工程级授权

`eda_grants` 表（`project_id + user_id + scope` 唯一）：

| Scope | 含义 | 当前状态 |
|---|---|---|
| `meta` | 工程名称/哈希 | 预留 |
| `projection` | 读取投影、进入对话 | 导入时自动授予所有者 |
| `files` | 读取原始文件 | 预留，可手动开启 |
| `write` | 后续写操作 | 预留 |

接口：`GET /api/eda/projects/:id/grants`、`PUT /api/eda/projects/:id/grants`（`{files,write}`）。
对话前校验 `projection`，缺失返回 403，避免"有工程 ID 就能读"。

### 16.2 工程对话

`POST /api/eda/projects/:id/chat`（SSE）：

- 消息落 `eda_chat_messages`，与主对话列表隔离；
- 系统提示词注入工程摘要（规模、页面、器件/网络样本）+ 五条事实边界规则；
- 工具按工程上下文动态注册，走现有 `streamChat` 循环与 `invokeToolWithPolicy` 审计。

| 工具 | 来源 | 说明 |
|---|---|---|
| `eda_project_overview` | 投影 | 规模、页面、器件/网络样本 |
| `eda_read_netlist` | 投影 | 按网络名/位号子串查连接 |
| `eda_read_bom` | 投影 | BOM 行 |
| `kicad_run_erc` | 连接器 → kicad-cli | 实时 ERC，300 s 超时 |
| `kicad_run_drc` | 连接器 → kicad-cli | 实时 DRC，360 s 超时 |

前端：工程详情页新增「围绕工程提问」，流式渲染，工具调用有状态提示，刷新后从 `GET /projects/:id/messages` 恢复历史。

### 16.2.1 用量统计与每日上限（2026-11-10）

- 每次工程问答完成写一条 `eda_chat_usage`：项目、用户、模型、input/output/total tokens、耗时；
- `streamChat` 新增 `onUsage` 回调，按模型迭代累加 token，工具调用多轮也能统计；
- `eda_settings.daily_chat_limit` 控制每个用户每天可发起的问答次数，0 为不限制；超限在建立 SSE 前返回 429；
- 管理后台「工程问答」新增统计卡片、项目级调用/token 列、每日上限设置和更完整的聊天记录弹窗；
- 「Token 用量」Tab 与硬件设计一致：近 7/30/90 天切换、今日/周期汇总、每日用量、按模型、按用户、最近 50 条明细；
- 管理接口：`GET /admin/eda-chat-stats`、`GET/PUT /admin/eda-chat-settings`、`GET /admin/eda-chat-token-usage?days=7`。
- 管理后台「硬件设计」将原「硬件设计 / 运行配置 / Token 用量」三个菜单合并为一个菜单，页内用 Tab 切换；旧的 `hardware-settings`、`hardware-token-usage`、`component-library` 路由重定向到对应 Tab。
- 管理后台「工程问答」「硬件设计」「软件会话」列表补充所属产品列，并支持按产品名搜索；「产品管理」增加工程问答数量，用户首页产品卡也显示工程问答数。

### 16.3 实测（真实模型 + 真实工程）

提问："这个工程有多少个器件、多少个网络？请跑一次 ERC 并解释结果。"
模型：`deepseek-flash`（默认模型）。工程：`ecc83-pp`。

| 项 | 结果 |
|---|---|
| 工具调用 | `eda_project_overview`、`kicad_run_erc` |
| 回答规模 | 15 器件 / 13 网络 / 11 BOM 行 / 1 页，并逐项列出位号与封装 |
| ERC | 0 error / 0 warning，模型同时给出"ERC ≠ 电气正确"的边界说明 |
| 耗时 | 约 10.5 s（含 ERC 约 5 s） |
| 持久化 | 4 条消息（2 轮），中文无乱码 |
| 授权 | 导入后 `projection`；`PUT {files:true}` 后为 `projection,files` |

### 16.4 设计取舍

1. **事实与建议分离**：提示词要求引用投影/工具结果，并把"网表事实"和"设计建议"分开表述；实测模型主动标注了"推断，非工具输出"。
2. **不把整份网表塞进上下文**：摘要只放样本，细节由工具按需查询，避免大工程撑爆窗口。
3. **对话与主聊天隔离**：工程问答单独建表，不污染软件/产品会话列表。
4. **仍无写能力**：P1 工具全部只读；"能不能改"留到 P2 的 Ops + 确认链路。

---

## 17. P2 第一刀：可回滚的批量修改（2026-11-06）

### 17.1 范围

先做**原理图文本类、可逆**的修改，并开放有限的坐标级结构编辑：

| Op | 作用 | 示例 |
|---|---|---|
| `set_value` | 改符号的 `Value` | R1、R2 由 `1.5K` 改为 `2.2K` |
| `set_field` | 改任意符号字段（不含 Reference） | MPN、Footprint、Description |
| `delete_symbol` | 按位号删除原理图符号 | 删除不再使用的测试点/冗余器件；不会自动清理相连导线 |
| `move_symbol` | 移动符号到绝对坐标 | 把 U1 移到 (120, 80)；不会自动移动导线 |
| `add_symbol` | 复制工程中已有的同 `libId` 符号并新增 | 在 (130, 100) 再加一个 `Device:R`；不会自动连线 |
| `add_wire` / `move_wire` / `delete_wire` | 按坐标/uuid 增删改导线 | 补一段 (100,100)→(110,100) 的导线 |

支持一次 1–20 条 op、每条 1–100 个位号；多单元符号（同一 Reference 多个 block）会全部替换/删除，字段不一致时拒绝。结构编辑提供 `schematic.geometry` 读取器件坐标、导线 uuid/端点和标签，AI 需先读坐标再生成计划。

### 17.2 链路

```text
浏览器：选字段/位号/新值 → 预览
  → POST /projects/:id/plans（要求 write 授权）
  → 连接器 project.plan_ops：解析 .kicad_sch → 返回 diff + revision（不落盘）
  → 服务端存 eda_plans（15 分钟有效）
用户确认
  → POST /projects/:id/plans/:planId/apply
  → 连接器 project.apply_ops：
       revision 校验 → 备份 → 只替换目标字符串字面量 → 原子写
       → kicad-cli 导出网表校验 → 失败自动回滚
  → 服务端记录 backupId、刷新投影快照
回滚
  → POST /projects/:id/backups/:backupId/restore
  → 连接器校验备份哈希 → 覆盖工程文件 → 刷新投影
```

实现要点：

- **只替换字符串字面量**：s-expression 解析器保留每个节点的字节偏移，除目标值外文件其余部分逐字节不变；
- **revision 乐观锁**：计划携带原理图内容哈希，文件被外部修改后执行返回 `CONFLICT`；
- **写入后强制校验**：`kicad-cli sch export netlist` 退出码非 0 即回滚；
- **备份保留 20 份/工程**：`~/.jxagent-connector/backups/<projectHash>/<backupId>/`，含 SHA-256 清单；
- **写权限默认关闭**：导入只给 `projection`，用户显式开启 `write` 后才能生成/执行计划。

### 17.3 实测

| 验证 | 结果 |
|---|---|
| 连接器脚本（副本工程） | plan diff 正确（R1/R2，2 个 block）；apply 后网表校验通过；restore 后恢复 `1.5K` |
| HTTP 全链路 | 导入 → 开 write → plan → apply（`bk_...`，verify ok）→ 详情 `R1=2.2K` → rollback → 详情 `R1=1.5K` |
| 权限 | 关闭 write 后生成计划返回 403「未开启该工程的写权限」 |
| 文件一致性 | 修改后 `.kicad_sch` 仅目标值变化，`kicad-cli` 可正常解析 |
| 自动回滚 | 校验失败时连接器先还原备份再报错（代码路径已覆盖） |

### 17.4 已知限制

1. **只支持原理图文件级修改**；已支持改值/字段、删除/移动器件、按已有 libId 新增器件、增删改导线；仍不支持改网络名、自动布线、新增库中不存在的器件；PCB 修改走 IPC。
2. **KiCad 打开着该工程时**，外部改文件可能被编辑器覆盖；操作前应关闭或在改后重新加载。
3. 多单元符号按"同 Reference 全部替换"处理，不支持只改某一个 unit。
4. 备份在用户本机，云端只存 `backupId`；换机后无法回滚。
5. 还没有"一键撤销最近一次"入口，回滚需要从本次结果里的备份 ID 触发。
6. `delete_symbol` 只删除符号节点，不自动删除相连导线/标签；执行后需要人工检查浮空连线并运行 ERC，必要时回滚。
7. `add_symbol` 只能复制工程里已经存在的 `libId`，且不会自动生成连线；`move_symbol` 不会移动相连导线。

### 17.5 对话发起修改与备份面板（同日完成）

**工具**：新增 `kicad_propose_value_change`（`refs` / `field` / `value`）。

- 只生成计划，不写文件；需要工程的 `write` 授权；
- 工具内部调用连接器 `project.plan_ops`，把计划写入 `eda_plans`，并通过 SSE 发 `{plan}` 事件；
- 前端在对话里渲染"待确认的修改"卡片（diff + 确认执行 / 忽略），确认后走既有 apply 链路（备份 → 写入 → 校验）；
- 模型只负责提出修改，**是否落盘由用户在卡片上决定**。

**备份面板**：工程详情页可展开"历史备份（本机，最近 20 份）"，逐条恢复。

**实测**：

| 项 | 结果 |
|---|---|
| 提问 | "把 R1 和 R2 的值都改成 2.2K，先生成计划让我确认。" |
| 模型行为 | 先查 BOM/网表核对现状，再调用 `kicad_propose_value_change` |
| SSE | 收到 `{plan}`，diff 2 条（`1.5K → 2.2K`） |
| 确认执行 | `bk_43e73518322a56dd`，网表校验通过，投影 `R1/R2=2.2K` |
| 回滚 | 恢复为 `1.5K` |
| 未确认时 | 文件不变，只有计划记录 |

### 17.6 下一步

1. ~~**PCB 原子操作**~~（已完成，见 §18）；
2. **批量规则化修改**：按网络类统一线宽、按封装统一字段；
3. **投影版本化**：回答里引用"第 N 版的 U1"；
4. **对话里的 PCB 只读上下文**：把"当前选中对象"接进工程问答。

---

## 18. P2 第二刀：PCB 原子操作（2026-11-06）

### 18.1 范围与链路

| Op | 作用 | 当前实现 |
|---|---|---|
| `set_track_width` | 按网络（`scope:"net"`）或选中走线批量改线宽 | 走线宽度，0.02–20 mm |
| `move_footprint` | 按位号平移器件 | `dxMm` / `dyMm` |
| `rotate_footprint` | 按位号旋转器件 | 目标角度 `angleDeg` |

链路与原理图计划一致，只是执行层换成 KiCad IPC：

```text
对话/接口 → POST /projects/:id/plans {channel:"pcb", ops}
  → 连接器 pcb.plan_ops：校验当前打开的板子 → 计算 diff（不修改）
  → eda_plans(channel='pcb')
用户确认
  → POST /plans/:id/apply
  → 连接器 pcb.apply_ops：
       文件备份 → begin_commit → update_items → push_commit → save
  → 服务端记录 backupId、刷新投影
回滚
  → POST /backups/:id/restore {channel:"pcb"}
  → 恢复文件 → board.revert()（编辑器重新加载）
```

### 18.2 安全边界

- **板子必须匹配**：比对当前 IPC 文档名与工程 `.kicad_pcb`，不一致直接拒绝（避免改错板）；
- **备份先于提交**：备份工程文件后才 `begin_commit`；提交或保存失败自动恢复文件并 `revert`；
- **提交是原子的**：所有 op 在一个 undo step 内，失败 `drop_commit`；
- **多编辑器兼容**：KiCad 10.0.x 在同时打开多个编辑器时，`BeginCommit` 不带 document 会报错；连接器 0.1.8 捕获该错误后自动降级为“直接修改 → save”，失败时 `revert`，文件备份仍由 Node 侧负责（此模式下没有单个 undo step，但文件级回滚仍然有效）；
- **需要 `write` 授权**，且 `confirmed: true`；
- **保存点风险**：`save()` 会把编辑器里此前的未保存改动一并落盘；备份只覆盖磁盘上的状态。这一点在 UI 上明确提示，后续需要接入"脏状态检测"。

### 18.3 实测

测试方式：用隔离的 `TEMP` + 独立配置启动**第二个 KiCad 实例**（不与用户工程共用 socket），打开 `spike.kicad_pcb` 副本；连接器通过 `KICAD_API_SOCKET` 指向该实例。

| 验证 | 结果 |
|---|---|
| `pcb.plan_ops` | `Net-(P3-P1)` 命中 7 段走线，diff 含 `beforeMm/afterMm` |
| `pcb.apply_ops` | 提交 + 保存成功；文件中 `0.8mm` 57→52、`0.5mm` 1→7 |
| 回滚 | 文件恢复、`board.revert()` 成功；`0.8mm` 回到 57 |
| 对话链路 | 模型调用 `kicad_propose_pcb_change`，SSE `{plan}` channel=pcb，diff 7 条 |
| 模型表现 | 主动提示"这是变细而非加粗"并给出电源网络判断，事实/建议分离 |
| 用户工程 | 全程未触碰；测试实例与副本已关闭删除 |

### 18.4 限制

1. 只覆盖线宽与器件移动/旋转；增删走线、覆铜、DRC 修复未开放；
2. 需要 KiCad 打开对应 PCB，且 API 服务可用；
3. 依赖"当前文档 = 工程 PCB"的校验；
4. 脏状态（未保存修改）尚未检测，保存会一并写入；
5. 备份/回滚在本机，换机不可用。

### 18.5 下一步

1. ~~**选中对象上下文**~~（已完成，见 §19）；
2. ~~**保存点与 DRC 校验**~~（已完成，见 §19）；
3. **删除/覆铜/DRC 修复**：在 commit 事务内扩展 op；
4. **批量规则化**：按网络类统一线宽、按封装统一字段。

---

## 19. P2 收尾：选中对象、保存点、DRC 校验（2026-11-06）

### 19.1 选中对象

- 新增工具 `kicad_get_selection`：返回类型、位号、网络、线宽、坐标；
- `kicad_propose_pcb_change` 增加 `scope: "net" | "selected"`，支持"把选中的走线改成 0.3mm"；
- 提示词要求：用户提到"选中的"时先调 `kicad_get_selection` 确认，再用 `scope=selected`。

### 19.2 保存点（回应"脏状态"）

`kipy` 没有暴露脏标记。P2 采用保守做法：

> **执行前先 `board.save()`，再备份文件，最后提交修改。**

这样备份与编辑器当前状态一致；回滚回到的是"执行前那一刻"，不会出现"备份是旧的、编辑器是新的"的错位。代价是会一并保存用户此前的未保存改动，UI 已明确提示。

### 19.3 DRC 校验

PCB 修改保存后，连接器自动调用 `kicad-cli pcb drc`，把 `error/warning/unconnected` 汇总随执行结果返回，对话卡片显示：

```text
已执行，备份 bk_... · DRC 错误 0 / 警告 17
```

DRC 失败不自动回滚（可能包含历史问题），但用户能立刻看到改动是否引入新错误。

### 19.4 实测

| 场景 | 结果 |
|---|---|
| 选中 3 段走线 | `kicad_get_selection` 返回 3 段，均 `Net-(P3-P1)`、0.8mm |
| 对话 | 模型先查选择，再生成 `scope=selected` 计划，diff 3 条 |
| 执行 | 备份 + 提交 + 保存；DRC `0 error / 17 warning` |
| 回滚 | 文件与编辑器恢复；0.3mm 段清零 |

### 19.5 剩余风险

1. **保存会带上未保存改动**：目前只能通过先保存来对齐备份，无法区分"用户改的"和"我们改的"；
2. DRC 只报结果，不做自动修复；
3. 备份仍在本机。

### 19.6 选中项固化（同日完成）

计划阶段把 `scope:"selected"` 解析成显式 `ids`，写入 `eda_plans`；apply 只按这些 id 执行，用户改选不会改变范围。

- 连接器 `pcb.plan_ops` 返回 `resolvedOps`（`scope:"ids"` + track ids）；
- 服务端保存计划时优先存 `resolvedOps`；
- 连接器 `_track_selection` 支持 `ids`，找不到的 id 直接跳过（不会扩大范围）。

实测：选中 A 组 3 段生成计划 → 改选 B 组 2 段 → 执行后 A 组 3 段全部 0.3mm、B 组仍 0.8mm，`FREEZE PROBE PASS`。

---

## 20. P2 增强：改动前后 DRC 差异（2026-11-06）

### 20.1 做法

PCB 写入前后各跑一次 `kicad-cli pcb drc`，用 `type + item uuid` 作为违规指纹做集合差：

- `added`：本次改动**新增**的违规；
- `removed`：本次改动**消除**的违规；
- `unchangedCount`：其余历史违规；
- 返回 `before` / `after` 两份 summary，UI 显示"新增 X / 消除 Y（当前错误 N）"。

基线失败不阻塞写入，只标记 `drcError`；指纹优先用 item uuid，避免位置变化导致误判为新增。

### 20.2 实测

| 改动 | 结果 |
|---|---|
| `0.8 → 0.5mm` | 新增 0 / 消除 0；前后均为 `0 error / 17 warning` |
| `0.8 → 0.05mm` | **新增 7** 条"走线宽度小于最小 0.2mm"；after `7 error / 17 warning` |
| 回滚 | 两次都恢复到修改前，0.05mm 的 7 条错误消失 |

这条数据说明差异算法能识别"变细导致的真实新增违规"，而不是把历史 warning 重复报一遍。

### 20.3 代价与边界

- 每次 PCB 写入多两次 DRC（ecc83 约 10 s/次），大板会更慢；后续可改为"只跑一次 + 缓存基线"或异步作业；
- 指纹对"同一违规位置移动"可能判为新旧两条，属可接受的噪声；
- 仍不自动修复，只报告。

---

## 21. P2 扩展：删除选中对象 / 重灌覆铜（2026-11-06）

### 21.1 新增 op

| Op | 语义 | 冻结策略 |
|---|---|---|
| `delete_items` | 删除选中对象（或显式 `ids`） | 计划阶段把选中项解析成 `ids` 并固化 |
| `refill_zones` | 重灌全部覆铜区 | 记录覆铜区数量 |

执行仍是 `begin_commit → 修改 → push_commit → save`，失败自动恢复备份并 `revert`；DRC 差异照常返回。

### 21.2 实测（删除）

| 项 | 结果 |
|---|---|
| 选中 2 段走线 | `resolvedOps.ids` 2 个 |
| 生成计划后改选其他对象 | apply 仍只删原 2 段 |
| 板子走线数 | 59 → 57 |
| DRC 差异 | 新增 1 条未连接（删除走线导致），`after.unconnected=1` |
| 回滚 | 走线恢复 59，未连接违规消失 |

### 21.3 覆铜重灌

`refill_zones` 已接入（`board.refill_zones(block=True)`，最长等待 120 s），无覆铜时直接报"当前板子没有覆铜区"。

**尚未实测实际灌铜**：KiCad 自带 demo 工程都没有覆铜区，需要一块带 zone 的测试板。在验证前，该 op 只作为实验能力暴露，失败会走事务回滚，不会留下半改状态。

### 21.4 下一步

1. **带覆铜的测试板**：验证重灌的耗时、提交语义与 DRC 变化；
2. ~~**DRC 自动修复（线宽）**~~（已完成，见 §22；间距/丝印仍待做）；
3. **批量规则化**：按网络类统一线宽；
4. **基线缓存**：减少双跑 DRC 的等待。

---

## 22. DRC 自动修复：线宽类（2026-11-06）

### 22.1 做法

1. 连接器跑 DRC，返回结构化违规；
2. 只筛 `type === "track_width"`，取每条违规 `items[].uuid`（就是走线 id）；
3. 生成 `set_track_width`（`ids` 显式、目标线宽默认 0.2 mm）的计划；
4. 用户确认 → 仍是备份 + commit + save + DRC 差异。

入口：

- 对话工具 `kicad_plan_drc_fix`（`targetWidthMm` 可选）；
- 接口 `POST /api/eda/projects/:id/drc-fix`。

### 22.2 实测

| 步骤 | 结果 |
|---|---|
| 先把 `Net-(P3-P1)` 改成 0.05mm | DRC 新增 7 条 `track_width`，`7 error / 17 warning` |
| 生成修复计划（0.2mm） | diff 7 项，id 来自违规项 |
| 执行修复 | DRC **新增 0 / 消除 7**，after `0 error / 17 warning` |
| 备份 | `bk_b3fb...`，可回滚 |

这验证了"检测 → 修复 → 复检"闭环：修复计划只针对违规对象，DRC 差异证明 7 条错误被消除且没有引入新问题。

### 22.3 边界

1. **只修线宽**：间距、丝印、未连接等类型不自动修（容易改错，需人工判断）；
2. **目标线宽取自工程设计规则**：默认读 `.kicad_pro` 的 `board.design_settings.rules.min_track_width`；读不到才回退 0.2；
3. 修复对象按 id 冻结，避免 DRC 结果与执行时板子不一致；
4. 每次修复仍要跑两遍 DRC，耗时随板子增大。

### 22.4 默认目标线宽（同日补）

- 连接器新增 `pcb.design_rules`：解析 `.kicad_pro`，返回 `minTrackWidthMm / minClearanceMm / minViaDiameterMm`；
- `drc-fix` 未传 `targetWidthMm` 时使用该值，接口响应带 `targetWidthMm` 便于核对。

实测：把副本工程的 `min_track_width` 改为 0.3，`pcb.design_rules` 返回 `0.3`（`DESIGN RULES PROBE PASS`）。

### 22.5 下一步

1. **间距/丝印类**：先做"只报告 + 建议"，不自动改；
2. ~~**批量规则化**：按网络类统一线宽~~（已完成，见 §23）；
3. **基线缓存**：同一工程复用上次 DRC；

### 22.6 短路/间距的显式处理（2026-11-10）

- `kicad_run_drc` 的文本结果现在会带上每条违规项 `items[].uuid` 与坐标，模型可以据此定位对象；
- 用户明确要求修复某条短路/间距时，模型可用 `kicad_propose_pcb_change(kind="delete_items", ids=[...])` 生成删除计划；仅允许删除走线/过孔，禁止删除焊盘/器件（提示词约束，且计划卡有人工确认和风险提示）；
- 焊盘-焊盘短路优先用 `move_footprint` 移动其中一个器件，而不是删焊盘；
- 仍然不会自动执行，也不能保证一次修好；执行后看 DRC 新增/消除，必要时回滚。
- 对话策略：用户提出修改/修复/调整时，必须给出具体方案并实际生成计划；多方案时先生成推荐方案的计划并列出备选；缺少参数时用保守默认值并标注假设；确实没有对应能力时给替代方案，不能只回复“做不了”。
- 前端“自动执行”开关：勾选后新生成的计划直接写入，不再逐次点确认（包括删除器件/焊盘的删除计划）；取消勾选则每个计划都需要确认。删除前仍会自动备份，可回滚。
- 批量计划：同一通道的多个 op 用 `kicad_propose_batch` 合并成一个计划，用户一次确认执行全部；跨原理图/PCB 时才拆成两个计划，避免“一次只改一点、反复确认”。
4. 设计规则里的其它约束（最小孔径、via 直径）接入检查。

---

## 23. 批量规则化：按网络类统一线宽（2026-11-06）

### 23.1 做法

- 走线选择新增 `scope: "netclass"`：用 `board.get_netclass_for_nets()` 找出该网络类的所有网络，再取这些网络上的走线；
- 计划阶段同样固化成 `ids`，执行只认 id；
- 新增只读工具 `kicad_get_netclasses`：返回网络类名称、网络数、默认线宽；
- 对话：提到“按网络类统一线宽”时先查网络类，再生成 `scope=netclass` 计划。

### 23.2 实测（pic_programmer）

| 项 | 结果 |
|---|---|
| 网络类 | `Default` 110 网络 / `POWER` 2 网络（默认 0.5 / 0.8mm） |
| 计划 | `POWER` 命中 40 段走线，`resolvedOps.ids=40` |
| 执行 | 全部改为 1.0mm，备份生成 |
| DRC 差异 | **新增 25 条**（加宽导致间距/规则冲突），无消除 |
| 回滚 | 恢复原状 |

这个结果很有价值：批量加粗不是“越宽越好”，DRC 差异立刻暴露了 25 条新问题——这正是自动修复之外需要人判断的地方。

### 23.3 边界

1. 只处理走线宽度；网络类里的过孔尺寸、间距等未联动；
2. 网络类归属取自板子当前状态，改规则后需重新读取；
3. 批量修改影响面大，计划卡片会显示命中数量，建议先小范围试；
4. DRC 差异可能大量新增（如本例），不会自动回滚，由用户决定。

---

## 24. P2 收尾四项（2026-11-06）

### 24.1 DRC 建议（间距/丝印只报告）

新增 `src/eda/drcAdvisor.ts`：按违规类型给出中文建议，**不自动修改**。

| 类型 | 建议方向 |
|---|---|
| `track_width` | 可自动生成加宽计划 |
| `silk*` | 内移/缩小丝印，建议目视后手动改 |
| `clearance` | 移动走线/器件或调规则，自动改风险高 |
| `track_dangling` | 删除或连到目标 |
| `unconnected*` | 补线或确认是否本就悬空 |
| `lib_footprint*` | 更新库/重新放置封装 |

接入位置：`kicad_run_drc` 工具输出、`POST /projects/:id/drc` 响应的 `advice`、工程详情页检查结果。

### 24.2 DRC 基线缓存

`connector/src/kicad/drc-cache.mjs`：以 PCB 文件 SHA-256 为键，缓存 `summary + violations`，7 天过期、最多 100 条；命中时跳过“修改前”那次 DRC，响应带 `beforeCached`。

单元测试覆盖写入/读取/过期清理路径。

### 24.3 按封装批量改字段

- 原理图 op 支持用 `footprint` 代替 `refs`：匹配所有同封装符号；
- 新工具 `kicad_propose_footprint_field`（例如统一 MPN、Description、Datasheet）；
- 计划 diff 仍逐位号展示。

实测（ecc83 电阻封装）：命中 `R1,R2,R4,R3` 共 4 个，执行后文件出现 4 处新 Datasheet URL，回滚恢复。

### 24.4 变更摘要卡片

- 计划卡片标题显示“共 N 处”；
- 执行结果统一为：`修改 N 处 · DRC 新增 X / 消除 Y · 备份 bk_...`；
- 服务端 apply 响应新增 `summary { changed, drcAdded, drcRemoved }`，前端直接渲染，不再拼散字段。

### 24.5 测试

| 测试 | 结果 |
|---|---|
| 根目录 `npm test`（含 DRC 建议单测） | 33 通过 |
| 连接器 `node --test`（含缓存单测） | 15 通过 |
| 按封装字段脚本 | 4 个位号替换成功并可回滚 |

### 24.6 剩余/未验证

1. DRC 缓存未在真实大板上做耗时对比，只验证了读写逻辑；
2. 建议文案是规则映射，具体改法仍需工程师判断；
3. 摘要卡片只做了类型检查，未做浏览器截图验证；
4. 按封装改字段仍要求字段已存在（缺失字段会拒绝）。

---

## 25. P3 最小实现：器件搜索与 BOM 补全（2026-11-06）

按“只做搜索，不做符号/封装生成与报价”的范围落地。

### 25.1 能力

| 能力 | 实现 |
|---|---|
| 器件搜索 | 服务端 `searchParts()` 封装 `@huaqiu/part-search`（kiapi.eda.cn，公开、免登录） |
| 接口 | `GET /api/eda/parts/search?q=&limit=` |
| 对话工具 | `hq_part_search`（型号/描述 → MPN、厂商、封装、符号/封装可用性） |
| BOM 补全 | `POST /api/eda/projects/:id/bom/complete`：对前 8 行 BOM 按“值+封装”搜索，返回候选料号 |
| UI | 工程详情页「器件搜索」面板；BOM 页「用华秋器件库补全」按钮 |

### 25.2 实测

```text
searchParts('STM32F103', limit 2) → total 215
STM32F103 | Imbest | - | 无符号
STM32F103ZEH7TR | STMicroelectronics | - | 无符号
```

BOM 补全只给建议，不写回工程；后续可接“点击采用 → 生成 set_field 计划”。

### 25.3 明确未做

- 符号/封装生成（图片/Datasheet → 库文件）；
- 华秋商城报价、DFM；
- 账号绑定（搜索本身不需要）。

---

## 26. P4 最小实现：安装包与自更新（2026-11-06）

### 26.1 交付形态

```text
jxagent-kicad-0.1.0.zip
  src/ node_modules/ package.json README.md VERSION
  jxagent-kicad.cmd
```

- `connector/scripts/build-dist.mjs` 产出 zip（含 `ws`、`jszip` 依赖）；
- `connector/packaging/install.ps1` 解压到
  `%LOCALAPPDATA%\JxAgent\KiCadConnector\versions\<version>`，写 `current.txt`，复制启动器；
- 启动器读取 `current.txt`，运行对应版本，切换版本不需要改 PATH。

### 26.2 自更新

- 连接器 `jxagent-kicad update`：拉 `GET /api/eda/connector/latest`，比较版本、下载 zip、校验 SHA-256、解压到新版本目录、原子切换 `current.txt`；
- 服务端从 `data/connector/release.json` + zip 提供清单与下载（公开接口）；
- 校验失败/缺 `src/index.mjs` 时放弃，不切换版本。

### 26.3 实测

| 步骤 | 结果 |
|---|---|
| 构建 0.1.0 / 0.1.1 | 各 332 KB，SHA-256 输出 |
| 模拟安装 0.1.0 | `versions/0.1.0` + `current.txt` |
| 执行 update | `已更新 0.1.0 → 0.1.1`，`current.txt` 变为 0.1.1 |
| 启动器 | `jxagent-kicad.cmd help` 正常输出 |
| 下载接口 | `GET /connector/latest` / `download/:file` 可用 |

### 26.4 限制

1. **未做代码签名**：Windows 首次运行可能触发 SmartScreen；企业分发需要证书；
2. 只支持 Windows 启动器（`.cmd`），macOS/Linux 需要补 shell 启动器；
3. 更新包未加密/未签名，依赖 HTTPS + SHA-256；
4. 版本目录不会自动清理旧版本；
5. 安装脚本不自动改 PATH，只打印提示。

### 26.5 未做（按约定后置）

计费/配额、分享与团队评审、符号封装生成、商城报价。

---

## 27. tscircuit 路径与 KiCad 打通（2026-11-06）

### 27.1 定位

tscircuit 工作台从“硬件设计主路径”改为 **“草稿引擎”**：

- 保留：自然语言生成、TSX、浏览器渲染、circuit JSON、DRC、制造文件导出；
- 冻结：画布/布线/编辑器类新功能投入；
- 新增：**发送到本地 KiCad**，让草稿进入正式工程链路。

### 27.2 链路

```text
一句话 → TSX → 浏览器 RunFrame → Circuit JSON（保存版本）
  → 服务端 buildHardwareExportZip（.kicad_sch/.kicad_pcb/.kicad_pro + Gerber/BOM）
  → POST /hardware/designs/:id/send-to-kicad { deviceId }
  → 连接器 draft.import：校验 ZIP → 解压到
       ~/Documents/JxAgent Drafts/<项目名>-v<版本>/
  → 用户用 KiCad 打开 .kicad_pro 继续
```

安全与边界：

- 只写入草稿目录（可用 `DRAFT_ROOT` 覆盖），新建子目录，不覆盖已有工程；
- ZIP 路径穿越/文件数（≤500）/大小（≤30MB）校验；
- 草稿发送**不**要求 DRC 全绿（导出制造文件仍然要求），UI 明确标注“草稿”。

### 27.3 实测

| 项 | 结果 |
|---|---|
| 硬件设计 → 发送 | 生成 17 个文件 |
| 本地目录 | `<DRAFT_ROOT>/草稿桥接测试-v1/` |
| 工程文件 | `草稿桥接测试.kicad_pro / .kicad_sch / .kicad_pcb` |
| 其它 | `gerber/`、`bom.csv`、`pick-and-place.csv`、`README.txt` |
| 重复发送 | 自动创建 `-2` 后缀目录 |

### 27.4 UI 与文案

- 工作台标题旁加「草稿引擎」标识；
- 顶部按钮「发送到 KiCad」→ 弹窗选择在线设备 → 显示本地路径与打开提示；
- 首页硬件入口改为「硬件草稿」，说明“可发送到本地 KiCad，正式工程在‘我的设备 → 工程’”。

### 27.5 限制

1. 导出仍是**单向**：KiCad 中改完后，草稿页不会同步；
2. 生成工程的符号/封装映射是自动的，需在 KiCad 中核对；
3. 不会自动启动 KiCad 打开工程，只给路径；
4. 草稿目录不在“工程列表”里，需要在「我的设备 → 工程」重新扫描/导入。

---

## 附录：参考

- 华秋 KiCad 10.0.7-2：https://kicad.eda.cn/docs/posts/KiCad-10.0.7-2-Release.html
- 华秋 KiCad 10.0.6-1：https://kicad.eda.cn/docs/posts/KiCad-10.0.6-1-Release.html
- 发行版介绍：https://kicad.eda.cn/docs/posts/kicad-hq-instruction.html
- 插件源码（MIT）：https://github.com/Huaqiu-Electronics/dsh-pcb-eda
- 现有硬件方案：`docs/hardware-mvp-plan.md`
- 现有 KiCad 导出：`src/hardware/eda/export.ts`
- 现有工具策略：`src/mcp/policy.ts`、`src/server/services/chatService.ts`
