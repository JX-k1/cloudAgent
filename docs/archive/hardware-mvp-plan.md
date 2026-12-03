# 硬件设计 MVP 实施方案

> 适用项目：Cloud Agent  
> 目标：在现有软件设计平台基础上，增加 AI 辅助 PCB 设计能力  
> 方案状态：可执行草案，需先通过 Phase 0 POC  
> 更新时间：2026-10-23

---

## 0. 当前实现进度

基础功能已落地：

- [x] 首页硬件入口与 `/hardware`、`/hardware/:projectId` 路由
- [x] MySQL 硬件项目/设计版本表与 CRUD API
- [x] 硬件项目列表页
- [x] 硬件工作台：需求输入、TSX 编辑、RunFrame 实时预览
- [x] 设计版本保存（每次保存生成新 revision）
- [x] 基础 LLM 生成接口（DeepSeek 默认配置）
- [x] 管理后台硬件设计管理（项目列表、版本查看、AI 对话记录、删除）
- [x] 用户端历史版本查看与载入
- [x] 版本描述与保存时填写说明
- [x] 服务端权威 DRC 检查
- [x] Gerber/BOM/CPL/KiCad 导出与产物存储
- [x] 3D 预览（点击“3D”标签时才加载 3D 引擎）
- [x] 只读分享与每日生成配额
- [ ] 元件库与供应商适配（下一阶段）
- [ ] 后台 worker/沙箱执行（下一阶段，当前仍保持浏览器求值）

实现备注：

- tscircuit 在 Vue 中通过懒加载 React island 接入。
- 3D 预览通过独立组件懒加载 `@tscircuit/3d-viewer`：RunFrame 仍使用 Vite alias 的空实现，避免 3D 引擎进入 2D 预览主包；工作台与只读分享页均提供 2D / 3D 切换。
- 3D 引擎 chunk 未压缩约 12 MB，只在首次点击 3D 标签时下载；默认 manifold 引擎会从 jsDelivr 拉取 `manifold-3d`，离线部署需自建镜像或改用 jscad 引擎。
- STEP/Altium 导出仍未启用，相关可选依赖通过 Vite alias 使用了占位实现，避免把 Node 依赖打进浏览器包。
- RunFrame 首次懒加载体积较大（约 3.2 MB gzip），后续可改为按需 viewer + eval，或独立 micro-app。
- PCB 预览强制使用 canvas 渲染器，避免 WebGPU 无法渲染 DRC/annotation 几何导致 PCB 页报错。
- DRC 使用 `@tscircuit/checks` 在服务端对已保存的 Circuit JSON 执行 `runAllChecks`，结果写入 `hardware_drc_issues`，工作台提供检查结果弹窗。
- 制造文件导出在服务端生成 ZIP，包含 Gerber/Excellon、`bom.csv`、`pick-and-place.csv` 和 KiCad 工程；产物写入 `HARDWARE_ARTIFACT_DIR` 并登记 `hardware_artifacts`，下载需登录鉴权。
- 只读分享通过 `hardware_share_links` 生成 token，公开页 `/share/hardware/:token` 仅展示原理图/PCB，不返回编辑权限。
- 每日 AI 生成配额记录在 `hardware_generation_logs`，默认 50 次/天，可通过 `HARDWARE_DAILY_GENERATE_LIMIT` 调整（0 为不限制）。
- 硬件生成/AI 修复的对话写入 `hardware_messages`：用户消息、AI 摘要、原始 TSX、模型与 token 元数据；管理后台「硬件设计 → 对话」可查看，删除项目时级联删除。

---

## 1. 结论与范围

### 1.1 推荐路线

基于 **tscircuit** 构建硬件设计 MVP，不自己实现 EDA 画布。整体技术栈保持现有项目不变：

- 前端：Vue 3 + Vite + Pinia
- AI 编排/API：现有 Express 5 + TypeScript
- 数据：MySQL 8 + Redis
- 文件：MVP 用本地 volume，后续升级 MinIO/S3
- EDA 内核：tscircuit 官方包
- 实时通信：复用现有 SSE + 任务阶段模型

唯一需要引入的新前端技术是 **React island**：tscircuit 的渲染器、RunFrame 和 Web Worker 执行环境都是 React 生态，在 Vue 页面中局部挂载，不影响现有 Vue 外壳。

### 1.2 不建议引入的技术

| 不引入 | 原因 |
|---|---|
| Next.js | 现有 Vue3 外壳、路由、状态和管理后台已经完整，重写没有收益 |
| FastAPI | 现有 Express 已具备鉴权、SSE、DB、Redis、日志，新增 Python 服务会重复建设 |
| PostgreSQL | MySQL 8 的 JSON 字段足够支撑 MVP；不要为了向量检索提前换库 |
| freerouting | tscircuit 已有自带 autorouter，先验证内置能力 |
| 向量数据库 | 元件数量在 MVP 阶段很小，先用受控元件表 + SQL 过滤 |
| 自研画布/布线算法 | 这正是 tscircuit 要替我们解决的问题 |

