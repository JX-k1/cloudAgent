# 对接步骤（cloudAgent 服务端版 · v0.7.23 起）

> 依据：平台《对接步骤（`v0.7.23`）》+ 2026-12-08 实盘复测（`releaseVersion=0.7.23`，构建 `13f9ec5dc4cf`）；2026-12-09 平台升 `0.7.24`（`ea070994d8ee`），复测灰度首单全通；2026-12-10 升 `0.7.25`（`2efb35cdb118`，计划产物公网链接 + HIL 显式授权）；2026-12-11 升 `0.7.26`（`58d8746c2e9f`，**通知带 `planId`，契约无路由增减**）。
> 本文把"给客户 Agent 的手动步骤"翻译成 **cloudAgent 服务端已经实现并实测通过**的做法，并标注与平台建议的差异。
> 端到端时序图：[SF对话执行时序图](SF对话执行时序图.md)。
> 三份姊妹文档：[计划模式对接需求](archive/SF计划模式对接需求.md)（**已全部答复，转为对照记录**）、[契约备忘](sf-contract-notes.md)、[上线运维手册](SF上线运维手册.md)。

## 0. 结论先行

v0.7.23 把我方此前所有阻塞点都清了，**plan（交付计划）升级为生产主路径**：

| 曾经的问题（0.7.22） | v0.7.23 的答案 | 我方动作 |
|---|---|---|
`/feedback` 409 `an enabled project coordinator and discussion are required` | 4 套内置模板统一配备**项目总指挥 `foreman`**，`create_project` / `initialize_project` 同事务建讨论区 | 派发前 `ensureForeman()`；本项目实测 `intakeAgentId=d8ade1ae…`、`roomReady=true` |
`/start` 后 `total=0` 长期不动 | `/start` **同事务内**为 foreman 入队拆解运行，响应带 `coordinatorRunId`/`coordinatorRun`/`blockedReason` | 记录 `coordinatorRunId`，阶段帧显示拆解进度 |
计划无法枚举任务 | `GET /web/delivery-plans/:id/delivery` → `{items:[{task,events}]}`；`GET /web/tasks?plan=<id>` | poller 按任务推阶段帧 |
`ready → 合入` 序列不明 | **平台在 `ready` 之前自动合流主干**并写 `git.mergedCommitSha`；计划内任务禁调 `git-delivery/accept`（409） | `plan_ready` 待办 + `accept` 动作，`git_accept` 对计划任务直接拒绝 |
通知 kind 不明 | `notification.kind` 只有 5 种，计划级通知 `issueId` 为空、不保证带 `planId` | 不依赖 kind/issueId，按 `customer.externalCustomerId` 定向唤醒 |
原生 analysis/code | `start_task` / `get_task_intake` / `confirm_task_brief` **已从客户 MCP 面移除** | 已于 PR-13 删除整条原生链路 |

**实测时间线（2026-12-08，`DEMO01`，公网 HTTPS）**

```text
09:34:48  POST /web/delivery-plans                     → 200 proposed  (total=0)
09:34:48  POST /web/delivery-plans/{id}/start          → 200 active/blocked
          coordinatorRunId=ed560447… coordinatorRun={status:pending, agent:项目协调总控}
          blockedReason="项目总指挥正在根据交付计划拆解任务"
09:34:48  coordinatorRun.startedAt = 09:34:48.791
09:35:07  coordinatorRun.status=success（耗时 18.6s）
09:35:11  GET  /web/delivery-plans/{id}                → displayStatus=active, total=3
          DEMO01-8(in_progress, 全栈研发工程师) DEMO01-9(todo, 独立代码审查员) DEMO01-10(todo, 项目协调总控)
```

## 1. 基址与凭据

