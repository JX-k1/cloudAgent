# SF 执行后端 · 上线与运维手册

> 配套：[实现方案](archive/SF接入实现方案.md)（代码蓝图/PR 拆分）、[契约备忘](sf-contract-notes.md)（平台方确认但文档未收录的接口）、[架构与差距](archive/执行器替换与SF平台接入方案.md)、[平台方对接确认单](archive/SF平台对接确认单.md)（要 `definitionId`/审批通道时直接发这份）。
> 原则：**默认关闭、可秒级回滚**。`SF_ENABLED=0` 时新增代码路径零执行，行为与改造前一致。

---

> **2026-12-08 现状（平台 `v0.7.23`，构建 `13f9ec5dc4cf`）**：
> - **默认走交付计划（`SF_COLLAB_FLOW=plan`）**：`create plan → start` 同事务派发项目总指挥（foreman）拆解 → 实施 → 独立审查 → **平台在 `ready` 前自动合流主干** → 我方 `accept`。已端到端实盘跑通（含真实提交 `a3564ada`、PR #1、`accept`→`completed`）。
> - 轻量路径 `assign` 保留：`POST /web/tasks {title, goal, agentId, start:true}` 单任务直指派。
> - 原生 `analysis`/`code` 链路**已从平台客户面移除**（`start_task`/`get_task_intake`/`confirm_task_brief` 不在 `tools/list` 里），本服务对应代码已于 PR-13 删除；不要再试图"打开开关"恢复。
> - 配额：`maxConcurrentRuns=4`、`dailyRunLimit=200`（UTC 日界）；**计划内每次拆解/实施/审查/修复都计 1 次运行**，一个计划通常 3–5 次。
> - 收件箱流（`SF_INBOX_ENABLED=1`）：`wss://…/web/ws` + `sfp_` + 入口令牌，`hello.stream=inbox`；通知只有 5 种 kind，只作唤醒用。

> **2026-12-11 现状（平台 `v0.7.26`，构建 `58d8746c2e9f`）**：
> - 契约与 `0.7.25` 相比**无新增/删除路由**（258 条路径）；`GET /web/notifications` 条目新增可选 `planId`，重要级策略扩到 14 类事件；`docs/sf-openapi-0.7.26.json` 已落盘。
> - **收件箱按 `planId` 优先归位**（用户 → planId → issueId）：计划级通知只轮询该计划对应的本地任务，不再退化成整轮唤醒。
> - 平台侧行为变化：项目讨论只保留 Foreman 的实质应答，审查分歧先由 Foreman 内部处理；收件箱只把"需要您处理或被 @"的通知标为 high，`low` 仍静默。
> - 管理后台「终止任务」对 SF 任务提供两级：**终止整条交付计划**（`level=plan`，取消计划及全部未完成执行）与**仅终止当前运行**（`level=run`）；计划内运行直接取消会被平台 409 拒绝，优先用计划级。

## 1. 上线前必须确认的三件事

| # | 事项 | 不做的后果 | 谁来确认 |
|---|---|---|---|
| 1 | 平台侧项目挂了工厂模板且**有启用的项目总指挥（foreman）** | `plan` 派发会在 `ensureForeman()` 这一步报"项目未挂载可用的项目总指挥"。我方会先试 `initialize_project`（`SF_BUNDLE_TEMPLATE`）自动补齐；模板被禁用时才需要人工 | 我方自检 + 平台管理员 |
| 2 | 取消层级：计划级 vs 运行级 | 总指挥反馈运行不能单条取消（409），必须走计划级 | 已明确（v0.7.23 §5） |
| 3 | 配额是否够用（并发 4 / 日 200） | 一个计划 3–5 次运行；两条计划并行会互相排队 | 我方 + 平台 `quota` 接口 |

