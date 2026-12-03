# Cloud Agent

基于 LLM 的云端智能体服务：用户对话 → 自动识别编程/咨询任务 → 通过 WebSocket 派发给远程执行器（Studio / OmniHIL）执行 → SSE 流式回传结果。

## 架构（前后端分离）

```text
frontend/  Vue 3 + Vite + TS SPA  ──/api (REST + SSE)──▶  src/  Express API
   Nginx                                                      ├─ MySQL / Redis
                                                              └─ WS 网关 /ws/executor ◀─ 执行器
```

- `src/` 后端：Express 5 + TypeScript + LangChain + MySQL + Redis + ws（纯 API，不托管静态资源）
- `frontend/` 前端：Vue 3 + Vite + TS + Pinia + Vue Router + Element Plus（后台按需加载）

## 本地开发

```bash
# 1) 后端（默认 :3000，WS :3011）
npm install
npm run web

# 2) 前端（:5173，已配置 /api 代理到后端）
npm --prefix frontend install
npm run frontend:dev
```

打开 http://localhost:5173 。前端开发环境通过 Vite 代理访问后端，无需 CORS。

### 本地硬件生成（可选）

对话和页面都能用，但点「开始生成」需要本机有 **Python 3.11+** 和 **KiCad 9/10（kicad-cli）**。
首次准备（只需要跑一次，之后可重复执行）：

```bash
npm run kicad:setup      # 在 deploy/kicad-generator/.venv 里装好 traceforge-pcb，并自检
```

脚本会：找到本机 Python（要求 3.11+）→ 建 venv（复用系统已装依赖）→ 安装
`traceforge-pcb` → 跑一次真实探测（import traceforge + kicad-cli 版本）。
国内网络慢时先设置镜像再执行：

```bash
# Windows PowerShell
$env:PIP_INDEX_URL = "https://pypi.tuna.tsinghua.edu.cn/simple"
npm run kicad:setup
```

装好后 `npm run web`，页面「需求输入」上方不会再出现缺少环境的提示；也可以在
`http://127.0.0.1:3000/api/kicad-preview/env?deep=1` 查看自检结果（需要登录 token）。

> 如果不用页面、只想直接跑生成器：`deploy/kicad-generator/run.ps1` 会自己建 venv 并执行
> `generate.py`。两者用的是同一个 `.venv`（已被 `.gitignore`/`.dockerignore` 排除）。

## 生产部署（Docker Compose）

前端**不在 Docker 里构建**。`vite build` 峰值内存约 2.5 GB（`@tscircuit/runframe/preview`
单个 chunk 就有 11.8 MB），2 GB 内存的 ECS 会在构建阶段被 OOM 打爆。所以改成本地打包、服务器只拷贝产物，镜像里只有 Nginx + `dist`。

> 各目录的职责、三个 `dist/` 的区别，以及「哪些目录需要上传 / 不需要上传」的完整清单，
> 见 [docs/目录说明与部署清单.md](docs/目录说明与部署清单.md)。

### 1. 本地打包（开发机）

```bash
cd frontend
npm ci            # 首次安装；仓库自带 .npmrc（legacy-peer-deps=true，绕过 3d-viewer 的 peer 冲突）
npm run build     # vue-tsc 类型检查 + vite build，产物在 frontend/dist
```

- 需要 Node.js 22+；构建时峰值内存约 2.5 GB，构建机内存不足时先加 swap（见下方“常见问题”）。
- 也可以在仓库根目录执行 `npm run frontend:build`，效果相同。
- `VITE_*` 变量是**打包时写入** `dist` 的：生产打包前确认 `frontend/.env` 中
  `VITE_API_BASE_URL=/api`（由 Nginx 反代到后端），需要不同环境时再加 `frontend/.env.production`。

### 2. 同步产物到服务器

```bash
# 推荐：rsync，只传有变化的文件
rsync -avz --delete frontend/dist/ root@<服务器>:/www/wwwroot/cloudAgent/frontend/dist/

# 或者 scp（先删掉服务器上的旧目录，避免 scp -r 在已有 dist 里再套一层 dist）
ssh root@<服务器> 'rm -rf /www/wwwroot/cloudAgent/frontend/dist'
scp -r frontend/dist root@<服务器>:/www/wwwroot/cloudAgent/frontend/
```

> Windows 开发机可用 PowerShell 自带的 `scp`（同样建议先删服务器上的旧 `dist`，再
> `scp -r .\dist root@<服务器>:/www/wwwroot/cloudAgent/frontend/`），
> 或先 `tar -czf dist.tgz -C frontend dist` 打包上传，在服务器上 `tar -xzf dist.tgz -C frontend/` 解压。
> ⚠️ `frontend/dist` 写在 `.gitignore` 里，**不会被 git 提交**。若通过 git 发布，需要在 CI 里构建，
> 或像上面那样单独同步 `dist` 目录；否则服务器上的镜像会包含旧的前端产物。

### 3. 服务器构建并启动

```bash
cd /www/wwwroot/cloudAgent
docker compose up -d --build               # 构建并启动 frontend/app/mysql/redis
docker compose up -d --build app           # 只重建后端
docker compose up -d --build frontend      # 只重建前端（需先同步 frontend/dist）
```

> `frontend` 容器内 Nginx 监听 80，compose 映射到宿主机 `127.0.0.1:${FRONTEND_PORT:-8080}`；
> 宿主机 Nginx 把 `/` 反代到 `8080`，`/api/` 直连 `3000`，`/ws/*` 分别到 `3011/3012`。
> 宝塔 Docker 项目的反向代理列表保持 `/`→8080、`/api/`→3000、
> `/ws/executor`→3011、`/ws/connector`→3012 即可。
> 如果不想用前端容器，也可以删除面板的 `/` 反代，改为宿主机直接托管 `frontend/dist`，
> 并自行配置静态站点（`/api`、`/ws/executor`、`/ws/connector` 仍按上面的端口反代）。
> `app` 的 `3000/3011/3012` 和 `frontend` 的 `8080` 都只绑定宿主机 `127.0.0.1`；
> 若执行器需要直连 `3011`，或连接器需要直连 `3012`，再把对应端口改成 `0.0.0.0` 并放行安全组。