### 1.3 MVP 定位

MVP 不是要替代 Altium/KiCad，而是：

> 面向 2 层数字小板，用自然语言生成可检查、可导出、可继续人工修改的 PCB 设计初稿。

重点场景：

- MCU 最小系统
- 传感器板
- 电源转换板
- 简单接口/连接器板

明确不做：

- 模拟/射频/高速差分
- 阻抗控制、HDI、软板
- 多层复杂板
- 实时多人协作
- 自动下单/支付
- 从零自研布线算法

### 1.4 周期判断

原始 4 周计划偏乐观。建议：

- Phase 0 POC：3–5 天
- MVP 主体：5–6 周
- 前提：1 名熟悉 Vue/React/Node 的全栈工程师 + 1 名能评审电路正确性的硬件工程师

如果砍掉自动布线和真实供应商 API，4 周可以做出演示版，但不是可交付打样版。

---

## 2. 关键决策

| 决策 | 方案 | 理由 |
|---|---|---|
| 前端框架 | Vue3 外壳 + React island | 复用现有产品，局部引入 tscircuit 生态 |
| EDA 渲染 | `@tscircuit/runframe` 优先，后续可拆成独立 viewer | 自带 Web Worker、原理图/PCB/3D、代码执行 |
| TSX 求值位置 | MVP 放浏览器 Web Worker | 避免服务端执行 LLM 生成代码 |
| 服务端职责 | circuit JSON 校验、DRC、导出、存储 | 只处理数据，不执行不可信代码 |
| 数据存储 | MySQL + 本地 artifact volume | 复用现有基础设施 |
| 任务模型 | 新增 `hardware_jobs`，不复用 `tasks` | 编程任务和 PCB 任务语义不同 |
| 自动布线 | `@tscircuit/capacity-autorouter` 优先 | 内置、MIT，少一个外部服务 |
| LLM 路由 | DeepSeek 默认，失败后升级 Claude | 成本和质量平衡 |
| 元件匹配 | 受控元件表 + 人工修正 | 比 RAG 更可控 |
| 供应商对接 | adapter + mock/CSV | 不被外部 API 准入阻塞 |
| 导出兜底 | Gerber/BOM/CPL + KiCad 工程 | 高级板型可交给专业 EDA 继续处理 |

---

## 3. 现有系统复用边界

### 3.1 可直接复用

| 能力 | 现有实现 |
|---|---|
| 用户鉴权/会话 | `src/server/middleware.ts`、`src/server/routes/auth.ts` |
| SSE 读取 | `frontend/src/api/sse.ts:13` |
| 聊天状态与任务卡 | `frontend/src/stores/chat.ts:125`、`TaskCard.vue`、`TaskBar.vue` |
| 任务阶段/终态模型 | `src/ws/server.ts:361`、`src/ws/protocol.ts:119` |
| MySQL/Redis | `src/db`、`src/redis.ts` |
| 配置/日志 | `src/config.ts`、`src/logger.ts` |
| 首页硬件入口占位 | `frontend/src/views/HomeView.vue:207` |

### 3.2 不要复用

- `module_chips`：它是软件模块/芯片的执行环境映射，不是硬件元件库。
- `tasks` 表：它是编程任务/远程执行器语义，PCB 设计需要独立版本、产物和检查结果。
- OmniHIL/Studio 执行器：PCB 生成不是远程编程执行，不要硬套。
- `delivery.ready.firmwareLink`：硬件产物是 Gerber/BOM/CPL/STEP，不是固件。

### 3.3 必须新增

- 硬件项目/设计版本模型
- 硬件任务队列/事件流
- tscircuit 编译与检查服务
- 元件库与 BOM 映射
- 产物存储与鉴权下载
- 供应商适配层

---

## 4. 目标架构

### 4.1 总体架构

```text
┌─────────────────────────────────────────────────────┐
│ Vue3 外壳                                            │
│  首页 / 软件设计 / 硬件项目列表                       │
│                                                     │
│  /hardware/:projectId 工作台                        │
│    ├─ 对话与需求面板（复用 MessageItem/SSE）         │
│    ├─ React Island（懒加载）                        │
│    │    ├─ RunFrame：TSX → Circuit JSON             │
│    │    ├─ Schematic / PCB / 3D 预览                │
│    │    └─ TSX 代码编辑                             │
│    └─ DRC / BOM / 产物面板                          │
└──────────────────────┬──────────────────────────────┘
                       │ REST + SSE
┌──────────────────────▼──────────────────────────────┐
│ 现有 Express 后端                                    │
│  /api/hardware/projects                             │
│  /api/hardware/designs                              │
│  /api/hardware/jobs                                 │
│  /api/hardware/artifacts                            │
│  LLM Gateway（DeepSeek / Claude）                    │
│  Circuit JSON 校验 / DRC / 导出                      │
└──────────┬───────────────────┬──────────────────────┘
           │                   │
     ┌─────▼─────┐       ┌─────▼─────┐
     │ MySQL     │       │ Redis     │
     │ 项目/版本 │       │ 缓存/队列 │
     │ BOM/产物  │       └───────────┘
     └─────┬─────┘
           │
     ┌─────▼──────────────────┐
     │ Artifact Storage       │
     │ MVP: 本地 volume       │
     │ 后期: MinIO / S3       │
     └────────────────────────┘
```