> **2026-12-08 生产实测结论**：`DEMO01` 已 `initialize_project` 就绪（`intakeAgentId=d8ade1ae…`、`roomReady=true`）；`CLOUDA` 是空白项目（`intakeAgentId=null`），首次派发时会自动挂模板。
> 原生 `preflight → start` 链路已移除，平台也已把原生三件套移出客户面；平台若将来修复，需要**重新实现**（不要在此基础上"打开开关"）。
> 该客户活跃 `sfu_` 已收敛为 `other-client-bootstrap` 一把。

---

## 2. 环境变量（把 `SF_ENABLED=0` 作为默认值发布）

```dotenv
SF_ENABLED=0
# 远端执行器只有 Software Factory：Studio/OmniHIL 链路已删除，SF_ENABLED=0 时软件任务会直接报“未启用”

SF_BASE=https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run
SF_PUBLIC_BASE=                # 生成平台深链用（可与 SF_BASE 相同；内网地址只用于排障）
SF_PROVISION_KEY_FILE=/run/secrets/sf_provision_key
SF_INGRESS_TOKEN_FILE=/run/secrets/sf_ingress_token
SF_KEY_ENC_SECRET=<32 字节 base64>   # openssl rand -base64 32

SF_REQUEST_TIMEOUT_MS=30000
SF_MAX_RETRIES=3
SF_POLL_INTERVAL_MS=5000
SF_POLL_JITTER_MS=1500
SF_MAX_POLL_PER_TICK=50
SF_PAUSE_TIMEOUT_ON_ACTION=1
SF_REVIEW_AGENT_ENABLED=1       # 0=关闭自动裁决，直接下发简化选项
SF_REVIEW_AGENT_TIMEOUT_MS=30000

SF_COLLAB_FLOW=plan            # plan=交付计划（默认，平台主路径）| assign=单任务直指派
SF_BUNDLE_TEMPLATE=fullstack-software-delivery   # 项目无总指挥时 initialize_project 用的模板

SF_INBOX_ENABLED=1
SF_INBOX_WS=wss://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/web/ws
```

密钥纪律：
- `sfp_` / ingress token 只走只读文件（0600）或环境变量，**不写进仓库、不打印**；
- `sfu_` 以 AES-256-GCM 密文入 `sf_bindings.key_cipher`，任何接口只返回前缀；
- 轮换 `SF_KEY_ENC_SECRET` 会导致已存密文不可解 → 需要重新轮换每把工作区密钥（管理台“轮换”），不要随手换。

---

### 2.1 Docker / compose 部署接线

镜像里**已经包含** SF 代码（`Dockerfile` 是 `COPY . .`，`src/executors/sf/**`、`sf_bindings`/`sf_task_links` 迁移、`scripts/sf-*.ts` 都在）；`.dockerignore` 只排除 `tests`/`docs`/`*.md`/`connector`/`.secrets` 等，不影响功能。区别只在**编排有没有把配置喂进去**：`docker-compose.yml` 里 `SF_ENABLED` 缺省是 `0`，所以默认部署出来的容器不会连平台。

启用步骤：

```bash
# 1) 密钥：三个 0600 文件放进交接包目录（默认 ./.secrets，已同时被 .gitignore/.dockerignore 排除）
mkdir -p .secrets && chmod 700 .secrets
cp <交接包>/sfp-key-production.txt .secrets/sf_provision_key
cp <交接包>/machine-ingress-token.txt .secrets/sf_ingress_token
printf '%s' "$(openssl rand -base64 32)" > .secrets/sf_key_enc_secret
chmod 600 .secrets/*

# 2) 在宿主机 .env 里打开（compose 会把它们注入容器）
#    SF_ENABLED=1
#    SF_BASE=https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run
#    SF_PUBLIC_BASE=<同上>
#    SF_COLLAB_FLOW=plan
#    SF_BUNDLE_TEMPLATE=fullstack-software-delivery
#    SF_INBOX_ENABLED=1
#    SF_SECRETS_DIR=./.secrets
#    （SF_PROVISION_KEY/INGRESS/KEY_ENC 不写明文，统一走 /run/secrets 只读文件）

# 3) 前端必须先构建 dist（前端镜像不自带构建，只 COPY dist），否则后台看不到「SF 执行后端」页
cd frontend && npm ci && npm run build && cd ..

# 4) 重建并启动（迁移在容器启动时自动执行）
docker compose build app frontend
docker compose up -d app frontend
```