| 项 | 生产取值 | 说明 |
|---|---|---|
| 基址 | `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run` | 生产统一公网 HTTPS；内网 `http://192.168.1.234:8183` 仅排障（其 `/health` 返回含 `releaseVersion` 的 JSON；公网 `/health` 是网关文本 `ok`） |
| `sfp_` + 入口令牌 | 交接包 `sfp-key-production.txt` / `machine-ingress-token.txt` | **两个头必须同时带**，缺/错 → 整条机对机路径 404；只用于 `/platform/provision*` 与 `/web/ws` |
| `sfu_` | 每客户一把，AES-256-GCM 密文入库 | 只出现于开户 201；`/web/*` 与 `POST /web/mcp` 用它 |
| scope 边界 | `sfu_` 不能调 `/platform/*`、`/agent-mcp`；`GET /web/projects/:id/room` 对 `sfu_` 返回 401 属正常 | 讨论区只认浏览器成员会话，我方不调该路由 |

## 2. 我方实际调用的接口清单

客户端面统一用 **REST**（错误文案、字段校验、幂等键更可控），**唯一例外**是 `initialize_project`：它只有 MCP 面。

| 动作 | 调用 | 幂等键 | 说明 |
|---|---|---|---|
| 开户 | `POST /platform/provision`（`sfp_`） | `(integrationId, externalCustomerId)` 天然幂等 | `externalCustomerId = ca-user-<cloudAgentUserId>` |
| 补发/轮换 `sfu_` | `POST /platform/provision/users/:id/api-keys` `{rotateFromKeyId}` | — | 重放 200 不给明文 |
| 读项目/总指挥 | `GET /web/projects` | — | 看 `intakeAgentId` 是否为空 |
| 初始化项目 | **`POST /web/mcp`** `initialize_project {projectId, bundleTemplate, requestId}` | `requestId` | 挂模板 + 物化角色 + 建讨论区 + 指向 foreman |
| 建交付计划 | `POST /web/delivery-plans {title, goal, criteria}` | `ca-<taskId>-plan` | `criteria` ≤30 条，由 brief 验收条目推导 |
| 启动计划 | `POST /web/delivery-plans/:id/start` | `ca-<taskId>-plan-start` | 自动派发 foreman；只接受 `proposed` |
| 读计划 | `GET /web/delivery-plans/:id` | — | `status/displayStatus/blockedReason/pendingQuestions/done/total/coordinatorRun*/git/acceptedAt` |
| 读计划内任务 | `GET /web/delivery-plans/:id/delivery` | — | `{items:[{task,events}], artifacts:[…]}`（v0.7.25 起带计划级产物，含 `publicUrl`） |
| 真机 HIL 授权 | `POST /web/delivery-plans/:id/authorize-hil` | `ca-<taskId>-plan-hil` | v0.7.24+；项目所有者；支持提前预授权或在门禁处放行，返回 `{hilAuthorizedAt,resumed,externalRunId}` |
| 枚举计划任务 | `GET /web/tasks?plan=<planId>` | — | **REST 参数名是 `plan`**（MCP `list_issues` 是 `planId`） |
| 修订/重开 | `POST /web/delivery-plans/:id/feedback {text, requestId}` | 每次新 `requestId` | 仅 `active`/`completed`，且无在途运行；`completed` 会重开并清空 `acceptedAt`（历史任务与合入保留） |
| 受阻恢复 | `POST /web/delivery-plans/:id/resume` | `ca-<taskId>-plan-resume` | 实测 `201 {externalRunId, created:true}`；用于"总指挥未提交拆解"/失败波次/HIL 门禁 |
| 审查裁决 | `POST /web/delivery-plans/:id/review-decision {decision, requestId}` | 每次新 `requestId` | `pendingReviewDecision` 非空时用；实测 `201 {externalRunId, repairTaskId, reviewTaskId}` |
| 验收 | `POST /web/delivery-plans/:id/accept` | `ca-<taskId>-plan-accept` | 仅 `displayStatus=ready`；重复调用幂等 |
| 取消计划 | `POST /web/delivery-plans/:id/cancel` | `ca-<taskId>-cancel-plan` | 无 body；级联取消未完成运行 |
| 取消单次运行 | `POST /web/runs/:id/cancel {reason}` | `ca-<taskId>-cancel-run` | `reason` 1–500 可见文本；总指挥运行 409 → 必须走计划级 |
| 轻量指派 | `POST /web/tasks {title, goal, agentId, start:true}` | `ca-<taskId>-assign` | 返回 `{id, identifier, run, agentRuns}`；不再需要 brief/confirm |
| 改派 lead | `PATCH /web/tasks/:id {assigneeAgentId}` | `ca-<taskId>-forward-<ts>` | 仅 assign 模式 |
| 讨论区留言 | `POST /web/mcp` `post_room_message {content, requestId}` | 每次新 `requestId` | **未 @ 任何角色的消息默认派给 foreman**；plan 模式的"转交"用它 |

