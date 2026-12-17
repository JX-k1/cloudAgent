> **状态（2026-12-09 更新）**：Studio/OmniHIL 链路已弃用并**删除**（代码、`/api/v1` 路由、`sites` 表、WS 执行器网关、灰度开关一并移除）。本文保留为当时的架构/实现记录；文中所有 `studio|omnihil|sites|EXECUTOR_BACKEND|SF_ROLLOUT_*` 均为历史描述，现实现只剩 SF。

# 任务派发执行器（Studio / OmniHIL）现状分析 与 SF 平台替代/接入方案

> 依据：本仓库代码（`src/`，HEAD `ea2243f`）+ 交接包 `G:\ruanjianshipengfei\ruanjian\node_work\sf-other-client`（对端平台 `v0.7.20`，`main@5c32df8`）。
> **代码级实现细节见 [SF接入实现方案.md](SF接入实现方案.md)**（目录/接口/SQL/函数骨架/PR 拆分/验收），两者冲突以实现方案为准。
> 本文不含任何密钥明文；交接包中 4 个 0600 文件只以"凭据类型 + 记录 ID"引用。
> 结论先行：**不要**把 SF 平台塞进现有 `sites`/`omnihilProxy` 语义；应新增"执行后端（Executor Provider）"抽象，SF 作为其中一个 provider（轮询驱动），用特性开关灰度，Studio 链路保底可回滚。

---

# 第一部分 现有执行逻辑（代码级）

## 1.1 一句话模型

cloudAgent 是"对话 + 需求简报 + 任务编排"层；真正的代码/固件生产被外包给一个**远程执行器**（历史上是 Studio，OmniHIL 是其节点/设备执行环境）。对话层与执行器之间有**两条方向相反的通道**：

```text
                ┌──────────────────────── 通道①：出站 REST（同步命令） ────────────────────────┐
cloudAgent      │  POST   {site.omnihil_url}/api/v1/chat                → 201 { taskId }      │
 API :3000  ────┼─ GET    /api/v1/chat/:taskId / nodes/:id/{health,state,info}                 │
 (Express)      │  PATCH  /api/v1/chat/:taskId/status                                         │
                │  DELETE /api/v1/chat/conversations/conv-<conversationId>   （管理员终止）      │
                └────────────────────────────────────────────────────────────────────────────┘
                ┌──────────────────── 通道②：入站 WS（异步事件流） ──────────────────────────────┐
 Executor       │  ws://cloudAgent:3011/ws/executor                                            │
 侧桥接进程 ────┼─ welcome{challenge,ts} → auth{HMAC-SHA256(WS_AUTH_TOKEN,"challenge:ts")}     │
                │  → auth_ok → 推送 PublicActivityEventV1 信封（Studio schemaVersion=1）        │
                └────────────────────────────────────────────────────────────────────────────┘

 浏览器 ⇄ cloudAgent：SSE 帧 { task | phase | task_completed | task_failed | task_timeout }
```

关键点：**通道①只负责"下单"和"查单"，通道②才是事实源**。通道②断掉时，cloudAgent 只能靠"内存任务流丢失"来判超时——这就是现有实现最脆弱的地方。

## 1.2 派发全链路（一次软件任务的真实时序）

| # | 位置 | 行为 |
|---|---|---|
| 1 | `src/server/routes/chat.ts:197` | `POST /api/chat`，SSE 长连接立即建立（`text/event-stream`，关 Nginx 缓冲） |
| 2 | `chat.ts:342-359` | 先取历史、落库用户消息（任务期间刷新/切会话仍可见） |
| 3 | `chat.ts:362-410` | 若存在"等待澄清/确认"的简报，走**更新简报**分支并直接结束本轮 |
| 4 | `chat.ts:414-500` | 有硬件项目时先做"改电路"意图识别，命中则排队硬件任务 |
| 5 | `chat.ts:508` | `detectTaskCategory()` 分类：`chat` 直接回答 / `code` 进入任务流 |
| 6 | `chat.ts:529-590` | `code` → `buildRequirementBrief()`（独立模型调用，SSE 先推 `{status:"brief"}`）→ 落 `messages` + `requirement_briefs` → 推 `{brief}` + `{text}` → `[DONE]` |
| 7 | 用户点「确认并开始」→ `chat.ts:206` | 进入 `handleConfirmBrief()` |
| 8 | `chat.ts:747-793` | 校验简报状态、澄清问题、硬件开关、纯硬件无软件部分等前置 |
| 9 | `chat.ts:796-806` | `resolveTargetChipFromBrief()`：模型在简报里选的芯片/模组优先，其次会话已选 |
| 10 | `chat.ts:825-831` | **单用户并发限制**：`countRunningTasksByUser()>0` 直接拒绝（"有一个编程任务正在执行中"） |
| 11 | `chat.ts:844-865` | `composeSoftwareTaskContent()` 组装**只含软件范围**的任务文本（附产品上下文 + `[目标芯片]` 前缀） |
| 12 | `chat.ts:867-868` | `listSites(1,1)` 取"默认站点"（注意：SQL 是 `ORDER BY created_at DESC LIMIT 1`，**最新创建的站点即默认**） |
| 13 | `chat.ts:870-874` | 简报置 `confirmed` 并同步卡片消息 |
| 14 | `chat.ts:879-928` | 软件分支判定 `resolveSoftwareBranch()`：命中已支持模组 → 走**本地 productjson 分支**（`runProductJsonFirmwareFlow`），否则继续远端 |
| 15 | `chat.ts:930-954` | **远端派发**：`omnihilProxy("POST","chat",{content,userId,conversationId:"conv-<id>",type:"code",environmentId,moduleChipName,moduleChipType})`，要求 `201 + data.taskId` |
| 16 | `chat.ts:956-970` | 拿不到 taskId → `markRequirementBriefExecutionFailed()`，SSE 给"软件任务未能启动" |
| 17 | `chat.ts:972-1005` | `createTask()`（本地 `tasks` 行，status=pending）→ `setRequirementBriefExecution(running)` → 写 `task_progress` 占位消息 → `createTaskStream()`（内存流 + **固定 `TASK_TIMEOUT_SECONDS`（默认 3600s）的 setTimeout**）→ 推 `{task}` |
| 18 | `chat.ts:1006-1007` | **SSE 挂住**，`await stream.donePromise` 直到终态（最长 1 小时） |
| 19 | `src/ws/server.ts:384-538` | 执行器事件到达：去重 → 版本 → 身份映射 → 落 `interaction_logs` → 按事件类型推阶段/落终态 |
| 20 | `src/ws/server.ts:274-345` | `completeTaskStream` / `failTaskStream`：写 `task_completed`/`task_failed` 帧 → 落库 `tasks.status/result/firmware_link` → `doneResolve()` 唤醒第 18 步 |
| 21 | `chat.ts:1017-1049` | 汇总终态 → 更新简报 `execution_status` → 用 `taskProgressContent()` 覆盖占位消息 → 追加 AI 文本 → `[DONE]` |
| 22 | 页面刷新 | `GET /api/tasks/:taskId/stream`（`src/server/routes/tasks.ts:17`）重挂内存流并回放 `phasesEmitted`；若内存已无流且非 settling → 直接判 `timeout` |

## 1.3 通道①：`omnihilProxy` 的实现要点（`src/server/services/omnihil.ts`）

- 站点解析：传了 `siteId` 用指定站点；否则 `listSites(1,1)[0]` → **默认站点 = 最新创建的站点**。
- 认证：`Authorization: Bearer <site.omnihil_apikey>`（**明文存 MySQL `sites.omnihil_apikey`**）。
- URL：`${site.omnihil_url.replace(/\/$/,"")}/api/v1/${subPath}`。
- 超时：`AbortSignal.timeout(timeoutMs ?? OMNIHIL_TIMEOUT_SECONDS*1000)`，默认 60s；超时 → `503 {code:"UPSTREAM_UNAVAILABLE"}`。
- 请求体：仅 `body && method!=="GET"` 才设 `Content-Type: application/json`（规避 Fastify `FST_ERR_CTP_EMPTY_JSON_BODY`）。
- 上游错误不外抛：`{status, data}` 原样返回，由路由层决定 HTTP 码。
- 交互日志：`insertInteractionLog({channel:"omnihil", direction:"out"|"in", eventType:"POST chat", statusCode, ok, payload})`；**无会话归属的 GET 轮询不入库**（防淹没）。
- `fetchNodeIds()` = `GET admin/nodes`，供管理台节点页使用。

**缺陷（替换设计必须补上）**：
1. **没有幂等键**：`POST chat` 若网络超时但上游已建任务，本地拿不到 taskId → 任务"丢失"，用户只能重试并可能产生重复任务。
2. **没有断线对账**：通道②断开期间的事件永久丢失；服务重启靠"孤儿任务回收"直接判 timeout（`src/db/tasks.ts:94`）。
3. **默认站点选最新**：多站点并存时，新增站点会静默抢占默认执行器。
4. **密钥明文入库**（`sites.omnihil_apikey`）；请求体原样落 `interaction_logs.payload`（截断 20KB，`PAYLOAD_MAX=20000`，不含请求头），业务正文因此进入日志表。

## 1.4 通道②：WS 网关契约（`src/ws/`）

服务端（`src/ws/server.ts`）在独立端口 `WS_PORT=3011`、路径 `/ws/executor`，Nginx 已配 `/ws/executor → 127.0.0.1:3011`（`deploy/nginx-agent.aimachip.com.conf:136`）。