验证：

```bash
docker compose exec app printenv | grep -E '^SF_'      # 确认 SF_ENABLED=1 且 *_FILE 指向 /run/secrets/*
docker compose exec app sh -lc 'cat /run/secrets/sf_provision_key | head -c 4'   # 应看到 sfp_
curl -s http://127.0.0.1:3000/api/health
```

然后按 §3 的 ①–④ 走：管理台「平台运维 → SF 执行后端」显示后端已配置、健康检查通过 → 内部账号开通 → 真实需求派发一次，确认 plan 拆解与终态。

注意：

- `SF_ENABLED=0` 时软件任务直接报“SF 未启用”，**不会**回退到本地或旧执行器；对话/硬件链路不受影响。
- 密钥目录挂的是 `${SF_SECRETS_DIR:-./.secrets}`；目录不存在时 Docker 会自动建一个空目录，此时若 `SF_ENABLED=1`，派发会报“SF 配置不完整：缺少 SF_PROVISION_KEY(_FILE) / …”，按提示补文件后重启即可。
- 升级已有部署：`docker compose build app && docker compose up -d app`（含本次的破坏性 schema 迁移，回滚要求见 §6）。
- 不要把 `sfp_`/ingress 写进 compose 的 `-e` 或镜像；镜像构建上下文里 `.secrets` 已被排除，`docker build` 不会把它烤进层里。

---

## 3. 分步上线（每步都可停）

```text
① 代码上线（SF_ENABLED=0）→ 回归：非软件链路（对话/硬件）行为不变；软件任务给出“SF 未启用”的可读提示
② 配齐 env → 重启 → 管理台「平台运维 → SF 执行后端」显示后端已配置、健康检查通过
③ 找一个内部账号：管理台「SF 执行后端 → 开通」→ 检查 SF 用户/默认项目/密钥前缀
④ SF_ENABLED=1（历史上还要 SF_ROLLOUT_USER_IDS=<该账号>，该开关已移除）→ 对话走完 确认需求 → 派发（plan：建计划→start→总指挥拆解）→ 终态
⑤ 观察 48h（见 §5 指标）→ 历史放量路径：SF_ROLLOUT_PERCENT=5 → 30 → 100（已随 Studio 一起移除，现为全量）
```

第 ④ 步的几个正常现象（不是 bug）：
- 派发后立刻可能看到计划 `displayStatus=blocked` + `blockedReason="项目总指挥正在根据交付计划拆解任务"` —— 拆解中，10–60s 后 `total` 才出现任务；
- 计划可能停在 `blocked` 等审查拍板（`pendingReviewDecision`）或给出 `resume`；拍板内容先由**审查裁决助手**（对用户选中的对话模型，`SF_REVIEW_AGENT_ENABLED` 默认开启）对照已确认需求判断：
  客观缺陷能决定就自动回写 `/review-decision`；只有确实需要产品取舍时，任务卡才出现尽量通俗的选项卡（点一下即可）。原始技术审查项折叠在“查看技术细节”里，助手不可用时会降级为确定性的简化选项；
- `ready` 时若 `mergedCommitSha=null`，说明这次没有代码变更，直接 `accept` 即可。

首次派发若报“项目未挂载可用的项目总指挥”，说明 `SF_BUNDLE_TEMPLATE` 没挂上：确认模板 slug（`fullstack-software-delivery` / `fast-delivery` / `esp32-firmware-hil` / `esp32-idf-hil`）与项目状态后重试。

**上线前跑一遍验收脚本**（不需要数据库、直接从交接包读凭据）：