**为什么 `initialize_project` 走 MCP**：`POST /web/projects/:id/initialize` 实测 **404**（路由不存在），而 `PATCH /web/projects/:id` 不负责挂模板；MCP 是唯一入口。MCP 的失败藏在 HTTP 200 的 `result.isError` 里，`sfMcpTool()` 已显式翻成异常（有单测）。

## 3. 两条协作路径的时序

### 3.1 `plan`（默认，平台主路径）

```text
ensureForeman()           读 project_map 缓存 → GET /web/projects.intakeAgentId → MCP initialize_project
POST /web/delivery-plans  → proposed
POST .../start            → active，同时派发 foreman；记下 coordinatorRunId
poller（5s×）             GET .../delivery 推任务帧；GET .../{id} 看状态机与 coordinatorRun
  ready 之前平台自动合流主干 → git.mergedCommitSha 非空
ready                     → 待办 plan_ready（"已合流 xxx，待验收"）
POST .../accept           → status=completed + acceptedAt → 本地任务完成
```

- **不建草稿任务**：计划自己拆任务，本地 `sf_task_links.issue_id` 存 `planId`，避免在平台上留垃圾草稿（早期 `DEMO01-3/5/6` 就是这么来的）。
- `blockedReason` 兼作"进展说明"：**总指挥拆解时 `displayStatus` 也是 `blocked`**，必须结合 `coordinatorRun.status ∈ {pending,running}` 判断，否则会误挂"受阻"待办。
- 失败波次 → `displayStatus=blocked` + 失败运行摘要 → 待办 `plan_blocked` → `resume` 重派（实测有效）。

### 3.2 `assign`（轻量直指派，单任务）

```text
POST /web/tasks {title, goal, agentId, start:true} → {id, identifier, run}
poller: GET /web/tasks/:id（statusKey + latestRun + git）+ /timeline
in_review → 待办 merge_review（本模板要求走计划审查，人工合入）
```

`goal` 由 brief 的「目标 / 约束 / 验收标准」三段拼成（`composeTaskGoal`），不再有 `brief/confirm` 前置。

## 4. 状态机 → 本地映射

| 平台 `displayStatus` | 判定要点 | 本地 | 待办动作 |
|---|---|---|---|
`proposed` | 未启动 | running | —（派发后立刻 start） |
`active` | 正常推进 | running | — |
`blocked` + `coordinatorRun.status=pending/running` | **拆解中，不是受阻** | running | — |
`blocked` + 真机 HIL 门禁（`hilAuthorizedAt` 空） | v0.7.24+ 需显式授权 | running | `plan_hil`（→ authorize-hil） |
`blocked` + `pendingReviewDecision` | 审查要求取舍 | running | `plan_review` |
`blocked` + `pendingQuestions` 或 `blockedReason=等待客户回答` | 总指挥反问客户 | running | `plan_blocked`（→ 任务卡回答：MCP `post_room_message {replyToMessageId}` 后 `resume`；不是 `/feedback`） |
`blocked` + 其他 `blockedReason` | 真受阻 | running | `plan_blocked`（→ resume） |
`ready` | **`status=active` 且已合流主干**（v0.7.25：拆解期不再误标 blocked） | running | `plan_ready`（→ accept） |
`completed` | `acceptedAt` 非空 | completed | — |
`cancelled` | — | failed | — |

任务级（assign）：`todo/in_progress` → running；`in_review` → 待办 `merge_review`；`done` → completed；`cancelled` → failed。工作项统一编号 `T-<n>`（查询兼容旧 `<KEY>-<n>` 与 UUID）。

## 5. 收件箱 WebSocket