### 4.2 分层映射

| 原始分层 | 本项目落地 |
|---|---|
| ① 用户层 | Vue3 页面 + 硬件工作台 |
| ② 前端应用层 | Vue3 + 懒加载 React island（RunFrame） |
| ③ AI 编排层 | Express 的 `src/hardware` 模块 |
| ④ EDA 核心层 | `@tscircuit/runframe`、`@tscircuit/core`、`@tscircuit/checks`、autorouter |
| ⑤ 供应链层 | `src/hardware/suppliers` adapter |
| ⑥ 数据层 | MySQL + Redis + artifact volume |

### 4.3 MVP 的执行边界：浏览器求值，服务端只处理 JSON

这是本方案最重要的安全决策。

**浏览器侧：**

1. RunFrame 在 Web Worker 中执行 tscircuit TSX。
2. 得到 `circuitJson` 和编译/渲染错误。
3. 前端把 TSX、circuit JSON、错误信息发给后端。

**服务端侧：**

1. 不执行 TSX。
2. 对 circuit JSON 运行 `@tscircuit/checks`。
3. 生成 Gerber、BOM、CPL、KiCad 等产物。
4. 保存版本和产物。

收益：

- 彻底避免服务器任意代码执行风险。
- 不依赖 Playwright/无头浏览器即可先跑通。
- DRC 和导出只依赖 JSON，可重放、可回归测试。
- 后续需要后台生成时，再增加独立 sandbox worker。

代价：

- MVP 的生成/修复依赖用户浏览器保持打开。
- 多端同时编辑和后台长任务是后续能力。

如果未来必须后台生成，推荐增加独立 worker 容器，而不是在 Express 进程里执行 TSX。

---

## 5. 技术选型

### 5.1 tscircuit 相关包

| 包 | 用途 | MVP 是否必需 |
|---|---|---|
| `tscircuit` | 整体 CLI/生态 | 否 |
| `@tscircuit/core` | TSX → Circuit JSON | 是（RunFrame 内部使用） |
| `@tscircuit/runframe` | Web Worker 执行 + 原理图/PCB/3D 预览 | 是 |
| `@tscircuit/eval` | 独立代码求值，后续 worker 可用 | POC 验证 |
| `@tscircuit/checks` | 布局/网表/布线检查 | 是 |
| `@tscircuit/capacity-autorouter` | 内置 MIT autorouter | 是（先验证） |
| `@tscircuit/krt-wasm` | KiCad 布线 WASM，备选 | 备选 |
| `@tscircuit/pcb-viewer` | 单独 PCB viewer | 后续 |
| `@tscircuit/schematic-viewer` | 单独原理图 viewer | 后续 |
| `circuit-json-to-gerber` | Gerber/Excellon 导出 | 是 |
| `circuit-json-to-bom-csv` | BOM CSV 导出 | 是 |
| `circuit-json-to-pnp-csv` | Pick&Place CSV | 是 |
| `circuit-json-to-kicad` | 导出 KiCad 工程，作为兜底 | 建议 |
| `circuit-json-to-step` | STEP/3D | 可选 |

### 5.2 版本策略

tscircuit 相关包目前多为 `0.0.x` 且发布频繁，必须：

- 锁定精确版本，不使用 `^`。
- 提交 lockfile。
- 维护 3–5 块黄金样例板的回归测试。
- 把 tscircuit 调用封装在 `src/hardware/eda` 和前端 island 中，方便升级替换。

### 5.3 前端新增依赖

- `react` + `react-dom`
- `@tscircuit/runframe`
- `codemirror` 或 `@codemirror/*`（轻量 TSX 编辑器）
- 可选：`@tscircuit/checks` 仅在后端使用

React 只挂在硬件路由，必须通过动态 `import()` 懒加载，避免影响首页和软件设计聊天。

---

## 6. 核心业务流程

### 6.1 生成流程

```text
用户需求
  → LLM 提取 spec JSON
  → 用户确认/补充约束
  → LLM 生成 tscircuit TSX
  → 浏览器 RunFrame 执行
  → Circuit JSON + 编译错误
  → @tscircuit/checks / 自定义规则
  → 有错：错误摘要回喂 LLM，最多 3 轮
  → 无错：保存设计 revision + 产物
```

每一步的输入输出：

| 步骤 | 输入 | 输出 | 失败处理 |
|---|---|---|---|
| 需求理解 | 自然语言 | spec JSON | 缺关键参数时向用户追问 |
| 生成 TSX | spec JSON + 元件白名单 | TSX | 语法/白名单失败则重试 |
| 编译 | TSX | circuit JSON | 返回编译错误 |
| 检查 | circuit JSON | DRC 列表 | 错误回喂模型 |
| 修复 | TSX + DRC | 新 TSX | 最多 3 轮 |
| 保存 | TSX + JSON | revision | 事务写入 |