```bash
# 只读体检（健康/密钥/配额/项目/Agent/readiness）
npx tsx scripts/sf-live-check.ts --base https://soft--…code.run \
  --sfp-file <sfp-key.txt> --ingress-file <ingress.txt> --sfu-file <sfu-key.txt> \
  --user-id <SF 客户 UUID> --project DEMO01

# 写路径验收：建草稿 + 建计划并等总指挥拆解出任务，最后自动取消（自清理）
…同上… --write --plan --cancel
```

> 公网 `/health` 是网关文本 `ok`，看 `releaseVersion` 请把 `--base` 换成内网 `http://192.168.1.234:8183`（仅排障用）。

### 3.1 灰度阶梯（plan 默认配置）

> **2026-12-09 起灰度已结束**：Studio 删除后不再有执行后端分流开关（`EXECUTOR_BACKEND`/`SF_ROLLOUT_*` 已移除），所有软件任务统一走 Software Factory。下面保留的是当时的灰度阶梯与验收记录，用于回归时复用判据。

| 阶段 | 配置 | 放量 | 通过标准 |
|---|---|---|---|
| 0 · 只读体检 | `SF_ENABLED=0` | 0 | `scripts/sf-live-check.ts` 全绿 |
| 1 · 单人演练 | `SF_ENABLED=1`、`EXECUTOR_BACKEND=auto`、`SF_ROLLOUT_USER_IDS=<1 人>`、`SF_ROLLOUT_PERCENT=0` | 1 人 | `scripts/sf-rollout-smoke.ts --user-id <id>` 跑到 `completed`（含真实提交与合流） |
| 2 · 小范围 | 白名单 3–5 人（内部账号） | 3–5 人 | 连续 10 单无 `plan_blocked` 堆积、无 429 |
| 3 · 按比例 | `SF_ROLLOUT_PERCENT=5 → 30 → 100`（白名单保留作为"强制走 SF"入口） | 全量 | §5 指标稳定 48h/档 |

**首单验收命令**（走真实派发 + 真实轮询器，不经过对话 LLM，也不依赖后台 poller）：

```bash
npx tsx scripts/sf-rollout-smoke.ts --user-id <白名单用户> [--timeout 1200] [--wait-action 1]
```

它会：校验分桶结果 → 开通/复用客户工作区 → `ensureForeman`（必要时 `initialize_project`）→ 建计划并启动 → 每 8s 调一次 `pollSfLinkOnce` 跟到终态，并打印本地状态、待办、进度、总指挥状态。

**回滚**：把该用户移出 `SF_ROLLOUT_USER_IDS`（或 `SF_ENABLED=0`）→ 重启，秒级生效；已派发的远端任务仍在平台，需人工收尾（poller 停止后不再推进本地状态）。

### 3.2 已知平台问题（2026-12-08 发现，`0.7.24` 已修复）

> 详见 [SF平台问题-新模板角色运行卡住.md](archive/SF平台问题-新模板角色运行卡住.md)。

- **当时现象**（`0.7.23`）：用 `initialize_project` 新挂模板创建的角色（`Foreman（项目总指挥）`、`全栈研发工程师`）派出的运行停在
  `status=running`、`effectiveTokensTodayUtc=0`，计划长期 `0/0`；`resume` 返回 409。
- **对照**：`DEMO01` 的旧角色（`项目协调总控`）同一时间正常（64s 拆出 3 个任务）→ 执行器没坏，是新模板角色跑不起来。
- **现状**（`0.7.24`，构建 `ea070994d8ee`）：已修复。2026-12-09 08:53 复测首单全通——
  `initialize_project` 新建的 foreman **12s 拆出 3 个任务** → 62s `3/3 ready` → 自动合流 `a8d3ff01…`（PR #1）→ `accept` 后 `completed`。
- **我方兜底（保留）**：poller 在总指挥 `running` 且 `>10 分钟零任务产出` 时挂 `plan_stalled` 待办，避免静默挂到超时；
  平台若再出现同类卡住，仍能被看见而不是无声失败。