- `wss://…/web/ws`，握手同时带 `sfp_` + 入口令牌；`hello.stream` 必须是 `inbox`（否则我方主动断开）。
- `notification.kind` 只有 5 类：`assigned` / `comment` / `status` / `attention` / `delivery`；v0.7.25 起帧可额外带 `importance`（`high|normal|low`）与 `eventType`（v0.7.26 起 14 类事件名，如 `discussion_or_comment` / `artifact_delivered` / `hil_attention`）；**v0.7.26 起计划级通知带 `planId`**（`issueId` 仍可能为空），平台侧可直接打开对应计划。
- 三档重要级由平台管理员在 `/platform/inbox-importance-policy` 配置（v0.7.26 白名单 14 类）；**v0.7.26 只把"需要您处理或被 @"的通知标为 high**，`low` 按平台策略是"静默"：我方只落 `interaction_logs` 留痕，不触发唤醒，避免把轮询打爆。
- 因此我方**只把通知当"去拉最新状态"的闹钟**（事实仍以 REST 为准，`eventId` 去重、`seq` 排序），三级降级：
  1. 优先按 `customer.externalCustomerId`（`ca-user-<id>`）映射到用户 → 定向轮询该用户的未完成任务；
  2. 平台实测帧的 `customer` 是空对象（`{}`，165/165），映射不到时 **v0.7.26 先按 `planId` 反查 `sf_task_links.plan_id`** → 只 `pollSfLinkOnce` 该任务（帧里的 `issueId` 是计划**内部**任务 id，83 个实测全部不命中）；没有 planId 才退回按 `issueId` 反查（主要覆盖 assign 模式）；
  3. 仍归位不了就限频（≤1 次/5s）立刻跑一轮与定时器相同的 `tick`（单飞 + 逐条认领），并记一条 `info` 汇总——不丢信号，也不会被通知风暴打爆。
- 同一 `sfp_` 最多 4 条连接（我方只维持 1 条）；**close `4001` = 密钥吊销/授权关闭 → 停止重连**并告警。

## 6. 常见错误与处置（我方已内置文案）

| 平台返回 | 我方处置 |
|---|---|
`404 not found`（`/platform/*`、`/web/ws`） | 缺/错入口令牌 → 提示核对 64 位 hex |
`401`（`GET /web/projects/:id/room`） | 正常权限边界；不调该路由，讨论区靠 `initialize_project` 保证 |
`-32602 project selection required` | 多项目工作区缺 `x-project-id`（v0.7.25 也接受 `?projectId=<uuid>`）→ 我方所有项目级请求都带 |
`403 API key is missing the … scope` | 用 `sfp_` 补发带完整默认 scope 的 `sfu_` |
`409 an enabled project coordinator and discussion are required` | 走 `ensureForeman()` → `initialize_project` |
`409 wait for the current execution…` | 计划内仍有在途运行（含总指挥）→ 等 `coordinatorRun` 终态再 feedback |
`409 only an active or completed plan accepts revision feedback` | 对 `proposed` 先 `start` |
`409 cannot start / cannot accept this plan` | 前置状态不满足（`start` 只限 `proposed`；`accept` 只限 `ready`） |
`409`（`cancel_run` 取消总指挥反馈运行） | 改计划级取消（我方 `callCancel` 已把 409 翻成这条指引） |
`409`（计划内任务调 `accept_issue_git_delivery`） | `git_accept` 对 `plan_id` 非空的任务直接拒绝，不发请求 |
`429 workspace concurrent/daily run limit reached` | 并发 4 / 日 200（UTC 日界），停止新建运行、退避后改只读轮询 |

## 7. 配置项

```dotenv
SF_ENABLED=1
EXECUTOR_BACKEND=sf                 # 或 auto（按 SF_ROLLOUT_PERCENT / 白名单分桶）
SF_BASE=https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run
SF_PUBLIC_BASE=                     # 只用于生成平台深链
SF_COLLAB_FLOW=plan                 # plan（默认）| assign
SF_BUNDLE_TEMPLATE=fullstack-software-delivery
SF_INBOX_ENABLED=1                  # 打开后维持一条 wss 收件箱连接
SF_INBOX_WS=wss://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/web/ws
SF_POLL_INTERVAL_MS=5000
SF_PAUSE_TIMEOUT_ON_ACTION=1        # 等待人工（合入评审/计划验收）时暂停本地超时
```