`frontend/Dockerfile` 现在只有一个 `nginx:stable-alpine` + `COPY dist`，构建十几秒完成，
不占用 Node 构建内存，服务器也不需要 swap。

- 前端（容器 Nginx）：`http://127.0.0.1:8080`，负责 SPA 回退 + `/api` 反向代理（已关闭缓冲以支持 SSE 长连接），公网只通过宿主机 Nginx 的 443 访问
- 宿主机 Nginx：`/` → `127.0.0.1:8080`，`/api/` → `127.0.0.1:3000`，
  `/ws/executor` → `3011`，`/ws/connector` → `3012`
- 后端 `app` 仅提供 API，不托管任何静态页面
- KiCad 连接器网关：`app` 额外监听 `3012`（`CONNECTOR_WS_PORT`），默认只绑定宿主机
  `127.0.0.1`，由宿主机 Nginx 以 `wss://<域名>/ws/connector` 转发；若让连接器直连
  `ws://<服务器>:3012`，需把 compose 中该端口改为 `0.0.0.0` 并放行安全组。
  修改 compose 后在服务器执行 `docker compose up -d app` 重建容器。
- 连接器默认连 `ws://<服务器>:3012/ws/connector`；公网部署建议走上面的 TLS 反向代理，
  连接器改用 `wss://<域名>/ws/connector`。

### 硬件生成需要的 app 镜像

默认根 `Dockerfile` 基于 `node:22-alpine`，**没有 Python 与 `kicad-cli`**，硬件生成/预览（`/api/kicad-preview/auto`）
会报「未找到 KiCad 生成器 Python 环境」。需要真实硬件生成时，改用带 KiCad 的 app 镜像：

```bash
# 仓库根目录；镜像明显更大，首次构建需要联网、耗时更长
docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build
# 等价的一键脚本
sh deploy/up-kicad.sh
```

构建完成后可以自检（不用等生成失败）：

```bash
sh deploy/check-kicad.sh        # 容器内检查 python / traceforge / kicad-cli / generate.py
curl -s -H "x-auth-token: <token>" "http://127.0.0.1:3000/api/kicad-preview/env?deep=1"
```

硬件设计页启动时也会自动做一次路径自检：缺少环境时，「需求输入」上方会直接提示缺失项并禁用「开始生成」。

该镜像基于 `kicad/kicad:9.0`，安装 Node 22、Python venv（`traceforge-pcb`）与 `kicad-cli`，
并把 `KICAD_POC_DIR=/app/deploy/kicad-generator`、`KICAD_POC_PYTHON`、`KICAD_CLI` 指向镜像内路径。

> `deploy/kicad-generator/` 必须随代码同步到服务器（不要只传 `src/` 和 `frontend/dist`）。
> 如果使用你自己的 KiCad 镜像，请确保容器内能执行 `python3` / `kicad-cli`，并设置
> `KICAD_POC_DIR`、`KICAD_POC_PYTHON`、`KICAD_CLI` 三个环境变量。
> 不需要硬件生成的部署继续用 `docker compose up -d --build` 即可。

### 器件库与器件目录同步（自建模组）

自建模组（CI-03T、SU-03T、JL-17T1 …）分两部分，持久化方式不同：

| 数据 | 存在哪 | 重新 `up -d --build` 后 |
|---|---|---|
| 库文件 `.kicad_sym` / `.pretty` | 仓库 `data/kicad-curated/` → 打进镜像；运行时挂 `kicad_curated` 卷 | 容器启动时由 `entrypoint.sh` 合并进卷，**保留** |
| 后台器件目录（引脚/试跑/启用） | MySQL 卷 `mysql_data` | **保留**；但本地开发库录入的记录**不会自动到线上** |

> ⚠️ Docker 只在卷**首次创建**时用镜像内容初始化。线上已有 `kicad_curated` 卷时，镜像里新加的库
> 不会自动出现——所以 `deploy/kicad-app/entrypoint.sh` 会在每次启动时把镜像内置副本
> （`/opt/kicad-curated-builtin`）合并进 `/app/data/kicad-curated`：默认只补缺失文件，不覆盖卷里已有的
> （用户导入的优先）；`KICAD_CURATED_SYNC_FORCE=1` 覆盖同名文件，`KICAD_CURATED_SYNC=0` 跳过。

**发版三步**：

```bash
# 1) 开发机：导出后台器件目录（本地新增/修改器件后都要重新导出）
npm run kicad:spec-parts-export          # → data/spec-parts-seed.json，随代码一起发版

# 2) 服务器：重建并启动（entrypoint 自动把新库合并进 kicad_curated 卷）
docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build

# 3) 服务器：幂等导入器件目录（按 lib_id 匹配，重复执行不会重复建行）
docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
  npx tsx scripts/seed-spec-parts.ts
```

种子导入规则：已存在的器件更新元数据/引脚、**保留原有启用状态**；引脚与封装没变化时也保留原试跑结论
（只有真的改了引脚/封装才作废）；种子是“试跑通过”而线上没记录的，补写 `verify_status=ok` 并启用。

**部署后自检**：

```bash
# 容器内库文件
docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
  sh -c 'ls /app/data/kicad-curated/*.kicad_sym'

# 后台页面：硬件 → 器件目录（应有 ci03t/ci73t/ci95c/jl17t/su03t/su23t/su63t 共 7 条）、
#           库数据（同样 7 个自建库）
```

**备份 / 手工同步**（运行时导入的器件写在卷里，`down -v` 会丢）：

```bash
# 备份
docker run --rm -v cloud_agent_kicad_curated:/src -v "$PWD":/backup alpine \
  tar czf /backup/kicad-curated-$(date +%F).tgz -C /src .

# 不走 entrypoint、手工把仓库里的库塞进容器
docker cp data/kicad-curated/. cloud-agent:/app/data/kicad-curated/
```

