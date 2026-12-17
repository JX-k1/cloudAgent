# mixelpixx KiCAD-MCP Server 接入方案（P0）

> 选型：**[mixelpixx/KiCAD-MCP-Server](https://github.com/mixelpixx/KiCAD-MCP-Server) v2.9.0**（MIT）
> 场景：tscircuit 定义/导出 KiCad → mixelpixx 做布局微调 / 制造文件
> 环境：Windows 11 + KiCad 10.0.8 + KiCad Python 3.11.5 + Node 22
> 日期：2026-11-20 ｜ 关联：[tscircuit + kicad-mcp 评估](archive/kicad-tscircuit-mcp-evaluation.md)

> 状态：该服务端 KiCad 工程作业方案（`/api/kicad/jobs`、`deploy/eda-worker`）已下线并从系统移除，本文仅作历史记录。

---

## 0. 结论

**可行，但要把它当“工具层”，不是“后端”。**

- v2.9.0 在 **SWIG 文件后端 + 无 GUI** 下可以启动，暴露 **250 个工具**；
- POC 中 `open_project`、`get_project_info`、`get_component_list`、`run_erc`、`run_drc`、`export_gerbers`、`move_component`、`save_board`、`get_board_2d_view`、`lint_offgrid` 均通过；
- 对 tscircuit 导出的工程，mixelpixx 的 ERC/DRC 结果与 `kicad-cli` **完全对齐**（12 条 ERC / 5 error；12 条 DRC / 0 error）；
- **真实适配器 smoke**（`KicadMcpClient` → mixelpixx → `pic_programmer`）：打开工程成功、读取 63 个器件、`run_drc` 0 违规；证明 P0 的 stdio 客户端不是只在 fake server 上通过；
- 但一次“把 C1 移动 2 mm”的写操作，就让干净的 demo 板新增 **5 个 DRC error**——**没有逐操作 DRC 门禁就不能让 AI 写**；
- 关键约束：`refill_zones` 在 SWIG 下可能 segfault；中文 Windows 需 `PYTHONUTF8=1`；250 个工具必须白名单；KiCad 11 计划移除 SWIG。

**推荐落地**：P0 先在 Windows 本地跑通（3 天），再容器化为 `eda-worker`（3 天），最后接入 Node 的 MCP 适配层与 DRC 门禁（4 天）。

### 0.1 P0 代码交付状态（2026-11-20）

| 模块 | 文件 | 状态 |
|---|---|---|
| MCP stdio 协议/客户端 | `src/kicad/mcp/protocol.ts`、`src/kicad/mcp/client.ts` | ✅ |
| 工具白名单（23 个） | `src/kicad/mcp/allowlist.ts` | ✅ |
| 配置/路径/工作区 | `src/kicad/config.ts`、`src/kicad/workspace.ts` | ✅ |
| `kicad-cli` 封装 | `src/kicad/kicadCli.ts` | ✅ |
| DRC/ERC 门禁 | `src/kicad/gate.ts` | ✅ |
| Job 执行/队列/SSE | `src/kicad/service.ts`、`runner.ts`、`events.ts` | ✅ |
| 数据表/仓储 | `src/db/kicadJobs.ts` | ✅ |
| HTTP API | `src/server/routes/kicad.ts`、`src/server/index.ts` | ✅ |
| 容器/健康检查 | `deploy/eda-worker/Dockerfile`、`healthcheck.mjs`、`README.md` | ✅（未在本机构建，无 Docker） |
| 测试 | `tests/kicad-*.test.ts`（4 个文件） | ✅ 49/49 通过 |

验证命令：

```bash
npm run typecheck   # 通过
npm run build       # 通过，生成 dist/server.js
npm test            # 49 tests / 0 fail（含 fake MCP 集成）
npm run kicad:smoke -- /path/to/project.kicad_pro   # 真实 mixelpixx smoke
```

本机 MySQL 已验证 `ensureKicadTables()` 创建 `kicad_jobs` / `kicad_artifacts` / `kicad_verifications` 三张表。
端到端 `analyze` / `modify` / `export` 已用真实 MySQL + mixelpixx + `kicad-cli` 跑通，结果见 §1.5。

真实 smoke（Windows + KiCad 10.0.8 + mixelpixx v2.9.0）结果：

```text
TOOLS 250 ALLOWED 23
OPEN true pic_programmer
COMPONENTS 63 C1
DRC {"total":0,"by_severity":{"error":0,"warning":0,"info":0},"by_type":{},"by_category":{}}
```

**P0 范围**：`analyze` / `modify` / `export`；`modify` 仅 `move_component`（每 job ≤3 个），逐 op DRC 门禁 + 回滚；单进程串行；mixelpixx 通过 stdio 本地拉起；MySQL 持久化；**没有** Vue 工作台、连接器回写、独立 worker 队列、LangChain 工具注册（P1）。

---

## 1. 实测记录（2026-11-20）

### 1.1 安装

```powershell
# 1) 源码 / tag
#    mixelpixx/KiCAD-MCP-Server v2.9.0
npm install
npm run build

# 2) 用 KiCad 自带 Python 建 venv（必须带 system site-packages，才能 import pcbnew）
& 'F:\KiCad\bin\python.exe' -m venv --system-site-packages .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt

# 3) 验证
& .\.venv\Scripts\python.exe -c "import pcbnew; print(pcbnew.Version())"   # 10.0.8
node dist\index.js
```

### 1.2 启动配置

```powershell
$env:KICAD_BACKEND = "swig"          # 文件后端；无 GUI
$env:KICAD_AUTO_LAUNCH = "false"     # 不拉起 KiCad
$env:KICAD_PYTHON = "<repo>\.venv\Scripts\python.exe"
$env:PYTHONPATH = "F:\KiCad\bin\Lib\site-packages"
$env:PYTHONUTF8 = "1"                # 关键：修复中文 Windows 的 GBK 解码错误
$env:PYTHONIOENCODING = "utf-8"
$env:KICAD_MCP_OPERATING_MODE = "readonly"   # 只读 POC；写入 job 用 unset + 白名单
$env:KICAD_MCP_TOOLBOXES = "core"            # 可选；减少工具数量
```

启动后通过 MCP `tools/list` 得到 **250 个工具**；`get_backend_state` 返回：

```json
{ "success": true, "backend": "swig", "loadedProject": true, "loadedBoard": true }
```

### 1.3 功能矩阵

| 能力 | 工具 | 实测结果 |
|---|---|---|
| 打开工程 | `open_project` | ✅ 成功；自动定位 `.kicad_pcb` |
| 工程信息 | `get_project_info` | ✅ 成功 |
| 器件列表 | `get_component_list` | ✅ 返回 ref/value/footprint/position/bbox |
| ERC | `run_erc` | ✅ 对 tscircuit 导出工程：12 条（5 error + 7 warning），与 `kicad-cli` 一致 |
| DRC | `run_drc`（`refillZones:false`） | ✅ 对 tscircuit 导出工程：12 条（0 error + 12 warning），与 `kicad-cli` 的 4 warning + 8 parity 一致 |
| Gerber | `export_gerbers` | ✅ demo 板输出 21 个 Gerber/钻孔/作业文件 + 报告 |
| 移动器件 | `move_component` + `save_board` | ✅ 成功；但 +2 mm 后 DRC 新增 5 个 error（1 short、1 clearance、2 mask bridge、1 unconnected） |
| 2D 预览 | `get_board_2d_view` | ✅ 输出 SVG/PNG |
| 原理图 | `list_schematic_components`、`get_schematic_pin_locations` | ✅ 在 tscircuit 导出工程上可用 |
| 栅格检查 | `lint_offgrid` | ✅ 发现 4 个 off-grid；3 个可自动修，1 个 >0.5 mm 需人工 |
| 平坦符号修复 | `repair_flat_symbols` | ✅ 工具存在（备用） |

### 1.4 关键问题与处理

| 问题 | 现象 | 处理 |
|---|---|---|
| **GBK 解码错误** | 中文 Windows 下 Python 子进程报 `UnicodeDecodeError: 'gbk' codec can't decode` | 设 `PYTHONUTF8=1` + `PYTHONIOENCODING=utf-8`；仍不行则 patch `subprocess` 的 `encoding="utf-8", errors="replace"` |
| **SWIG 下 `refill_zones` 可能 segfault** | 覆铜不填充，或 `ZONE_FILLER` 崩溃 | **禁用 `refill_zones`**；用 `kicad-cli pcb drc --refill-zones --save-board` 做权威灌铜 |
| **250 个工具** | 工具列表/上下文过大 | 自建 MCP client 白名单（P0 23 个）；或 `KICAD_MCP_TOOLBOXES=core` |
| **自动保存** | 每次板修改后自动写盘 | 写前备份 + 哈希；一次只允许一个 writer |
| **`get_board_info` KiCad 9 兼容** | `BOARD.LT_USER` 报错 | 用 `get_project_info`；必要时 patch |
| **库表缺失** | `tscircuit:resistor_0402` 等封装引用 | 导出验收门先补 `fp-lib-table`/`sym-lib-table`；或让 mixelpixx 只做已有库的编辑 |
| **KiCad 11 移除 SWIG** | 现在只能用 SWIG 无头 | 锁 KiCad 10.0.8；预留 IPC/新后端适配 |

### 1.5 端到端 job 实测（真实 MySQL + mixelpixx + kicad-cli）

| 模式 | 工程 | 结果 |
|---|---|---|
| `analyze` | `pic_programmer` | 63 器件；ERC 0 error；DRC 0 error；4 个产物（project_zip 324 KB、drc/erc 报告、preview） |
| `modify` | `pic_programmer`，C1 +2 mm | 门禁拦截 **4 个新增 DRC error + 1 个未连接项**；自动回滚后 PCB SHA-256 与原文件一致；verification 记录 baseline=pass、op-1=fail |
| `export` | `pic_programmer` | 灌铜后 DRC 0；Gerber/钻孔/BOM 导出；STEP 含 VRML 时自动回退 `--board-only`；6 个产物（zip 570 KB、BOM 4 KB、STEP 402 KB 等） |

> STEP 的 VRML 限制：`kicad-cli pcb export step` 遇到 VRML 3D 模型会报 `Cannot use VRML models when exporting to non-mesh formats`。P0 先尝试 `--subst-models`，失败后回退 `--board-only`；不阻断 Gerber/BOM。

---

## 2. 目标架构

### 2.1 两种部署形态

| 形态 | 位置 | 用途 | 优点 | 缺点 |
|---|---|---|---|---|
| **A. 本地 companion** | 用户机器（连接器拉起） | 最终人工微调、打开 KiCad、验收 | 用用户 KiCad；零服务端依赖；隐私好 | 需要用户在线/装 KiCad；不能批量 |
| **B. 服务端 worker（目标）** | `eda-worker` 容器 | 批量生成/修改、自动校验、制造 | 后端驱动、多租户、可复现 | 需要容器化 KiCad + Python；SWIG 版本锁 |

**建议**：P0 先 A（Windows 本地，最快验证），P1 切 B（Linux 容器，产品化）。两者共用同一套 MCP client 适配层与工具白名单。

### 2.2 组件关系

```text
Cloud Agent（Node/Express）
  ├─ Agent 编排 / 配额 / 审计 / SSE
  ├─ MCP Client Adapter（src/kicad/mcp）
  │    ├─ spawn: node dist/index.js（mixelpixx）
  │    ├─ tools/list → 白名单过滤
  │    └─ tools/call → 语义 op
  └─ Job/Artifact/Verification（MySQL + 本地 artifacts）
        │
        ▼
mixelpixx MCP Server（stdio，KICAD_BACKEND=swig）
  ├─ TypeScript：250 tools / schemas / 资源
  └─ Python worker：pcbnew SWIG + kicad-skip
        │
        ▼
KiCad 工程文件（.kicad_pro/.kicad_sch/.kicad_pcb）
        │
        ▼
kicad-cli（权威校验 / 灌铜 / Gerber/STEP/BOM）
```

### 2.3 为什么用 SWIG，不用 IPC

- KiCad 9/10 的 IPC 只能连**运行中的 GUI**；无头 `api-server` 是 KiCad 11 才有。
- SWIG 后端是**文件级**操作，不需要 GUI，适合 worker。
- 代价：SWIG 在 KiCad 11 计划移除；必须锁 10.0.8，并做 `PcbEngine` 适配层。
- 不要用 `launch_kicad_ui` / `check_kicad_ui` / GUI driver 工具；它们需要桌面。

### 2.4 容器化（P1）

```dockerfile
FROM ubuntu:24.04
# KiCad 10.0.x（含 pcbnew Python 绑定）+ Node 22 + Python 3.11
RUN apt-get update && apt-get install -y --no-install-recommends \
    kicad python3 python3-venv python3-pip python3-wxgtk4.0 \
    nodejs npm xvfb libgl1 libglu1-mesa fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m eda

# mixelpixx v2.9.0（固定 tag/commit）
COPY KiCAD-MCP-Server /opt/kicad-mcp
RUN cd /opt/kicad-mcp && npm ci && npm run build \
 && python3 -m venv --system-site-packages /opt/kicad-mcp/.venv \
 && /opt/kicad-mcp/.venv/bin/pip install -r requirements.txt

ENV KICAD_BACKEND=swig \
    KICAD_AUTO_LAUNCH=false \
    PYTHONUTF8=1 \
    PYTHONIOENCODING=utf-8 \
    KICAD_PYTHON=/opt/kicad-mcp/.venv/bin/python \
    PYTHONPATH=/usr/lib/kicad/lib/python3/dist-packages
USER eda
WORKDIR /workspace
```

> 实际可构建版本见 [`deploy/eda-worker/Dockerfile`](../deploy/eda-worker/Dockerfile)；它把 API 和 mixelpixx 放在同一个容器（P0 的 stdio 模型），P1 再拆成独立 worker。

要点：

- 每 job 独立 workspace；不要把用户主目录挂进来；
- 单 job 单进程；`open_project` 后先 `get_backend_state` 确认 `swig`；
- 禁网/只放行器件 API；限制 CPU/内存/超时；
- 启动健康检查：`tools/list` 成功 + `import pcbnew` 成功 + `get_backend_state.backend == "swig"`。

---

## 3. 工具白名单（P0 23 个）

### 3.1 只读/分析

| 工具 | 用途 |
|---|---|
| `open_project` | 打开工程/板 |
| `get_project_info` / `get_backend_state` | 工程/后端状态 |
| `get_component_list` | 器件、位号、坐标、封装 |
| `get_board_2d_view` | PCB 预览 |
| `run_drc` / `get_drc_violations` | DRC |
| `run_erc` / `generate_netlist` / `export_netlist` | ERC/网表 |
| `lint_offgrid` | 栅格检查 |

### 3.2 写入（必须逐 op 门禁）

| 工具 | 用途 |
|---|---|
| `move_component` / `batch_move_components` / `rotate_component` | 布局微调 |
| `route_trace` | 布一段走线 |
| `add_via` | 过孔 |
| `save_board` | 显式保存 |

### 3.3 导出（只做预览/辅助；制造直连 kicad-cli）

| 工具 | 用途 |
|---|---|
| `export_gerbers` / `export_drill` / `export_pos` | 制造文件 |
| `export_bom` / `export_netlist` | BOM/网表 |
| `export_3d_cli` | STEP/3D |
| `export_svg` | PCB SVG |

### 3.4 不要暴露

- `launch_kicad_ui`、`check_kicad_ui`、GUI driver 工具；
- `refill_zones`（SWIG segfault 风险）；
- JLCPCB 数据库下载/大文件工具；
- 任意 `write_file`/raw s-expression 工具（如果有）；
- `delete_component`/批量删除：首期不给模型，只给人工确认后的后台脚本。

---

## 4. 工作流与门禁

### 4.1 写前：导出验收（在 MCP 之前）

```text
tscircuit / 后端生成
  → kicad-cli 可解析
  → G2 网表等价（Circuit JSON/IR vs KiCad netlist）
  → G3 ERC error=0
  → G4 DRC error=0 + net_conflict=0
  → 归一化：upgrade / lib tables / grid / no-connect / PWR_FLAG
  → 才允许 mixelpixx 打开
```

### 4.2 写中：单 op 事务

```text
snapshot（zip + sha256）
  → 记录 baseline DRC（kicad-cli + mixelpixx）
  → 一个语义 op（move/route/add via）
  → save_board
  → run_drc（refillZones:false）
  → kicad-cli pcb drc（权威）
  → 新增 error？→ 回滚
  → 无新增 error → 接受，更新 baseline
```

规则：

- 一次只允许一个写 op；模型不能连续自由编辑；
- 每次写前备份；写后 diff + DRC；
- 新增 `clearance`/`shorting_items`/`solder_mask_bridge`/`unconnected_items` **一律回滚**；
- 允许 warning 增量，但必须记录；
- 最多 3 个写 op/job；超过转人工。

### 4.3 写后：制造

```text
kicad-cli pcb drc --refill-zones --save-board   # 权威灌铜
kicad-cli pcb export gerbers / drill / pos
kicad-cli pcb export step
kicad-cli sch export bom
manifest.json + sha256 + 回读校验
```

> 不要用 mixelpixx 的 `refill_zones`；不要在关键制造链路上依赖 MCP 的 `export_*` 包装。

---

## 5. 接入 Cloud Agent

### 5.1 新增模块（P0 实际代码）

```text
src/kicad/
  config.ts          # env 解析、roots、workRoot、MCP 配置
  types.ts           # job/report/gate/event 类型
  workspace.ts       # 路径校验、项目复制、快照/恢复、哈希
  kicadCli.ts        # ERC/DRC/Gerber/STEP/BOM/SVG 封装
  gate.ts            # ERC/DRC 门禁（新增 error / unconnected / net_conflict）
  events.ts          # 进程内 SSE 事件总线
  service.ts         # analyze/modify/export 执行器
  runner.ts          # 单进程队列 + 持久化状态
  mcp/
    protocol.ts      # 最小 MCP stdio JSON-RPC 客户端
    client.ts        # 白名单 + 高层工具方法
    allowlist.ts     # 23 个工具、权限、必需工具
src/db/kicadJobs.ts  # kicad_jobs / kicad_artifacts / kicad_verifications
src/server/routes/kicad.ts
deploy/eda-worker/
  Dockerfile
  healthcheck.mjs
  README.md
tests/kicad-{gate,allowlist,workspace,mcp-client}.test.ts
```

### 5.2 MCP client 用法（P0 实现）

```ts
import { loadKicadConfig } from "./config";
import { KicadMcpClient } from "./mcp/client";
import { KICAD_REQUIRED_TOOLS, KICAD_REQUIRED_WRITE_TOOLS } from "./mcp/allowlist";

const config = loadKicadConfig();
const client = await KicadMcpClient.connect({
  config,
  requiredTools: [...KICAD_REQUIRED_TOOLS, ...KICAD_REQUIRED_WRITE_TOOLS],
});

await client.openProject(projectPath);
const components = await client.getComponents();
const drc = await client.runDrc({ schematicParity: true });

await client.moveComponent("C1", 112.49, 78.867);
await client.saveBoard();
await client.close();
```

> 实际实现没有引入 `@modelcontextprotocol/sdk`：MCP stdio 是换行分隔的 JSON-RPC，P0 只需要 `initialize` / `tools/list` / `tools/call`，内置客户端约 250 行，避免把 SDK 版本带进 API 进程。若后续要接 resources/prompts/HTTP transport，再切官方 SDK。

### 5.3 权限映射

| 工具类型 | 权限 | 策略 |
|---|---|---|
| `open_*` / `get_*` / `run_erc` / `run_drc` / `lint_offgrid` | read | 直接执行 + 审计 |
| `move_component` / `route_trace` / `add_via` / `save_board` | write | 需计划 + 用户确认；逐 op DRC |
| `delete_*` / 批量删除 / `refill_zones` | dangerous | 默认拒绝；仅后台脚本/人工 |
| `export_*` | read/export | 允许，但制造以 `kicad-cli` 为准 |

### 5.4 数据与 UI

- `kicad_jobs`：job 状态、输入/结果、工具版本、错误码；
- `kicad_verifications`：baseline / 每个 op 的门禁报告；
- `kicad_artifacts`：工程 zip、预览、Gerber/STEP、报告；
- UI（P1）：DRC before/after、每个 op 的 diff、回滚按钮、工具调用耗时/结果；
- 所有生成物标“草稿 + 工具版本 + 未解决项”。

### 5.5 P0 API（已实现）

```http
GET  /api/kicad/health                 # 配置/roots/工具白名单检查（公开）
GET  /api/kicad/tools                  # 只读：白名单与必需工具
POST /api/kicad/jobs                   # 创建 analyze/modify/export job
GET  /api/kicad/jobs?limit=50
GET  /api/kicad/jobs/:id               # job + verifications + artifacts
GET  /api/kicad/jobs/:id/events        # SSE：stage/log/violation/result/error/done
GET  /api/kicad/jobs/:id/artifacts
GET  /api/kicad/artifacts/:id/download
POST /api/kicad/jobs/:id/cancel        # 仅取消 queued job
```

创建 analyze：

```bash
curl -X POST http://127.0.0.1:3000/api/kicad/jobs \
  -H "x-auth-token: $TOKEN" -H "content-type: application/json" \
  -d '{"mode":"analyze","projectPath":"/data/projects/demo/demo.kicad_pro"}'
```

创建 modify（每次最多 3 个 `move_component`，逐 op DRC 门禁）：

```json
{
  "mode": "modify",
  "projectPath": "/data/projects/demo/demo.kicad_pro",
  "operations": [
    { "type": "move_component", "reference": "C1", "x": 112.49, "y": 78.867 }
  ]
}
```

> `projectPath` 必须位于 `KICAD_PROJECT_ROOTS` 内；所有写操作都在 `KICAD_WORK_ROOT/<jobId>/project` 的副本上执行，不修改原工程。

---

## 6. P0 计划（2 周）

### 第 1 周：本地 spike + 容器

| 天 | 任务 | 验收 |
|---|---|---|
| D1 | 安装/构建 mixelpixx；`tools/list`；`open_project`；`get_backend_state` | 250 tools；swig；board loaded |
| D2 | 对 tscircuit 导出工程跑 ERC/DRC；与 `kicad-cli` 对比；`lint_offgrid` | ERC/DRC 数量与类型一致 |
| D3 | 写 op：`move_component` + `save_board` + DRC；回滚 | 新增 error 必回滚；备份可恢复 |
| D4 | Linux 容器：KiCad 10.0.8 + Python + mixelpixx；健康检查 | 容器内 250 tools、`pcbnew 10.0.8` |
| D5 | 容器内跑同一套 3 个工程；记录启动/耗时/内存 | p95 启动 < 10 s；单 job < 2 min |

### 第 2 周：接入 + 门禁

| 天 | 任务 | 验收 |
|---|---|---|
| D6 | `src/kicad/mcp/client.ts` + 白名单 | 客户端只允许 23 个工具；LangChain 工具注册留 P1 |
| D7 | `src/db/kicadJobs.ts` + `kicad_jobs` 表 + SSE | 创建/查询/取消 job |
| D8 | 逐 op DRC 门禁 + 备份/回滚 + diff | 20 次写操作零损坏 |
| D9 | `kicad-cli` 制造直连 + manifest + 回读 | Gerber/STEP 可打开；哈希一致 |
| D10 | 3 个 golden 工程回归 + 报告 | 全部门禁通过；报告可读 |

> 状态：**D1–D3 已在 Windows + KiCad 10.0.8 实测**；D6–D10 代码已落地并通过 `npm run typecheck` / `npm run build` / `npm test`（49/49，含 fake MCP 集成）；**D4–D5 Linux 容器尚未在本机构建（无 Docker）**，需在 CI/服务器补验收。

### 验收标准

- mixelpixx 容器启动成功，`tools/list` ≥ 200；
- 3 个工程（demo、tscircuit simple、真实工程）ERC/DRC 与 `kicad-cli` 一致；
- 20 次写操作：0 次文件损坏，100% 可回滚；
- 写操作新增 DRC error = 0（不允许“先写坏再修”）；
- Gerber/STEP/BOM 可回读，manifest 含工具版本与哈希；
- 单 job p95 < 5 min；worker 内存 < 4 GB。

---

## 7. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| KiCad 11 移除 SWIG | mixelpixx 文件后端失效 | 锁 10.0.8；抽象 `PcbEngine`；跟踪 mixelpixx IPC/headless 支持；预留 KiCad 11 迁移预算 |
| `refill_zones` segfault | 覆铜/DRC 异常 | 禁用；`kicad-cli --refill-zones` 权威灌铜 |
| 250 工具/上下文 | 模型乱选/超限 | 白名单 23；toolboxes；逐类开放 |
| 自动保存/并发 | 文件损坏/覆盖 | 单 writer + 锁 + revision + 备份 |
| 中文 Windows 编码 | 子进程输出解码失败 | `PYTHONUTF8=1`；必要时 patch `errors="replace"` |
| 库表缺失 | DRC/编辑失败 | 导出验收门先归一化库表 |
| 维护重心转向 Konnect-EDA | 开源版停更 | pin v2.9.0/commit；必要时 fork；MIT 允许 |
| 多租户逃逸 | 读到别的工程 | 每 job 容器/workspace；不挂主目录；禁网 |

---

## 8. 结论与建议

1. **mixelpixx 适合做“KiCad 工具层”**：能力全、MIT、headless SWIG 可用、与 `kicad-cli` 结果对齐。
2. **不要把它当“后端”**：它没有队列/多租户/权限/IR；这些必须由 Cloud Agent 补。
3. **先本地后容器**：Windows 本地 3 天验证，Linux 容器 3 天产品化。
4. **先只读后写入**：`readonly` 验证 → `manufacturing` 导出 → 写 job 用 unset + 白名单（不要靠模式本身做安全边界）。
5. **制造直连 `kicad-cli`**：MCP 只做触发/解释，不做关键路径。
6. **导出验收门不能省**：tscircuit 导出的工程在 AI 打开前必须过 G2/G3/G4；否则 AI 会在脏工程上“越调越乱”。

---

## 9. 参考

- mixelpixx/KiCAD-MCP-Server：https://github.com/mixelpixx/KiCAD-MCP-Server
- Headless 实践（ERC/栅格/符号坑）：`docs/HEADLESS_AUTHORING.md`
- 已知问题（zone fill/SWIG、`get_board_info`）：`docs/KNOWN_ISSUES.md`
- 工具清单（250 tools）：`docs/TOOL_INVENTORY.md`
- KiCad IPC 9/10 仅 GUI：https://dev-docs.kicad.org/en/apis-and-binding/ipc-api/for-addon-developers/index.html
- `kicad-cli` 10：https://docs.kicad.org/10.0/zh/cli/cli.html
- 方案对比：[kicad-tscircuit-mcp-evaluation.md](archive/kicad-tscircuit-mcp-evaluation.md)
