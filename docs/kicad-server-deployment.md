# 服务端 KiCad 配置指南

服务端 KiCad 相关只剩 **硬件生成 / 预览** 需要配置；本地 KiCad 工程由用户电脑上的小助手连接器处理，服务器不需要安装 KiCad。

> 历史说明：服务端“KiCad 工程作业”（`/api/kicad/jobs`、mixelpixx MCP、`eda-worker` 镜像）已从系统中移除；相关设计文档仅作历史记录。

## 1. 硬件生成 / 预览

流程：需求 → `design.yaml` → `deploy/kicad-generator/generate.py`（Traceforge）→ `kicad-cli` 导出/校验。

### 1.1 推荐镜像

默认根 `Dockerfile` 基于 `node:22-alpine`，没有 Python 和 `kicad-cli`。使用：

- [deploy/kicad-app/Dockerfile](../deploy/kicad-app/Dockerfile)：`kicad/kicad:9.0` + Node 22 + Python venv（traceforge-pcb）+ `kicad-cli`
- [docker-compose.kicad.yml](../docker-compose.kicad.yml)：切换 app 镜像、内存上限 2G、挂载预览与额外库卷

```bash
cd /www/wwwroot/cloudAgent
docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build
```

首次构建镜像较大（约数 GB），需要 Docker Hub / npm / PyPI 网络与足够磁盘。

国内网络下 pip 下载依赖（files.pythonhosted.org）经常只有几 KB/s 并超时。在 `.env` 增加：

```ini
PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/
PIP_DEFAULT_TIMEOUT=60
PIP_RETRIES=5
```

compose 会把它们作为 build args 传给 `deploy/kicad-app/Dockerfile`（pip 带 `--timeout`/`--retries`/`--prefer-binary`），重新执行
`sh deploy/up-kicad.sh` 即可。这些 ARG 声明在 `RUN npm ci` 之后，只影响 pip 层，不会让已缓存的 apt/npm 层失效。

### 1.2 目录与文件

- `deploy/kicad-generator/generate.py`：必须随代码同步到服务器并参与镜像构建。
- **不要上传 Windows 的 `.venv/`、`previews/`**；Linux venv 在镜像里创建（`.dockerignore` 已排除）。
- 预览产物写入 `data/kicad-previews/`；额外器件库默认 `data/kicad-curated/`。
- compose overlay 已把两者挂成命名卷：`kicad_previews`、`kicad_curated`。
- **官方 KiCad 库在镜像内**（`kicad/kicad:9.0`，Debian 包布局）：
  - 符号：`/usr/share/kicad/symbols`
  - 封装：`/usr/share/kicad/footprints`
  - 3D：`/usr/share/kicad/3dmodels`
  服务端会自动探测该路径（`findKicadLibraries()` 的默认根之一，见 `src/hardware/kicadLibrary.ts`）。
  换基础镜像或自定义安装位置时，用 `KICAD9_SYMBOL_DIR` / `KICAD9_FOOTPRINT_DIR`
  （或 `KICAD_SYMBOL_DIR` / `KICAD_FOOTPRINT_DIR`）显式指定。
  容器内查看：`docker compose exec app ls /usr/share/kicad/symbols | head`

### 1.2.1 器件库 / 器件目录在部署后的持久化（重要）

自建模组（CI-03T、SU-03T、JL-17T1……）分两部分，持久化方式不同：

| 数据 | 存在哪 | 重新 `up -d --build` 后 | 换机器 / 删卷 |
|---|---|---|---|
| 库文件（`.kicad_sym` / `.pretty`） | 仓库 `data/kicad-curated/` → 构建进镜像；运行时挂载 `kicad_curated` 卷 | entrypoint 按内容同步（**镜像为准**），镜像里的修正会覆盖卷里的旧文件 | 卷在则在；`docker compose down -v` 会丢 |
| 后台器件目录（引脚/试跑状态/启用） | MySQL 卷 `mysql_data` | **保留** | 新库/新机器需要种子导入 |