| 环节 | 规则 | 代码 |
|---|---|---|
| 握手 | 连接即下发 `{type:"welcome",challenge:32字节hex,ts:ms}` | `server.ts:670-677` |
| 鉴权 | 客户端 10s 内回 `{type:"auth",signature}`；`signature=HMAC-SHA256(WS_AUTH_TOKEN, "<challenge>:<ts>")`，ts 容差 ±5min，`timingSafeEqual` 比较 | `server.ts:356-382,557-589` |
| 心跳 | 服务端每 30s 发 `{type:"ping"}`，客户端回 `pong` | `server.ts:680-687,621` |
| 订阅 | **无订阅模型**（全推，不过滤）；注释里提到 `task_ack` 控制帧，仅审计 | `server.ts:614-618,597-612` |
| 入口校验 | `isStudioActivityEvent()`：非控制类 + 已知类型或"有 schemaVersion + object payload" | `protocol.ts:151-158` |
| 去重 | 全局 `eventId` 表（最多 10000，超限淘汰 10%） | `server.ts:68-86` |
| 版本 | `messageId + sourceVersion`，last-version-wins；`occurredAt` 回退仅告警 | `server.ts:407-424` |
| 身份映射 | `resolveLocalTaskId()`：先按 `taskId` 精确命中内存流，再按 `conversationId`（**只认 `45` / `conv-45`**，Studio 原生 `rc-*` 无法映射）遍历比对 | `server.ts:88-98`、`protocol.ts:182-188` |
| 终态 | `turn.state.changed`：`running`→阶段+`running`；`done`→`completeTaskStream`（`firmwareLink` 取 `pendingDeliveryLinks` 或从 `result` 里正则 `FIRMWARE_LINK:`）；`error`/`cancelled`→`failTaskStream` | `server.ts:448-496`、`protocol.ts:169-176` |
| 交付 | `delivery.ready` → 记 `pendingDeliveryLinks` + 阶段 + 写 `tasks.firmware_link` | `server.ts:498-512` |
| 阶段投影 | 13 类事件 → `{phase_name, step, detail}`（`turn.phase.changed`、`agent.*`、PR、review、release、`agent.progress`…） | `protocol.ts:205-304` |
| 无流兜底 | 没有内存流的任务直接落终态到 DB；阶段先缓冲（上限 500 任务 × 500 条） | `server.ts:113-124,230-272` |

执行器侧协议文档见 [`docs/Studio 客户端 WS 事件协议与参数说明.md`](README.md)（原 Studio WS 协议文档已删除）——**同一份握手/信封契约的对端视角**（对端把云 agent 当客户端时同样适用）。

## 1.5 任务状态机与 SSE 帧（前端契约）

```text
pending ──dispatch ok──▶ running ──turn.state.changed=done────▶ completed
                              │                                  （firmware_link 可空）
                              ├──turn.state.changed=error─────▶ failed
                              ├──本地 setTimeout 到期─────────▶ timeout
                              └──admin kill / 断流兜底────────▶ failed / timeout
```

SSE 帧（`frontend/src/types.ts:406-420`）：`{task}` / `{phase}` / `{task_completed:{taskId,result,firmwareLink}}` / `{task_failed}` / `{task_timeout}` / `{text}` / `{brief}` / `{status}` / `{error}` / `{usage}` / `{hardware}`。
`tasks.status` ENUM：`pending|running|completed|failed|timeout`（`src/db/connection.ts:116`）；`tasks.task_id VARCHAR(36)`。

## 1.6 其他耦合点

- **管理员终止**：`POST /api/admin/coding-tasks/:taskId/kill`（`src/server/routes/admin.ts:903`）→ `DELETE /api/v1/chat/conversations/conv-<conversationId>`（**会话级，不是任务级**）→ `failTaskStream("已被管理员终止")`。
- **执行环境**：`module_chips.environment_id`（如 `esp32-claw`）→ 派发时作为 `environmentId`；缺省取 `platform_settings.default_environment_id`。
- **分支**：`src/server/services/softwareBranch.ts` 三态 `off/auto/force`，命中已支持模组（当前 CI-03T 系）走本地 `productjson`，否则 `studio`。
- **本地链先例**：`src/server/services/productJsonFlow.ts` 已经示范了"非 Studio 执行器如何长出完全一样的任务外观"（本地生成 `pj+32hex` taskId、`tasks` 行、占位消息、SSE 帧、`firmware_link`、`setRequirementBriefExecution`）——**这就是 SF provider 的实现模板**。
- **管理台**：站点管理（`frontend/src/views/admin/SitesView.vue`）、节点统计（`/api/v1/nodes*`、`/api/admin/nodes-stats`）、交互记录（`/api/admin/interactions`，`channel ENUM('omnihil','ws')`）。
- **超时/回收**：`TASK_TIMEOUT_SECONDS=3600`；每 5 分钟 `timeoutStaleTasks()`；启动时 `timeoutOrphanTasks()` 把全部 pending/running 判死。

## 1.7 现有链路的"隐含假设"（替换评估的核心）

| # | 假设 | 代码依赖 |
|---|---|---|
| A1 | 上游有同步 `POST chat`，201 直接返回 `taskId` | `chat.ts:932-942` |
| A2 | 任务正文是**单字段自由文本** | `taskContent.ts:39` |
| A3 | 上游有**会话维度**标识（`conv-<id>`）可与本地会话对齐 | `chat.ts:935`、`protocol.ts:182` |
| A4 | 有**推送通道**，实时给阶段/终态 | `ws/server.ts` 全篇 |
| A5 | 终态一定会来（`done`/`error`），否则 1h 超时 | `chat.ts:995` |
| A6 | 有**会话级删除**可终止活跃回合 | `admin.ts:920` |
| A7 | 固件是"可直接 GET 的稳定 URL" | `server.ts:498`、`docs/Studio…md` §7.9 |
| A8 | 有"执行环境/节点"概念与健康查询 | `omnihil.ts:165`、`admin.ts:839` |
| A9 | 单站点即默认，多站点顺序=最新优先 | `db/sites.ts:12` |
| A10 | 任务数很少并发（单用户 1 个，SSE 长时间挂住） | `chat.ts:825,1007` |

---

# 第二部分 交接包（sf-other-client）阅读结论

## 2.1 对端是什么

一个**软件工厂 / 交付平台**（control-plane + Web 控制台 + 客户工作台 + Agent/Runner 面），版本 `v0.7.20`。能力不是"聊天式代码生成"，而是**"工作区 → 项目 → 需求（task/issue）→ 简报 → 预检 → 运行 → 交付/真机验证 → 发布证据"的工程化流水线**。

| 基址 | 用途 |
|---|---|
| `http://192.168.1.234:8183`（内网，无 TLS） | 全量：管理台 / 机对机 / 客户面 |
| `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run`（外网，TLS 有效） | 同上（`/health` 是网关自身检查，非控制面） |

## 2.2 凭据/通道矩阵（决定我们怎么接）

| 凭据 | 携带 | 能调 |
|---|---|---|
| `sfp_` 集成开通密钥（mint-once，只存 SHA-256） | `Authorization: Bearer` | 仅 `/platform/provision*`（+ 强制 `x-sf-provision-ingress` 入口令牌） |
| `sfu_` 客户工作区密钥（mint-once，≤20 把/客户） | 同上 | `/web/projects`、`/web/tasks`、`/web/documents`、`/web/mcp`、`/web/ws`、事件与产物读取 |
| `sf_platform_session` Cookie | `Cookie`，`Path=/platform`，8h | 管理台人工操作 |
| `sfpa_` 管理密钥 | Bearer | 除 `/platform/auth/*`、`/platform/provision*` 之外的管理路由（scope 按"方法+路径"派生） |
| `sf_member_session` Cookie | `Cookie`，`Path=/`，30d | **建项目 + 一批只认成员会话的红线操作** |

`sfu_` 默认 scope 集合（开通/补发/管理台代发三处一致）：`issues:read, issues:write, documents:read, documents:write, mcp, client:connect, projects:write`。
**红线**：交付评审 `delivery/decision`、验收 `results/acceptance`、交付计划 `feedback`（触发真实派发与合入审查）、`POST /oz/rooms`、带 `previousDelivery` 的 start、项目讨论面、通知 webhook —— **只认客户成员会话**，纯 `sfu_` 一律 401。

## 2.3 任务执行主链路（一期推荐路径）

```text
开户(一次性)  sfp_ ──▶ POST /platform/provision {name, externalCustomerId}
                      ◀── 201 {userId, factoryId, projectId, apiKey.key=sfu_}
              (重放 → 200 {.., apiKey:null}；首次响应丢失 → 查客户 → 吊销未交付 → 补发)

派发(每次)    sfu_ + x-project-id
              1) POST /web/tasks {title, start:false}               → 草稿 issue（briefRevision=1）
              2) POST /web/tasks/:id/brief/confirm                  → revision+1 / confirmedRevision 对齐
                 {requestId, expectedBriefRevision, resultMode,
                  brief:{title,goal,constraints,completionCriteria}}
              3) GET  /web/tasks/:id/preflight?definitionId&purpose → {state, bindingDigest, checks}
              4) POST /web/tasks/:id/start                           → analysis: runId / code: workflowId
                 {requestId, definitionId, expectedBriefRevision,
                  expectedBindingDigest, agentId?, modelTier?}
跟踪          GET /web/runs/:runId/events?since=<seq>               （排他 seq，≤500/页，5–10s 轮询）
对账          GET /web/tasks/:id/delivery                          （workflow.status/attempts/outputs/release）
交付          GET /web/runs/:buildRunId/artifacts → …/artifacts/download?path=   （.bin 原始字节）
              GET /web/tasks/:id/agent-plans 的 runs[].artifacts[].downloadPath
真机验证      GET /web/tasks/:id/hil；POST /web/tasks/:id/hil/start {requestId, buildRunId|externalRunId, case}
              （或交付计划：GET /web/delivery-plans/:id、/resume、/review-decision、/hil）
配额/就绪     sfp_ GET /platform/provision/users/:userId/{quota,readiness}
```

事件类型与语义：`status_changed` / `run_finished` / `stage_outcome` / `message` / `tool_call` / `tool_result`，`family ∈ {lifecycle,content}`；**`seq` 不代表严格到达顺序**，终态后需从 `0` 补拉并按 `(runId, seq)` 去重。

## 2.4 硬约束（决定了"能替代到什么程度"）