完整说明见 [docs/kicad-server-deployment.md §1.2.1](docs/kicad-server-deployment.md)。

### 常见问题

- **`COPY failed: dist: not found`**：服务器上的 `frontend/dist` 不存在或为空，先完成第 1、2 步；
- **`failed to solve: failed to read dockerfile: .../frontend/Dockerfile`**：服务器上只有 `frontend/dist`，
  缺少 `frontend/Dockerfile` / `frontend/nginx.conf`。需要把整个 `frontend/` 目录（排除 `node_modules`）
  同步到服务器，再执行 `docker compose up -d --build frontend`；只同步 `dist` 是不够的。
- **项目根目录出现 `pip-install-*` / `pip-unpack-*` / `pip-build-tracker-*` 等目录**：
  pip 安装中断留下的临时目录，可以直接删（`.gitignore` / `.dockerignore` 已忽略，不会进镜像）；
  新版 `npm run kicad:setup` 会把临时目录放到系统 TEMP，不再落在项目里。
- **构建机内存不足**：临时加 4 GB swap 后再 `npm run build`：
  ```bash
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  ```
- **接口报 `Incorrect arguments to mysqld_stmt_execute`**：MySQL 8.0.22+ 对预编译语句的
  `LIMIT ?` / `OFFSET ?` 参数类型更严格，mysql2 用 `execute` 绑定数字会失败。分页查询已统一改用
  `query()`（或把服务端算好的整数直接拼进 SQL），回归测试见 `tests/mysql-limit-placeholder.test.ts`；
  新写查询不要再用 `.execute` 绑 LIMIT/OFFSET。
- **启动报 `The requested module '../config' does not provide an export named 'loadConfig'`**：
  说明构建上下文里的源码不全（典型是 `src/config.ts` 没同步、残留旧的 `src/config/index.ts`）。
  删掉旧的 `src/config/` 目录、**把完整仓库同步到服务器后重建**，不要只覆盖个别文件：
  `docker compose build --no-cache app && docker compose up -d app`（KiCad 版用 `sh deploy/up-kicad.sh`）。
- **不想在本地装 Node**：也可以在一台内存 ≥ 4 GB 的 Linux 机器（或 CI）上执行 `npm run build`，
  再把 `dist` 同步到服务器；服务器始终只做拷贝。

## 环境变量

见 `.env.example`。前端可配置项见 `frontend/.env.example`
（`VITE_API_BASE_URL`、`VITE_DEV_API_TARGET`）。对话模型相关配置不再放在 `.env`，统一在管理后台维护。

## 构建校验

```bash
npm run typecheck          # 后端类型检查
npm run frontend:build     # 前端类型检查 + 生产构建（产物 frontend/dist，部署时直接用）
```

## 登录与注册

- 注册：用户名（仅显示）、手机号、密码、短信验证码
- 登录：手机号 + 密码；迁移前的旧账号如果未绑定手机号，仍可临时用用户名登录
- 找回密码：手机号 + 短信验证码 + 新密码
- 用户信息：点击页面右上角/侧栏的用户名打开账号菜单，进入 `/account/profile` 可修改用户名和手机号；修改手机号需校验当前密码
- 修改密码：点击账号菜单进入 `/account`，校验当前密码
- 退出登录：账号菜单中直接退出
- 管理员可在“管理后台 → 用户管理”修改任意用户密码
- 登录会话有效期 30 天

短信使用互亿无线验证码接口，配置统一在 **管理后台 → 平台配置 → 短信配置** 中维护，不再从 `.env` 读取：

- API ID / API KEY
- 短信接口地址
- 验证码密钥（用于哈希存储；留空自动生成）
- 验证码有效期（默认 600 秒）
- 同一手机号发送冷却（默认 60 秒）

配置保存在 MySQL `sms_settings` 表。验证码错误 5 次后失效；短信只发送验证码变量，模板为“您的验证码是【变量】，【10】分钟有效。”

## 软件设计对话推荐问题

新建对话且还没有历史消息时，对话窗口中间会显示推荐问题，点击后填入输入框，可继续编辑再发送。

- 配置入口：**管理后台 → 软件设计配置 → 推荐问题**
- 支持添加、编辑、启停、排序和删除；停用或未配置任何推荐问题时，推荐区域不显示
- 配置保存在 MySQL `recommended_questions` 表
- 对话页接口：`GET /api/recommended-questions`（只返回已启用项）
- 管理接口：`GET /api/recommended-questions/all`、`POST/PUT/DELETE /api/recommended-questions`

## 平台品牌

平台名称、版本标识（默认“内测版”）和 Logo 在 **管理后台 → 平台配置 → 平台设置** 中维护：

- 平台名称会同步到首页、登录页、聊天侧栏、硬件页、分享页和管理后台
- 版本标识显示在平台名称右侧
- Logo 支持 PNG / JPEG / WebP / GIF，最大 1.5MB；未上传时显示名称前两个字符
- 配置保存在 MySQL `platform_settings` 表，公开接口为 `GET /api/platform`

## 对话模型配置

模型不再从 `.env` 读取，统一在 **管理后台 → 平台配置 → 模型配置** 中维护。支持配置多个模型，其中只有一个默认模型：

- 显示名称：管理后台和硬件工作台下拉框展示的名字
- 模型标识：传给 OpenAI 兼容接口的 `model` 名称，例如 `deepseek-flash`
- API Key：每个模型可单独配置，仅保存在服务端数据库，管理接口不回传明文；编辑其它字段时留空表示不修改
- Base URL：OpenAI 兼容接口地址，例如 `https://api.deepseek.com/v1`
- Temperature：0–2
- 系统提示词：对话使用
- 历史 Token 上限：对话发送给模型的历史消息上限，默认 64000
- 最大输出 Tokens：该模型单次生成上限（含推理 tokens）。0=自动（硬件链路默认 32768，截断时放大到 65536）；推理模型建议显式设为 65536
- 启用/停用、排序、是否为默认模型