- 复测命令：`npx tsx scripts/sf-rollout-smoke.ts --user-id <id>`。

### 3.3 灰度执行记录

> 端到端时序（含待办与恢复分支）：[对话执行时序图](SF对话执行时序图.md)。

| 阶段 | 时间（+08） | 白名单 | 首单证据 | 结果 |
|---|---|---|---|---|
0 · 只读体检 | 2026-12-08 | — | `scripts/sf-live-check.ts`（0.7.23/0.7.24） | ✅ 全绿 |
1 · 单人演练 | 2026-12-08 18:16 → 2026-12-09 08:53 | `5` | 客户 `aed604db…`、计划 `59200176…`、提交 `a8d3ff01…`（PR #1） | 0.7.23 失败（新模板角色卡 running，平台已修）→ **0.7.24 通过**，12s 拆解、62s ready、accept→completed |
2 · 小范围 | 2026-12-09 09:03 | `4,5` | 用户 4：客户 `0c05eaa2…`、计划 `b9db6203…`、提交 `ae6e1df3…`（PR #1）、`acceptedAt=2026-12-09T01:04:41.846Z` | ✅ 12s 拆解、60s ready、`plan_accept` 自动验收、65s 本地 completed；用户 5 同期保持通过 |
3 · 按比例 | 待定 | `5→30→100` | — | 阶段 2 连续 10 单无 `plan_blocked` 堆积、无 429 后再放量 |

> 收件箱流（`SF_INBOX_ENABLED=1`）在 2026-12-09 01:03 握手成功：`hello.stream=inbox`、`integrationId=8eb3e53a…`、`resumeFromSeq=12`。
> 实测平台通知帧的 `customer` 恒为 `{}`（165/165 条），`issueId` 又是计划内部任务 id（对不上本地 `sf_task_links`）；现改为**限频整轮唤醒**（≤1 次/5s，复用定时轮次的单飞与逐条认领）。
> 自检：管理台「平台运维 → SF 执行后端 → 收件箱」标签的**收件箱通知流**面板（`GET /api/admin/sf/inbox`）：连接状态、最近握手/通知时间、收到/去重、用户与任务定向、整轮兜底与未归位计数、最近 8 条通知；对应日志关键字是「收件箱通知无法定向到本地任务，已触发整轮轮询」。

**阶段 2 的晋级判据**：继续投放真实需求（非脚本），满足以下三条即进入阶段 3——
① 连续 10 单无 `plan_blocked` / `plan_stalled`；② 无 429；③ 本地终态与平台 `displayStatus` 一致（无长期 `running` 残留）。

#### 阶段 2 实盘结果（2026-12-09，账号 `abc(4)` + `test1(5)`）

走**产品真实链路**（`POST /api/chat` → LLM 需求简报 → 澄清 → 确认 → 派发 → 计划 → 用户在待办里验收），不是脚本直派：

| # | 账号 | 需求 | 结果 | 合入提交 |
|---|---|---|---|---|
1 | abc | README 使用说明（安装/启动/配置） | ✅ | `7f79583d`（PR #2） |
2 | test1 | `src/util.ts` 的 `formatDate` | ✅ | `70e6fbcc`（PR #2） |
3 | abc | 同上 `formatDate` | ✅ | `759ca764`（PR #3） |
4 | test1 | `docs/quick-start.md` | ✅ | `dff228bd`（PR #3） |
5 | abc | `docs/quick-start.md` | ✅ | `ec6c6bc5`（PR #4） |
6 | test1 | `.env.example` | ✅ | `8ac5919b` |
7 | abc | `.env.example` | ✅ | `368ffc5d` |
8 | test1 | `src/index.ts` 占位入口 | ✅ | `3f29f1c7` |
9 | abc | `CONTRIBUTING.md` | ✅ | `65383cca` |
10 | test1 | `tests/README.md` | ✅ | `6fb74a4d`（PR #6） |