| # | 约束 | 影响 |
|---|---|---|
| C1 | **原生 code 交付必须由平台管理员登记仓库、创建执行定义、保存交付 profile**；自建项目 `definitions=[]`，`code` 预检直接 400 `valid definitionId and optional agentId required` | 当前 `CLOUDA`/`DEMO01` 两个项目都**没有**定义 → 原生代码/固件链路**现在跑不通**，必须先做管理员配置 |
| C2 | 合入主干需交付计划的独立代码审查，`feedback` 只认成员会话 | 纯 API key 走不到"合入"这一步（`git.mergeBlockedReason`） |
| C3 | Spec 审批、验收、HIL 授权（计划级）需成员会话或项目所有者 `sfu_`（HIL `tasks/:id/hil/start` 允许 `sfu_ + issues:write`） | 审批类动作只能"提示用户去 SF 控制台"或由平台方开放 API key 通道 |
| C4 | **取消有三级接口（平台方确认，文档未收录）**：单次运行 `runs/{runId}/cancel`、整条计划 `delivery-plans/{planId}/cancel`、原生交付 `tasks/{id}/delivery/cancel`；层级选错代价大（取消计划会连带其下所有未完成执行） | 不在用户侧直接调，改为**转发 lead agent**；仅后台"强制终止"按层级调用（E10） |
| C5 | 事实流是**轮询**（SSE 无端点；`/web/ws` 列二期，仅用于唤醒刷新） | 需要常驻轮询器 + 游标 + 重启对账 |
| C6 | 事件保留天数、轮询限流**无承诺** | 需与运维确认；设计上必须"事件丢了也能靠 `delivery` 对账" |
| C7 | 配额是**工作区级**（并发 run / 日 run / token / 成本），无 `Retry-After` | 需退避 + 本地排队 + 拒绝原因分流 |
| C8 | `sfu_` 不能强制逐项目隔离（绑定工作区+成员） | 单项目隔离需"专用工作区" |
| C9 | 产物下载要带 `sfu_` 头 | 浏览器不能直连 → 必须由 cloudAgent 代理或落盘 |
| C10 | 带 body 必须 `content-type: application/json`；DELETE 不带 body；**不要带 `Origin`** | 客户端实现纪律 |

---

# 第三部分 差距分析

## 3.1 能力对照

| 维度 | 现有（Studio/OmniHIL） | SF `v0.7.20` | 差距性质 |
|---|---|---|---|
| 任务创建 | 一次 `POST /api/v1/chat` 同步返 `taskId` | 草稿 → 确认 brief → 预检 → 启动（3–4 步，需 `definitionId`+`bindingDigest`） | **结构性**（要适配层串联 + 持久化中间态） |
| 任务正文 | 单字段自由文本 | 结构化 4 字段 brief + `resultMode` | 可映射（更规范） |
| 幂等 | 无 | `requestId`（brief/confirm/start/hil/plan） | **我们受益** |
| 事件 | WS 推送，`eventId` 内容哈希去重 | REST 轮询 `since=seq`，500/页，可乱序 | **结构性**（新增 poller） |
| 终态 | `turn.state.changed` | `run_finished` / `workflow.status` / `delivery` | 可映射 |
| 阶段 | 13 类事件 → phase | 事件流 + `stage_outcome` | 可映射（粒度更粗） |
| 固件 | `delivery.ready.firmwareLink` 稳定 URL | artifacts + `downloadPath`（需鉴权头） | **需代理/落盘** |
| 取消 | `DELETE chat/conversations/conv-N`（会话级） | 三级：单 run / 整条计划 / 原生交付 workflow（`requestId` 幂等） | **粒度更细**，但需按对象选层级 + 预存 `externalRunId` / `workflowId+generation+revision` |
| 人工介入 | 无（agents 自动重试） | HIL / Spec 审批 / 验收 / 交付计划裁决 | **能力增量**（要新 UI 与状态） |
| 执行环境 | `environmentId` / 节点健康 | `definitionId` / `agentId` / `modelTier` / `executor(worker|pipeline)` | 需映射表 |
| 多租户 | 站点（`sites`） | 工作区（`factoryId`）+ 项目（`x-project-id`） | **需新增绑定模型** |
| 并发控制 | 单用户 1 任务/本地 | 工作区配额 + 429 + `waiting_capacity` | 需合并两套 |
| 计费/额度 | 无 | token/成本预算、quota 接口 | 增量 |
| 推送通道 | WS 必需 | 轮询（WS 二期） | **结构性** |

## 3.2 依赖逐条处置表

| # | 现有依赖 | 代码位置 | SF 现状 | 处置 |
|---|---|---|---|---|
| 1 | 同步 201+taskId | `chat.ts:932` | 多步启动，返 `runId`/`workflowId` | provider 内串联；本地自生成 taskId（`sf`+32hex） |
| 2 | 自由文本正文 | `taskContent.ts:39` | 4 字段 brief | `composeSoftwareTaskContent()` 之后做结构化拆分（§E4） |
| 3 | 无幂等 | `omnihil.ts:137` | `requestId` | 每次派发生成并**落库持久化**，重试复用；超时后先查后放 |
| 4 | WS 推送 | `ws/server.ts` | 轮询 | 新增 `sfPoll`（复用 `pushPhaseToStream`/`completeTaskStream`，前端零改动） |
| 5 | `conv-N` 关联 | `protocol.ts:182` | `issue UUID` + `runId` | `sf_task_links` 映射表，不再靠会话解析 |
| 6 | `turn.state.changed` | `server.ts:448` | `run_finished`/`workflow.status` | 状态映射 + `delivery` 对账兜底 |
| 7 | `firmwareLink` | `server.ts:498` | artifacts 需鉴权 | cloudAgent 落盘 + 自家下载路由（与 productjson 同款） |
| 8 | 会话级终止 | `admin.ts:920` | 三级 cancel（平台方确认；需预存句柄） | 用户侧**转发 lead agent**；仅后台强制终止按层级调用（E10） |
| 9 | `environmentId` | `chat.ts:937` | `definitionId`/`agentId`/`modelTier` | `module_chips.environment_id` → 映射表 |
| 10 | 节点健康页 | `omnihil.ts:165` | `readiness`/`quota` | 管理台按 `kind` 切换视图 |
| 11 | 默认站点取最新 | `db/sites.ts:12` | — | **新表 + `is_default`**；绝不复用 `sites` |
| 12 | 1h 固定超时 | `chat.ts:995` | 含人工等待（HIL/审批） | 进入 `pending_action` 时**暂停计时** |
| 13 | `task_id VARCHAR(36)` | `connection.ts:110` | UUID 36 | 本地 `sf`+32hex=34，安全 |

## 3.3 结论：这不是"换一个 URL"的替换

现有链路是 **"对话式同步下单 + 推送事件流"**；SF 是 **"工程化工单流水线 + 轮询 + 人工门禁"**。三处**结构性差异**无法用代理配置抵消：
1. 派发从 1 次调用变成 4 步状态机（含预检与绑定摘要）；
2. 事实流从推送变成拉取（需要常驻 poller 与游标持久化）；
3. 交付物从"直链"变成"鉴权产物"（需要代理/落盘）。

---

# 第四部分 替代方案（4 选 1 + 推荐）

## 方案 A：协议桥适配器（零侵入，最快验证）

新增一个独立进程 `sf-bridge`：对外**复刻** Studio 语义 `POST /api/v1/chat`、`GET /api/v1/chat/:taskId`、`PATCH …/status`、`DELETE /api/v1/chat/conversations/:id`，并且**主动连入** cloudAgent 的 `ws://…/ws/executor` 推 `PublicActivityEventV1`；内部把每次 chat 翻译成 SF 的"草稿→brief→preflight→start + 轮询"，把 artifacts 转成 `firmwareLink`（bridge 自己托管 `/dl/:token` 短链）。

| 优点 | 缺点 |
|---|---|
| cloudAgent **一行不改**；`sites` 里换个 URL 即切 | 多一个常驻进程（HA/部署/密钥） |
| 可先跑影子，并行对比 | SF 的 brief/预检/HIL 语义被压平成"黑盒"，审批等待无处呈现 |
| 回滚=改回 URL | 桥内要做错误翻译与幂等，长期维护成本双份 |
| 适合 1–2 周 POC | 不符合"信息不丢失"目标（人工门禁会被当成卡住） |

## 方案 B：内置 Executor Provider 抽象（推荐长期）

在 cloudAgent 内新增 `src/executors/`，把"派发/跟踪/终止/交付"抽象成接口；`studio`（包装现有 `omnihilProxy` + WS）与 `sf`（REST + poller）各实现一份。`chat.ts` 只认接口。

| 优点 | 缺点 |
|---|---|
| 前端/SSE/任务卡/管理台全部复用 | 需要改 `chat.ts`、加 3 张表、写 poller |
| 可精确表达 brief/预检/HIL/审批 | 工作量 3–5 周（含灰度） |
| 可灰度、可按用户/产品分流、可回滚 | 需谨慎处理超时暂停与状态映射 |
| 第三条本地链（productjson）天然共存 | — |

## 方案 C：双执行器并行灰度（B 的落地方式）

`EXECUTOR_BACKEND=studio|sf|auto` + 白名单；`auto` 下按"需求特征/用户/产品"选；对同一批需求可**影子双跑**（只投递 SF、不展示，仅对账耗时/产物）验证质量。

| 优点 | 缺点 |
|---|---|
| 风险最低，可随时全量回退 | 影子双跑会消耗 SF 配额与 Runner 容量（仅限小样本） |
| 可量化对比（时长/成功率/产物完整度） | 需要指标与对账脚本 |

## 方案 D：整体托管（cloudAgent 退化为 SF 前端）

任务卡片直接渲染 SF 的 task/run/delivery，不维护本地 `tasks` 状态机。

| 优点 | 缺点 |
|---|---|
| 语义最忠实、翻译逻辑最少 | 前端/消息卡片/并发/终止/超时全部重做；取消只有三级远端入口、无"停止这一条对话"的语义；与"产品工作台 → 软件固件"现有视图冲突 |
| 人工门禁天然可表达 | 上线周期最长，回归面最大 |

## 推荐路线

**B + C 为主，A 仅作联调/回滚影子**：
1. 先用 **A 的脚本化版本**（不写进程，只写 `scripts/sf-probe.ts`）在 3 天内把 §2.3 全链路跑通、确认 `definitionId` 缺失现状；
2. 主实现走 **B**，用 **C** 的开关灰度；
3. 明确**不做** D；明确**禁止**把 SF 塞进 `sites`/`omnihilProxy`（会同时污染默认站点语义、管理台节点页与交互日志）。

---

# 第五部分 接入方案（详细设计）

## E1 总体架构