配置保存在 MySQL `model_configs` 表。对话使用默认模型；硬件生成的模型下拉框复用这里的已启用模型，默认模型也作为硬件默认模型。保存后新请求立即使用最新配置，运行中的对话助手会在下一次请求时自动重建模型。未配置可用模型或默认模型缺少 API Key 时，对话接口会返回明确提示。

首次启动会从旧版 `model_settings` 单模型配置和 `hardware_models` 硬件模型列表自动迁移；新部署默认创建一个模型，需要在管理后台补充 API Key。旧版 **硬件模型配置** 页面已移除，统一在本页面维护。

## 对话工具（联网搜索 / 软件知识库 / 芯片文档）

对话 Agent 通过函数调用使用下列只读工具，每次调用（成功、失败、拒绝）都会写入 `tool_audits`，
可在 **管理后台 → 知识与工具 → 工具调用审计** 按工具名筛选：

| 工具 | 说明 |
| --- | --- |
| `web_search` | 联网搜索（`mcp.aimachip.com` 的 llmSearch 接口） |
| `get_current_time` | 当前日期时间（默认 `Asia/Shanghai`） |
| `search_software_knowledge` / `get_software_skill` | 文档站软件知识与 Skill；文档站不可用时回退本地缓存 |
| `list_chip_docs` / `search_chip_docs` / `read_chip_doc` | SmartPi 文档站（芯片、软件、平台、硬件、示例）只读检索 |

芯片文档工具走文档站的 Streamable HTTP MCP 端点，实现见 [src/mcp/httpClient.ts](src/mcp/httpClient.ts)
（极简 MCP HTTP 客户端，不引入完整 SDK）与 [src/mcp/chipDocs.ts](src/mcp/chipDocs.ts)（工具封装与结果格式化）：

- 配置（`.env`）：`SMARTPI_DOCS_ENABLED`（默认 `1`，设 `0` 关闭这三个工具）、`SMARTPI_DOCS_MCP_URL`、
  `SMARTPI_DOCS_SITE_URL`（后台“查看文档”跳转地址；留空则从 MCP 地址去掉 `/mcp`）、
  `SMARTPI_DOCS_TIMEOUT_MS`（默认 20000）、`SMARTPI_DOCS_INIT_TIMEOUT_MS`（默认 10000）
- 端点：默认即文档站 `https://jxdocs--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/mcp`；
  本地开发可用 `http://localhost:4321/mcp`；文档站 Docker 部署把端口映射到宿主机 4322 时，
  `app` 容器里不能用 `localhost`，要填宿主机可达地址（或用公网域名）
- 文档站连续失败 3 次会熔断 60 秒，工具直接返回可读提示，避免每轮对话都卡在超时上
- 冒烟测试：`npm run docs:smoke`（握手、`list_pages`、`search_docs`、`get_page` 四项）
- 检索约定沿用文档站：`filters` 值区分大小写且精确匹配；`sdkVersion`、`chip` 是资料基线，
  `source-checked` 只表示静态来源核对，编译与硬件验证仍需另行确认
- 软件知识/Skill 已迁移到文档站：对话工具优先查文档站，失败才回退 `software_knowledge` /
  `software_skills` 本地缓存；**管理后台 → 知识与工具**中的软件知识/Skill 已改为只读并提供
  “查看文档”跳转，不再写入数据库

## 产品封面（内置 + 后台可配置）

产品封面存在 `product_images`（`role='cover'`，每产品一张）。为了不让新产品的首页卡片空着，
内置了一组封面并支持后台配置：

- **内置封面**：随代码发布在 `assets/product-covers/`（16:9 JPG，`cover-01`…`cover-08`），
  服务启动时幂等播种到 `product_cover_presets` 表并复制到 `data/product-covers/`
  （`PRODUCT_COVER_DIR` 可覆盖目录）。之后往 assets 里新增图片，下次启动会自动补进库。
- **后台配置**：管理后台 **用户与产品 → 产品封面** 可以停用/启用（只有启用中的参与随机分配）、
  改名、上移/下移排序、上传自定义封面（可删除）；内置封面只能停用，删了下次启动会被重新播种。
  另有「给缺封面的产品补图」按钮，给功能上线前创建的老产品批量补随机封面。
- **新产品的默认封面**：`POST /api/products` 不传 `coverDataUrl` 时，从启用中的封面里随机挑一张
  **复制**成产品封面（之后预设删改都不影响已分配的产品）；传了 `coverDataUrl` 就用用户自己的。
  用户在产品页上传新封面会按原有逻辑覆盖默认封面。
- **接口**：`GET /api/admin/product-covers`、`POST /api/admin/product-covers`（data URL 上传）、
  `PATCH/DELETE /api/admin/product-covers/:id`、`POST /api/admin/product-covers/backfill`；
  图片读取走 `GET /api/product-covers/media/:key`（随机 32 位 key，公开不可枚举）。
- 封面池里没有启用项时不分配封面，产品按原有「无封面」样式展示。

## 硬件设计（KiCad 链，现行）

新生成不走 tscircuit，流程是 **需求 → design.yaml → Traceforge 编译 KiCad 工程 →
kicad-cli ERC/DRC → 自动修复（≤3 轮）→ 保存版本**：

- **对话内**：确认需求简报（纯硬件或软硬结合）后调用 `POST /api/hardware/chat/start`
  建项目并入队，worker（`src/hardware/jobs.ts`）后台生成；卡片轮询
  `GET /api/hardware/projects/:id/card`，显示阶段、轮次、**生成日志**（
  `GET /api/hardware/jobs/:id/logs`）与结果（原理图/PCB/指标），
  可下载 KiCad 工程 / Gerber，或点「去硬件设计查看」进工作台。
- **工作台**：`/product/:id/hardware` → 需求框 → 「开始生成」→
  `POST /api/hardware/projects/:id/jobs`（`kind=preview`）入队，worker 后台生成；
  页面每 2 秒按 `afterId` 增量拉取 `GET /api/hardware/jobs/:id/logs`，实时显示
  阶段切换、每轮 ERC/DRC 与 Traceforge / kicad-cli 关键输出；生成中可离开页面，
  回来会恢复进度与日志。完成后点「保存版本」写 `hardware_designs`
  （`design_kind='kicad'`，同时归档工程 / Gerber / 原理图 SVG / PCB PNG / 网表）。