**库文件**：`deploy/kicad-app/Dockerfile` 在构建期把 `data/kicad-curated` 复制到 `/opt/kicad-curated-builtin`，
容器启动时 `entrypoint.sh` 按内容同步进 `/app/data/kicad-curated`（卷）：

- **镜像 = 唯一事实来源**：卷里没有的补上，内容不同的用镜像版本覆盖（启动日志打印
  `[kicad-curated] updated <文件>`），只在卷里存在的用户导入文件保留；
- 同步完自动跑 `scripts/check-curated-lib.mjs` 自检（1 脚必须左上、符号/封装编号必须一致），
  不通过**拒绝启动**——避免带着错封装继续生成板子；
- 想完全手动管理：`KICAD_CURATED_SYNC=0`；临时跳过自检：`KICAD_CURATED_CHECK=0`；
- **构建期**同样会跑一遍自检：`RUN node scripts/check-curated-lib.mjs /opt/kicad-curated-builtin`，
  坏库会让 `docker build` 直接失败，进不了镜像；
- 逻辑自测：`sh deploy/kicad-app/entrypoint.test.sh`（内容同步 / 用户文件保留 / SYNC=0 / 坏库拦截）。

> 历史部署的 `kicad_curated` 卷里如果有旧库（例如 SU-03T 封装 1 脚镜像翻转的版本），
> 新镜像首次启动会自动按镜像内容覆盖；若曾用 `docker volume create` 手工建过同名卷，
> Docker 不会用镜像初始化它——同样靠 entrypoint 同步。

**后台器件目录**：本地开发时录入的记录（`hardware_spec_parts`，含引脚、试跑结果、启用状态）
不会随镜像走，线上需要导入一次：

```bash
# 1) 本地（开发机）导出种子文件，随代码一起发版
npm run kicad:spec-parts-export          # → data/spec-parts-seed.json

# 2) 线上导入（幂等：按 lib_id 匹配，重复执行不会产生重复行）
docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
  npx tsx scripts/seed-spec-parts.ts

# 3) 重启 app，让已启用器件缓存生效（seed 是独立进程，不会刷新运行中的缓存）
docker compose -f docker-compose.yml -f docker-compose.kicad.yml restart app

# 4) 自检：管理后台「硬件 → 器件目录」应能看到器件；或
docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
  sh -c 'ls /app/data/kicad-curated && ls /app/data/kicad-curated/*.pretty | wc -l'
```

种子导入规则：已存在的器件**更新元数据/引脚但保留原有启用状态**；引脚/封装没变时也保留原试跑结论
（`updateSpecPart` 只在引脚指纹/封装真的变化时才把 `verify_status` 打回 unknown）；种子是“试跑通过”而库里没有记录的，
补写 `verify_status=ok` 并启用。新增自建模组后记得重新执行第 1 步导出。

**运行时导入的器件**（后台「按料号拉取」、生成中 Huaqiu `import_part`）写在 `kicad_curated` 卷里，
重建镜像/重启不会丢；但 `docker compose down -v` 或手工删卷会丢。备份：

```bash
docker run --rm -v cloud_agent_kicad_curated:/src -v "$PWD":/backup alpine \
  tar czf /backup/kicad-curated-$(date +%F).tgz -C /src .
```