```text
                         ┌──────────────────────────── cloudAgent ────────────────────────────┐
 浏览器 ──/api/chat SSE──▶ chat.ts ──▶ resolveExecutor() ──▶ ExecutorProvider.dispatch()      │
                         │                                   │                                │
                         │             ┌─────────────────────┴────────────────┐               │
                         │      StudioProvider (现有)                    SfProvider (新增)     │
                         │      omnihilProxy + /ws/executor              REST + sfPoll         │
                         │             │                                      │               │
                         │   pushPhaseToStream / completeTaskStream / failTaskStream          │
                         │                          ▲    (同一套内存流与 SSE 帧)                 │
                         │             SfPoller ────┘        SfArtifacts ──▶ data/software/sf   │
                         └───────────────────────────────────────────────────────────────────┘
                                        │ sfp_+ingress                │ sfu_ (+x-project-id)
                                        ▼                             ▼
                              /platform/provision*            /web/tasks|runs|delivery|hil|mcp
                                        └────────── SF 控制面 v0.7.20 ──────────┘
```

设计原则：
- **所有终态与阶段仍走 `pushPhaseToStream` / `completeTaskStream` / `failTaskStream`**，前端与消息卡片零改动（只在需要"人工待办"时增加可选字段）。
- Provider 只负责"远端语义"，不碰 SSE/DB 细节（由 provider 返回结果，由 flow 落库）。
- 轮询器是**无状态重入**的：所有游标在 DB，重启即恢复。

## E2 身份与密钥（cloudAgent 作为 SF 的对接方）

映射建议：
- **cloudAgent 用户 → SF 工作区**：`externalCustomerId = "ca-user-" + userId`（幂等键），`name` = 昵称/手机尾号，`email` 省略（走确定性占位邮箱），`workspaceName = "cloudAgent-" + userId`。
- **P1：整用户一个 SF 项目**（开户自带默认项目，`projectId` 直接落 `sf_bindings.default_project_id`）。
- **P2：产品 → 项目**（`bundleTemplate` 建项目，`key` 需 1–10 位大写字母数字且字母开头 → `P` + productId，如 `P1024`；同名冲突 409 要换键）。

密钥持有与轮换：

| 场景 | 动作 |
|---|---|
| 首次使用 | `sfp_` + ingress → `POST /platform/provision`；把 `apiKey.key` 立即 AES-GCM 加密存 `sf_bindings.key_cipher`，同时记 `key_id`/`prefix` |
| 重放/重复启用 | 先 `GET /platform/provision/customers?externalCustomerId=…`；若已有活跃 key 则复用，**不要重复开**；首次响应丢失时按文档"查客户→吊销未交付→补发" |
| 定期轮换 | `POST /platform/provision/users/:id/api-keys {rotateFromKeyId}` → 事务内旧失效 → 更新密文 |
| 用户停用/注销 | `POST /platform/provision/users/:id/disable`（会吊销该客户全部 `sfu_` 并断 WS/SSE） |
| 密钥泄漏 | 吊销单把 + 重新签发；审计 `metadata.provisionKeyId` 对账 |

安全底线：
- `sfp_`/ingress token 只从环境变量或加密配置读取，**不落 `sites` 明文列**；`sfu_` 密文入库，key 来自 `SF_KEY_ENC_SECRET`（32B，建议 KMS/DPAPI）。
- **日志与 `interaction_logs` 必须脱敏**：现有 `omnihilProxy` 只落请求体（不落头），SF 客户端必须同样做到"头不入库、不入日志"；`sfu_`/`sfp_` 一旦出现在任何字符串里即替换为 `sfu_<前6>…`；业务正文落库前按需截断（复用 `PAYLOAD_MAX=20000` 规则），并按数据治理条款评估是否允许留存。
- 交接包目录（含 4 个 0600 文件）**加入 `.gitignore`**，不进仓库、不进发布包、不进镜像。

## E3 数据模型（增量迁移，全部 `IF NOT EXISTS` 风格，与现有 `src/db/connection.ts` 一致）

```sql
-- 执行后端（替代 sites 的"站点"语义，二者并存；sites 保留给 Studio）
CREATE TABLE IF NOT EXISTS executor_backends (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(16) NOT NULL DEFAULT 'studio',        -- studio | sf
  name VARCHAR(100) NOT NULL,
  base_url VARCHAR(500) NOT NULL,
  api_key_cipher VARBINARY(2048) NULL,               -- sfp_ 密文
  ingress_token_cipher VARBINARY(2048) NULL,         -- x-sf-provision-ingress 密文
  integration_id CHAR(36) NULL,
  options_json JSON NULL,                            -- 模板、默认 definition/agent、轮询参数
  status VARCHAR(20) NOT NULL DEFAULT 'unknown',
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  last_check_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- cloudAgent 用户 ↔ SF 工作区/密钥
CREATE TABLE IF NOT EXISTS sf_bindings (
  user_id INT NOT NULL PRIMARY KEY,
  backend_id INT NOT NULL,
  sf_user_id CHAR(36) NOT NULL,
  factory_id CHAR(36) NOT NULL,
  default_project_id CHAR(36) NOT NULL,
  project_map JSON NULL,                             -- productId -> projectId
  key_id CHAR(36) NULL,
  key_cipher VARBINARY(2048) NULL,
  key_prefix VARCHAR(20) NULL,
  scopes_json JSON NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'active',       -- active | disabled | error
  provisioned_at DATETIME NULL,
  rotated_at DATETIME NULL,
  last_checked_at DATETIME NULL,
  UNIQUE KEY uk_sf_user (sf_user_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 本地任务 ↔ SF issue/run/workflow（唯一事实映射）
CREATE TABLE IF NOT EXISTS sf_task_links (
  task_id VARCHAR(36) NOT NULL PRIMARY KEY,          -- 本地 tasks.task_id
  backend_id INT NOT NULL,
  user_id INT NOT NULL,
  project_id CHAR(36) NOT NULL,
  issue_id CHAR(36) NOT NULL,                        -- SF task UUID
  result_mode VARCHAR(16) NOT NULL,                  -- analysis | code
  definition_id CHAR(36) NULL,
  agent_id CHAR(36) NULL,
  model_tier VARCHAR(10) NULL,
  binding_digest CHAR(64) NULL,
  brief_revision INT NULL,
  confirmed_revision INT NULL,
  run_id CHAR(36) NULL,                              -- analysis
  workflow_id CHAR(36) NULL,                         -- code
  event_seq BIGINT NOT NULL DEFAULT 0,
  poll_state VARCHAR(16) NOT NULL DEFAULT 'idle',    -- idle|polling|paused|done
  pending_action VARCHAR(32) NULL,                   -- hil|spec_approval|acceptance|merge_review
  pending_payload JSON NULL,
  artifacts_json JSON NULL,
  request_ids JSON NULL,                             -- 幂等键持久化
  last_poll_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_sf_issue (issue_id),
  KEY idx_sf_poll (poll_state, last_poll_at),
  FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- tasks 增列（不改 ENUM，避免大表 MODIFY）
ALTER TABLE tasks ADD COLUMN executor VARCHAR(16) NOT NULL DEFAULT 'studio';
ALTER TABLE tasks ADD COLUMN external_id VARCHAR(64) NULL;
ALTER TABLE tasks ADD COLUMN pending_action VARCHAR(32) NULL;

-- 交互日志增加渠道
ALTER TABLE interaction_logs MODIFY COLUMN channel ENUM('omnihil','ws','sf') NOT NULL;
```

> 注意：`tasks.task_id` 是 `VARCHAR(36)`，本地用 `sf` + 32hex（34 字符）与现有 `pj…` 一致。

## E4 接口映射（cloudAgent → SF）

### E4.1 需求 → brief 四字段

| cloudAgent 来源 | SF 字段 | 上限与规则 |
|---|---|---|
| `brief.taskName` | `title` | 200；超长截断 |
| `brief.softwareRequirement`（缺省 `stripHardwareDeliverables(summary/userMessage)`）+ `goals` + `plan` | `goal` | 8000；用 `\n- ` 列表拼装 |
| `brief.constraints`（软件范围） | `constraints` | 4000；可 `""` |
| `brief.acceptance` | `completionCriteria` | 4000；可 `""` |
| `brief.feasibility`/`resultMode` | `analysis` 或 `code` | `code` 需 `definitionId` |

> 注意：HTTP 的 4 个字段**全部必填（可空串）**，漏 `constraints` 会 400 `invalid constraints`。这是最容易踩的坑。

### E4.2 启动参数（三条来源，按优先级）

| 参数 | 来源 |
|---|---|
| `definitionId` | `executor_backends.options_json.default_definition_id`（P1 单一定义）→ 或 `sf_bindings.project_map[productId].definition_id` |
| `agentId` | `module_chips.environment_id` 经 `sf_agent_map` 映射（如 `esp32-claw` → SF 内部 Agent UUID）；未映射则省略 |
| `modelTier` | `platform_settings.default_model_tier` 或项目 `defaultModelTier`；`fast/balanced/deep` |
| `purpose` | 预检用 `analysis`/`code`，必须与 `resultMode` 一致 |

### E4.3 requestId 约定（幂等）

| 动作 | requestId |
|---|---|
| 确认 brief | `ca-<taskId>-brief-1`（重试同值） |
| 启动 | `ca-<taskId>-start` |
| HIL 启动 | `ca-<taskId>-hil-1` |
| 交付计划 | `ca-<productId>-plan-1` |

落库在 `sf_task_links.request_ids`；**丢响应时先 `GET` 现状再决定是否重放**（`brief/confirm` 与 `start` 同 ID 重放是安全的，但 409"同 ID 改体"要改新 ID + 重新预检）。

## E5 状态机与事件映射

### E5.1 状态映射

| SF 事实 | 判定 | `tasks.status` | `pending_action` | 备注 |
|---|---|---|---|---|
| 派发中/`preflight.state=waiting_capacity` | — | `pending` | — | 阶段"排队中" |
| `status_changed`→`running` / `stage_outcome` | — | `running` | — | SSE `phase` |
| `workflow.status=waiting_hil` | 需人 | `running` | `hil` | 暂停本地超时 |
| 交付 `challenge`/`allowedDecisions` 待裁决 | 需人 | `running` | `spec_approval` | 只能成员会话 |
| `results/acceptance` 待验收 | 需人 | `running` | `acceptance` | 只能成员会话 |
| `run_finished` 成功 / `workflow` 完成 | — | `completed` | — | 结果汇总进 `result` |
| `run_finished` 失败 / `status=error` | — | `failed` | — | 原因进 `result` |
| `checks[].status=fail` / `blocked` | — | `failed` | — | `checks` 明细进 `result` |
| 本地超时（有 `pending_action` 时暂停） | — | `timeout` | — | 沿用现有帧 |
| 管理员终止 | — | `failed` | — | `"已被管理员终止（远端可能仍在执行）"` |