- **发送到本地 KiCad**：工作台顶部按钮 → `POST /api/hardware/designs/:id/send-to-kicad`
  直接把该版本的工程 zip 通过连接器（`draft.import`）推送到本机，用 KiCad 打开
  `.kicad_pro` 继续设计（需小助手在线）。
- **需求输入长度**：工作台输入框上限 20,000 字（计数器显示 `x / 20000`）；
  后端创建任务时截断到 20,000 字符，生成前还会追加 75 字的「范围说明」，
  因此实际可用约 **19,923 字**（超出自动截断，不再报「需求过长」）。
  对话带入的默认需求来自简报的 `hardwareRequirement`，默认上限 600 字（可在**管理后台 → 硬件工作台 → 运行配置**调整）。
- **工具调用不设上限**：器件选型工具循环不限制工具调用次数和轮数，只保留**时间上限**
  （默认 600 秒、范围 120–1800 秒，在**管理后台 → 硬件工作台 → 运行配置**里调），超时即失败并报出发起时的耗时；
  超限会报「工具调用超过上限（N 次）」，调大上限或轮数即可。实现见 `src/hardware/agentLimits.ts`。
- **生成日志内容**：硬件设计页与对话卡片的日志面板包含阶段切换、每轮 ERC/DRC 结果，
  以及**器件选型过程**（第 N 步工具调用数、每次 `search_parts` / `get_part` 检索结果、收敛统计），
  服务端控制台同一套 `[kicad-agent]` 日志会原样进入任务日志（`hardware_job_logs`）。
- **库外器件自动修复**：模型编造库里没有的料号（如 `Littelfuse:MOV10D471K`）时，
  按器件类型（MOV/保险丝/LED/二极管/阻容感/晶振/按键）自动替换成真实通用件（`Device:Varistor` 等），
  要求引脚号完全兼容、封装可解析，并在「生成日志」里写明替换记录
  （`src/hardware/kicadDesignBuild.ts` 的 `resolveUnknownPart`）。
  **MCU/模块/连接器不会自动换**（引脚定义可能完全不同），仍报错并列出真实候选，交给模型修复。
- **检索结果瘦身**：`search_parts` 每次最多返回 6 个候选、描述截断 120 字；≤10 脚的小器件直接带引脚表，
  连接器/大芯片只给引脚数（写 pins 前用 `get_part` 取）。重复检索/重复 `get_part` 只回一句提示，
  不再整页重发（实测单次检索体积降约 33–39%，工具循环里每步都要重发历史，省得更多）。
- **停止任务**：`POST /api/hardware/jobs/:id/cancel` 会把任务标记为 cancelled，并**立即中断**
  正在执行的模型调用与 KiCad 子进程（`src/hardware/cancellation.ts`）；worker 随即空闲，
  不会让新任务一直停在「排队中」。
- **后台任务查看**：管理后台 → 硬件工作台 → **生成任务**，按状态 / 关键词（项目名、用户、需求文本）筛选；
  可查看每条任务的状态、阶段、耗时、失败原因、完整提示词、结果摘要与生成日志
  （`GET /api/admin/hardware-jobs`、`GET /api/admin/hardware-jobs/:id`）。
- **额度与记账**：`/api/kicad-preview/auto` 与对话任务共用
  `hardware_generation_logs`，默认每天 10 次（管理后台「运行配置」可调）；实现见
  `src/hardware/kicadDesign.ts`。Spec 生成规则见 `src/hardware/kicadSpec.ts`；器件选型默认
  走「本机 KiCad 库检索」（见下节），写死目录只作为检索不可用时的回退。硬件设计页会展示当前模型（后台模型配置中 scope=hardware
  的默认模型）、今日已用/剩余次数和今日 Token（`GET /api/hardware/usage`、`/model`），
  生成结果区显示本次消耗。

### 器件选型：从 KiCad 库检索 + 工具循环（P1/P2）

不再需要维护「允许器件清单」，模型全程不能编造器件。默认走 **P2 工具循环**：

1. **规划**（模型）：读需求拆成功能块并给英文检索词；再用需求关键词补齐规划漏掉的功能块
   （屏幕 / 麦克风 / 舵机 / 锂电），保证清单完整；
2. **工具循环**（模型 + 服务端）：模型按清单调用
   `search_parts(query, limit?, minPins?)` 检索、`get_part(libId)` 看完整引脚表，
   命中为空时自己换更宽的类别词重搜（`INMP441 → MEMS microphone`）；最多 12 步 / 16 次工具调用；
3. **选型输出**：模型收敛后只输出 JSON——每个器件写 `libId` + 「引脚号 → 网络名」，
   **不写 symbol/footprint/position**；
4. **回填与校验**（服务端）：按库回填 symbol/footprint；校验引脚号真实存在、未用引脚进 `nc`、
   单端网络自动改 `nc`、电源网必须有驱动（用了 `+3V3` 就必须有 `Regulator_*`、必须有电源输入连接器/端子或电池管理）、
   需求里的功能块必须有对应类别器件（`Display_*` / `Sensor_Audio:*` / `Motor:*` / `Battery_Management:*`）；
5. **编译 → ERC/DRC → 自动修复**：与原来一致，最多 3 轮。

> **主控选型**：需求没有指定主控时，需求简报会先把「主控用哪颗」作为选择题让用户挑
> （候选来自平台已配置芯片/模组 + 已收录的 KiCad 器件，标一个推荐项），**不再默认 ESP32-S3**；
> 用户明确点名了型号（如 CI-03T / SU-03T / ESP32-S3）则直接用，不再追问。

- 模型写出库里不存在的 `libId`、或不存在的引脚号，会被直接拦下并列出真实候选/引脚；
- 少数通配符号（`Motor:Motor_Servo`、`Device:R/C/LED/D`、`Connector_Generic:Conn_01x0N`…）
  在 KiCad 里没有默认封装，由 `src/hardware/kicadPartSearch.ts` 的映射表补常用封装，几十行、不随器件增加；