### 6.2 人工编辑流程

MVP 支持两种编辑方式：

1. **改 TSX 代码**
   - 保存后重新编译。
   - 生成新 revision。
2. **改元件参数**
   - 右侧检查器修改阻值、容值、封装、料号。
   - 生成新的 TSX 片段并重新编译。

暂不做完整拖拽式布线。拖拽放置可以作为 Phase 4 的可选增强。

### 6.3 BOM、导出与报价

```text
Circuit JSON
  → BOM 提取
  → 元件库匹配 / supplierPartNumbers
  → LCSC 料号映射
  → BOM CSV
  → Gerber / Excellon
  → Pick&Place CSV
  → 可选 KiCad / STEP
  → 报价 adapter（mock / 规则估算 / 真实 API）
```

MVP 建议：

- LCSC 先支持“内部元件表 + CSV 导入 + 人工修正”。
- JLCPCB 先做规则估算或 mock adapter。
- 导出文件必须可下载、可校验 sha256。
- 所有报价标注“预估”，不承诺最终价格。

### 6.4 SSE 事件契约

建议新增硬件事件流，但保持与现有任务流类似的语义，便于复用前端 `readSse` 和阶段 UI：

```json
{ "job": { "jobId": "...", "type": "generate", "status": "running" } }
{ "phase": { "phase_name": "需求理解", "step": "spec", "detail": "已提取 12 个元件" } }
{ "phase": { "phase_name": "电路生成", "step": "tsx", "detail": "正在生成 TSX" } }
{ "design": { "designId": 42, "revision": 3 } }
{ "job_completed": { "jobId": "...", "designId": 42, "status": "completed" } }
{ "job_failed": { "jobId": "...", "error": "..." } }
```

注意：MVP 中 circuit JSON 由浏览器产生并回传，服务端不负责 TSX 编译。

---

## 7. 数据模型

所有表使用 InnoDB / utf8mb4。

### 7.1 hardware_projects

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | 项目 ID |
| user_id | INT | 所属用户 |
| name | VARCHAR(200) | 项目名 |
| description | TEXT | 描述 |
| status | ENUM | draft/generating/ready/archived |
| current_design_id | BIGINT NULL | 当前版本 |
| created_at | DATETIME | |
| updated_at | DATETIME | |

索引：`(user_id, updated_at)`。

### 7.2 hardware_designs

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | 设计版本 ID |
| project_id | BIGINT | 所属项目 |
| revision | INT | 递增版本号 |
| spec_json | JSON | 结构化需求 |
| tsx | MEDIUMTEXT | tscircuit 源码 |
| circuit_json_key | VARCHAR(500) | Circuit JSON 存储 key |
| status | ENUM | draft/compiled/checked/failed |
| created_by | INT | 用户或系统 |
| created_at | DATETIME | |

唯一索引：`(project_id, revision)`。

### 7.3 hardware_jobs

| 字段 | 类型 | 说明 |
|---|---|---|
| id | CHAR(36) PK | 任务 ID |
| project_id | BIGINT | |
| design_id | BIGINT NULL | |
| type | ENUM | spec/generate/repair/check/export/quote |
| status | ENUM | pending/running/completed/failed/timeout |
| progress | INT | 0–100 |
| input_json | JSON | 输入 |
| output_json | JSON | 输出摘要 |
| error | TEXT | 错误 |
| model | VARCHAR(100) | 使用的模型 |
| token_usage | JSON | token/成本 |
| created_at | DATETIME | |
| updated_at | DATETIME | |

索引：`(project_id, created_at)`、`(status)`。

### 7.4 hardware_artifacts

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| design_id | BIGINT | |
| type | ENUM | schematic_svg/pcb_svg/circuit_json/gerber_zip/bom_csv/cpl_csv/kicad_zip/step |
| storage_key | VARCHAR(500) | 存储路径 |
| sha256 | CHAR(64) | 校验 |
| size | BIGINT | 字节数 |
| created_at | DATETIME | |

### 7.5 hardware_components

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| design_id | BIGINT | |
| ref | VARCHAR(50) | R1/C1/U1 |
| mpn | VARCHAR(200) | 厂商料号 |
| lcsc | VARCHAR(50) | LCSC 料号 |
| footprint | VARCHAR(200) | 封装 |
| qty | INT | 数量 |
| attributes_json | JSON | 阻值/容值/耐压等 |

### 7.6 hardware_drc_issues

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| design_id | BIGINT | |
| severity | ENUM | error/warning/info |
| code | VARCHAR(100) | 规则编号 |
| message | TEXT | 说明 |
| refs_json | JSON | 相关元件/网络/坐标 |
| resolved | TINYINT | 是否已处理 |

### 7.7 hardware_quotes

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| design_id | BIGINT | |
| supplier | VARCHAR(100) | jlcpcb/lcsc/mock |
| qty | INT | 数量 |
| price | DECIMAL(12,2) | 金额 |
| currency | VARCHAR(10) | CNY/USD |
| lead_time | VARCHAR(100) | 交期 |
| raw_json | JSON | 原始响应 |