密钥只走 `*_FILE`（只读挂载，0600）：`SF_PROVISION_KEY_FILE`、`SF_INGRESS_TOKEN_FILE`、`SF_KEY_ENC_SECRET_FILE`。

## 8. 本次验收记录（2026-12-08，`DEMO01`）

| 步骤 | 调用 | 结果 |
|---|---|---|
工具面 | `POST /web/mcp tools/list` | 58 项；`start_task`/`get_task_intake`/`confirm_task_brief` **均不在册** |
项目就绪 | MCP `initialize_project` | `alreadyInitialized=true`、`intakeAgentId=d8ade1ae…`、`roomReady=true`、roles=fullstack-engineer/code-reviewer/coordinator |
建计划 | `POST /web/delivery-plans` | `proposed`，`total=0`（设计如此） |
启动 | `POST .../start` | `active` + `coordinatorRunId` + `blockedReason="项目总指挥正在根据交付计划拆解任务"` |
拆解 | 18.6s 后 `coordinatorRun=success` | `total=3`，三个任务按 `planPosition` 分派 3 个角色 |
重派 | `POST .../resume` | `201 {externalRunId, created:true}`，失败波次恢复推进 |
裁决 | `POST .../review-decision` | `201 {externalRunId, repairTaskId, reviewTaskId}`，计划继续并追加修复任务 |
轻量指派 | `POST /web/tasks {start:true}` | `{identifier:DEMO01-11, run:{status:queued}}`；`/runs` 为空（外部运行挂在 `latestRun`） |
取消 | `POST /web/runs/:id/cancel {reason}` | `200 {disposition:"cancelled"}` |
全生命周期（无代码变更） | 计划 `e350db8e…` → resume → review-decision → ready → accept | 拆解 3 任务，裁决后追加 2 个修复任务 → `5/5 ready`（`mergedCommitSha=null`，本次无代码改动）→ accept `200 status=completed`、`acceptedAt=09:42:09.787Z` |
全生命周期（真实代码变更） | 计划 `4108bf29…`：README 追加一行 → 实施 → 独立审查 → 自动合流 → accept | `ready` 时 `git.mergedCommitSha=a3564adab3c7`、`mergedAt=09:42:03.600Z`、`pullRequestNumber=1`（`…/pulls/1`）→ accept `200 completed` |
配额 | `GET /platform/provision/users/:id/quota` | `maxConcurrentRuns=4`、`dailyRunLimit=200`；计划内每次拆解/实施/审查/修复都计 1 次运行 |
空白项目起步 | 对 `CLOUDA`（开户默认项目，`intakeAgentId=null`）调 MCP `initialize_project` | `200 alreadyInitialized=false`、`intakeAgentId=ac5dcde9…(foreman)`、`roomReady=true`、角色 `foreman/fullstack-engineer/code-reviewer` —— 即新客户首次派发时 `ensureForeman()` 走的就是这条路 |
验收脚本 | `npx tsx scripts/sf-live-check.ts … --write --plan --cancel` | 建草稿 `DEMO01-17` → 建计划 → `active/blocked`+`coordinatorRun=running` → 拆出 `DEMO01-18/19/20` → 自动 `cancelled`（自清理），全程无需数据库 |
灰度首单（新客户） | `scripts/sf-rollout-smoke.ts --user-id 5`：开通 → `initialize_project` → 建计划 → start → 轮询 | **0.7.24 复测全通**：foreman 12s 拆出 3 个任务 → 62s `3/3 ready` → 自动合流 `a8d3ff01…`（PR #1）→ `accept` 后 `completed`（`acceptedAt=2026-12-09T00:54:54.715Z`）；0.7.23 时同一路径 15 分钟零产出（见 [平台问题](archive/SF平台问题-新模板角色运行卡住.md)） |
防卡住兜底 | poller `detectStalledCoordinator` | 总指挥 `pending/running` 且 >10 分钟零任务产出 → 待办 `plan_stalled`（提示取消计划后重派），避免任务静默挂到超时 |