- **收尾必须是 JSON**：模型如果开始写方案/表格（没有 `{`），会追加「只输出 JSON」提示最多 2 次，再不行才回退 P1。
- **第一步强制检索**：第 1 次模型调用用 `tool_choice` 强制 `search_parts`；如果网关不支持 `tool_choice`，会降级为普通调用并靠「nudge」兜底——模型在没检索过就想输出 JSON 时会被追加提示最多 2 次，仍不检索则认为工具循环失败、回退 P1。
- **板级规则仍写在提示词里**（ESP32 可用 GPIO 白名单、strapping 禁用、电源网名、板框与 40 器件上限、
  稳压器优先 SOT-23-5、充电 IC 的 VDD 接 +5V、I2C 上拉 / I2S 三线 / 舵机去耦 / 电池 ORing），
  这是按平台维护一次的约束，与器件数量无关；
- 开关：
  - `KICAD_SPEC_MODE=auto`（默认，KiCad 库不可用时回退写死目录）/ `autonomous`（强制检索，失败即报错）/
    `catalog`（完全回退旧的写死目录 + 后台器件）；
  - `KICAD_SPEC_AGENT=0` 关掉工具循环（省 token）；**一次性检索已下线**，关掉后只能回退写死目录 `catalog`。

### 网络器件库（Huaqiu）与按需导入

本机 KiCad 库搜不到的料，可以按需从 Huaqiu 公共器件库（`kiapi.eda.cn`，免鉴权）检索并下载入库：

- **P0 检索**：`search_parts` 先查本机库，本地命中不足且后台开启网络库时，追加返回 `networkResults`
  （`candidateId`、厂商、料号、封装、是否有 EDA 模型）——只读，不下载；
- **P1 导入**：模型对要用的候选调用 `import_part(candidateId)`，服务端下载 KiCad 原生符号/封装，
  写入 `data/kicad-curated`（`huaqiu_<mpn>.kicad_sym` + `.pretty/`），重建索引并试跑校验，
  返回可直接写进 `parts` 的 `libId` 与引脚表；**同一颗料第二次生成直接命中，不再联网**；
- **后台可配**（管理后台 → 硬件工作台 → 运行配置）：
  - 网络器件库开关（或环境变量 `HUAQIU_SEARCH=0` 关闭；两者取与）；
  - 每次生成的下载配额（0–10，默认 3；0 = 只搜不下载，已导入的缓存件不占配额）；
  - 下载件试跑门禁：`strict` 不过就删 / `warn` 保留并告警（默认）/ `off` 不试跑；
- **库数据查看**：管理后台 → 硬件 → 器件目录顶部「库数据」面板，展示官方 KiCad 库规模
  （库数/符号数/封装数/目录）与 curated 额外库内容（`GET /api/admin/hardware-library`）；
- 网络不可用时自动熔断 5 分钟，不影响生成；`import_part` 下载失败不会留下半成品文件。

### 电气 lint、LCSC 补库与索引快照（P3）

生成阶段除了「器件真实存在」，还会跑一组**确定性电气检查**（`src/hardware/kicadElecLint.ts`），
不依赖模型自觉：

| 检查 | 级别 | 说明 |
| --- | --- | --- |
| `REGULATOR_MISSING` | error | 用了 `+3V3` 却没有 `Regulator_*`，ERC 必报 power_pin_not_driven |
| `STRAPPING_PIN` | error | ESP32 的 36/37（UART0）、15/16/26（strapping）被接出去 |
| `CHARGE_CURRENT_TOO_HIGH` | error | MCP73831 的 PROG 电阻换算出的充电电流 >1A |
| `I2C_NO_PULLUP` | warning | SCL/SDA 没有上拉到 +3V3 |
| `SERVO_NO_BULK_CAP` / `SERVO_POWER_NET` | warning | 舵机供电轨没有 ≥100uF 储能，或该轨没有任何稳压器/电源来源（专用升压轨如 `SERVO_5V` 是允许的） |
| `NO_DECOUPLING` | warning | `+5V`/`VCC`/`+3V3` 上没有去耦电容 |
| `LDO_DROPOUT` | warning | 锂电经肖特基再进 LDO，低电量压差不够 |
| `NO_BATTERY_CONNECTOR` | warning | 有充电 IC 但没有电池座 |

error 会带清单进修复轮（改一次 JSON），warning 只记日志。
**引脚名/网络名纠正（解决 ERC `power_pin_not_driven`）**：模型常把 I2S 麦克风的 GND 脚接到 `MIC_BCLK`，
导致 KiCad ERC 报「Power input not driven」。生成阶段会先做确定性纠正：
GND/VSS 脚强制接 `GND`；被挤掉的悬空信号网（`MIC_BCLK` / `MIC_WS` / `MIC_SD`）按「引脚名 ↔ 网络名」
（BCLK↔SCK、WS↔LRCLK、SD↔DATA）接回对应功能脚；仍有对不上的（如电源脚接信号网）作为
`PIN_NET_MISMATCH` error 进修复轮。

- **稳压器自动补齐**：用了 +3V3 却漏了稳压器时（REGULATOR_MISSING），服务端直接补一颗 Regulator_Linear:AP2112K-3.3（位号自动取 U<N+1>，EN 接输入），不再消耗一轮模型修复。

**板框阶梯**：布线类 DRC（clearance / short / unconnected / annular_width）出现时，自动修复轮先把板框
放大一档（60×40 → 80×60 → 100×80 → 110×90）再重编译，到顶才交给 AI 改网络。实测 30 器件在 80×60 有
6 个 DRC + 3 个未连接，放到 100×80 直接 0 错误（`design.yaml` 不支持指定器件位置，放大板框是唯一有效手段）。

**LCSC 自动补库**：工具循环里新增 `fetch_lcsc_part(lcscId)`——库里确实没有、但知道料号时
（如 `C1525`），服务端调用 `easyeda2kicad` 转换到 `data/kicad-curated/`，重建索引后即可被
`search_parts` 搜到；每次生成最多 2 个，避免乱拉。

