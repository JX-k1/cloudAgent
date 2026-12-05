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

前端在开发机构建（`vite build` 峰值约 2.5 GB，小内存服务器会 OOM），服务器只跑容器：`frontend`（Nginx 托管 dist）+ `app` + `mysql` + `redis`；公网入口是宿主机 Nginx。

> 需要硬件生成（KiCad）用 **KiCad 镜像**，不需要用基础镜像；步骤相同，只有第 4 步命令不同。

### 1. 开发机：构建前端并打包

```bash
npm run frontend:build        # 首次先 npm --prefix frontend ci

tar -czf cloudAgent-deploy.tgz \
  --exclude='deploy/kicad-generator/.venv' \
  --exclude='deploy/kicad-generator/previews' \
  docker-compose.yml docker-compose.kicad.yml Dockerfile .dockerignore .npmrc tsconfig.json \
  package.json package-lock.json .env.example readme.md \
  src vendor frontend/dist frontend/Dockerfile frontend/nginx.conf deploy \
  data/connector data/kicad-curated data/spec-parts-seed.json
```

- **必须带上** `frontend/dist`、`vendor/`、`deploy/`；自建器件库 `data/kicad-curated/` 和器件目录种子 `data/spec-parts-seed.json` 也在这一步打进发布包。
- 不要带：`node_modules/`、`.env`、根 `dist/`、`connector/`、`tests/`。
- `vendor/`、`data/kicad-curated/`、`data/spec-parts-seed.json` 都**没有被 git 跟踪**：走 git 发布或只同步 `src/` 都会漏，镜像构建会直接报 `缺少文件：vendor/...`；`data/` 另在 `.gitignore` 里，必须按本步骤单独打包或同步（见第 6 步）。

### 2. 上传到服务器

```bash
scp cloudAgent-deploy.tgz root@<服务器>:/tmp/
ssh root@<服务器> 'mkdir -p /www/wwwroot/cloudAgent && tar -xzf /tmp/cloudAgent-deploy.tgz -C /www/wwwroot/cloudAgent'
```

### 3. 配置 `.env`

```bash
cd /www/wwwroot/cloudAgent
cp .env.example .env
sed -i "s/^MYSQL_PASSWORD=.*/MYSQL_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^REDIS_PASSWORD=.*/REDIS_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^WS_AUTH_TOKEN=.*/WS_AUTH_TOKEN=$(openssl rand -hex 32)/" .env
chmod 600 .env
```

- `MYSQL_PASSWORD` / `REDIS_PASSWORD` 为空会拒绝启动；生产 `WS_AUTH_TOKEN` 不能用默认值。
- 端口默认 `3000/3011/3012/8080`，都只绑 `127.0.0.1`，一般不用改。
- 国内服务器建议在 `.env` 里加 `PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/`（阿里云 ECS 首选；其他网络可换清华源 `https://pypi.tuna.tsinghua.edu.cn/simple`），KiCad 镜像的 pip 下载超时基本都是这个原因。

### 4. 构建并启动

```bash
# 需要硬件生成（推荐）
sh deploy/up-kicad.sh

# 不需要硬件生成
docker compose up -d --build
```

首次构建需联网拉 Docker Hub / npm / PyPI，KiCad 镜像较大。数据库表由服务启动时自动创建，**无需导入 SQL**。

### 5. 首次初始化

```bash
# 1) 生成密码哈希（与登录校验同算法）
docker compose exec -T app node -e 'const c=require("crypto");const s=c.randomBytes(16).toString("hex");console.log(s+":"+c.scryptSync(process.argv[1],s,64).toString("hex"))' '你的密码'

# 2) 用输出的哈希建管理员
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" cloud_agent -e "INSERT INTO users (username,phone,password_hash,is_admin) VALUES (\"admin\",NULL,\"<上一步的哈希>\",1);"'
```