### E5.2 事件 → 阶段（复用 `TaskPhaseUpdate`）

| SF 事件/查询 | `phase_name` | `step` | `detail` |
|---|---|---|---|
| 启动成功 | 派发 | `sf_started` | `runId=<id>` / `workflowId=<id>` |
| `preflight.state` | 预检 | `sf_preflight` | `ready / waiting_capacity / blocked` + checks 摘要 |
| `status_changed` | 回合 | `turn_running` | `payload.status` |
| `stage_outcome` | 阶段 | `stage_<type>` | payload 摘要（≤200 字） |
| `message`（family=content） | Agent | `agent_message` | content 摘要（≤200 字） |
| `tool_call` / `tool_result` | 工具 | `<tool name>` | 参数/结果摘要 |
| `waiting_hil` | 真机验证 | `hil_waiting` | "等待真机烧录/验证授权" |
| `delivery`/`attempts` 变化 | 交付 | `delivery_attempt` | `attempt N: <status>` |
| artifacts 落地 | 交付 | `delivery_ready` | `固件已就绪: <本地链接>` |
| 未知类型 | — | — | **忽略并记 debug 日志**（契约要求容忍） |

去重键：`(runId, seq)`；终态后从 `0` 补拉（可配上限，如 2000 条）汇总 `result`。

## E6 派发时序（SfProvider.dispatch）

```text
confirmBrief(chat.ts)
  ├─ 1. 取/建 sf_binding（无则同步 provision 一次，加进程内互斥锁防并发双开）
  ├─ 2. 生成本地 taskId = "sf"+32hex；写入 tasks(pending, executor='sf', external_id=null)
  ├─ 3. POST /web/tasks {title, start:false}                     ← x-project-id
  ├─ 4. GET  /web/tasks/:id/intake          （读 briefRevision，防竞态）
  ├─ 5. POST /web/tasks/:id/brief/confirm   {requestId, expectedBriefRevision, resultMode, brief}
  ├─ 6. GET  /web/tasks/:id/preflight?definitionId&purpose[&agentId&modelTier]
  │       ├─ state=blocked → 直接 failed，把 checks[].detail 拼成可读原因
  │       └─ 否则记 bindingDigest
  ├─ 7. POST /web/tasks/:id/start {requestId, definitionId, expectedBriefRevision,
  │                                expectedBindingDigest, agentId?, modelTier?}
  │       ├─ analysis → runId；code → workflowId
  │       └─ 409/400 → 重新 intake+preflight 后重试一次（新 requestId）
  ├─ 8. 写 sf_task_links(poll_state='polling', event_seq=0)
  ├─ 9. createTaskStream() + 推 {task} + phase(sf_started)
  └─ 10. 返回；SSE 保持（沿用现有 donePromise 机制）
```

失败语义：
- 任一步 4xx → `markRequirementBriefExecutionFailed` + 可读中文原因（映射 400/401/403/404/409/429 文案）。
- 5xx/网络 → 指数退避重试（1s/3s/9s，最多 3 次）；**同一 requestId**。
- `429`/配额 → 不发帧失败，改为 `pending` + 阶段"配额已满，排队重试"（可配）。

## E7 轮询器（SfPoller）

- 常驻 interval `SF_POLL_INTERVAL_MS=5000`（±`SF_POLL_JITTER_MS=1500` 抖动），单次最多处理 50 个 `poll_state='polling'` 的 link，并发度 4/后端。
- 单个任务每 tick：
  0. `GET /web/runs/:runId` 轻量状态查询（官方口径："原生分析以 Run 状态为准"）；状态未变且距上次事件拉取 <15s 时**跳过**事件拉取，降低轮询量；
  1. `GET /web/runs/:runId/events?since=<event_seq>`（≤500/页，循环到空页，但单 tick 最多 3 页）；
  2. 逐条映射阶段（E5.2）并 `pushPhaseToStream`；
  3. 终态 → `completeTaskStream`/`failTaskStream`，`poll_state='done'`；
  4. 每 3 个 tick 或阶段停滞 >60s 时 `GET /web/tasks/:id/delivery` **对账**（防事件丢失/乱序）：
     - `workflow.status=waiting_hil` → `pending_action='hil'` + `poll_state='paused'`（保留 seq，恢复后继续）；
     - 出现 `challenge`/`allowedDecisions` → `pending_action='spec_approval'`；
     - `workflow.attempts[]` 有成功 Build → 触发产物抓取（E9）。
- 重启恢复：`startSfPoller()` 在 `src/server/index.ts` 启动时把 `poll_state IN ('polling','paused')` 全部重新纳入；**不要**沿用 `timeoutOrphanTasks()` 的一刀切（会误杀 SF 任务）→ 改为：启动时先对每个 running+executor='sf' 的任务做一次 `delivery` 对账，确认远端确实不存在活跃 run 才判 timeout。
- 限流：每后端独立令牌桶（默认 10 rps），429 → 全局退避 30s。

## E8 人工介入（HIL / Spec 审批 / 验收）

| 动作 | 凭据 | cloudAgent 能否代做 | 方案 |
|---|---|---|---|
| 启动 HIL | 项目所有者 `sfu_` + `issues:write` | **能** | `POST /api/tasks/:id/action {kind:'hil_start', buildRunId?, instructions, timeoutMs≤900000}` → 后端调 `POST /web/tasks/:id/hil/start`，requestId 幂等 |
| 交付计划 resume / review-decision | `sfu_` + `issues:write` | **能** | 同上，`kind:'plan_resume'|'plan_review'` |
| Spec 审批 `delivery/decision` | 成员会话 | **不能** | UI 给"去平台确认"深链（`SF_BASE/platform` 或客户工作台 URL）+ 阶段说明；轮询 `delivery` 感知变化 |
| 结果验收 `results/acceptance` | 成员会话 | **不能** | 同上 |
| 交付计划 `feedback`（触发派发/合入审查） | 成员会话 | **不能** | 同上；或改走"PATCH /web/tasks/:id assigneeAgentId"协作路径（实测可产出提交） |
| 用户说"停一下 / 不做了 / 需求改了" | 项目 lead agent | **不代做** | **不调 cancel**，按 E10.2 转发给 lead（`PATCH assigneeAgentId` / 新建 task 指派）；回复"已转给项目 lead" |

**超时暂停**（必须做，否则人工等待必被 1h 超时杀掉）：
- `createTaskStream()` 时把 `timeout` 句柄与 `pausedAt` 记在流上；进入 `pending_action` 时 `clearTimeout` 并累计已用时长；
- 退出 `pending_action` 时用 `TASK_TIMEOUT_SECONDS*1000 - elapsed` 重建；`elapsed` 落 `sf_task_links`（新增列 `elapsed_ms`）；
- 前端可新增可选帧 `{action_required:{taskId,kind,url?}}`（向后兼容：老前端忽略未知字段）。

## E9 产物与固件交付

两条来源：
1. **原生 Build**：`delivery.workflow.attempts[]` 里成功 Build 的 `runId` → `GET /web/runs/:runId/artifacts` → 过滤 `.bin`（或约定的固件名）→ `GET …/artifacts/download?path=<encodeURIComponent>`；
2. **外部 Agent**：`GET /web/tasks/:id/agent-plans` 的 `runs[].artifacts[].downloadPath`。

落盘与暴露（与 `productjson` 分支保持一致，前端"产品 → 软件固件"自动出现）：

```text
data/software/sf/<taskId>/<原文件名>     (+ meta.json: sha256, size, sourceRunId, downloadPath)
GET /api/software/sf/:taskId/:file        （x-auth-token + 任务归属校验，同 productjson 下载模式）
tasks.firmware_link = "${SF_PUBLIC_BASE}/api/software/sf/<taskId>/<file>"
```

- 无 `.bin` 时：`result` 里写 `分支 <git.branch>` / `PR <git.pullRequestUrl>` / `提交 <sha>` / `mergeBlockedReason`；`firmware_link` 留空（前端 `v-if` 已兼容）。
- 大文件（项目 Release `archive.tar.gz`）走**流式代理**而非落盘。
- 校验：下载后算 sha256 与 artifacts 元数据比对，记录到 `sf_task_links.artifacts_json` 与 `software_artifacts`。

## E10 取消/终止（三级接口 + "不主动取消、转发 lead agent"策略）

> 口径来源：平台方确认（2026-12-07，本对话提供）。**官方文档站（6 页）并未收录这三个入口**——属"接口存在但文档未写"，实现前仍需向平台方核对权限与幂等细节（见 §9.6）。

### E10.1 三级取消对象

| 要停止什么 | REST | MCP 等价 | 适用对象 / 前置 |
|---|---|---|---|
| **单次 Agent 运行**（如把任务指派给工程师后产生的那次运行） | `POST /web/runs/{runId}/cancel`，可选 `reason` | `cancel_run`（`runId`、`requestId`） | 用指派响应里的 **`externalRunId`**；只影响这一次运行，不影响任务与计划 |
| **整条协作交付计划** | `POST /web/delivery-plans/{planId}/cancel`（**项目所有者**） | `transition_delivery_plan`（`planId`、`action:"cancel"`、`requestId`） | 仅 `proposed` / `active`；取消后**覆盖该计划关联的未完成执行**（面最广） |
| **原生代码交付工作流** | `POST /web/tasks/{taskId}/delivery/cancel`，body `{workflowId, generation, revision, reason}` | **REST only**（平台确认本次只开 REST 入口） | 需从 `GET /web/tasks/:id/delivery` 缓存 `workflowId`/`generation`/`revision`；版本不一致会冲突，须先重读 `delivery` |

由此确定的实现前置：**必须在 `delivery` 对账时持久化取消所需的句柄**，否则事后无法取消。`sf_task_links` 增列：

```sql
ALTER TABLE sf_task_links ADD COLUMN plan_id CHAR(36) NULL;
ALTER TABLE sf_task_links ADD COLUMN external_run_id VARCHAR(64) NULL;
ALTER TABLE sf_task_links ADD COLUMN workflow_generation INT NULL;
ALTER TABLE sf_task_links ADD COLUMN workflow_revision INT NULL;
```