**索引快照**：`npm run kicad:index-snapshot` 把 KiCad 版本、库数量、8 组检索样本和指纹写到
`data/kicad-index.json`。KiCad 升级或补库后跑一次——指纹变了就说明可选器件集合变了，
历史生成结果可能不可复现，需要重新回归。

### 器件目录工具（KiCad 官方库）

器件目录（`BUILTIN_PARTS`）是内置基线清单，用于核对本机 KiCad 库与导入快照；生成默认已改为库检索（见上节）：

- `npm run kicad:catalog-probe`：核对这 20 项与本地 KiCad 库是否一致（symbol、footprint、引脚号），
  KiCad 升级或换库后跑一次；失败会列出具体缺哪个 pin / footprint。
- `npm run kicad:catalog-ingest -- --query "humidity sensor"`：离线检索全库候选（约 6 秒），
  抽取引脚与 footprint 并导出快照到 `data/kicad-catalog-ingest.json`（含 `catalogVersion`，可做回归基线）。
  也支持 `--ids "Device:R,RF_Module:ESP32-S3-WROOM-1"` 和 `--batch`（现有 20 项）。
- 两个脚本都支持 `--symbols` / `--footprints` 指定库目录；数据来源与后续接入方案见
  [docs/hardware-spec-catalog-sources.md](docs/hardware-spec-catalog-sources.md)。
- 录入器件（**管理后台 → 硬件与 EDA → 器件目录**）有三种方式：
  1. **从 KiCad 库导入**：输入关键词 → 搜索 → 勾选 → 导入。后端直接读服务端安装的 KiCad 官方库，
     不需要在本地跑脚本、也不需要复制粘贴；首次搜索会扫全库（约 6 秒），之后走缓存。
  2. **手工新增 / 编辑**：填名称、symbol（`Library:Symbol`）、footprint、分类、引脚行，
     适合符号没有默认封装的器件（如 USB-C）和自建/国产器件。
  3. **粘贴快照**：服务端没装 KiCad 库时，粘贴 `data/kicad-catalog-ingest.json`（本地跑 ingest 生成）。
  三种方式导入/新增的都是「候选」（不启用），**试跑通过后才能启用**，启用后写进 Spec 提示词的「后台补充器件」组（仅 `KICAD_SPEC_MODE=catalog` 时生效）
  （内置 7 组保持不变）。服务端没有 KiCad 库时，「从 KiCad 库导入」按钮会自动禁用并提示改用粘贴快照。
- **列表分页**：器件目录按 `page` / `pageSize` 服务端分页（默认 50，最大 200），关键词
  （名称 / symbol / footprint）也下推到 SQL；列表响应**不含 `pins_json`**，只给引脚数，编辑时按 id 拉详情。
- **LCSC / 自建库（Tier 2）**：用 `easyeda2kicad` 把 LCSC 料号转成 KiCad 库后放进
  `data/kicad-curated/`（目录里放 `*.kicad_sym` 与 `*.pretty/`），或用 `KICAD_EXTRA_LIB_DIRS`
  指定额外目录（多个用系统路径分隔符）。后台「从 KiCad 库导入 → 刷新库」即可搜到；
  带 `LCSC Part` 属性的器件会自动记为 `source=lcsc`、`source_ref=C 号`，支持按料号搜索。
  编译链也会加载这些目录（`KICAD_EXTRA_LIB_DIRS` 传给 Python 侧），转换出来的器件能直接生成。
- **按料号拉取（后台一键）**：**器件目录 → 按料号拉取**，填 `C2040, C20197` → 服务端调
  `easyeda2kicad` 转换 → 自动扫描并导入为候选（仍要试跑后启用）。要求服务端装了
  `easyeda2kicad`（`pip install easyeda2kicad`，可用 `EASYEDA2KICAD_BIN` 指定路径）且能联网；
  不可用时对话框会直接给出原因。单次最多 10 个料号、串行执行，每个最长 180 秒。
- **按需预筛**：启用器件多起来后，生成时按需求文本给器件打分（型号命中 > 关键词 > 描述），
  默认最多 12 件、约 2600 字符预算；一个都不命中时按 priority 兜底 4 件，避免模型没有可选器件。
- **试跑门禁**：启用前必须先点「试跑」——后端会用该器件编一块 120×100 的最小板
  （所有引脚接 GND），跑 Traceforge + `kicad-cli`，要求 DRC 0 错误、无未连接焊盘才允许启用。
  ERC 不计入（单器件板没有真实电路，接 GND 会产生假阳性）；DRC 里只容忍
  `malformed_courtyard`（EasyEDA 转换封装常见的外框自相交，只影响 KiCad 里的 DRC 提示，
  不影响生成），其余错误照拦。接口：`POST /api/admin/hardware-spec-parts/:id/verify`。
- 接口：`GET/POST /api/admin/hardware-spec-parts`、`PUT/DELETE /api/admin/hardware-spec-parts/:id`、
  `POST /api/admin/hardware-spec-parts/:id/verify`（试跑）、
  `GET /api/admin/hardware-spec-parts/library/status|search`（服务端 KiCad 库检索）、
  `POST /api/admin/hardware-spec-parts/library/import`（按 ids 导入）、
  `POST /api/admin/hardware-spec-parts/library/reload`（重新扫描库）、
  `GET /api/admin/hardware-spec-parts/lcsc/status`、`POST /api/admin/hardware-spec-parts/lcsc/fetch`（按料号拉取）、
  `POST /api/admin/hardware-spec-parts/import`（粘贴快照）。

### 已移除的 TSX/tscircuit 内容

旧链的代码、后台入口和数据库对象已清理：

- 后端：删除 TSX 生成/修复/DRC/导出、元件库、硬件参考库与分享接口；`src/hardware/`
  现在只保留 KiCad 链（model / kicadSpec / kicadAuto / kicadPreview / kicadDesign /
  kicadLibrary / specSummary / jobs / chatFlow / intent）。