- 新库首次部署需要建管理员（注册要短信验证码，首个注册用户才会自动成为管理员，见 [users.ts](src/db/users.ts#L30)）；沿用已有数据库时跳过本节。
- 登录 `https://<域名>/admin/login`，到 **平台配置 → 模型配置** 填 API Key——不填则对话和生成都不可用。
- 按需再配短信、平台名称/Logo、硬件运行次数等。

### 6. 同步自建器件库（本地 → 云）

自建模组要同步**两部分**，缺一不可：

| 内容 | 本地 | 线上 |
|---|---|---|
| 库文件 `*.kicad_sym` / `*.pretty/` | `data/kicad-curated/` | 镜像内置 → `kicad_curated` 卷 |
| 器件目录（引脚 / 验证 / 启用） | 本地 MySQL | 线上 MySQL（种子导入） |

发布包已包含库和种子，第 4 步构建时库文件已进镜像，启动时由 entrypoint 合并进 `kicad_curated` 卷。随后在服务器执行：

```bash
# 导入器件目录（幂等，按 lib_id 匹配，重复执行安全）
docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app \
  npx tsx scripts/seed-spec-parts.ts
```

seed 在独立进程里写库，导入完成后重启 app 让「已启用器件」缓存生效（否则生成提示词里还没有新器件）：

```bash
docker compose -f docker-compose.yml -f docker-compose.kicad.yml restart app
```

刷新库索引：后台 **硬件 → 器件目录** 点「刷新库」，或调接口（需管理员 token）：

```bash
curl -X POST -H "x-auth-token: <管理员 token>" \
  http://127.0.0.1:3000/api/admin/hardware-spec-parts/library/reload
```

单独更新自建库（不进发布包）时，先在开发机导出种子，再同步文件并重建 app：

```bash
# 开发机：导出器件目录种子（含引脚、验证与启用状态）
npm run kicad:spec-parts-export

# 开发机 → 服务器：库文件与种子
rsync -av data/kicad-curated/ root@<服务器>:/www/wwwroot/cloudAgent/data/kicad-curated/
rsync -av data/spec-parts-seed.json root@<服务器>:/www/wwwroot/cloudAgent/data/

# 服务器：重建 app（让镜像带上新库），再执行上面的导入与刷新
sh deploy/up-kicad.sh app
```

注意：

- entrypoint 默认 `cp -an` **不覆盖**同名文件；改了同名库文件时，重建后强制覆盖一次：
  `docker compose -f docker-compose.yml -f docker-compose.kicad.yml exec -T app sh -c 'cp -a /opt/kicad-curated-builtin/. /app/data/kicad-curated/'`。
- 不想重建镜像时，可直接 `docker compose -f docker-compose.yml -f docker-compose.kicad.yml cp data/kicad-curated/. app:/app/data/kicad-curated/`，种子同理 `... cp data/spec-parts-seed.json app:/app/data/`，再刷新库。
- 新器件导入后默认禁用；后台 **器件目录 → 试跑** 通过后才能启用。
- 库名/符号名就是 libId 前缀，同步后不要改名；与官方库同名时官方库优先。
- 删除后台器件会连带删除卷里的 symbol 块；`docker compose down -v` 会删卷，自建库全丢。

### 7. 宿主机 Nginx + HTTPS

```bash
cp deploy/nginx-agent.aimachip.com.conf /etc/nginx/conf.d/cloudagent.conf
# 修改 server_name、证书路径、root
nginx -t && systemctl reload nginx
```

- 路由：`/`→`8080`、`/api/`→`3000`（关缓冲）、`/ws/executor`→`3011`、`/ws/connector`→`3012`。
- WebSocket 依赖 http 块里的 `map $http_upgrade $connection_upgrade`；缺了就补上。
- 宝塔用户直接粘贴模板，不要再用面板「反向代理」保存（会覆盖手工段）。
- HTTPS：宝塔申请证书，或 `certbot --nginx -d <域名>`。

### 8. 自检

```bash
docker compose ps
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS https://<域名>/api/health

sh deploy/check-kicad.sh                             # KiCad 部署
COMPOSE_OVERLAY=kicad sh deploy/check-software.sh    # 软件固件分支
```

页面登录后各发一次对话与硬件生成，确认链路可用。

### 9. 日常更新

| 改动 | 操作 |
|---|---|
| 后端 / 生成器 / 器件库 | 同步后 `docker compose up -d --build app`（KiCad：`sh deploy/up-kicad.sh app`） |
| 前端 | 本地 `npm run frontend:build` → 同步 `frontend/dist` → `docker compose up -d --build frontend` |
| `.env` / 端口 | `docker compose up -d app` |
| 自建器件库 | 见第 6 步 |
| 小助手安装包 | `docker compose cp data/connector/. app:/app/data/connector/` |

只 `restart` 不会更新镜像；改代码/环境变量必须 `--build` 重建。软件固件分支的产物写在 `software_data` 卷（`/app/data/software`），重建容器不丢。

### 10. 常见问题

| 现象 | 处理 |
|---|---|
| `COPY failed: dist: not found` | 服务器没有 `frontend/dist`，先执行第 1 步 |
| 前端构建 OOM | 开发机加 4G swap 后重跑 `npm run frontend:build`，或换内存 ≥4G 的机器构建 |
| 构建时 pip `Read timed out` | 访问 PyPI 太慢：`.env` 设 `PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/` 后重跑 `sh deploy/up-kicad.sh`（只重建 pip 层，npm/apt 层仍走缓存） |
| `failed to read dockerfile: .../frontend/Dockerfile` | 只同步了 `dist`，把 `frontend/Dockerfile`、`frontend/nginx.conf` 一起同步 |
| 构建报 `缺少文件：vendor/...` | `vendor/` 没有同步到服务器（git 未跟踪），把 `vendor/productjson-ts/` 整个目录传上去后重跑 |
| 页面提示缺少硬件生成环境 | 用的是基础镜像，改用 `sh deploy/up-kicad.sh`；或 `sh deploy/check-kicad.sh` 看缺项 |
| compose 拒绝启动 | `.env` 缺 `MYSQL_PASSWORD`/`REDIS_PASSWORD`，或生产缺 `WS_AUTH_TOKEN` |
| 502 Bad Gateway | `docker compose ps` / `docker compose logs -f app`，确认 app 健康 |
| 自建器件搜不到 | 库文件没进卷或索引没刷新：查容器内 `/app/data/kicad-curated`，再点「刷新库」 |
| 改代码后没变化 | 只 `restart` 了，需 `up -d --build` |
| 启动报 `loadConfig` 导出错误 | 源码同步不完整，整仓覆盖后 `docker compose build --no-cache app` |

> 备份：`mysql_data`、`hardware_data`、`kicad_curated`、`connector_data`、`software_data` 等命名卷不要 `down -v`；迁移前先 `mysqldump` + 卷打包。详见 [部署清单](docs/目录说明与部署清单.md#L272)、[KiCad 服务端配置](docs/kicad-server-deployment.md#L40)。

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

## 软件固件生成（产品版本 JSON 分支）

软件任务现在有两条生成分支，按「需求是否涉及已支持的模组芯片」自动选择：

| 分支 | 适用 | 执行位置 | 产物 |
| --- | --- | --- | --- |
| 远端执行器（原链路） | 默认，任何软件需求 | Studio / OmniHIL | 代码工程、固件链接（`FIRMWARE_LINK`） |
| 产品版本 JSON（新增） | 需求涉及已支持模组（当前 **CI-03T**） | 本服务 + 厂商平台 | 产品版本 JSON、固件下载链接 |

新增分支的流程：**需求简报 → spec（LLM）→ build 产品版本 JSON → 三层校验 →
（可选）导入平台 → 云端训练 → 固件构建 → 下载链接**：

- 生成器实现来自 `tools/productjson-ts`（产品版本 JSON 生成器/校验器），
  以 `vendor/productjson-ts/`（`src/` + `data/`）随仓库发布，运行时按目录动态加载，
  不参与本项目的 `tsc` 类型检查，也不需要构建步骤；上游更新时整目录替换即可（见
  [vendor/productjson-ts/UPSTREAM.md](vendor/productjson-ts/UPSTREAM.md)）。
- **分支判定**（`src/server/services/softwareBranch.ts`）：先按目标芯片名 / 简报推荐的芯片模组名
  与能力字典精确匹配（忽略大小写与符号，如 `CI-03T` / `CI03T` / `qytl_ci1302` / `CI1302`），
  再扫需求正文；命中才走新分支，其余一律保持原链路。
- **spec 生成**：模型只看能力字典（引脚可用功能、发音人、默认值、枚举白名单）与软件范围需求，
  输出 spec JSON；服务端立刻 `build()` + `validate()`，不过就带「规则码 + 路径 + 原因」让模型修一次
  （`PRODUCTJSON_SPEC_ATTEMPTS`，默认 2 次）。模型编造引脚/发音人/枚举会被校验器当场拦下。
- **平台在线链**（可选）：`importProduct` → `generateSdk` → 轮询训练状态 → 轮询固件记录，
  拿 `firm_url` 写进 `tasks.firmware_link`。因此「产品工作台 → 软件固件」无需改动即可看到新固件。
- **任务外观与远端链一致**：同样落 `tasks` 行、`task_progress` 卡片与 SSE 帧
  （`task` / `phase` / `task_completed` / `task_failed` / `task_timeout`），
  任务 ID 为本地生成的 `pj` + 32 位 hex；确认接口在此期间保持 SSE 连接，最长 `TASK_TIMEOUT_SECONDS`。
- **产物与下载**：`data/software/productjson/<taskId>/product.json`（+ `spec.json` / `report.json`）。
  生成成功后登记到 `software_artifacts`，在**产品 → 软件固件**里和厂商固件一起列出，
  点「下载 JSON」即可拿到（下载走 `GET /api/software/productjson/:taskId/product.json`，
  需要 `x-auth-token`，按任务归属校验；前端用 fetch + blob 触发下载，文件名形如
  `智能台灯-20261204001.json`）。只关掉在线构建（`live=off`）时 JSON 一样会出现并可下载。

### 开关、账号与运行参数（管理后台可配）

配置入口：**管理后台 → 平台运维 → 软件固件配置**（`GET/PUT /api/admin/software-settings`）。
数据库存的是「显式覆盖」，**留空/0 表示跟随环境变量**，环境变量也没有时用内置默认值：

| 配置项 | 环境变量 | 默认 | 说明 |
| --- | --- | --- | --- |
| 软件生成分支 | `SOFTWARE_PRODUCTJSON` | `auto` | `off` 关闭新分支；`auto` 命中才走、生成器不可用时回退远端；`force` 命中必须走（不可用直接报错） |
| 在线固件构建 | `SOFTWARE_PRODUCTJSON_LIVE` | `auto` | `off` 只生成并校验 JSON；`auto` 有账号才连云；`required` 缺账号直接报错 |
| 平台接口地址 | `PRODUCTJSON_BASE` | `https://demoapi.aimachip.com/home` | 厂商平台 `/home` 前缀（**接口地址**，不是用户打开的官网） |
| 平台账号 / 密码 | `PRODUCTJSON_USER` / `PRODUCTJSON_PWD` | 空 | 密码只存数据库、接口不回传明文；后台留空提交表示不修改，可勾选「清除」回到跟随环境变量 |
| 生成器目录 | `SOFTWARE_PRODUCTJSON_DIR` | `vendor/productjson-ts` | 需包含 `src/` 与 `data/` |
| 产物目录 | `SOFTWARE_PRODUCTJSON_ARTIFACT_DIR` | `data/software/productjson` | 产品版本 JSON 落盘目录 |
| 训练超时 | `PRODUCTJSON_TRAIN_TIMEOUT_SECONDS` | `1800` | 云端训练最长等待（实测 2–3 分钟） |
| 固件超时 | `PRODUCTJSON_FIRMWARE_TIMEOUT_SECONDS` | `900` | 固件构建最长等待（实测约 30 秒） |
| 轮询间隔 | `PRODUCTJSON_POLL_INTERVAL_SECONDS` | `20` | 状态轮询间隔 |
| spec 尝试次数 | `PRODUCTJSON_SPEC_ATTEMPTS` | `2` | 第一次生成 + 一次带校验报告修复 |

后台页面同时显示**当前生效状态**（合并后的开关、生成器能否加载、加载入口与错误、
支持的模组及引脚数、平台账号是否齐全），保存后立即对新任务生效。

排查接口（需登录）：`GET /api/software/productjson/status`（开关、生成器能否加载、支持的模组、
平台账号是否齐全）、`POST /api/software/productjson/validate`（`{spec, strict?}` 离线编译校验）。

> **产品版本 JSON 要用户自己去平台导入**：它不是可直接烧录的固件。用户下载后要到
> **智能公元平台（https://smartpi.cn/）→「产品管理 → 导入产品」**导入，再在平台上生成 SDK / 固件。
> 所以「产品 → 软件固件」页、对话任务结果、`HelpView` 都带这句提示。
> 注意官网（smartpi.cn）和接口地址（`PRODUCTJSON_BASE`，如 demoapi.aimachip.com）不是一个域名。

> **退出配置的默认值**：spec 不写 `voice.exit` 时，生成器用
> 超时退出 **15 秒**、退出回复「**有需要再叫我**」（`exitReply` / `timeExitReply`）、
> 退出词「退下」；显式写了就尊重用户的值。实现在
> `vendor/productjson-ts/src/normalize.ts` 的 `_build_other()`，上游同源（`tools/productjson-ts`）。

> **`study_config` 必须带全 9 条 `(CWSL_*)`**（`open=0` 也一样）：平台的版本详情页
> `updVerStudyCfg()` 假定 `(CWSL_REGISTRATION_WAKE)` 一定存在，`actions: []` 会让页面初始化
> 抛 `Cannot read properties of null`，`cannotSave=1`，点「保存」只弹「保存失败」且不发请求。
> `normalize.ts` 的 `STUDY_ACTIONS` 已无条件输出这 9 条；固件不受影响（`open != "1"` 时编译器不读 actions）。

> **不影响现有业务**：`off` 时连生成器都不加载；`auto` 下不涉及 CI-03T 的需求与以前完全一致；
> 生成器目录缺失时自动回退远端执行器（只有 `force` 会报错）。部署时需要把 `vendor/productjson-ts/`
> 一起同步到服务器（`COPY . .` 已包含，单独同步 `src/` 的旧做法需要补上这个目录）。
>
> 产物目录在 `data/software/productjson`；Docker 部署已挂 `software_data` 卷（`/app/data/software`），
> 重建容器不丢，备份该卷即可。固件链接写在 `tasks.firmware_link`，不受影响。
>
> **想让「选模组」就能选中 CI-03T**：平台能力目录（`module_chips`）目前只有 ESP32S3 一类条目时，
> 需求里不写型号、模型也不会推荐 CI-03T。把 CI-03T 录入 **管理后台 → 模组/芯片** 后，
> 需求简报会把 CI-03T 作为推荐项（`kind=module`），分支就能按「目标芯片命中」自动选择；
> 不录入也可以——需求文本里直接写 CI-03T / ci03t / qytl_ci1302 同样会命中。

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
- **版本备注**：保存版本时先弹框填一句备注（选填、≤500 字），留空则自动生成
  `KiCad AI · N 器件 · W×H`；工作台「版本历史」里可改任意历史版本的备注
  （`PATCH /api/hardware/designs/:id`，写入 `hardware_designs.description`），
  归档或产品归档后只读。对话卡片、版本列表和管理后台的版本详情都读同一字段。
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
| `REGULATOR_MISSING` | error | 用了 `+3V3` 却没有 `Regulator_*`，ERC 必报 power_pin_not_driven（目标模组自带 3V3 输出且该脚真的接在 `+3V3` 上时不算） |
| `POWER_OUT_CONFLICT` | error | 模组自带 3V3 输出，又补了一颗 LDO 并到 `+3V3`（两个电源输出互相倒灌） |
| `FUSE_BYPASSED` | error | 保险丝被电感/磁珠并联旁路（π 型滤波必须串联：`+5V→F1→VCC_F→L1→VCC`） |
| `KEY_ON_SERIAL` | error | 按键直接或经限流电阻接到串口的 TX/RX 网络（例如模组没有 GPIO 时把按键挂到 RX0） |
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

**安装孔（四角）**：安装孔是板级特征，不是器件——`Mechanical:MountingHole` 是 0 脚符号，
`MountingHole:*` 是封装不是 symbol，写进 `parts` 必然校验失败。生成提示词要求写
`board.mounting_holes: 2.2`（M2；M2.5=2.7、M3=3.2，单位是孔径 mm、不是孔数量，Traceforge 会在四角各放 1 个）。
服务端还有确定性兜底：模型误把 `MH1..MH4` / `MK1..MK4`（包括用 `Connector_Generic:Conn_01x01`
冒充定位孔的写法）或 `MountingHole:*` 写进 `parts` 时，自动合并成 `board.mounting_holes`
（从料号/封装/位号推断 2.2/2.7/3.2），并写一条日志；`search_parts` 不再返回 0 脚符号和
`Mechanical:*` 机械符号，命中安装孔类检索词（含 mechanical hole / M2 hole）时直接提示改用
`board.mounting_holes`。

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

### 自建器件的参考信息与「模组内部已集成」

硬件生成时模型能看到的器件参考信息有四个来源：

1. **KiCad 符号本身**：`Description` / `Keywords` / `Datasheet` / footprint / 引脚表。
   `search_parts`、`get_part` 直接读本机库（含 `data/kicad-curated` 里的自建符号），
   模型只拿到这些字段与引脚号，**拿不到数据手册和参考电路**；
2. **后台器件目录**：`description`（会写进 `KICAD_SPEC_MODE=catalog` 的「后台补充器件」组，
   工具结果里以 `catalogDescription` 返回）与 `integration`（新增的「内部已集成/应用说明」，
   工具结果里以 `integration` + `duplicateWarning` 返回）；
3. **内置模组资料**（`src/hardware/moduleProfiles.ts`）：CI-03T / SU-03T / SU-23T / SU-63T /
   CI-73T / CI-95C / JL-17T1 / ESP32-S3 的内部音频链路与麦克风接法，来自 `docs/*-module.md`；
4. **需求文本**：需求简报里的 `hardwareRequirement` + 「目标芯片/模组」行。
   芯片文档站 MCP（`search_chip_docs`）目前只服务对话助手，**不进入 PCB 生成链路**。

因此自建器件（尤其是语音模组）如果内部已经带麦克风/音频 Codec/功放，请到
**管理后台 → 硬件与 EDA → 器件目录 → 编辑 → 内部已集成** 写清楚，例如：

> 内置麦克风、音频 Codec 与 1W 功放；咪头/喇叭直接接模组 MIC±/SPK±，不要再放 MEMS 麦克风或功放芯片。

生成时（需求点名了模组，显式「目标芯片/模组」行优先，其次正文里的型号）：

- 规划与选型提示词追加 **「目标模组参考信息 · 避免重复设计」**（放在板级规则之后，覆盖
  「需求提到麦克风→放 I2S MEMS」的默认规则）；
- 功能块收敛：内部已集成的麦克风/音频/功放块不再检索；只有偏置/放大的模组（CI-03T、SU-03T 等）
  改写为「2 脚驻极体 ECM 直连 MIC±」；需求写「咪头/喇叭走 PH2.0/PH2.54 2P 端子」时，
  对应功能块改写为 `Connector_Generic:Conn_01x02`（端子就是落地点，板上不放麦克风/喇叭器件），
  覆盖率检查也接受 2P 端子；
- 确定性兜底：最终 parts 里若出现 `Sensor_Audio:*`（MEMS 麦）或 `Amplifier_Audio:*`（独立功放），
  先由服务端**直接删除**并写日志（「已移除 MK1：需求要求咪头走 2P 端子外接」），
  删不干净的再按模组接法报错进入修复轮；
- 模组自身的电气知识也进提示词（`docs/*-module.md` 同步维护），并写进对应
  `data/kicad-curated/*.kicad_sym` 的 `Description`，`get_part` 就能看到；
- 符号里的 `no_connect` 脚（模组 NC/预留脚）会在 `get_part` 里标 `type: no_connect`，
  写进 pins 会直接报错（必须放 nc）；
- 例：CI-03T/SU-03T 只外接 ECM 咪头或 2P 咪头端子；CI-95C 的咪头/喇叭插在模组母座上，载板不放麦克风/功放。

各内置模组的关键电气差异（生成时按这张表判断，不再「一个规则套所有语音模组」）：

| 模组 | 3V3 脚语义 | 对外串口（3.3V 电平除注明外） | 音频接法 |
|---|---|---|---|
| CI-03T（22 脚） | 脚 3 **输出**（<20mA）；脚 4 1V1 内核口放 nc | UART0 PB5/TX=18、PB6/RX=19（烧录）；UART1 PA2=14 TX、PA3=15 RX | ECM 偏置经 2.2k 接 B1/B2（10/11，power_out），信号 M1±/M2±；SPK± BTL |
| SU-03T（18 脚） | 脚 3 **输出**（≤150mA） | B0=14 TX、B1=15 RX；B6/B7 烧录、B2/B3 升级 | ECM → MIC+/MIC−（内部偏置）；SPK± BTL |
| SU-23T（18 脚） | 脚 1 **输入** 2.2–3.6V（5V 板必须先 LDO） | UART0 IO5=10 TX / IO6=11 RX；UART1 TX1=14 / RX1=15 | ECM → M+/M−；0.31W 功放 |
| SU-63T（18 脚） | 脚 3 **输出**（≤150mA，PWR=5V 时稳压） | UART1_TX=14 / UART1_RX=15（烧录）；UART0/2 在 PB1/PA0/PA1/PB9/PB10/PB11 | ECM → M+/M−；SPK± BTL；底部 7.5mm 天线区 |
| CI-73T（22 脚） | **没有 3V3 输出**（脚 3 是 PB7），需要 3.3V 另加 LDO；1V1=4 放 nc | UART0 PB5/TX=18、PB6/RX=19（烧录）；UART1 PA2=14 / PA3=15 | ECM → M1±；SPK± BTL；10/11 是 NC |
| CI-95C（8 脚接线板） | 内部 3 个 LDO，**无 3V3 脚** | TX0=3 / RX0=4，**5V 电平**（5V MCU 可直连） | 咪头/喇叭是模组母座，MIC±/SPK± 放 nc 或接 2P 端子 |
| JL-17T1（36 脚） | 脚 35 **输出**（≤200mA）；脚 3 IO_VDD 放 nc | UART0 PA5=30 TX / PA6=29 RX；UART1 复用 USB_DM/DP(21/22)、PH6=34 | ECM → M1±/M2±；SPK± BTL；17/18/19/31/32/33 放 nc |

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
- 对话中的硬件生成：默认开启。关闭后对话链路不再产出硬件设计——需求简报只规划软件/固件、
  确认简报只创建软件任务、对话里的「改电路」意图不再触发修改、`POST /api/hardware/chat/start`
  直接返回 409（提示去后台开启）；已存在的硬件卡片仍可查看和下载。
  **硬件工作台里的手动生成不受影响**，因此关掉它就能单独测试软件生成链路。
  保存后立即生效，已打开的对话页刷新一次即可同步按钮文案。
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