### 1.3 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `KICAD_POC_DIR` | `<cwd>/deploy/kicad-generator` | 生成器目录，必须包含 `generate.py` |
| `KICAD_POC_PYTHON` | `<KICAD_POC_DIR>/.venv/bin/python` | 需能 `import traceforge`；overlay 为 `/opt/kicad-gen-venv/bin/python` |
| `KICAD_CLI` | 自动探测 `/usr/bin/kicad-cli` 等 | 预览生成使用的 kicad-cli |
| `KICAD_EXTRA_LIB_DIRS` | `data/kicad-curated` | LCSC/自建库，Linux 用冒号分隔 |
| `KICAD10_SYMBOL_DIR` / `KICAD10_FOOTPRINT_DIR` | 由 kicad-cli 路径推导 | 生成器使用的 KiCad 库 |
| `KICAD_SYMBOL_DIR` / `KICAD_FOOTPRINT_DIR` | 自动探测 | 器件检索使用的库 |
| `KICAD_ANCHOR_LAYOUT` | `1` | 生成器布局锚点开关，`0` 关闭 |
| `TRACEFORGE` | 空 | 可选，Traceforge CLI 兜底路径 |
| `EASYEDA2KICAD_BIN` | 空 | LCSC 器件导入工具路径 |
| `KICAD_SPEC_MODE` | `auto` | `auto` / `autonomous` / `catalog` |
| `KICAD_SPEC_AGENT` | `1` | 器件选型工具循环（唯一选型路径）；`0` 关闭后只能回退写死目录 `catalog`（一次性检索已下线） |
| `KICAD_COMPILE_TIMEOUT` | 按器件数自动（`120s + 4s × 器件数`，封顶 600s） | 单轮 `generate.py` 编译超时预算，单位**秒**（夹在 60–3600）；大板/慢机器可调大，例如 `900` |
| `KICAD_AUTO_ROUNDS` | `5` | 编译/修复轮次上限（夹在 2–8）；每轮最坏一次编译 + 一次 AI 修复 |
| `HUAQIU_SEARCH` | `1` | 网络器件库（Huaqiu 公共 API）开关；`0` 关闭（完全离线部署），与后台开关取与 |

overlay 镜像里已设置：

```ini
KICAD_POC_DIR=/app/deploy/kicad-generator
KICAD_POC_PYTHON=/opt/kicad-gen-venv/bin/python
KICAD_CLI=/usr/bin/kicad-cli
```

### 1.4 验证

```bash
docker compose exec app sh -lc '
  kicad-cli version &&
  /opt/kicad-gen-venv/bin/python -c "import traceforge; print(traceforge.__file__)" &&
  ls -l /app/deploy/kicad-generator/generate.py
'
```

然后在页面触发一次硬件生成，观察：

```bash
docker compose logs -f app --tail=200
```

成功日志会包含 Traceforge 编译、ERC/DRC、SVG/PNG 导出。

### 1.5 自检（不用等生成失败）

**页面内自检**：硬件设计页启动时会请求环境自检；容器缺少 Python/generate.py/kicad-cli 时，
「需求输入」上方会直接出现黄色提示（含缺失项与修复命令），并禁用「开始生成」。
点提示里的「重新检测」会执行一次真实探测（python 版本、traceforge 版本、kicad-cli 版本）。

**接口与脚本自检**：

```bash
# 1) 容器内检查（等价于页面提示的详细版）
sh deploy/check-kicad.sh

# 2) 接口自检（需登录 token；deep=1 会真的执行 python / kicad-cli）
curl -s -H "x-auth-token: <你的登录 token>" \
  "http://127.0.0.1:3000/api/kicad-preview/env?deep=1" | python3 -m json.tool

# 3) 用 overlay 一键重建（本仓库自带脚本）
sh deploy/up-kicad.sh
```

返回里 `env.ready=true` 才算可用；`env.missing` 会列出 `python` / `generatePy` / `kicadCli`，
`env.hints` 是可直接照做的修复建议。

> 默认 `node:22-alpine` 镜像的 `env.ready` 一定是 `false`——这是预期行为，用上面的 overlay 重建 app 即可。

### 1.6 本地开发机（不用 Docker）

本机需要 **Python 3.11+** 与 **KiCad 9/10（kicad-cli）**，然后在仓库根目录执行一次：

```bash
npm run kicad:setup
```

它会在 `deploy/kicad-generator/.venv` 建虚拟环境并安装 `traceforge-pcb`，
最后打印 Python / traceforge / kicad-cli 版本。国内网络慢时先设置：

```bash
# Windows PowerShell
$env:PIP_INDEX_URL = "https://pypi.tuna.tsinghua.edu.cn/simple"
# macOS / Linux
export PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
npm run kicad:setup
```