- 管理后台：「硬件与 EDA」下移除元件库、TSX 提示词、硬件参考库、硬件参考块，
  保留硬件工作台（项目 / 运行配置 / Token 用量）与工程问答。
- 数据库：DROP 掉 `component_library`、`hardware_reference_designs`、
  `hardware_reference_blocks`、`hardware_reference_usage`、`hardware_messages`、
  `hardware_drc_issues`、`hardware_share_links`；`hardware_designs` 去掉
  `tsx`/`circuit_json`，`hardware_settings` 去掉 `component_search_enabled`/`tsx_*`，
  `hardware_generation_logs` 去掉 `reference_*`；产品模板 `reference_mode` 由 `tsx` 改为 `ai`。
- 清理前的数据快照：`data/legacy-admin-backup-*.json`（旧表整表 + 相关行），
  `data/legacy-backup-*.json`（更早的 tscircuit 版本备份）。

### 运行配置

硬件设计的运行参数不再从 `.env` 读取，统一在 **管理后台 → 硬件设计配置 → 运行配置**
中维护，配置保存在 MySQL `hardware_settings` 表：

- 产物存储目录：制造文件 ZIP 的保存路径，默认 `data/hardware`；相对路径基于服务进程工作目录
- 每日生成上限：按用户统计当日 AI 生成与修复次数，默认 10，0 表示不限制；
  对话内异步任务与 `/api/kicad-preview/auto` 共用同一份计数（`hardware_generation_logs`）；
  **失败的生成同样计一次**（模型调用已经发生，费用已经产生），额度校验通过后开始的那次生成
  即使失败也占用次数

服务启动时加载配置，管理后台保存后立即生效。修改产物目录后，需要把历史产物迁移到新目录，否则旧产物将无法下载或删除。

### Token 用量

每次 KiCad 生成/自动修复都会记账（输入 / 输出 / 总计），硬件设计页展示「本次 N tokens」
与「今日 Token / 今日次数 / 剩余次数」；用量写入 `hardware_generation_logs` 的
`input_tokens` / `output_tokens` / `total_tokens` / `usage_json` 字段。

**生成失败也记账**：模型调用是一边跑一边记的（对话任务、`/api/kicad-preview/auto`、
工作台预览共用同一个采集器），选型超时、模型报错、保存版本失败等异常路径都会落一条
`status='failed'` 的记录，`error` 字段留失败原因——失败同样占用当日次数，已消耗的
token 也不会因为“结果失败”就漏计。只有「额度已满、一次模型都没调用」和「用户主动取消」
不记账。

管理后台 **Token 用量** 页面支持近 7/30/90 天：

- 今日 Token / 今日任务数
- 区间总 Token / 生成与修复任务数
- 其中失败次数（失败也计次数与 Token）与每日失败数
- 每日用量趋势表
- 按模型统计
- 按用户统计
- 最近 50 条生成/修复记录（含成功 / 失败标记与失败原因）

后台概览页也会显示“今日 AI Token”卡片，点击进入该页面。

## 小助手（KiCad 连接器）

「小助手」是安装在本地电脑上的连接器程序，让网页可以读取和修改本机的 KiCad 10 工程。

- 网页入口：**我的设备 → 下载小助手**，**使用说明 → 我要改已有的 KiCad 设计 → 下载小助手**
  （页面读取 `GET /api/eda/connector/latest`，未发布安装包时自动隐藏/提示）
- 服务端产物：`data/connector/jxagent-kicad-<version>.zip` + `release.json`
- 下载接口（公开）：`GET /api/eda/connector/download/<file>`
- Windows 使用（已内置 Node 运行环境，无需安装 Node）：下载 zip 解压后双击「启动小助手」，
  粘贴网页上的配对码，点「配对并启动」即可；窗口保持打开。
- 远程服务器部署：「服务器地址」默认 `https://agent.aimachip.com`，「连接地址」会自动带出
  `wss://agent.aimachip.com/ws/connector`（可手动修改），配对时会一并保存；换成其它站点时
  把服务器地址改成 `https://<域名>`，连接地址会自动跟随为 `wss://<域名>/ws/connector`。
  也可用 `API_URL=https://<域名>`、`CLOUD_URL=wss://<域名>/ws/connector` 环境变量，或直接改
  `%USERPROFILE%\.jxagent-connector\config.json` 的 `apiUrl` / `cloudUrl`。
  compose 默认只把 3012 绑定在 `127.0.0.1`，旧的 `ws://<服务器IP>:3012` 不再可用；
  若要直连，需把 compose 中该端口改为 `0.0.0.0` 并放行安全组。
- 高级/运维：解压后运行 `install.cmd` 安装到 `%LOCALAPPDATA%\JxAgent\KiCadConnector`，
  再用 `jxagent-kicad pair --api=<站点地址> --code=<配对码>` → `jxagent-kicad run`；
  也可执行 `powershell -ExecutionPolicy Bypass -File connector/packaging/install.ps1 -ZipPath .\jxagent-kicad-<version>.zip`。
- 发版：`npm run connector:dist` 生成 zip，复制到 `data/connector/` 并用输出的 sha256 更新 `release.json`；
  Docker 部署在同步这两个文件到宿主机后执行
  `docker compose cp data/connector/. app:/app/data/connector/`（该目录已挂载为 `connector_data` 卷）。
  已安装端执行 `jxagent-kicad update` 自更新

## KiCad 服务端说明

- **硬件生成/预览**：`/api/kicad-preview/*`，依赖 `deploy/kicad-generator` + Python venv（`traceforge-pcb`）+ `kicad-cli`；Docker 部署使用 [docker-compose.kicad.yml](docker-compose.kicad.yml)，说明见 [docs/kicad-server-deployment.md](docs/kicad-server-deployment.md)。
- **本地 KiCad 工程**：工程文件在用户电脑上，由 KiCad 小助手连接器读写，服务器不安装 KiCad。
- 原服务端「KiCad 工程作业」（`/api/kicad/jobs`、mixelpixx MCP、`deploy/eda-worker`）已移除，仅保留历史设计文档。