### E10.2 策略：用户侧 Agent 不主动取消，只转发给项目 lead agent

> 用户指令（2026-12-07）：**"一般用户端的 agent 不主动发取消，只要将需求转发给项目的 lead agent 就行。"**

这条比"直接调 cancel"更重要，理由是取消的**语义层级**选错代价很大：取消整条计划会连带干掉该计划下所有未完成执行（可能包括我们还想保留的部分）；而原生 workflow 取消需要 `generation/revision` 精确匹配。**决定"停到什么程度"是项目 lead agent 的职责**，不是对话层的。

因此行为设计：

| 用户意图 | cloudAgent 行为 | 禁止行为 |
|---|---|---|
| "停一下 / 不做了 / 换个方向 / 需求改了" | **转发给项目 lead agent**：`PATCH /web/tasks/:id {assigneeAgentId: <leadAgentId>}`（唤醒 Agent 的确定路径）或新建一条 task 指派给 lead；对话里回"已转给项目 lead，由其决定是否终止或重排" | **不调**任何 `cancel` / `transition_delivery_plan` |
| "管理员要立刻停掉这个跑飞的任务" | 后台二段式：默认仍转发；勾选**"强制终止远端"**后才调 cancel（按 E10.1 选层级），并记录操作者与 `requestId` | 不静默升级为"取消整条计划" |
| 任务已终态 | 只更新本地状态 | 不再调 cancel |

转发实现的三条路径（按可用性排序）：
1. **`PATCH /web/tasks/:id` + `assigneeAgentId`**：既有实测证明能唤醒协作 Runner 并返回 `agentRuns[].externalRunId`；`externalRunId` 顺带成为后续"单次运行取消"的句柄。
2. **新建 task 并指派 lead**：原 task 已终态/不可改时用；`requestId` 幂等。
3. **房间 @ 提及**：官方说"讨论中的 @ 提及"会进入 Agent 队列，但房间接口**只认客户成员会话** → 我们一期不走。

**lead agent 如何确定**：`GET /web/agents`（`sfu_` + `issues:read`）取启用中的内部 Agent；bundle 模板（`fullstack-software-delivery` / `fast-delivery` / `esp32-firmware-hil`）会预置角色 Agent，按角色/名称解析出 lead；解析结果缓存进 `sf_bindings.project_map[projectId].lead_agent_id`，解析失败时降级为"提示用户到平台处理"，**不得**退化成直接 cancel。

> 关键坑（官方原文）：**"评论不会唤醒其他 Agent"**。所以"在 issue 下留言说停止"**不等价于**转发——必须走指派/提及。

### E10.3 本地终止（管理后台，必做）

`POST /api/admin/coding-tasks/:id/kill` 在 `executor='sf'` 时：
1. `failTaskStream("已被管理员终止")` + `poll_state='done'`，立即让前端看到终态；
2. 若勾选"强制终止远端"，按序尝试：有 `external_run_id` → `runs/{id}/cancel`；是原生 code 且缓存了 `workflowId/generation/revision` → `tasks/{id}/delivery/cancel`；勾选"连整条计划一起取消"（**默认不勾**）→ `delivery-plans/{planId}/cancel`；
3. 结果写 `tasks.result` 附注：`已终止远端运行（runId=…）` / `终止失败：<平台文案>，远端可能仍在执行`；
4. `requestId = ca-<taskId>-cancel-<层级>` 落库，重复点击幂等；
5. 失败不阻塞本地终止（本地先落地，远端失败只告警）。

### E10.4 与 Studio 链路的行为对齐

| 维度 | Studio（现状） | SF（本方案） |
|---|---|---|
| 终止粒度 | 会话级（`DELETE chat/conversations/conv-N`，会连带该会话所有回合） | 三级可选，**粒度更细** |
| 触发者 | 管理员 | 管理员（强制） / 项目 lead agent（常规） |
| 幂等 | 无 | `requestId` |
| 状态回写 | `failTaskStream` | `failTaskStream` + 远端 `cancelled` 对账 |

### E10.5 仍需确认（并入第七部分与 §9.7）

1. `runs/{runId}/cancel` 的权限面：`sfu_ + issues:write` 是否够？是否需要项目所有者？
2. 取消后 `run`/`workflow` 的终态枚举（`cancelled` / `canceled`？）与事件是否补发 `run_finished`。
3. `delivery/cancel` 的 `generation/revision` 从 `delivery` 的哪个字段取（`workflow.generation`/`workflow.revision`？），以及版本冲突的错误文案。
4. 取消已终态对象的返回（幂等 200 还是 409）。
5. `transition_delivery_plan` 的 `action` 取值全集（是否只有 `cancel`）。
6. 命名空间：原生 `start` 返回的 `runId` 与指派响应里的 `externalRunId` 是否同一套 ID（`runs/{runId}/cancel` 到底吃哪个）；若不是，需在 `sf_task_links` 同时保存两者。

## E11 代码改造清单（文件级）

**新增**

| 文件 | 职责 |
|---|---|
| `src/executors/types.ts` | `ExecutorProvider` 接口：`dispatch(ctx) / cancel(taskId, level:'run'|'plan'|'workflow') / forwardToLeadAgent(taskId, intent) / health() / kind`；`DispatchResult{externalId, phasesSeed}` |
| `src/executors/studioProvider.ts` | 包装 `omnihilProxy` + 复用现有 WS 入口（行为不变） |
| `src/executors/sf/client.ts` | SF REST 客户端：超时、重试、退避、错误文案映射、**payload 脱敏**、`requestId` |
| `src/executors/sf/provider.ts` | E6 的四步派发 + E5 映射 + `cancel()`（三级，E10.1）+ `forwardToLeadAgent()`（E10.2） |
| `src/executors/sf/poller.ts` | E7 轮询器 + 启动恢复 + 对账 |
| `src/executors/sf/artifacts.ts` | E9 产物抓取/落盘/校验/`firmware_link` |
| `src/executors/sf/mapping.ts` | brief→4 字段、事件→phase、status→tasks.status（纯函数，便于单测） |
| `src/db/executorBackends.ts` / `sfBindings.ts` / `sfTaskLinks.ts` | DAO |
| `src/server/routes/adminSf.ts` | 绑定列表/开通/轮换/停用、就绪、配额、后端健康 |
| `src/server/routes/sfArtifacts.ts` | 固件下载路由（归属校验） |
| `scripts/sf-probe.ts` | P0 联调探针（provision→模板→建项目→草稿→brief→plan→preflight，打印每步状态码与文案） |
| `tests/sf-mapping.test.ts` | 映射/幂等/状态机单测（纯函数，无网络） |

**修改**

| 文件 | 改动 |
|---|---|
| `src/server/routes/chat.ts:879-1005` | 分支判定后改为 `resolveExecutor(brief, ctx)` → `provider.dispatch()`；SSE/超时/占位消息逻辑保留（抽出 `runRemoteTask()` 复用） |
| `src/server/routes/chat.ts`（新增意图分支） | "停止/不做了/需求改了"识别为 `stop_intent` → 走 `provider.forwardToLeadAgent()`（E10.2），**不调 cancel**；开关 `SF_USER_SIDE_AUTO_CANCEL=false` |
| `src/server/services/softwareBranch.ts` | 保留 `studio|productjson`；新增 `resolveExecutor()`（读开关/白名单/环境） |
| `src/server/routes/admin.ts:903` | kill 按 `executor` 分流（E10） |
| `src/server/routes/admin.ts:689` | 交互记录支持 `channel=sf` |
| `src/server/index.ts:319-337` | 启动 `startSfPoller()`；SF 就绪探针；调整 `timeoutOrphanTasks` 顺序（先对账再判死） |
| `src/config.ts` | 新增 `SF_*` 与 `executorBackend` |
| `src/db/interactions.ts:3` | `InteractionChannel` 增加 `"sf"` |
| `src/db/connection.ts` | E3 迁移 |
| `src/types.ts` | `TaskRow` 增 `executor/external_id/pending_action`；`ActiveTaskStream` 增 `pausedAt/elapsedMs` |
| `frontend/src/types.ts:406` | `ChatFrame` 增可选 `action_required` |
| `frontend/src/stores/tasks.ts` / `ChatView.vue` | 待办徽标与"去确认/去授权"按钮 |
| `frontend/src/views/admin/*` | 新增"执行后端"页（后端 + SF 绑定 + 配额/就绪）；`SitesView.vue` 保持 Studio 专用 |
| `readme.md`、`docs/目录说明与部署清单.md` | 补 SF 链路与新表说明 |

**明确不改**：`src/ws/server.ts`（Studio 事件解析不动）、`productJsonFlow.ts`（第三条本地链保留）、SSE 帧既有语义、`tasks` 状态 ENUM。

## E12 配置项

```dotenv
# 开关（默认关闭，绝不影响现状）
EXECUTOR_BACKEND=studio          # studio | sf | auto
SF_ENABLED=0
SF_ROLLOUT_USER_IDS=             # 灰度白名单，逗号分隔
SF_ROLLOUT_PERCENT=0             # auto 模式下的百分比

# 连接
SF_BASE=http://192.168.1.234:8183
SF_PUBLIC_BASE=https://agent.example.com   # 生成 firmware_link 用
SF_PROVISION_KEY_FILE=/run/secrets/sf_provision_key   # 或 SF_PROVISION_KEY
SF_INGRESS_TOKEN_FILE=/run/secrets/sf_ingress_token
SF_KEY_ENC_SECRET=<base64 32B>   # sfu_ 落库加密
SF_REQUEST_TIMEOUT_MS=30000
SF_MAX_RETRIES=3

# 运行
SF_DEFAULT_TEMPLATE=fullstack-software-delivery
SF_DEFAULT_DEFINITION_ID=        # P1 单一定义（管理员配置后填）
SF_DEFAULT_MODEL_TIER=balanced
SF_RESULT_MODE=code              # analysis | code（按能力自动降级）
SF_POLL_INTERVAL_MS=5000
SF_POLL_JITTER_MS=1500
SF_EVENTS_PAGE_LIMIT=500
SF_MAX_POLL_PER_TICK=50
SF_PAUSE_TIMEOUT_ON_ACTION=1
SF_USER_SIDE_AUTO_CANCEL=false   # 显式策略：用户侧 Agent 永不主动取消，只转发 lead agent
SF_LEAD_AGENT_ID=                # 可选；缺省时按 GET /web/agents 解析并缓存
SF_ADMIN_FORCE_CANCEL_LEVEL=run  # run | plan | workflow（后台强制终止默认层级）
```