### 7.8 hardware_share_links

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| design_id | BIGINT | |
| token | CHAR(64) UNIQUE | 只读分享 token |
| expires_at | DATETIME NULL | |
| created_at | DATETIME | |

### 7.9 component_library

全局元件库，不属于单个设计：

| 字段 | 类型 | 说明 |
|---|---|---|
| id | BIGINT PK | |
| category | VARCHAR(100) | resistor/capacitor/mcu/sensor/connector |
| mpn | VARCHAR(200) | |
| lcsc | VARCHAR(50) | |
| footprint | VARCHAR(200) | |
| voltage | VARCHAR(50) | |
| current | VARCHAR(50) | |
| package | VARCHAR(100) | |
| stock | INT | 可选 |
| price | DECIMAL(12,4) | 可选 |
| attributes_json | JSON | 扩展参数 |
| active | TINYINT | |

---

## 8. API 设计

### 8.1 项目与设计

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/hardware/projects` | 项目列表 |
| POST | `/api/hardware/projects` | 新建项目 |
| GET | `/api/hardware/projects/:id` | 项目详情 |
| PUT | `/api/hardware/projects/:id` | 更新项目 |
| DELETE | `/api/hardware/projects/:id` | 归档/删除 |
| GET | `/api/hardware/projects/:id/designs` | 版本列表 |
| GET | `/api/hardware/designs/:id` | 版本详情 |
| PUT | `/api/hardware/designs/:id` | 保存 TSX/spec |
| POST | `/api/hardware/designs/:id/fork` | 从版本复制 |

### 8.2 生成与检查

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/hardware/projects/:id/generate` | 生成 spec/TSX，SSE |
| POST | `/api/hardware/designs/:id/repair` | 根据 DRC 修复，SSE |
| POST | `/api/hardware/designs/:id/check` | 提交 circuit JSON 做权威检查 |
| POST | `/api/hardware/designs/:id/save-json` | 保存 circuit JSON 和版本 |

### 8.3 产物与 BOM

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/hardware/designs/:id/bom` | BOM 列表 |
| PUT | `/api/hardware/designs/:id/bom` | 人工修正 BOM |
| POST | `/api/hardware/designs/:id/export` | 生成 Gerber/BOM/CPL/KiCad |
| GET | `/api/hardware/artifacts/:id/download` | 鉴权下载 |
| POST | `/api/hardware/designs/:id/quote` | 预估报价 |
| GET | `/api/hardware/designs/:id/drc` | DRC 结果 |

### 8.4 分享

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/hardware/designs/:id/share` | 创建只读分享 |
| DELETE | `/api/hardware/share/:token` | 撤销分享 |
| GET | `/api/hardware/share/:token` | 只读查看 |

所有 `/api/hardware/*` 默认需要登录；分享接口使用独立 token。

---

## 9. 前端实现

### 9.1 路由

新增：

```text
/hardware                 项目列表
/hardware/:projectId      工作台
/share/hardware/:token    只读分享页
```

首页 `frontend/src/views/HomeView.vue:207` 的硬件卡片从“即将上线”改为“Beta 可用”，点击进入 `/hardware`。

### 9.2 页面结构

```text
HardwareWorkspace
├─ Topbar：项目名、版本、保存状态、导出
├─ Left：对话/需求/规格
├─ Center：
│   ├─ Schematic
│   ├─ PCB
│   └─ Code
├─ Right：
│   ├─ DRC
│   ├─ BOM
│   └─ Artifacts
└─ Bottom：任务阶段/日志
```

### 9.3 Vue + React island

新增 `frontend/src/components/hardware/RunFrameIsland.vue`，通过动态导入避免进入主包：

```ts
// 伪代码
onMounted(async () => {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { RunFrame } = await import("@tscircuit/runframe/runner");
  root = createRoot(el.value!);
  root.render(
    React.createElement(RunFrame, {
      fsMap: { "main.tsx": props.tsx },
      entrypoint: "main.tsx",
      availableTabs: ["schematic", "pcb"],
      onCircuitJsonChange,
      onError,
    }),
  );
});
onBeforeUnmount(() => root?.unmount());
```

注意：

- React island 只在硬件路由加载。
- 需要处理 Vue props 变化到 React 组件的更新。
- 后续可改用 `@tscircuit/pcb-viewer` / `schematic-viewer` 自定义 UI。
- RunFrame 自带代码编辑时，可先不引入 CodeMirror；需要更强的编辑体验再加。

### 9.4 状态管理

新增 `frontend/src/stores/hardware.ts`：

- 项目列表
- 当前项目/版本
- TSX
- circuit JSON
- DRC 列表
- BOM
- 产物
- 当前任务/阶段
- 未保存变更

注意：circuit JSON 可能较大，不要放进 Pinia 的深层响应式对象；用 `shallowRef` 或普通变量保存。

### 9.5 与现有聊天/任务 UI 的关系