**统计**：10/10 `completed` 且「合入状态：已合入」，`failed/timeout = 0`，**429 = 0**，`plan_stalled = 0`。
单均耗时 30s–518s（简单文档类 30–60s，涉及实现+审查 7–9min）。

**两处平台侧受阻，均按文档恢复（无人工介入代码）**：

| 现象 | 触发 | 恢复动作 | 结果 |
|---|---|---|---|
`displayStatus=blocked` + `blockedReason="等待客户回答"` | 总指挥拆解前反问技术栈 | `POST /web/delivery-plans/:id/feedback {text}` 回答 | 继续推进到 ready |
`missing_mcp_publish_action: …exited 0 without calling …coordinate_plan` | 总指挥读完上下文没调用发布工具 | `POST /web/delivery-plans/:id/resume` | 84s 补齐任务到 ready |

> 对应产品侧改进：`mapPlanStatus` 现在把「等待客户回答」的待办文案改为“用「提交计划反馈」回答后继续”，
> 而不是笼统提示 resume（resume 不会把答案给总指挥）。有单测覆盖。
>
> **2026-12-16 更新（平台 0.7.29）**：`pendingQuestions` 是对象数组，真正的回答必须先
> MCP `post_room_message {content, replyToMessageId: questionMessageId}` 发到讨论区，再
> `POST /web/delivery-plans/:id/resume {confirmHardware:false}`。直接调旧 `/feedback` 会 409
> “请先处理当前实施障碍”；任务卡仍只显示一个输入框，由服务端自动完成上面的两步。

**结论**：阶段 2 判据满足，可进入阶段 3（`SF_ROLLOUT_PERCENT=5`）。

#### 阶段 3 实盘（2026-12-09 10:35 起，`SF_ROLLOUT_PERCENT=5`；该开关当日随 Studio 删除一并移除）

| 项 | 值 |
|---|---|
配置 | `SF_ROLLOUT_USER_IDS=4,5`（强制走 SF）+ `SF_ROLLOUT_PERCENT=5`（按 userId 稳定分桶） |
当前生效账号 | `abc(4)`、`test1(5)`（白名单）+ `eda_p1_…(23)`（5% 分桶命中）；`admin(1)`、`sss(21)`、`qa_user(24)` 仍走 Studio |
分桶账号首单 | 用户 23 走完整产品链路：自动开通客户 `u-clouda-83c6ab` → 简报 → 确认 → 计划 → `plan_accept` → `completed`；提交 `99d5a851`、PR #1、**已合入**（约 9 分钟） |

> **注意小样本效应**：当前库只有 6 个账号，5% 分桶命中 1 个 = 相对 16.7%，比名义比例高。真实用户量上来后自然逼近 5%；
> 若不希望某个账号被分桶命中，只能把 `SF_ROLLOUT_PERCENT` 调回 0（白名单仍然生效），或把该账号从灰度范围里摘掉（当前无排除列表）。

**阶段 3 的观测窗口**：每档（5 / 30 / 100）观察 48h，重点看 §5 指标 + `plan_blocked`/`plan_stalled` 计数；
两次平台侧受阻（`等待客户回答` / `missing_mcp_publish_action`）若在同一档出现超过 2 次，先别加比例，反馈平台。

---

## 4. 常见故障与处理

