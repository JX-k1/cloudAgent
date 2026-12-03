# JxAgent KiCad Connector

P0 桌面连接器：把本地 KiCad 10 工程以**出站 WebSocket**接到 JxAgent，云端通过 RPC 读取工程状态。
当前为**只读**阶段（P0），不修改、不保存任何工程。

```text
JxAgent  ──WSS(出站)──▶  Connector  ──spawn──▶  KiCad Python + kipy  ──IPC──▶  KiCad 10
    ▲                              │
    └──── rpc.response ────────────┘
```

服务端由两段组成：

- **HTTP API**（`/api/eda/devices/*`）：配对码、设备列表、吊销、只读 RPC 代理；
- **连接器网关**（默认 `ws://<host>:3012/ws/connector`）：独立端口，不与执行器网关共用监听。

## 环境要求

- KiCad 10（实测 10.0.7，华秋发行版）
- PCB 编辑器打开一个 `.kicad_pcb`（只开工程管理器不够）
- KiCad 自带 Python + `kipy`（发行版自带；官方版需另装 `kicad-python`）
- Node.js ≥ 22（连接器本身零运行时依赖，仅 `ws`）

若 IPC 连不上：KiCad → 偏好设置 → Plugins → 启用 API Server，然后重启 PCB 编辑器。

## 快速开始

```bash
cd connector
npm install

# 1) 只读探针：版本、当前板子、层数、对象统计
node src/index.mjs probe

# 2) 机器可读
node src/index.mjs probe --json

# 3) 发现本地工程（只输出名称 + 路径哈希）
node src/index.mjs list --roots "D:\work,F:\KiCad\share\kicad\demos"

# 4) 连到本地 mock 云端（另一个终端先跑 npm run mock）
npm run mock
node src/index.mjs run --cloud=ws://127.0.0.1:8787/connector --token=dev_token

# 5) 一键端到端冒烟（mock 云端 + 真实 KiCad IPC）
npm run smoke

# 6) 单元测试
npm test
```

`probe` 的典型输出：

```text
KiCad      10.0.7-16-g9394981f2e (API 10.99.0-4383-gdcadf9baa3)
Python     3.11.5  F:\KiCad\bin\python.exe
Board      1.kicad_pcb
Schematic  (none)
Layers     2 copper
Objects    1 footprints · 0 tracks · 1 vias · 0 zones · 1 nets
Selection  0 item(s)
```

## 与平台联调

```bash
# 1) 在 Web 端「我的设备」点击“添加设备”，拿到 8 位配对码（10 分钟有效，一次性）
node src/index.mjs pair --api=http://127.0.0.1:3000 --code=ABCD2345 --name="我的工作站"

# 远程服务器（Nginx 已配置 wss）：
node src/index.mjs pair --api=https://agent.aimachip.com \
  --cloud=wss://agent.aimachip.com/ws/connector --code=ABCD2345

# 2) 上线（配置已保存到 ~/.jxagent-connector/config.json）
node src/index.mjs run
```

配对接口：`POST /api/eda/devices/claim`；设备列表：`GET /api/eda/devices`；
只读 RPC：`POST /api/eda/devices/:id/rpc`（仅 `probe` / `pcb.state` / `pcb.selection` / `schematic.state` / `project.list`）。

## 安装包与自更新

```bash
# 构建 zip（产物在 connector/dist，内含 install.ps1 / install.cmd / VERSION）
node scripts/build-dist.mjs

# 运维安装（Windows，从命令行指定 zip）
powershell -ExecutionPolicy Bypass -File packaging/install.ps1 -ZipPath .\dist\jxagent-kicad-0.1.13.zip
```

普通用户从网页下载 zip 后，解压并双击 **「启动小助手」**：
窗口里粘贴网页生成的配对码，点「配对并启动」即可，全程不需要命令行。

- 「服务器地址」默认已填 `https://agent.aimachip.com`，一般不用改；
- 「连接地址」会根据服务器地址自动推导为 `wss://agent.aimachip.com/ws/connector`，
  也可以手动修改，配对时会一起保存；
- 本机联调时填 `http://127.0.0.1:3000`，连接地址会自动变为 `ws://127.0.0.1:3012/ws/connector`。

安装后目录形如：

```text
%LOCALAPPDATA%\JxAgent\KiCadConnector\
  current.txt
  jxagent-kicad.cmd
  versions\0.1.13\{src,node_modules,install.ps1,install.cmd,VERSION,...}
```

启动器读取 `current.txt` 运行对应版本。更新：