硬件工作台的对话可以复用：

- `MessageItem.vue`
- `TaskCard.vue`
- `readSse`
- 现有的阶段展示样式

但硬件任务不要进入软件设计的 `tasksStore`。建议新建 `hardwareJobsStore`，避免两种任务语义混在一起。

---

## 10. 后端实现

### 10.1 建议目录

```text
src/hardware/
├─ controller.ts            # 路由处理
├─ orchestrator.ts          # 生成/修复状态机
├─ spec.ts                  # 需求 → spec JSON
├─ prompt.ts                # Prompt 模板与版本
├─ tsx.ts                   # TSX 生成/校验
├─ eda/
│   ├─ checks.ts            # @tscircuit/checks 封装
│   ├─ drc.ts               # 自定义规则
│   ├─ export.ts            # Gerber/BOM/CPL/KiCad
│   └─ normalize.ts         # circuit JSON 归一化
├─ bom/
│   ├─ extract.ts
│   ├─ resolve.ts
│   └─ csv.ts
├─ suppliers/
│   ├─ types.ts
│   ├─ mock.ts
│   ├─ lcsc.ts
│   └─ jlcpcb.ts
├─ storage/
│   └─ artifacts.ts
├─ llm/
│   └─ router.ts
└─ types.ts

src/server/routes/hardware.ts
src/db/hardware/
├─ projects.ts
├─ designs.ts
├─ jobs.ts
├─ artifacts.ts
├─ components.ts
├─ drc.ts
├─ quotes.ts
└─ shares.ts
```

### 10.2 生成状态机

```text
idle
 → extracting_spec
 → waiting_user_confirmation
 → generating_tsx
 → compiling (browser)
 → checking
 → repairing (最多 3 轮)
 → saving_revision
 → completed
```

失败分支：

- `invalid_spec`：要求用户补充信息
- `tsx_syntax_error`：回喂错误
- `drc_error`：回喂 DRC
- `repair_exhausted`：返回当前最佳版本 + 未解决问题
- `timeout`：结束任务，保留中间结果

### 10.3 LLM 路由

现有项目只有一个 OpenAI 兼容配置（`src/config.ts:13`）。建议抽出模型工厂：

- `DeepSeek`：需求提取、简单板生成、BOM 辅助
- `Claude`：复杂板生成、连续修复失败后的升级
- 不在第一步就做复杂度分类，采用“失败升级”更省钱

约束：

- 最大修复轮数 3
- 单任务 token 上限
- 相同 spec 的生成结果可缓存
- 记录每次调用的 model/token/耗时/成本

### 10.4 校验与 DRC

基础检查直接用 `@tscircuit/checks`：

- placement checks
- netlist checks
- routing checks
- copper/pad/via clearance
- out-of-board

MVP 追加自定义规则：

- 去耦电容缺失
- 电源走线宽度不足
- 连接器方向不可达
- 测试点覆盖不足
- 板边间距不足
- 关键引脚未连接

规则结果统一写入 `hardware_drc_issues`，并回喂 LLM。

### 10.5 导出

后端只接收 circuit JSON，然后：

- `circuit-json-to-gerber` → Gerber/Excellon zip
- `circuit-json-to-bom-csv` → BOM
- `circuit-json-to-pnp-csv` → CPL
- `circuit-json-to-kicad` → KiCad 工程（兜底）
- `circuit-json-to-step` → STEP（可选）

导出文件写入 artifact storage，DB 记录 sha256 和大小。

### 10.6 存储

MVP：

- `HARDWARE_ARTIFACT_DIR=/app/data/hardware`
- Docker 挂载 volume
- 下载必须走鉴权接口，不直接暴露静态目录

后续：

- 切换 MinIO/S3
- 预签名 URL
- 生命周期清理

---

## 11. 分阶段实施计划

### Phase 0：技术 POC（3–5 天）

**目标：验证可行性，不写正式业务页面。**

任务：

1. 在 Vue 页面挂载 RunFrame，渲染 ESP32-S3 最小系统 TSX。
2. 拿到 circuit JSON，运行 `runAllChecks`。
3. 导出 Gerber/BOM/CPL，验证文件可打开。
4. 用 2–3 块目标板测试内置 autorouter 的成功率、耗时、DRC 结果。
5. 记录 RunFrame 懒加载后的包体积和首屏耗时。

通过标准：

- Vue 集成无阻塞、无全局样式冲突。
- 目标板能稳定生成 circuit JSON。
- Gerber/BOM/CPL 可被常见工具识别。
- autorouter 在目标板型上达到可接受质量。
- 明确 tscircuit 版本锁定方案。

不通过时：

- 缩小板型范围；
- 或改为“只生成原理图 + BOM + KiCad 工程”，不做自动布线；
- 或引入 `@tscircuit/krt-wasm` 再测。

### Phase 1：硬件工作台骨架（约 1 周）

交付：

- `/hardware` 项目列表
- 新建/打开项目
- 工作台三栏布局
- RunFrame 渲染
- TSX 编辑与保存
- 对话输入 → LLM 生成 TSX → 渲染
- 设计版本保存