## E13 可观测性 / 审计

- `interaction_logs.channel='sf'`：`direction='out'` 记 `event_type="POST /web/tasks"` 等 + `status_code` + 脱敏 payload；`direction='in'` 记轮询到的关键事件（仅终态/阶段跃迁，**不要每条 tool_result 都落库**）。
- 指标：派发成功率、四步各耗时、`preflight.state` 分布、轮询延迟、事件丢失去重率、`429` 次数、平均 Run 时长、人工待办平均等待。
- 审计：密钥轮换/停用/绑定变更写管理台操作日志（与现有 Admin 审计一致）。
- 告警：连续 N 个 tick 拉取失败、`poll_state='polling'` 超 2h 无变化、`sfu_` 解密失败、配额拒绝率突增。

## E14 网络与部署

- 内网直连 `http://192.168.1.234:8183`（当前生产形态，无 TLS）；跨网走外部 HTTPS 域名（需确认容器出网与 DNS）。
- **`/health` 陷阱**：外部域名的 `/health` 是网关自身检查；探针要打内网基址的 `/health`（含 `releaseVersion`）。
- 不带 `Origin`；带 body 必带 `content-type`；`DELETE` 不带 body。
- SF 侧出口 IP 若需白名单（更强形态：Nginx 注入 ingress token），要提前准备我方出口 IP。

---

# 第六部分 分期落地、验收与回滚

## P0 联调验证（3–5 人日，不动生产代码）

- `scripts/sf-probe.ts` 跑通：provision（201）→ 幂等重放（200/`apiKey:null`）→ 模板列表 → 建项目 → 草稿 → brief/confirm → 交付计划（proposed）→ `readiness`/`quota`。
- 产出结论：`definitionId` 是否可得、`preflight` 具体报错、事件流实际字段与 `seq` 行为、产物是否可下载。
- 退出条件：一份带真实响应样例的探测报告；明确 C1/C2 的排期。

## P1 分析类任务打通（5–8 人日）

- 后端开关、E3 表、SfProvider（分析模式）、Poller、管理台"SF 绑定"页、交互日志渠道。
- 灰度 1–2 个内部账号；`analysis` 产出文本结果（无固件）即视为链路闭环。
- 退出条件：任务卡在对话里走完 `pending→running→completed`，刷新后可从 `/api/tasks/:id/stream` 回放。

## P2 代码交付闭环（8–12 人日）

- `code` 模式：preflight/start、Spec 审批等待（`pending_action`）、`delivery` 对账、artifacts 抓取与固件代理下载、`firmware_link`。
- 前置：平台管理员完成 C1 配置（书面确认）。
- 退出条件：一次真实需求产出 `.bin` 且可从 cloudAgent 下载（sha256 校验通过）。

## P3 HIL 与人工待办（5–8 人日）

- HIL 启动接口、待办 UI、超时暂停、提示深链（成员会话类操作）。
- 退出条件：等待人工 >1h 不被本地超时误杀；HIL 启动幂等（同 requestId 返回原 Run）。

## P4 灰度切流（3–5 人日）

- `SF_ROLLOUT_PERCENT` 5% → 30% → 100%；影子对账（同 brief 双投递，仅比时长/产物，样本 ≤2%）。
- 关闭条件（任一）：派发失败率 >5% 且 >10 次、固件下载失败率 >10%、平均人工待办等待 >30min、配额拒绝 >20%/日。
- 回滚：`EXECUTOR_BACKEND=studio`（秒级）+ 停止 poller；SF 侧任务状态保留（可人工在平台收尾）。

## 验收用例（curl 级，P0/P1 必过）

```bash
BASE=http://192.168.1.234:8183
SFU=...; SFP=...; ING=...; PROJ=...

# 1 开户（幂等）
curl -sS -H "authorization: Bearer $SFP" -H "x-sf-provision-ingress: $ING" \
  -H 'content-type: application/json' \
  -d '{"name":"张三","externalCustomerId":"ca-user-42"}' "$BASE/platform/provision"

# 2 就绪/配额
curl -sS -H "authorization: Bearer $SFP" -H "x-sf-provision-ingress: $ING" \
  "$BASE/platform/provision/users/$UID/readiness"

# 3 草稿 → brief
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" -H 'content-type: application/json' \
  -d '{"title":"测试派发","start":false}' "$BASE/web/tasks"
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" -H 'content-type: application/json' \
  -d '{"requestId":"ca-1-brief-1","expectedBriefRevision":1,"resultMode":"analysis",
       "brief":{"title":"测试派发","goal":"验证链路","constraints":"","completionCriteria":"返回 runId"}}' \
  "$BASE/web/tasks/$TASK/brief/confirm"

# 4 预检 + 启动
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" \
  "$BASE/web/tasks/$TASK/preflight?definitionId=$DEF&purpose=analysis"
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" -H 'content-type: application/json' \
  -d "{\"requestId\":\"ca-1-start\",\"definitionId\":\"$DEF\",\"expectedBriefRevision\":2,
       \"expectedBindingDigest\":\"$DIGEST\"}" "$BASE/web/tasks/$TASK/start"

# 5 事件轮询
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" \
  "$BASE/web/runs/$RUN/events?since=0"

# 6 交付与产物
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" "$BASE/web/tasks/$TASK/delivery"
curl -sS -H "authorization: Bearer $SFU" -H "x-project-id: $PROJ" "$BASE/web/runs/$BUILD/artifacts"
```

---

# 第七部分 需平台方书面答复（接入前置）

> 官方文档站已澄清的口径见第九部分；其中"计划级裁决可用 `sfu_`、原生 Spec 裁决需成员会话""外部 Agent 不得挂载设备""分支/PR/合入/发布/烧录需分别取证"已按官方口径定稿，不再列为待确认。下列仍为**空白项**，另见 §9.7 的 5 条新增项。**取消接口已由平台方确认存在（§9.6）**，不再是阻断项。

| # | 问题 | 为什么卡 |
|---|---|---|
| 1 | 为 cloudAgent 项目配置 `definitionId` + 交付 profile（仓库/分支/镜像/executor/验收规则/资源策略）的时间表与参数 | C1：否则 `code` 完全不可用 |
| 2 | 三级 cancel 的权限面与幂等细节：`runs/{runId}/cancel` 是否只需 `sfu_ + issues:write`；`delivery/cancel` 的 `generation`/`revision` 取自 `delivery` 哪个字段；取消终态对象的返回码 | E10 已按"文档未收录、平台方确认"实现，需补齐契约 |
| 3 | Spec 审批、`results/acceptance`、交付计划 `feedback` 是否开放 `sfu_` 通道（或计划级 API） | C2/C3：否则"合入/验收"必须人肉 |
| 4 | Run 事件保留天数、轮询限流阈值、是否支持 `sfp_` 收件箱通知流 | C6：决定 poller 兜底与成本 |
| 5 | `/web/ws` 正式 `wss://` 与 Origin 策略、帧型是否稳定 | 决定二期是否用推送替代轮询 |
| 6 | 固件产物能否提供**短期签名直链** | 决定是否必须代理下载 |
| 7 | 工作区实际配额（并发 run / 日 run / token）与 `429` 头部 | C7：决定本地排队策略 |
| 8 | 任务/`workflow` 状态值**全集**（含取消/阻塞/等待态） | 避免映射遗漏 |
| 9 | HIL `bench` 结构、可申请板型与排期 | 决定能否验证固件 |
| 10 | `seq` 乱序与"终态从 0 补拉"的量级/上限 | 决定补拉与内存策略 |

---

# 第八部分 风险登记

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| `definitionId` 长期不给 → 只能做 analysis | 中 | 高 | P0 立即书面确认；退路：用"协作交付计划 + 指派 Agent"保留代码产出（无 `.bin`） |
| 成员会话红线 → 合入/验收需人工 | 高 | 中 | 产品文案改为"任务完成（待合入）"；给深链；推动平台方开放 |
| 取消层级选错（本想停一次运行，结果取消了整条计划） | 中 | **高**（连带未完成执行全灭） | 用户侧不调 cancel、只转发 lead agent；后台"连整条计划一起取消"默认不勾 + 二次确认 |
| 取消所需句柄没缓存（`externalRunId` / `workflowId+generation+revision`）→ 事后无法取消 | 中 | 中 | `delivery` 对账时持久化（E10.1 增列）；缺失时降级为"转发 lead + 提示去平台操作" |
| 轮询成本/限流 | 中 | 低 | 仅活跃 run 5–10s + 抖动 + 终态停 + 令牌桶 |
| 事件丢失/乱序 | 中 | 中 | `delivery` 定期对账 + 终态补拉 + `(runId,seq)` 去重 |
| 人工等待被本地超时误杀 | 高 | 中 | E8 暂停计时（必须实现） |
| `sfu_` 泄漏 | 低 | 高 | 密文入库、脱敏日志、mint-once 纪律、rotateFromKeyId |
| 默认后端被静默切换 | 中 | 高 | 独立 `executor_backends.is_default`；启动时打印生效后端；管理台显式展示 |
| 内网可达性/外部域名 `/health` 误判 | 中 | 低 | 探针走内网基址；启动自检带 `releaseVersion` |
| 对端 `0.x` 增量升级引入行为变化 | 中 | 中 | 容错解析未知字段/事件；契约测试固定错误文案；锁定版本记录 |

---

# 第九部分 官方文档站核对（jxdocs / SmartPi Code Documentation）

> 入口：<https://jxdocs--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/software-factory>
> 说明基线同为 `v0.7.20`（`5c32df8`）。全站 28 页中 Software Factory 专区共 6 页，已逐页通读；该站同时提供**只读文档 MCP**（`POST /mcp`，协议 `2024-11-05`，工具 `list_pages` / `search_docs` / `get_page` / `get_navigation`），与平台任务接口彼此分离、凭据不通用。任一路由加 `.md` 后缀可直接取干净 Markdown（如 `/software-factory/usage/task-delivery.md`）。