| 现象 | 判断 | 处理 |
|---|---|---|
| 任务卡在“派发中”，随后失败 | `interaction_logs.channel='sf'` 看 `POST /web/delivery-plans` / `.../start` 之后哪一步失败 | 400/409 → 按可读原因处理；401 → 密钥面或吊销；404 → 机对机入口未开（`/platform/*`、`/web/ws`） |
| 提示“SF 配置不完整 / 密钥不可解密” | 启动自检或解密失败 | 检查 env 与 `SF_KEY_ENC_SECRET`；管理台「重载密钥」 |
| 提示“该用户的 SF 工作区已停用” | 有人在平台 disable 了该客户 | 管理台「启用」（会自动补发新钥） |
| 报“项目未挂载可用的项目总指挥” | `ensureForeman()` 走完 `initialize_project` 仍没有 `intakeAgentId` | 平台侧把该项目的 `foreman` 启用，或换 `SF_BUNDLE_TEMPLATE` |
| 计划 `displayStatus=blocked` + `blockedReason="项目总指挥正在根据交付计划拆解任务"` | **正常**：拆解期间 `displayStatus` 也是 blocked | 看 `coordinatorRun.status ∈ {pending,running}`；不要挂"受阻"告警 |
| 计划 `blocked` + `blockedReason="项目总指挥未提交交付任务拆解"` 或某运行失败摘要 | 真受阻 | 待办 `plan_blocked` → `POST .../resume` 重派（实测 `201 {externalRunId}`） |
| 计划 `blocked` + `pendingReviewDecision` 非空 | 独立审查要求拍板；先由裁决助手判断，需要时才挂待办 | 助手自动回写或用户点选 `plan_review` → `POST .../review-decision {decision, requestId}`（用户传 `choiceId`，服务端查持久化选项） |
| 计划 `ready` 但 `mergedCommitSha=null` | **正常**：该计划没产生代码变更 | 直接 `accept` 即可；不要把"无合流提交"当失败 |
| 计划 `ready` 且有 `mergedCommitSha` | 平台已合流主干（`ready` 前完成） | 待办 `plan_ready` → `accept`，结果文本带提交/PR 链接 |
| 任务长期 `running` 且有 `pending_action` | 等待人工（合入评审 / 计划就绪 / 裁决 / 受阻） | 属正常；超时计时已暂停，按提示处理 |
| 任务被“转交 lead agent” | 用户说了“停一下/需求改了” | 计划模式发讨论区消息给总指挥（`post_room_message`），assign 模式改派 lead agent；**用户侧永不取消** |
| 任务停在“等待合入评审”（`merge_review`） | assign 路径 `in_review`：Agent 已产出提交但未合入 | 本模板要求走交付计划+独立审查；改用 `SF_COLLAB_FLOW=plan` 或人工在控制台操作 |
| 对计划内任务调 `git_accept` | 我方已直接拒绝，不发请求 | 计划内任务由平台自动合流（v0.7.23 §6，硬调也 409） |
| 管理台强制终止返回"缺少 externalRunId" | plan 模式下运行 ID 由平台生成，本地只在 assign 路径记录 `external_run_id` | 用计划级取消（`level=plan`，后台二次确认） |
| 429 `workspace concurrent/daily run limit reached` | 并发 4 / 日 200 触顶 | 停止新建运行，退避后改只读轮询；必要时等 UTC 日界重置 |
| poller 不推进 | 看日志 `sf-poller`；检查 `sf_task_links.poll_state` | `done` = 已终态；`paused` = 等人工；`idle` = 派发中断 |

### 重置某个用户的绑定
```sql
-- 仅排障用：删除本地映射后重新「开通」（平台侧工作区不会重建，幂等）
DELETE FROM sf_bindings WHERE user_id = ?;
DELETE FROM sf_task_links WHERE user_id = ? AND poll_state <> 'done';
```

---

## 5. 观测指标（建议接监控）

| 指标 | 来源 | 健康区间 |
|---|---|---|
| 派发成功率 | `interaction_logs` 中 `POST /web/delivery-plans`、`.../start`（plan）或 `POST /web/tasks`（assign）的 ok 比例 | >95% |
| 首次派发耗时 | 同上 `elapsed` 字段 | <8s（不含总指挥拆解；拆解 10–60s 属正常） |
| 总指挥拆解时长 | `pending_payload.coordinatorStatus` 由 `pending`→`success` 的间隔 | 中位数 <60s；>5min 视为异常 |
| 轮询失败率 | `sf-poller` 的 warn 计数 | <2%/轮 |
| 等待人工时长 | `sf_task_links.pending_payload.at` → 恢复时间 | 中位数 <30min |
| 计划受阻次数 | `pending_action='plan_blocked'` 出现次数 | 偶发可接受；连续则看失败运行摘要 |
| 配额拒绝 | 429 / `isCapacityError` | 偶发可接受；持续则调额度（并发 4 / 日 200） |
| 终态落库延迟 | `tasks.updated_at - 平台计划/任务终态时间` | <15s |
| 超时误杀 | `tasks.status='timeout' AND executor='sf'` | 应为 0（有 pending_action 时应为 0） |