```bash
jxagent-kicad update
```

更新清单来自 `GET /api/eda/connector/latest`（服务端 `data/connector/release.json`），
下载后校验 SHA-256，解压到 `versions/<新版本>`，再原子切换 `current.txt`。

当前未做代码签名，Windows 可能提示 SmartScreen；只提供 `.cmd` 启动器。

### 常见错误

| 现象 | 原因 | 处理 |
|---|---|---|
| `Connector is not installed correctly: current.txt missing` | 在解压目录里直接运行启动器，还没安装 | 先运行 `install.cmd`；或临时用 `node src\index.mjs pair --code=...` |
| `系统找不到指定的文件` 紧跟着上面这条 | 启动器读取不存在的 `current.txt` | 同上，或下载 0.1.2+（支持解压后直接运行） |
| 配对时连不上 `localhost:5173` | 5173 是前端开发服务器，不是后端 | `--api=http://localhost:3000` |
| 配对码无效/过期 | 配对码 10 分钟有效、只能用一次 | 在「我的设备」重新生成 |
| `Assertion failed: process_title ... util.c` | Windows 下 Node 进程标题为空（旧版 GUI 直接管道启动） | 升级到 0.1.5+；GUI 已改为独立隐藏进程启动 |
| `kicad-python (kipy) not available` | 官方 KiCad 的 Python 不自带 kipy | 升级到 **0.1.7+**（已内置 kipy 依赖）；旧版执行 `"<KiCad>\bin\python.exe" -m pip install kicad-python==0.7.1` |

## 配置

优先级：CLI 参数 > 环境变量 > `~/.jxagent-connector/config.json` > KiCad 配置 > 常见安装路径。

| 项 | 环境变量 | 说明 |
|---|---|---|
| Python | `KICAD_PYTHON` | KiCad 自带 `python.exe`；默认从 `%APPDATA%\kicad\10.0\kicad_common.json` 的 `api.interpreter_path` 推导 |
| kicad-cli | `KICAD_CLI` | 默认取 Python 同目录的 `kicad-cli.exe` |
| API 地址 | `API_URL` | 配对与自动更新使用，默认 `https://agent.aimachip.com` |
| 云端地址 | `CLOUD_URL` | 默认 `wss://agent.aimachip.com/ws/connector` |
| 设备 ID | `DEVICE_ID` | 默认 `dev_local` |
| 设备 token | `DEVICE_TOKEN` | 默认 `dev_token`（仅本地联调） |
| 扫描根目录 | `--roots` | `list` / `project.list` 使用，默认 `~/Documents`、`~/Desktop` |
| 调试日志 | `DEBUG=1` | 输出 JSON 行日志到 stderr |

## 协议（P0）

```jsonc
// 连接器 → 云端
{ "type": "hello", "deviceId": "dev_1", "platform": "win32",
  "connectorVersion": "0.1.0", "kicadVersion": "10.0.7",
  "capabilities": ["pcb.read", "schematic.read", "project.meta"] }

// 云端 → 连接器
{ "type": "hello.ok", "sessionId": "s_1", "scopes": ["pcb.read"],
  "limits": { "maxOpsPerCall": 50, "timeoutMs": 30000 } }

// 双向 RPC
{ "type": "rpc.request", "id": "r1", "method": "pcb.state", "params": {} }
{ "type": "rpc.response", "id": "r1", "ok": true, "data": { /* ... */ } }
{ "type": "rpc.response", "id": "r1", "ok": false,
  "error": { "kind": "UNAVAILABLE", "message": "..." } }

// 心跳
{ "type": "ping" }  /  { "type": "pong" }
```

设备 token 通过 `x-device-token` 请求头传递（不走 URL）。连接器只建立**出站**连接，不监听端口。

### 方法白名单