验收：

- 用户可以从首页进入硬件设计。
- 输入需求后能看到原理图/PCB。
- 刷新后项目和版本仍然存在。
- 软件设计功能不受影响。

### Phase 2：生成、检查与修复（约 1 周）

交付：

- spec JSON 提取
- 元件白名单
- 两段式生成
- DRC 结果面板
- 最多 3 轮自动修复
- DeepSeek/Claude 路由
- 版本对比/回滚

验收：

- 黄金样例板在 3 轮内生成可编译 TSX。
- DRC 错误能定位到元件/网络。
- 修复失败时保留最佳版本，不丢数据。

### Phase 3：BOM、产物与报价（1–2 周）

交付：

- circuit JSON → BOM
- 元件库匹配
- LCSC 料号人工修正
- Gerber/BOM/CPL 导出
- KiCad 导出
- 产物列表与鉴权下载
- mock/规则报价

验收：

- 导出的 Gerber 可打开。
- BOM 与设计元件一致。
- 产物 sha256 可校验。
- 报价明确标注预估。

### Phase 4：收尾与增强（3–5 天）

交付：

- 只读分享
- 用户配额/并发限制
- LLM 成本统计
- 任务超时和重试
- 错误监控
- 可选：元件参数编辑、简单拖拽放置

暂不做：

- 复杂拖拽布线
- 实时协作
- 自动下单
- 3D 高级渲染（材质、剖面、爆炸图等）

### 11.1 里程碑总览

| 阶段 | 时间 | 关键产出 | 决策点 |
|---|---|---|---|
| Phase 0 | 3–5 天 | POC 报告 | 是否继续、是否保留自动布线 |
| Phase 1 | 1 周 | 可生成/预览的工作台 | 交互是否成立 |
| Phase 2 | 1 周 | 自修复 + DRC | 生成质量是否达标 |
| Phase 3 | 1–2 周 | BOM + 导出 + 报价 | 是否可交付打样 |
| Phase 4 | 3–5 天 | 分享/限额/监控 | 是否开放试用 |

总周期：**5–6 周**（不含真实供应商 API 的商务/接入周期）。

---

## 12. POC 检查清单

- [ ] Vue 3 中挂载 React island 正常
- [ ] RunFrame 在 Web Worker 中执行 TSX
- [ ] 能获取 circuit JSON
- [ ] `runAllChecks` 能返回有意义的错误
- [ ] 目标板能自动布局
- [ ] 目标板能自动布线
- [ ] Gerber/Excellon 可打开
- [ ] BOM CSV 字段完整
- [ ] Pick&Place CSV 可用
- [ ] KiCad 导出可用
- [ ] 包体积可接受
- [ ] 锁定 tscircuit 版本
- [ ] 明确哪些板型不支持

---

## 13. 安全与合规

### 13.1 代码执行

- MVP 不在服务端执行 LLM 生成的 TSX。
- 浏览器使用 Web Worker 隔离。
- 限制 TSX 只能导入白名单组件。
- 禁止网络请求、文件系统访问和动态 `eval`。
- 后续服务端执行必须使用无网络、限内存/CPU 的容器。

### 13.2 数据安全

- 所有项目/产物按 user_id 鉴权。
- 分享使用独立只读 token。
- 产物下载走鉴权接口。
- 文件名做 sanitize，防止路径穿越。
- 定期清理过期 artifact 和分享链接。

### 13.3 电气安全

- 产品定位为“设计辅助”，不是认证 EDA 工具。
- 导出前必须提示人工复核。
- 不自动下单、不自动付款。
- 明确免责声明：生成结果需硬件工程师审核后才能打样。

### 13.4 LLM 风险

- 元件描述可能包含提示注入，按数据处理，不按指令执行。
- 模型输出必须经过 schema/白名单/DRC 校验。
- 记录 prompt 版本和模型版本，便于回溯。
- 对失败样例建立回归集，防止模型或 tscircuit 升级导致退化。

---

## 14. 测试与验收

### 14.1 测试层次

- 单元测试：spec schema、TSX 白名单、BOM 映射、DRC 规则。
- 集成测试：circuit JSON → checks → 导出。
- 前端测试：RunFrame island 生命周期、版本切换、错误展示。
- E2E：新建项目 → 生成 → 修复 → 导出。
- 回归测试：黄金样例板的 circuit JSON/DRC/产物哈希。

### 14.2 黄金样例板

建议准备：

1. ESP32-S3 最小系统（USB + LDO + 复位 + LED）
2. STM32 + I2C 传感器
3. 5V → 3.3V 电源板
4. 按键/LED/连接器小板
5. 一块故意包含错误的板（用于修复回归）

### 14.3 性能目标

| 指标 | 目标 |
|---|---|
| RunFrame 懒加载 | 不进入首页主包 |
| 单次生成 | p95 < 60s |
| 单次检查 | < 5s |
| Gerber 导出 | < 30s |
| 前端渲染 | 目标板不卡顿 |
| 任务超时 | 5 分钟可配置 |