告警建议：连续 3 轮轮询全失败、`pending_action` 超过 24h 未处理、`sfu_` 解密失败、总指挥拆解 >5min、单日 429 超过阈值。

---

## 6. 回滚

| 场景 | 操作 | 生效 |
|---|---|---|
| 整体异常 | `SF_ENABLED=0` + 重启 | 秒级（软件任务报“SF 未启用”，不再回退 Studio） |
| 轮询器卡住 | 重启服务（启动时先对账，不会误杀） | 分钟级 |
| 单个用户异常 | 管理台「停用」该绑定 | 立即（后续派发给出可读错误） |
| 代码回滚 | 回到上一版本即可（新表/新列可留，旧代码不读它们） | 一次发布；本次含破坏性 schema 变更，见下 |

> 在飞的 SF 任务：回滚后 poller 停止轮询，前端下次刷新会看到任务仍在 `running`；按现有孤儿回收逻辑它们**不会被误判 timeout**（已排除 `executor='sf'`），需要人工在平台收尾。

> **破坏性 schema 变更（2026-12-09）**：`module_chips`、`cloud_services`、`capability_gaps` 三张表已删除，`conversations.module_chip_id`、`product_templates.module_chip_id`、`platform_settings.default_environment_id`、`platform_settings.capability_catalog_enabled` 四列已 `DROP`。回滚到旧版本代码前要先回滚这些表和列（旧代码会 SELECT 它们），否则对话/模板/后台接口直接报错。

### 6.1 后台配置变化（2026-12-09）

- 能力与知识统一以**文档站**为准：后台不再维护芯片、云服务、能力缺口、能力目录开关。
  - 「模块/芯片」「云服务」「能力缺口」「目录设置」四项菜单与管理接口全部下线（`/api/module-chips`、`/api/cloud-services`、`/admin/capability-gaps`、`/admin/platform/capability-catalog`）。
  - 「知识与工具」保留：它是文档站 MCP 接入的配置页（地址/密钥/工具开关/连通性测试）。
- 「平台设置 → 默认执行环境」整块下线：远端派发只用 SF 的 project/agent，不再有环境标识。
- 推荐芯片：目前由需求简报模型按需求自行推荐（名字用于 `[目标芯片]` 前缀与软件分支判定）；文档站知识接入简报链路后由 MCP 提供。
- 简报仍然注入：固件已支持模组清单、KiCad 器件目录（已试跑通过）、产品模板；云服务/芯片不再出现在平台目录里，也不再记为能力缺口（`brief.gaps` 只提示“器件不在平台器件目录里”，且不再入库）。

---

## 7. 安全与合规

- 密钥：`sfp_`/ingress 不入库；`sfu_` 密文入库；日志与交互记录经 `redactSecrets` 处理。
- 交接包目录（含 4 个 0600 文件）不进仓库、不进发布包、不进镜像。
- 交互日志默认保留 1 天、最多 5,000 条。升级时检查部署环境中的 `INTERACTION_LOG_RETENTION_DAYS=1` 和 `INTERACTION_LOG_MAX_ROWS=5000`，旧值会覆盖默认值。服务启动时及每 20 分钟先清理过期记录，再清理超量记录，每批最多 500 条。两次清理之间可能短暂超量。
- 成功 GET 请求按 10% 采样。出站日志只保存摘要，错误信息最多 300 字符，通知正文最多 200 字符。摘要可能包含敏感信息，需限制访问。
- 审计：绑定开通/轮换/停用/强制终止均写日志（含操作者 `userId`），可对账平台审计。