装好后 `npm run web` 即可；页面顶部的环境提示会自动消失。
`deploy/kicad-generator/run.ps1` 用的是同一个 `.venv`，两者可以互相复用。

## 2. 本地 KiCad 工程

这条链路**不在服务端安装 KiCad**：

- 用户电脑安装 KiCad 10 + 小助手（连接器），配对后小助手连接 `/ws/connector`。
- 工程文件留在用户电脑；平台只保存工程投影（器件/网络/BOM）与问答记录。
- AI 修改先生成计划，用户确认后由小助手写入本地工程并做备份。
- 部署侧只需要保证 `/ws/connector` 反向代理、连接器安装包可用（`data/connector`）。

## 3. 注意事项

- **推理模型预算**：`deepseek-v4-pro` 等推理模型会先消耗推理 token。可在管理后台「模型配置 → 最大输出 Tokens」按模型设置（含推理，0=自动：默认 32768，`finish_reason=length` 时自动放大到 65536 重试）；推理模型建议显式设为 65536。前端 `/auto` 超时为 20 分钟，推理模型单次生成可能需要 3–5 分钟。
- **版本一致**：预览生成器 `build_direct()` 目前按 KiCad 9 编译，`kicad-cli` 与 `symbols/`、`footprints/` 必须来自同一套 KiCad 9 安装；不要混用 KiCad 10 的库。
- **无头依赖**：镜像里建议有 `fonts-noto-cjk`（中文预览）、`libgl1` 等；缺字体常导致预览异常。
- **资源**：KiCad 生成比普通 API 吃内存，app 至少 2G；不要并发跑多个生成（当前串行）。
- **持久化**：`kicad_previews`、`kicad_curated` 卷不要删；否则历史预览和导入库会丢。
- **安全**：`3000/3012` 只绑 `127.0.0.1`，由宿主机 Nginx 反代；不要暴露生成接口。
- **改环境变量/代码后要重建**：`docker compose ... up -d --build`，只 `restart` 不会更新镜像内生成器或 venv。
- **不要把 Windows 路径/venv 带进容器**：`KICAD_POC_DIR`、`KICAD_POC_PYTHON`、`KICAD_CLI` 都必须是容器内路径。

## 4. 故障排查

| 报错 | 原因 | 处理 |
|---|---|---|
| 未找到 KiCad 生成器 Python 环境 | 用了默认 `node:22-alpine` 镜像（没有 Python），或 `KICAD_POC_PYTHON` 指向的 venv 不存在 | 用 overlay 重建：`sh deploy/up-kicad.sh`；或容器内创建 venv 并设置变量 |
| 页面顶部「当前部署缺少硬件生成环境」 | 同上一行的路径检查未通过 | 点「重新检测」或 `sh deploy/check-kicad.sh` 看 `env.missing` / `env.hints` |
| 未找到 kicad-cli | `KICAD_CLI`/PATH 不对 | 容器内 `command -v kicad-cli`，设置 `KICAD_CLI` |
| 未找到 generate.py | 没同步 `deploy/kicad-generator` | 同步后用 `--build` 重建 |
| `ModuleNotFoundError: traceforge` | venv 没装 requirements | `pip install -r deploy/kicad-generator/requirements.txt` |
| `pip install` 报 `Requires-Python >=3.11` | 基础镜像 Python 太老 | 用 `kicad/kicad:9.0`（Debian 12 自带 Python 3.11），或换 Python 3.11+ 基础镜像 |
| 生成慢/超时 | 大工程、CPU 不足 | 降低复杂度；当前生成串行 |
| 容器 OOM | 内存限制太小 | 使用 overlay（2G）或提高内存 |

相关文件：

- [deploy/kicad-app/Dockerfile](../deploy/kicad-app/Dockerfile)
- [docker-compose.kicad.yml](../docker-compose.kicad.yml)
- [deploy/up-kicad.sh](../deploy/up-kicad.sh)
- [deploy/check-kicad.sh](../deploy/check-kicad.sh)
- [deploy/kicad-generator/generate.py](../deploy/kicad-generator/generate.py)
- [.env.example](../.env.example)