| 页面 | 路由 | 对方案的作用 |
|---|---|---|
| 平台说明与接入导航 | `/software-factory` | 确认"成果可以是分析结果 / 合并请求 / 固件 / 项目 Release"四类，且"随项目就绪状态启用" |
| 接入准备与首次任务 | `/software-factory/usage` | 官方五步顺序；"外部已澄清的完整 brief 可直接提交"（=我们可以跳过平台澄清） |
| 任务执行与交付 | `/software-factory/usage/task-delivery` | 路径与人工介入口径（本节 §9.2） |
| 外部 Agent 使用技能 | `/software-factory/usage/agent-skill` | `/agent-mcp` 领取循环与边界（§9.3） |
| 平台接口资料地图 | `/software-factory/mcp-and-api` | 资料权威顺序：固定提交文档 > 目标环境 `GET /web/openapi.json` |
| 平台 MCP 入口与权限 | `/software-factory/mcp-and-api/mcp-integration` | 四个入口分工与凭据隔离（§9.4） |

## 9.1 对既有方案的 6 处修正/加强

| # | 官方口径 | 对方案的影响 |
|---|---|---|
| 1 | **"原生分析以 `GET /web/runs/:runId` 的状态为准"**，事件查询只用于明细 | 轮询器加一层轻量状态查询，事件拉取降频（已写入 E7 step 0），显著降低轮询成本与限流风险 |
| 2 | **"外部已经澄清的完整 brief 可直接提交"** | 我们（对话层）已完成澄清与确认，所以 brief/confirm 可直接提交，不需要平台侧 triage 轮次——E6 保持 |
| 3 | **"两类审批分别验收"**：计划级 `review-decision` 可用项目所有者 `sfu_`；**原生 Spec 裁决必须客户成员会话** | 修正红线边界：只有"原生 Spec 裁决 + 结果验收 + 计划 feedback"是成员会话；计划级裁决我们能用 `sfu_` 代做（原方案表述正确，此处收紧为精确清单） |
| 4 | **"WebSocket 或成员 Webhook 可用于变更提醒，断线或漏通知后用读取接口对账"** | WS/Webhook 定位为"加速器"而非事实源；poller + delivery 对账仍是主路径（与我方 E7 一致，可作为二期优化而非一期依赖） |
| 5 | **"分支可以先于合并请求出现；以服务端返回的合并状态确认是否已经合入"**；**"发布、目标环境部署、设备烧录是三项独立事实，分别取证"** | 任务结果文案必须区分"已提交/已开 PR/已合入/已发布/已烧录"，不能笼统写"完成"。E9 的结果拼装规则需按此分级 |
| 6 | **目标环境 `GET /web/openapi.json` 是运行时权威** | 新增 P0 任务：拉取 openapi 落盘 `docs/sf-openapi-<version>.json`，据此生成 TS 类型与契约测试，替代手工照抄字段（也便于版本升级 diff） |

## 9.2 官方任务执行口径（与我们设计的对齐点）

- 顺序：`就绪/定义候选 → 读 intake → brief/confirm → preflight(definitionId+purpose) → start(requestId+expectedBriefRevision+expectedBindingDigest+同批 agentId/modelTier) → 保存 runId|workflowId → 跟踪`。
- 跟踪：分析看 `GET /web/runs/:runId`；代码交付看 `GET /web/tasks/:id/delivery`；事件用 `GET /web/runs/:runId/events?since=seq`（`seq` 排他与 `id` 各有用途）。
- 冲突：**版本或绑定冲突 → 重新读取并预检**，不要盲目重放（与我方 E6 的重试策略一致）。
- 配额：并发满 → 等容量并退避；预算耗尽 → 等重置或管理员调整（与我方 E12/风险表一致）。
- HIL：原生 `waiting_hil` 时结合任务 HIL 详情与"成功的 Build"定位待验证产物；读 `/hil` 得到的是**候选与证据，是否待授权以交付/计划状态为准**（我方的 `pending_action` 判定必须以 `workflow.status` 为触发，不能只凭 `/hil` 非空）。
- 固件：**只有构建配方实际生成并上传 `.bin` 后才有文件可取**（E9 的"无 `.bin` 降级"因此是常态而非异常）。

## 9.3 外部 Agent 通道（`/agent-mcp`）：已确认的能力与不采用的原因

官方工作循环：`agent_info → list_agent_inbox → claim_run(waitMs 0–25000 长轮询) → get_task_context → heartbeat_run/append_run_events → 按指派类型执行 → complete_run / release_run`；`get_run_state` 只读对账。工具权限：`issues:read/write`、`documents:read/write`、`room:reply`、`hil:read/write`、`team:manage`（以 `tools/list` 为准）。

关键边界（官方明确）：
- `sfa_` 只能访问 `/agent-mcp`、`/agent-runner/*`、`/agent-runs/*`；`sfu_` 不能访问 `/agent-mcp`。
- **外部客户端 Agent 不携带执行定义，且不能挂载物理设备**（`deviceMounts` 会被拒绝）；真机验证走平台登记设备的受控 HIL（`start_task_hil`，需 `hil:write`）。
- `complete_run` 成功 ≠ 客户验收/批准/交付。
- 平台**不会**替你启动模型进程——空闲期必须持续 `claim_run`。

**为什么不把 cloudAgent 改成"外部 Agent"去承接任务**：cloudAgent 是"需求澄清 + 任务编排 + 产品展示"层，没有代码执行沙箱与设备；注册成 `external_client` 只能变成"又一个执行器"，与我们要解决的问题（用平台替代 Studio）方向相反、且工作量为另一套系统。**保留为远期可能性**（例如未来 cloudAgent 自带 Runner 承接平台派发的分析类任务），一期不采用。

## 9.4 四个 MCP 入口（凭据不通用，必须分开配置）

| 入口 | 调用方 | 认证 | 我方是否使用 |
|---|---|---|---|
| `POST /web/mcp` | 客户应用/开发 Agent | `sfu_` + `mcp` | **可选**：等价 REST 的 60 项工具；但预检仍必须走 REST，且 MCP 的 `additionalProperties:false` 报错在 HTTP 200 里，排障成本高 → **一期用 REST**，MCP 仅作管理台"工具浏览"用途 |
| `POST /agent-mcp` | 外部自管 Agent | `sfa_` | 不使用（§9.3） |
| `POST /runner-mcp` | 平台登记 Runner | `x-worker-id` + Worker 凭据 | 不使用 |
| `POST /mcp`（文档站） | 文档检索 | 站点策略、只读 | **使用**：联调期检索口径；本仓库已有 `docs_site` MCP 客户端（`src/db/docsSettings.ts` 的 `mcp_url`）可直接指向本站 |

## 9.6 文档站未收录、但已由平台方确认的接口（2026-12-07）

**这是文档缺口，实现在前需按"契约待核"对待**：官方 6 页与 `search_docs` 全站检索均无 `cancel` 相关内容，但平台方已确认存在三组取消入口（E10.1）：

| 入口 | 形态 | 备注 |
|---|---|---|
| `POST /web/runs/{runId}/cancel`（可选 `reason`） | REST + MCP `cancel_run(runId, requestId)` | 停止单次 Agent 运行；用指派响应的 `externalRunId` |
| `POST /web/delivery-plans/{planId}/cancel` | REST + MCP `transition_delivery_plan(planId, action:"cancel", requestId)` | 项目所有者；取消 `proposed`/`active` 计划并覆盖其下未完成执行 |
| `POST /web/tasks/{taskId}/delivery/cancel`（`workflowId`、`generation`、`revision`、`reason`） | **仅 REST**（平台确认本次只开 REST 入口） | 停止原生代码交付工作流 |

同时确认的行为约定：**用户侧 Agent 不主动发取消，只把需求转发给项目 lead agent**（E10.2）。这条约定应作为代码里的显式策略常量（`SF_USER_SIDE_AUTO_CANCEL=false`），避免后续开发"顺手加个取消按钮"。

> 建议在 `docs/` 下维护一份 `sf-contract-notes.md`：凡"平台方口头/书面确认但文档未收录"的接口都进这份清单，并标注确认人、日期、待核项——本项目已经出现第一例（cancel）。

## 9.7 官方文档带来的新增待确认项（并入第七部分）

1. `GET /web/runs/:runId` 返回的字段与状态枚举全集（官方只说"以它为准"，未给枚举）。
2. `POST /web/agents/:id/regenerate-key` 的调用权限与轮换语义（是否需成员会话）。
3. `connect_client_agent`（`sfu_ + client:connect`）签发的 `sfa_` 是否可用于我们未来自建 Runner。
4. `start_task_hil` 的 `hil:write` 授予方式（`sfu_` scope 列表里目前没有 `hil:*`，需确认是否只对 `sfa_` 生效）。
5. `/web/notification-webhook` 是否可以由 `sfu_` 配置（文档写"成员会话"），否则变更提醒只能用轮询/WS。

---

# 附录 A 一句话速查

- **现有链路**：`POST /api/v1/chat`（同步拿 taskId）→ `tasks` 行 + 占位消息 + 内存流 → WS 事件投影阶段 → `turn.state.changed` 落终态 → `delivery.ready` 给固件直链；SSE 全程挂住，1h 超时，单用户 1 任务，管理员按**会话**终止。
- **SF 链路**：`草稿 → brief/confirm → preflight → start`（需 `definitionId`/`bindingDigest`）→ `runId/workflowId` → **轮询 `events?since`** + `delivery` 对账 → artifacts（鉴权）→ HIL/审批/验收需成员会话；**取消三级可选（单 run / 计划 / 原生 workflow），用户侧只转发 lead agent 不直接取消**。
- **推荐**：执行器抽象 + SF Provider + 轮询器 + 灰度开关；前端零改动（除待办徽章）；Studio 保底可秒级回滚。
- **三个立刻要办的事**：① 找平台方要 `definitionId` 与交付 profile；② 补齐三级 cancel 的权限/字段契约（`generation`/`revision` 来源、终态枚举）；③ 确认审批/验收/合入的 API key 通道。
- **官方文档**：<https://jxdocs--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/software-factory>（6 页，`v0.7.20`；路由加 `.md` 取干净 Markdown；本站另有只读文档 MCP `POST /mcp`，可接进现有 `docs_site` 客户端）。