| 方法 | 作用 | 副作用 |
|---|---|---|
| `ping` | 往返时延 | 无 |
| `probe` | KiCad/API 版本、当前文档 | 无 |
| `pcb.state` | 板级摘要 + 器件样本 | 无 |
| `pcb.selection` | 当前选中对象 | 无 |
| `schematic.state` | 原理图页/符号统计 | 无 |
| `project.list` | 扫描 `.kicad_pro`，只回名称与路径哈希 | 无 |
| `project.open` | 导出网表并投影：页 / 器件 / 网络 / BOM | 只读（运行 kicad-cli） |
| `project.open_in_kicad` | 用系统默认程序打开本地 `.kicad_pro` | 只读（启动 KiCad） |
| `project.erc` | `kicad-cli sch erc --format json` | 只读 |
| `project.drc` | `kicad-cli pcb drc --format json` | 只读 |
| `project.plan_ops` | 解析原理图，返回 diff 与 revision | 只读（不落盘） |
| `project.apply_ops` | 备份 → 改值/字段 → 原子写 → 网表校验（失败回滚） | **写**（需 `confirmed`） |
| `project.backups` | 列出本机备份清单 | 只读 |
| `project.restore` | 用备份覆盖工程文件 | **写**（需 `confirmed`） |
| `pcb.plan_ops` | 校验当前板子，计算线宽/移件 diff | 只读 |
| `pcb.netclasses` | 读取网络类、网络数与默认线宽 | 只读 |
| `pcb.design_rules` | 读取 `.kicad_pro` 的最小线宽/间距 | 只读 |
| `draft.import` | 接收云端草稿 ZIP，解压到草稿目录 | **写**（新建目录，不改现有工程） |
| `pcb.apply_ops` | 备份 → commit → update → push → save | **写**（需 `confirmed`） |
| `pcb.restore` | 恢复文件 + `board.revert()` | **写**（需 `confirmed`） |

### 错误码

`FAILED_PRECONDITION`（没有打开板子）、`UNAVAILABLE`（KiCad/Python 连不上）、`DEADLINE_EXCEEDED`、`INVALID_ARGUMENT`、`PERMISSION_DENIED`、`CONFLICT`、`INTERNAL`。

## 安全边界（P0）

- 只读：桥接脚本不调用任何写/保存 API；
- 路径白名单：`project.list` 只扫描配置的根目录，输出仅名称 + SHA-256 前 32 位；
- 方法白名单：未知方法直接 `INVALID_ARGUMENT`；
- 不执行模型生成的代码：桥接脚本固定、参数走 JSON stdin；
- 超时与输出上限：单次 30 s、4 MB，超限杀进程。

## 已验证

| 项 | 结果 |
|---|---|
| KiCad 版本 | 10.0.7-16-g9394981f2e（华秋 10.0） |
| Python / kipy | 3.11.5，`F:\KiCad\bin\python.exe` 自带 kipy |
| IPC | 已连着正在运行的 PCB 编辑器，读取到当前板 `1.kicad_pcb` |
| 端到端 | mock 云端握手 → `pcb.state` → `pcb.selection`，全部通过 |
| 工程发现 | KiCad demo 目录 36 个工程，0.37 s |
| 工程投影 | `ecc83-pp`：1 页 / 15 器件 / 13 网络 / 11 BOM 行，约 1.1 s |
| ERC / DRC | ERC 0 违规；DRC 2 warning（丝印压板边），约 4.8 s / 8.1 s |
| 可回滚修改 | 副本工程改 R1/R2 `1.5K → 2.2K`，网表校验通过；restore 后恢复原值 |
| PCB 修改 | 隔离实例上 `Net-(P3-P1)` 线宽 0.8→0.5，文件 `0.8mm` 57→52；回滚恢复 57 |
| 选中 + DRC | 选中 3 段走线改 0.3mm；DRC `0 error / 17 warning`；回滚后 0.3mm 清零 |
| 选中项固化 | 生成计划后改选其他走线，apply 仍只改原 3 段（A=0.3，B=0.8） |
| DRC 差异 | 0.8→0.5mm 新增 0；0.8→0.05mm 新增 7 条最小线宽错误 |
| 删除选中 | 删 2 段走线：59→57，DRC 新增 1 条未连接；回滚恢复 59 |
| DRC 线宽修复 | 0.05mm 产生 7 条错误 → 修复到 0.2mm：新增 0 / 消除 7 |
| 设计规则 | 副本工程 `min_track_width=0.3`，`pcb.design_rules` 返回 0.3 |
| 网络类批量 | pic_programmer `POWER` 类 40 段 0.8→1.0mm；DRC 新增 25 条间距/规则冲突 |
| 按封装改字段 | ecc83 电阻封装命中 4 个位号，统一 Datasheet 后可回滚 |
| DRC 缓存 | 按文件 SHA-256 命中，单测通过（读写/过期） |

## 下一步（P1）

1. 云端设备配对接口 + `eda_devices` / `eda_grants` 表；
2. `project.open` 与工程级授权；
3. 本地解析 `.kicad_sch` / `.kicad_pcb` 投影（页/器件/网络/BOM）；
4. ERC/DRC 封装（`kicad-cli`）与预览渲染。