---

## 15. 风险登记

| 风险 | 影响 | 应对 |
|---|---|---|
| tscircuit 版本快速变化 | 行为漂移 | 锁版本、adapter、黄金样例回归 |
| autorouter 质量不足 | 无法交付 | POC 先测；降级手动/KiCad 导出 |
| 浏览器端执行不稳定 | 生成失败 | 错误重试、版本保留、后续 worker |
| LLM 生成错误电路 | 安全/质量问题 | spec 约束、DRC、人工审核、禁止自动下单 |
| LCSC/JLCPCB API 不可用 | 报价阻塞 | adapter + CSV/mock |
| 元件数据不准确 | BOM 错误 | 受控元件库 + 人工修正 |
| 用户把结果直接打样 | 责任风险 | 免责声明 + 复核清单 + 不自动下单 |
| 4 周范围过大 | 延期 | 砍拖拽编辑和真实报价 |
| 前端包体积过大 | 首页性能下降 | 硬件路由懒加载、独立 chunk |
| 任务长时间占用浏览器 | 体验问题 | 超时、取消、保留中间版本 |

---

## 16. 配置与部署

### 16.1 新增环境变量

```bash
HARDWARE_MODEL_NAME=deepseek-v4-pro
HARDWARE_FALLBACK_MODEL_NAME=deepseek-chat
HARDWARE_ARTIFACT_DIR=/app/data/hardware
HARDWARE_DAILY_GENERATE_LIMIT=50
HARDWARE_MAX_REPAIR_ROUNDS=3
HARDWARE_MAX_COMPONENTS=80
HARDWARE_JOB_TIMEOUT_SECONDS=300
```

### 16.2 Docker

- 给 app 容器增加 artifact volume。
- 前端仍然只做静态托管。
- 后期增加独立的 `hardware-worker` 服务（如需要后台执行/导出）。
- MVP 不需要新增数据库服务。

### 16.3 监控指标

- 生成成功率
- 平均修复轮数
- DRC 错误分布
- 导出失败率
- LLM token/成本
- 单任务耗时
- RunFrame 前端错误

---

## 17. 待确认问题

在正式开发前需要确认：

1. 首发板型是否严格限制为“2 层、MCU + 传感器 + 电源”？
2. 自动布线质量的最低可接受标准是什么？
3. LCSC/JLCPCB 是否有官方 API 权限？没有则先用 CSV/mock。
4. ~~是否需要 3D 预览进入 MVP？~~ 已实现按需加载的 3D 预览。
5. Claude 的预算上限和升级策略是否接受？
6. 是否需要只读分享，还是 MVP 仅内部使用？
7. 谁负责电路正确性的最终人工审核？

---

## 18. 下一步

1. **确认 MVP 边界**：板型、层数、是否自动布线、是否真实报价。
2. **执行 Phase 0 POC**：先验证 Vue + RunFrame + checks + 导出 + autorouter。
3. **POC 通过后**再开始 Phase 1 页面开发。
4. 第一批代码建议从以下顺序开始：
   - `frontend/src/components/hardware/RunFrameIsland.vue`
   - `src/hardware/eda/checks.ts`
   - `src/hardware/eda/export.ts`
   - `src/server/routes/hardware.ts`
   - `src/db/hardware/*`
   - `frontend/src/views/hardware/*`

**核心原则：先证明 EDA 链路可行，再投入产品 UI。**

---

## 附录 A：spec JSON 建议字段

```json
{
  "name": "ESP32-S3 温湿度传感器板",
  "board": {
    "widthMm": 50,
    "heightMm": 40,
    "layers": 2,
    "thicknessMm": 1.6
  },
  "power": {
    "input": "USB-C 5V",
    "rails": [{ "name": "3V3", "voltage": 3.3, "currentMa": 500 }]
  },
  "mcu": { "part": "ESP32-S3", "package": "QFN-56" },
  "interfaces": ["USB", "I2C", "UART"],
  "peripherals": [
    { "type": "sensor", "part": "SHT40", "interface": "I2C" },
    { "type": "led", "count": 2 },
    { "type": "button", "count": 2 }
  ],
  "constraints": {
    "connectorAccessible": true,
    "testPoints": true,
    "decouplingCaps": true
  }
}
```

## 附录 B：Prompt 输出约束

生成 TSX 时至少要求：

- 只使用白名单内的 tscircuit 组件。
- 每个元件必须有 `name`、封装和关键参数。
- 必须包含电源去耦和必要的测试点。
- 不允许导入未知 npm 包。
- 不允许使用动态代码、网络请求、文件系统 API。
- 输出完整 TSX，不输出 Markdown 代码块以外的解释。
- 生成后必须能通过 schema 校验。

## 附录 C：不做清单

- 自研 EDA 渲染器
- 自研自动布线算法
- 自研 Gerber 生成器
- 实时协同编辑
- 自动下单/支付
- 模拟/射频/高速信号完整性
- 复杂多层板
- 第一版就做完整拖拽式画布
