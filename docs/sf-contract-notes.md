# SF 平台对接契约备忘（平台方确认但文档未收录 / 环境差异）

> 维护规则：凡"平台方口头或书面确认、但官方文档站未收录"的接口与字段，都记在这里，并标注确认人、日期、待核项。
> 代码实现以本文件 + 目标环境 `GET /web/openapi.json` 为准；与官方文档冲突时，先按本文件实现，再回补确认。
> 需要向平台方索取的事项，整理成可直接发送的 [平台对接确认单](archive/SF平台对接确认单.md)。
> **历史说明**：原生 `analysis`/`code` 链路已于 2026-12-08（PR-13）删除（平台《对接步骤》明确不要调用）；本文件中关于 `preflight`/`start`/`run events`/`workflow`/`HIL`/产物的条目**仅作证据存档**，代码中不再使用。

## 1. 环境与版本

| 项 | 值 | 来源 |
|---|---|---|
| 交接包基线 | `v0.7.20` | `sf-other-client/` 全部文档 |
| 文档站基线 | `v0.7.20`（同提交） | jxdocs `/software-factory` 6 页 |
| 生产实测 2026-12-07 | `0.7.21` | `npm run sf:probe` |
| **生产实测 2026-12-08** | **`0.7.22`**（`0eeefa888e20`） | 平台《对接答复》+ 我方 `GET /health` |
| 内网基址 | `http://192.168.1.234:8183` | 交接包 |
| 外网基址 | `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run` | 交接包（`/health` 是网关自身检查） |
| 收件箱流 | `wss://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/web/ws`（**必须 wss + 入口令牌**） | 平台答复 P2-1，我方已握手验证 |
| 文档站 | `https://jxdocs--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/software-factory`（路由加 `.md` 取 Markdown；另有只读文档 MCP `POST /mcp`） | 实测 |

> 平台于 **2026-12-08 09:33–09:49（北京时间）** 完成生产配置：`DEMO01` 的执行定义 `8805b681-b9d0-4008-b23a-c2bb2f2aedcb`（`cloudagent-pilot-analysis` 1.0.0，`purpose=analysis`）生效，`direct_task` 与 `agent_trigger` 均 `configured`，配额 `maxConcurrentRuns=4 / dailyRunLimit=200`。`CLOUDA` 仍无定义，不作为本期执行项目。

## 2. 取消（三级，平台方确认 2026-12-07，**已由 OpenAPI 核实**）

> 运行时契约已落盘：`docs/sf-openapi-0.7.21.json`（OpenAPI 3.1.0，256 条路径）。

| 停止什么 | REST | 请求体（OpenAPI 实测） | 状态 |
|---|---|---|---|
| 单次 Agent 运行 | `POST /web/runs/{id}/cancel` | **可选** `{reason}`，1–500 字符；`additionalProperties:false` | ✅ 已核实 |
| 整条协作交付计划 | `POST /web/delivery-plans/{id}/cancel` | **无请求体**（带 body 会被 400） | ✅ 已核实 |
| 原生代码交付工作流 | `POST /web/tasks/{id}/delivery/cancel` | **必填** `{workflowId:uuid, generation:int≥1, revision:int≥0, reason:1–500}` | ✅ 已核实 |
| （运维侧） | `POST /platform/runs/{id}/cancel` | — | 存在，客户侧不用 |

三条都要求 `x-project-id`；响应集合含 400/401/403/404，计划与工作流取消另有 409。

**仍待确认**：`runs/{id}/cancel` 的 `id` 到底是 `runId` 还是指派响应的 `externalRunId`（OpenAPI 只写 `id`）；取消终态对象的返回码（200 幂等还是 409）。

**策略（不可配置）**：用户侧 Agent 不主动取消，只把需求转发项目 lead agent（`PATCH /web/tasks/:id {assigneeAgentId}`）；仅管理后台"强制终止"才调 cancel，且"连整条计划一起取消"默认关闭。

## 2.1 其他已核实的契约（OpenAPI 0.7.21）

| 项 | 实测值 |
|---|---|
| `PATCH /web/tasks/{id}` | 支持 `assigneeAgentId`(nullable)、`assigneeMemberId`、`statusKey`(**自由字符串，无枚举**)、`priority`、`parentId`、`labelIds`；成员与 Agent 二选一 |
| Run 状态枚举 | `queued / scheduled / running / completed / failed / cancelled / timeout` |
| 交付计划状态 | `proposed / active / completed / cancelled` |
| 外部运行状态 | `pending / running / success / failed / canceled`（**单 l**） |
| Agent 计划状态 | `running / waiting_input / blocked / completed / accepted / cancelled` |
| `GET /web/tasks/{id}/preflight` | 参数：`purpose`、`definitionId`、`agentId`、`modelTier`、`parentRunId`（OpenAPI 未标必填） |
| readiness 响应 | `{userId, factoryId, generatedAt, externalChecksPerformed, projects:[{projectId, projectKey, projectName, archived, capabilities, definitions, agents, delivery}]}` |

## 2.2 2026-12-07 生产联调实测（POC 客户 + DEMO01）

| 步骤 | 结果 |
|---|---|
| `GET /health` | `releaseVersion=0.7.21` |
| `GET /platform/provision/users/:id/api-keys`（sfp_+ingress） | 200，**3 把活跃**（`sfu_G7Kh-cbB`、`sfu_dojHnMri`、`sfu_21InFFbg`）——与签发记录"1 把"不一致，建议核对并吊销多余密钥 |
| `GET .../quota` | 200，全部 `null`（未配置额度） |
| `GET /web/factory-bundles/templates` | 200：`fullstack-software-delivery`、`esp32-firmware-hil`、`esp32-idf-hil`、`fast-delivery` |
| `GET /web/projects` | 200：`CLOUDA (ea0336bb…)`、`DEMO01 (6864399b…)` |
| `GET /web/agents`（DEMO01） | 200：3 个 Agent —— 项目协调总控 `d8ade1ae…`、全栈研发工程师 `71130994…`、独立代码审查员 `a731851c…`；**无 `role` 字段**，按中文名匹配 lead（`/协调/` 命中） |
| readiness（两个项目） | **`definitions=0`**；`direct_task=missing`、`code_delivery=missing`；**仅 DEMO01 的 `agent_trigger=configured`**（3 个 Agent 托管池在线） |
| `POST /web/tasks`（草稿） | 201，响应**只给 `id`**（无 briefRevision/status）；实测 issue `22bb952e-0e0f-4dc2-921c-5bd5b5ca89fe`（标题带 `[联调]`，可清理） |
| `GET /web/tasks/:id/intake` | 200：`briefRevision=1` |
| `POST /web/tasks/:id/brief/confirm` | 200：`revision=2`（响应无 `confirmedRevision` 字段，可忽略） |
| `GET /web/tasks/:id/preflight`（dummy definition） | **404 `task definition not found`** —— 文档写的 400 `valid definitionId and optional agentId required` 未复现；错误映射已按实测修正 |
| `GET /web/tasks/:id/delivery` | 200：`workflow` 缺失、`definitions=0` |

**结论**：当前该客户的两个项目**只有"Agent 触发（协作交付）"这一条路可用**；原生 `analysis`/`code` 任务因 `definitions=0` 一律不可启动。cloudAgent 的 `preflight → start` 派发因此只能停在可读错误上，属预期。

## 2.3 协作交付（指派 Agent）实测响应形状

只读探测了 `22bb952e…` 这个草稿，得到以下结构（collab 轮询就是按它实现的）：

| 接口 | 形状 |
|---|---|
| `GET /web/tasks/{id}` | `{id, identifier, createdAt, brief:{title,revision}, statusKey, priority, assignee, assigneeAgent, plan, labels, git, definition, runCount, lastCheck, latestRun, children, checklists, attachments, commentCount}` |
| `git` | `{repoFullName, repoWebUrl, inputBaseSha, outputCommitSha, commitUrl, compareUrl, branch, mergedCommitSha, mergedAt, pullRequestNumber, pullRequestUrl, mergeBlockedReason?}` |
| `statusKey` 实测 | `todo`（新建）；历史上出现过 `in_review` |
| `GET /web/tasks/{id}/timeline` | `{items:[{id, at, actor:{kind,name}, kind, text}]}` —— **最适合翻阶段**（有中文文案） |
| `GET /web/tasks/{id}/activity` | `{items:[{kind:"event", id, field, fromValue, toValue, memberName, createdAt}]}` |
| `GET /web/tasks/{id}/runs` | `{runs:[...]}`（本次为空） |
| `GET /web/tasks/{id}/results` | `{taskId, briefRevision, current, history}` |
| `GET /web/tasks/{id}/agent-plans` | `{runs, proposals, plans}`（外部 Agent 产物在 `runs[].artifacts[].downloadPath`） |
| `GET /web/tasks?limit=3` | `{items,total,limit,offset}`；item 含 `identifier`（如 `DEMO01-3`） |
| `PATCH /web/tasks/{id}` `{assigneeAgentId}` | 指派即触发托管池认领（本脚本未执行，避免产生真实运行） |

> 已实现并**实测通过**（2026-12-07，只读）：用真实 `sfu_` 对该草稿跑一次 `pollSfLinkOnce` —— `statusKey=todo → running`、timeline 1 条翻成「协作 · 系统」阶段、游标 `event_seq=1`、无待办、任务保持 running。

## 2.4 端到端真实运行（2026-12-07，已验证）

用 cloudAgent 的 `SfProvider.dispatch`（collab 模式）在 DEMO01 发起真实任务，平台侧表现：

| 时间 | 事实 |
|---|---|
| 09:13:00 | 草稿创建 + brief 确认 + 指派 `全栈研发工程师`（`71130994…`）→ `statusKey=in_progress` |
| 09:14:11 | Agent 产出提交 `d1306d1`（分支 `sf/issues/demo01-4/head`） |
| 09:14:14 | `statusKey=in_review`，`latestRun.status=completed`（`56dd5862…`，source=external） |
| 观测 | 我方 `pollCollab`：`in_progress → running`、`in_review → running + pending_action=merge_review`；timeline 7 条全部翻成阶段；`external_run_id` 记录 `latestRun.id` |

平台侧最终事实（任务 `DEMO01-4`，issue `6107b56e-a1e5-4d5c-bb57-c882ca297fef`）：
- `git.outputCommitSha=d1306d1…`、`commitUrl`/`compareUrl` 可用、`branch=sf/issues/demo01-4/head`
- `canMergeToMain=false`，`mergeBlockedReason=` **"当前项目工厂模板要求通过交付计划完成独立代码审查后再合入主干，请在项目讨论中发起交付计划。"**
- `results.current=null`，但 `latestRun.outputSummary` 有完整实现说明；`results.externalRuns=[{status:"success"}]`
- `GET /web/tasks/{id}/runs` 返回空数组 ⇒ **外部 Agent 运行要看 `latestRun` / `results.externalRuns`，不是 `/runs`**

由此确认的两条硬结论：
1. **合入必须走交付计划 + 项目讨论（成员会话）** —— 纯 `sfu_` 到不了，正是设计里的红线；我方因此只把 `in_review` 呈现为 `merge_review` 待办。
2. `latestRun.outputSummary` 是协作模式的**结果摘要来源**（`results.current` 可能为空），已作为 fallback 接入。

> 残留：平台上有两条 `[联调]` 任务（`DEMO01-3` 草稿、`DEMO01-4` in_review），如需清理请在平台删除。

## 2.5 合入路径实测（2026-12-07，逐条验证到边界）

目标：确认"API key 能否把 DEMO01-4 的提交合入主干"。结论：**不能，卡在模板门禁与成员会话两处**。

| 调用 | 凭据 | 结果 |
|---|---|---|
| `POST /web/tasks/{id}/git-delivery/accept`（独立工作项验收合入） | 项目所有者 `sfu_` + `issues:write` | **409** `当前项目工厂模板要求通过交付计划完成独立代码审查后再合入主干，请在项目讨论中发起交付计划。` |
| `POST /web/delivery-plans`（建计划） | `sfu_` + `issues:write` | **200/201**，`status=proposed` ✅ |
| `POST /web/delivery-plans/{id}/feedback`（对 proposed 计划） | `sfu_` | **409** `only an active or completed plan accepts revision feedback; start a new plan for a new delivery` |
| `POST /web/delivery-plans/{id}/start`（项目所有者启动） | `sfu_` | **200**，`status=active`（`total=0`，未自动派发任务）✅ |
| `POST /web/delivery-plans/{id}/cancel` | `sfu_` | **200**，`status=cancelled` ✅（已清理联调计划 `7fe6e87e…`） |
| `POST /web/tasks/{id}/delivery/decision`（原生 Spec 裁决） | — | OpenAPI：**session cookie only** |
| `POST /web/tasks/{id}/results/acceptance`（结果验收） | — | OpenAPI：**customer session cookie only；API keys and execution credentials cannot accept** |
| `POST /web/delivery-plans/{id}/accept`（计划验收） | — | OpenAPI：**Only the customer can complete** |

**定论**：
1. 项目工厂模板（`fullstack-software-delivery`）**禁止独立工作项直接合入**，必须走"交付计划 + 独立代码审查"；
2. 计划可以**用 API key 创建与启动**，但**验收（accept）/Spec 裁决/结果验收三处只认客户成员会话**；
3. 所以"合入"这一环在当前能力边界内**必须有人工成员操作**——cloudAgent 侧的正确做法是把 `in_review` 呈现为 `merge_review` 待办并给出平台深链（已实现），而不是假装能自动完成。

**合入的操作路径（人工，控制台）**：
1. 用客户成员账号登录平台（POC 客户是程序开通的占位邮箱；管理员可用 `GET /platform/users/:id/credential` 读出托管密码，或在管理台重置密码）；
2. 在 DEMO01 的**项目讨论**里对协调员（项目协调总控）说："请对 DEMO01-4 的提交 `d1306d1` 做独立审查并合入主干"；
3. 协调员会建交付计划 + 审查任务，reviewer 出结论；
4. 计划变 `ready` 后，在控制台 **accept** → 合入并按模板记录 PR/Release 证据。

> 想让这条链路全自动化，需要平台方二选一：① 允许 `sfu_` 调 `results/acceptance` / `delivery-plans/{id}/accept`；② 在模板里允许 "项目所有者 API key 直接合入独立工作项"。

## 2.6 平台答复（v0.7.22，2026-12-08）落地清单

> 原文：`SF平台对接答复(1).md`（2026-12-08）。只记与我方实现/文档有关的差异与修正。

### 2.6.1 三处修正（我此前的判断要改）

| 我此前的说法 | 平台答复 / 实测 | 影响 |
|---|---|---|
| `delivery-plans/{id}/accept` **只认客户成员会话** | ❌ 错。**项目所有者 `sfu_` + `issues:write` 可调**：`displayStatus=ready` 后返回 200 `completed`、重复验收返回同一 `acceptedAt`，未就绪 409。L1 已用纯 API key（无 Cookie）验证 | 新增 `plan_accept` 动作；验收可自动化，但应"用户明确确认后"再调用 |
| `runs/{id}/cancel` 的终态与返回码不明 | 原生运行 `cancelled`、外部排队 `canceled`；**已终态 → 200 `disposition=already_terminal`**；释放中可先 `requested`；**计划内运行直接取消 → 409**（0.7.22 起反馈协调运行也 409 并指向计划取消） | 已实现 disposition 解析与 409 指引 |
| reason 仅校验非空 | 1–500 字符**可见文本**；含换行/制表等控制字符 → **400 且不改运行状态**；首尾空格原样保留 | 已实现本地 `normalizeCancelReason` |

### 2.6.2 新增能力：集成收件箱通知流（P2-1）

| 项 | 值 |
|---|---|
| 地址 | `wss://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/web/ws`（**必须 wss + 入口令牌**；不要 `ws://`/内网明文） |
| 凭据 | 已开通 `inboxStream` 的 `sfp_` + `x-sf-provision-ingress` |
| 首帧 | `{type:"hello",protocolVersion:1,stream:"inbox",integrationId,resumeFromSeq,heartbeatIntervalMs:30000}` |
| 通知帧 | `notification.created`：`customer.{externalCustomerId,userId,factoryId,projectId}` + `id/kind/actorName/body/issueId/roomId/messageId/createdAt` |
| 纪律 | 按 `eventId` 去重、按 `seq` 排序；首连不回放历史；只发 `{type:"ping"}`；同 key ≤4 连接；出站保留 30 天 |
| 我方实测（2026-12-08） | 握手成功：`stream=inbox`、`integrationId=8eb3e53a…`、`resumeFromSeq=12`、`ping→pong` 正常 |

### 2.6.3 配额与 429（P1-3）

`maxConcurrentRuns=4`、`dailyRunLimit=200`（UTC 日界）、token/成本项 `null`（不限额）。固定文案：

- `workspace concurrent run limit reached` → 等活跃运行结束，**不要立即重试创建**
- `workspace daily run limit reached` → 等 UTC 日界重置或平台调额

### 2.6.4 其他确认

| 项 | 结论 |
|---|---|
| 事件保留 | `run_events` 持久保存、无单独天数策略；按 `since` 排他补拉，500/页 |
| Webhook | 仅成员会话可配置；对接通知走收件箱流 |
| 产物 | **不提供签名直链**；继续用后端鉴权代理（已实现）；两种下载都用 `sfu_ + issues:read + x-project-id` |
| HIL | 无 `hil:*` scope；项目所有者 `sfu_ + issues:write` 调 `hil/start`；body `{requestId, buildRunId|externalRunId, case:{timeoutMs, bench|instructions}}`，`bench.kind=esp32-bench-v1`（可 `baud/expectPatterns/expectCounts/verifyPeripherals`），无 bench 时 `instructions` 必填 |
| 密钥 | 只需保留 `other-client-bootstrap`；同名旧记录与 `cloudagent-poc` 已吊销；按 key ID 区分同名 |
| 固件 | 生产 `DEMO01` 无构建配置；`code`/固件需先给板型、构建配方、期望产物 |

### 2.6.5 版本变更（对接方视角）

- **0.7.20 → 0.7.21**：新增可授权的集成收件箱流、`attention`/`delivery` 通知；通知序号在成员通知提交后分配；直接取消计划所属工作项的外部运行返回 409。
- **0.7.21 → 0.7.22**（2026-12-08，无迁移/必填配置/镜像变更）：反馈协调运行的直接取消归属（409 + 400 理由校验）；收件箱首连边界固定；`sfu_` 工作台断线重连补读工作区数据；常驻 Runner 协作循环故障告警后继续提供原生服务。

## 2.7 实测发现的新问题（0.7.22）——**已按平台《对接步骤》结论关闭：不再调用原生链路**

按平台答复的配置真跑一次原生分析，**运行 1.7 秒即失败**：

| 事实 | 证据（任务 `DEMO01-6` / issue `07335d3b-83e0-4f19-86ec-80c2543fd95c` / run `e9abe32d-bf57-4904-9eae-42543af7e0fa`） |
|---|---|
| 派发链路本身成功 | 草稿 → brief/confirm（`revision=2`）→ preflight `ready`（`bindingDigest=7ab54c0e…`）→ start 返回 `runId` |
| 运行立即失败 | `status=failed`，`startedAt 02:27:33.480Z` → `finishedAt 02:27:35.209Z`（1.7s） |
| **没有调用模型** | `model=null`、`tokens=null`、`inputTokens/outputTokens=null`、`numTurns=null` |
| 完成规则判负 | `task.lastCheck={passed:false, missing:["结论","建议"]}` |
| 交付面拒绝原生执行 | `GET /web/tasks/:id/delivery` → `available=false`，`reason=当前项目已启用目录化协作工厂包（fullstack-software-delivery · sf-factory/v1），请通过项目讨论或指派外部协作 Agent 推进交付。` |
| 执行器自述限制 | `GET /web/runs/:id/execution` → `warning: native-runner supports only worker Build or local sfcode triage/spec/implement/review assignments` |
| 事件 | `events=[]`、`worker-log.events=[]`、`transcript=404` |

**判断**：`DEMO01` 用的是**目录化协作工厂包**模板，`direct_task` 虽然 readiness 显示 `configured`、preflight 也 `ready`，但原生 `analysis` 运行缺少可执行适配（无模型/无 Job），启动即被完成规则判负。**这不是我方 brief 或字段问题**（brief 已确认、修订号与摘要均被接受）。

**需要平台方回答（P0-3）**：
1. `DEMO01` 是否支持原生 `analysis`？若该模板只支持协作交付，`direct_task: configured` 与 preflight `ready` 是否应视为"可启动"？
2. 若支持，缺的是哪一项（模型绑定 / Worker Job 类型 / 该定义专用执行器）？我方需不需要在 `start`/`preflight` 里额外传参？
3. 若该模板确实不支持原生分析，请提供**支持原生 analysis 的项目**（或为 cloudAgent 另建一个 native 项目），我们按同一流程复测。

> 我方已做的稳健性改进：失败时不再只写"远端运行结束：failed"，而是按 `run.outputSummary → task.lastCheck.missing → delivery.reason` 的顺序取证，用户能看到"完成规则未满足，缺少「结论」「建议」"这类可执行信息。

## 2.8 平台《对接步骤》（2026-12-08）要点与差异

| 项 | 平台文档说法 | 我们的处理 |
|---|---|---|
| 基址 | `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run` | 生产配置改为公网 HTTPS；内网 HTTP 仅排障（公网 `/health` 是网关文本 `ok`） |
| 客户面入口 | "把 `sfu_` 交给客户 Agent，用 `/web/mcp` 的 `tools/call`" | 我们是服务端代客户执行，走等价 REST（错误文案/幂等/校验更可控）；同一把 `sfu_` 可随时切 MCP |
| **原生 analysis** | **"不要调用原生 analysis 的 `start_task`，那个入口会在一两秒内失败"** | 新增 `SF_ALLOW_NATIVE_ANALYSIS=0` 默认关闭，命中时给出可读原因并指向 collab |
| 收件箱 | `wss://…/web/ws` + `sfp_` + 入口令牌；首帧 `stream:"inbox"`；`notification.created`；`eventId` 去重；**`4001` 停止重连** | 已实现客户端，并补上 `4001` 停止重连 |
| 通知帧形状 | `{type, seq, eventId, customer{...}, notification{kind, body}}` | `normalizeInboxFrame` 同时兼容该形状与扁平形状 |
| 协作交付 | "建项目、建需求、确认简报、建交付计划、查运行和结果" | `assign` 模式已跑通；`plan` 模式代码就绪但 **DEMO01 缺协调员/讨论区**（`/feedback` 409 `an enabled project coordinator and discussion are required`） |

**计划模式实测（2026-12-08）**：`POST /web/delivery-plans` → `proposed`；`/start` → `active` 且 `total=0`；`/feedback` → **409 需协调员与讨论区**；`/cancel` → `cancelled`（探针计划已清理）。结论：DEMO01 上计划模式不可用，生产维持 `assign`。

## 3. 官方文档明确、但容易踩的口径

1. **`seq` 不提供严格到达顺序**；终态后需从 `0` 补拉并按 `(runId, seq)` 去重；事件 `id` 与 `seq` 是两个字段。
2. **`bindingDigest` 原样回传**，不要重算/裁剪；版本或绑定冲突 → 重新 `intake` + `preflight` 再提交。
3. **`preflight` 的 `purpose` 必须与已确认的 `resultMode` 一致**；`agentId`/`modelTier` 启动时沿用预检值。
4. **评论不唤醒其他 Agent**；转发必须走指派（`assigneeAgentId`）或房间 @ 提及（后者只认成员会话）。
5. **外部客户端 Agent 不得挂载物理设备**（`deviceMounts` 会被拒绝），真机验证走平台登记设备的受控 HIL。
6. **`complete_run` 成功 ≠ 客户验收**；发布、部署、烧录是三项独立事实，分别取证。
7. HTTP 的 `brief` 四字段（`title`/`goal`/`constraints`/`completionCriteria`）**全部必填**，后两项可为空串；MCP 的 `confirm_task_brief` 才允许省略。
8. 请求**不要带 `Origin`**；带 body 必须 `content-type: application/json`；`DELETE` 无 body 不要设该头。
9. `/platform/provision*` 需要 `sfp_` + `x-sf-provision-ingress`；配置缺失时整条路径 404 `not found`。

## 4. 待办状态（2026-12-08 平台答复后）

| # | 事项 | 状态 |
|---|---|---|
| 1 | `definitionId` + 交付 profile | ✅ `analysis` 已给（`8805b681…`）；`code`/固件 profile 仍需我方提供板型、构建配方、期望产物后配置 |
| 2 | 三级 cancel 的权限与字段 | ✅ 已答复（`runId`/`externalRunId` 按来源选入口；disposition 语义；计划内运行 409；reason 规则） |
| 3 | 验收/裁决通道 | 🟡 **部分解决**：`delivery-plans/{id}/accept` 与 `/feedback` 可用项目所有者 `sfu_`；原生 `results/acceptance`、`delivery/decision` 仍需成员会话 |
| 4 | Run 事件保留与轮询限流 | ✅ `run_events` 持久保存、无单独天数策略；500/页；无固定 rpm |
| 5 | `/web/ws` 与通知 | ✅ 收件箱流已给（wss + ingress，握手已验证）并已实现客户端 |
| 6 | 固件直链 | ✅ 明确不提供，继续走后端鉴权代理 |
| 7 | 配额 | ✅ `maxConcurrentRuns=4`、`dailyRunLimit=200`、token 项 null |
| 8 | 版本差异 | ✅ 0.7.20→0.7.21→0.7.22 对接方影响已给 |
| 9 | **原生 `analysis` 在 `DEMO01` 秒失败** | ❌ **新问题，待答复**（见 §2.7）：run 1.7s 失败、未调用模型、`lastCheck.missing=["结论","建议"]`、`delivery.reason` 指向"目录化协作工厂包"、execution.warning 仅支持 worker Build / sfcode 指派 |

---

## 2.9 v0.7.23 实盘契约（2026-12-08 复测，构建 `13f9ec5dc4cf`）

> 平台《对接步骤（v0.7.23）》发布后的实测记录。以下均为 `sfu_` + `x-project-id` 的真实回执（`DEMO01 = 6864399b…`），"实测"与"文档"不一致处已标出。

### 2.9.1 客户 MCP 工具面

- `POST /web/mcp` `tools/list` → **58 项**（56 固定 + 2 条件可见目录工具），与文档一致。
- `start_task` / `get_task_intake` / `confirm_task_brief` **均不在册**（`false`），证实原生三件套已从客户面移除。
- 在册且我方用到：`initialize_project`、`post_room_message`、`list_issues`、`get_run`、`create_delivery_plan`、`transition_delivery_plan`、`submit_delivery_plan_feedback`、`submit_plan_review_decision`、`accept_issue_git_delivery`。

### 2.9.2 `initialize_project`

```text
MCP initialize_project {projectId: DEMO01, bundleTemplate: "fullstack-software-delivery", requestId}
→ { projectId, alreadyInitialized:true, bundle:{revisionId:"f8fa5ce3-…", slug:"fullstack-software-delivery"},
    roles:[fullstack-engineer=71130994…, code-reviewer=a731851c…, coordinator=d8ade1ae…],
    intakeAgentId:"d8ade1ae-a26b-4e77-b576-29a845da86a1", roomReady:true,
    executorHints:{hasManagedRoles:true, onlineManagedWorkers:1, summary:"…create a delivery plan and call transition_delivery_plan(action=\"start\")…"} }
```

- **REST 没有等价路由**：`POST /web/projects/:id/initialize` → `404 Route POST:/web/projects/<id>/initialize not found`。
- `GET /web/projects` → `{projects:[…]}`，`intakeAgentId` 可空：`CLOUDA=null`（空白项目，无总指挥）、`DEMO01=d8ade1ae…`。**这是最快的"项目是否有总指挥"判据**，不必先调 MCP。

### 2.9.3 交付计划：start 即派发总指挥

```text
POST /web/delivery-plans {title,goal,criteria}      → 200 {status:"proposed", displayStatus:"proposed", total:0}
POST /web/delivery-plans/{id}/start                 → 200 {
   status:"active",
   displayStatus:"blocked",                       ← 注意：拆解期间也是 blocked
   blockedReason:"项目总指挥正在根据交付计划拆解任务",
   coordinatorRunId:"ed560447-…",
   coordinatorRun:{id:"ed560447-…", status:"pending", agentId:"d8ade1ae…", agentName:"项目协调总控", startedAt:null, finishedAt:null},
   total:0 }
+12s  GET /web/delivery-plans/{id} → coordinatorRun.status="running"
+23s  GET /web/delivery-plans/{id} → displayStatus:"active", total:3, coordinatorRun.status="success"
      startedAt=09:34:48.791, finishedAt=09:35:07.363
```

判读规则（poller 已实现）：
- `displayStatus=blocked` + `coordinatorRun.status ∈ {pending,running}` → **正常拆解，不挂受阻待办**；
- `displayStatus=blocked` + `coordinatorRun.status=success` 且 `blockedReason="项目总指挥未提交交付任务拆解"` → 真受阻，`resume` 重派；
- 任务运行失败时 `blockedReason` 直接是失败运行的 `summary/lastError` 文本（实测计划因实施运行失败进入 blocked，文案就是该运行摘要）。

### 2.9.4 计划内任务的两个读法

`GET /web/delivery-plans/:id/delivery`：

```json
{ "items": [ { "task": { "id":"f317c8da-…", "title":"采集计划拆解与状态推进证据", "identifier":"DEMO01-8",
                        "statusKey":"in_progress", "planPosition":0,
                        "assigneeAgent":{"id":"71130994-…","name":"全栈研发工程师","username":"demo01-fullstack-engineer"},
                        "latestRun":{"id":"23939f48-…","source":"external","status":"running"} },
               "events":[ {"id":"run:23939f48-…","at":"…","actor":{"kind":"agent","name":"全栈研发工程师"},
                           "kind":"finished","text":"运行失败",
                           "run":{"id":"23939f48-…","source":"external","status":"failed","durationMs":94315,"summary":"…","lastError":"…"}} ] } ] }
```

`GET /web/tasks?plan=<planId>&limit=50` → 同样能列出计划任务（**REST 参数名 `plan`，MCP `list_issues` 参数名 `planId`**），但列表项不含 `title`（`/delivery` 有）。

### 2.9.5 resume / review-decision / accept

```text
POST /web/delivery-plans/{id}/resume          {requestId}  → 201 {externalRunId:"ca9cb4b4-…", created:true}
POST /web/delivery-plans/{id}/review-decision {decision, requestId}
                                              → 201 {externalRunId:"7def1404-…", repairTaskId:"391a4cc1-…",
                                                     reviewTaskId:"b3f50e6d-…", messageId:"1d1107c3-…", created:true}
POST /web/delivery-plans/{id}/cancel          （无 body）   → 200 {…}
```

- `pendingReviewDecision` 结构（实测）：`{items:[{category:"judgment_call", summary, impact, suggestion}], findings:"…", createdAt, reviewRunId, reviewTaskId, reviewerName, producerRunId, roomMessageId, reviewedCommitSha}`。
- 我方的 `decision` 用自然语言写清"选 (A)/理由/是否放行标准 N"，`201` 后计划自动追加修复任务并继续。

### 2.9.6 轻量指派（assign 路径）

```text
POST /web/tasks { title, goal, agentId, start:true } → 200 { id, identifier:"DEMO01-11", run:{id:"9179e811-…"}, agentRuns:[…] }
GET  /web/tasks/:id        → statusKey:"todo"（运行尚未开始时仍是 todo）, latestRun:{id, type:"task", status:"queued", source:"external"}
GET  /web/tasks/:id/runs   → { runs: [] }     ← 协作运行不在原生 runs 里，看 latestRun / /delivery
POST /web/runs/{id}/cancel { reason } → 200 { mode:"external", externalRunId, workItemId, status:"canceled", disposition:"cancelled" }
```

- 不再需要 `GET /web/tasks/:id/intake` 与 `POST /web/tasks/:id/brief/confirm`（native intake 语义，随原生链路废弃）。
- `PATCH /web/tasks/:id {assigneeAgentId}` 仍可用于"改派 lead agent"（assign 模式的转交）。

### 2.9.7 配额口径（实测）

`GET /platform/provision/users/:userId/quota` → `maxConcurrentRuns=4`、`dailyRunLimit=200`、`activeRuns`、`runsTodayUtc`、`effectiveTokensTodayUtc`、`costMicrosMonthUtc` 等。

一个完整计划 = 总指挥拆解(1) + 实施(1) + 独立审查(1) + 修复/裁决(0–N)，**全部计入并发与日配额**。小配额工作区（如并发 4）不要同时跑两条计划，否则后一条的任务会排队等待。

### 2.9.8 通知口径

`notification.kind` 只有 `assigned/comment/status/attention/delivery`；计划级通知 `issueId` 为空，v0.7.23 时也不保证带 `planId`（**v0.7.26 起会带 `planId`，见 §2.9.13**）。
→ 对接方**不要**按 kind 做语义分支，只当"去拉最新状态"的闹钟；事实一律回查 REST。

### 2.9.9 `ready` 与自动合流（实测两条计划对照）

```text
计划 4108bf29（真实代码变更：README 追加一行）
GET /web/delivery-plans/{id}  → status=active, displayStatus=ready, done=3/total=3
  git: { planBranch:"sf/plans/4108bf29-…/head",
         baseCommitSha:"8457120a…", headCommitSha:"a3564ada…",
         mergedCommitSha:"a3564adab3c77e1de3eca3ea50a7309d57b61cc4",
         mergedAt:"2026-12-08T09:42:03.600Z",
         pullRequestNumber:1,
         pullRequestUrl:"http://192.168.1.234:3190/u-clouda-ae3d70/sf-demo01-6864399b/pulls/1",
         compareUrl:"…/compare/8457120a….…a3564ada…" }
POST /web/delivery-plans/{id}/accept → 200 status=completed, acceptedAt:"2026-12-08T09:42:09.787Z"

计划 e350db8e（无代码变更，只验证编排）
→ displayStatus=ready, done=5/5, git.mergedCommitSha=null, mergedAt=null, pullRequestNumber=null
→ accept 200 completed
```

结论：
1. **`ready` 之前平台已完成合流**，`mergedCommitSha` 在 `ready` 时即可读；`accept` 只是客户验收，不改 Git 事实。
2. **没有代码变更的计划**也会 `ready`，此时 `mergedCommitSha=null` 属正常，不要当成"合流失败"。
3. 计划内任务在平台侧是 `planPosition` 顺序波次推进，`statusKey` 走 `todo → in_progress → in_review → done`；`resume`/`review-decision` 会**追加修复任务**（实测 3 → 5 个任务），`total` 随之增长。
4. 两条计划并行会争抢并发配额（4）：后建计划的任务会排队，`displayStatus` 仍是 `active`，不是卡死。

### 2.9.10 运行时 OpenAPI

`GET /web/openapi.json`（需 `sfu_`）→ OpenAPI 3.1.0，**256 条路径**，已落盘 `docs/sf-openapi-0.7.23.json`（`info.version` 仍是 `0.1.0`，版本以 `/health` 的 `releaseVersion` 为准）。
本次关注的四条路由均在册：`/web/delivery-plans/{id}/delivery`、`/web/delivery-plans/{id}/resume`、`/web/delivery-plans/{id}/review-decision`、`/web/projects`。
注：`/web/projects/{id}/initialize` **不在 OpenAPI 里**，与实测 404 一致（该能力只在 MCP `initialize_project`）。

### 2.9.11 `0.7.24` 复测（2026-12-09）

- 平台 `releaseVersion=0.7.24`（构建 `ea070994d8ee`）。
- 0.7.23 时新模板角色（`Foreman（项目总指挥）`/`全栈研发工程师`）的运行会卡在 `running` 且 0 token；**0.7.24 已修复**：
  `04:52:50Z` 派发 → `04:53:00Z` 出现 3 个任务（`CLOUDA-3/4/5`）→ `04:53:53Z` `3/3 ready` 且 `git.mergedCommitSha=a8d3ff01…`（PR #1）
  → `accept` → `completed`（`acceptedAt=2026-12-09T00:54:54.715Z`）。
- 结论：新客户 + `initialize_project` 建的角色现在可正常执行，plan 主路径可用于量产灰度。

### 2.9.12 `0.7.25` 契约与落地（2026-12-10）

- 平台 `releaseVersion=0.7.25`（构建 `2efb35cdb118`，后端启动 `15:41`）；`GET /web/openapi.json` → **258 条路径**（较 0.7.23 新增 2 条），已落盘 `docs/sf-openapi-0.7.25.json`。
- **新增接口**：
  - `POST /web/delivery-plans/{id}/authorize-hil`（项目所有者）：显式授权计划真机 HIL；200 已授权（空前置）/201 解锁门禁并派发验证波次，返回 `{planId,hilAuthorizedAt,alreadyAuthorized,resumed,created,externalRunId}`。
  - `GET /web/delivery-plans/{id}/delivery` 响应新增 `artifacts: WebDeliveryPlanArtifactSummary[]`：`{id,taskId,taskIdentifier,taskTitle,runId,name,contentType,sizeBytes,sha256,primary,downloadPath,publicUrl,createdAt}`；`MCP list_delivery_plan_artifacts / get_delivery_plan` 同步返回。
  - `GET/PUT /platform/inbox-importance-policy`（平台管理员）：13 类通知事件的三档重要级（默认：高 7 / 中 4 / 低 3），只影响后续通知。
- **收件箱**：成员通知新增 `importance`（`high|normal|low`）与 `unreadByImportance`，`GET /web/notifications` 支持 `importance=` 过滤；13 类事件名（`workflow_spec_approval`/`hil_attention`/`execution_blocked_or_failed`/`agent_question`/`team_mutation_pending`/`final_delivery_ready`/`artifact_delivered`/`plan_subtask_completed`/`issue_cancelled`/`issue_assigned`/`discussion_or_comment`/`status_changed`/`team_mutation_applied`）。对接方通知流（`/web/ws`）描述不变：帧含外部客户 ID 与通知体；低重要级只留痕。
- **计划状态口径**：拆解/处理反馈期间计划保持 `active`（不再误标 `blocked`）；**只有 `status=active` 且 `displayStatus=ready` 才可 `accept`**；受阻时同时看 `blockedReason` 与 `pendingQuestions`。
- **`pendingQuestions` 项结构**（OpenAPI 0.7.26）：`{runId,workItemId,agentName,questionMessageId,excerpt,createdAt}` 对象数组，不是字符串数组。`mapPlanStatus` 已按 `excerpt` 提取问题原文并放入阶段 `questions`，任务卡反馈框上方展示完整问题，避免 `String(item)` 产生 `[object Object]`。
- **编号与项目选择**：工作项统一编号 `T-<n>`（查询兼容旧 `<KEY>-<n>` 与 UUID）；`x-project-id` 也可用 `?projectId=<uuid>`，缺项目时 400 带 `code`/`hint`/`projects`。
- **运行进度**：`GET /web/runs/{id}` 透明回退外部协作运行（`kind="external"`，`view=compact`、`eventLimit`、`afterEventId` 增量）；MCP `get_run` 支持 `waitSeconds<=25` + `waitFor="status_change"` 长轮询，禁止高频空轮询。
- **我方已落地的代码**：
  - `plan_hil` 待办 + `plan_hil_authorize` 动作（`POST …/authorize-hil`），前端任务卡出现「授权真机验证」按钮；
  - `delivery.artifacts` → 阶段帧「交付产物」+ 终态结果文案（主件标记、大小、`publicUrl`/下载路径）；
  - `mapPlanStatus` 按 `active+ready` 双条件挂验收；`pendingQuestions` 进入「等待回答」文案；
  - 收件箱解析 `importance`/`eventType`/顶层 `externalCustomerId` 兜底，`low` 静默不唤醒，后台面板新增「重要级（高/中/低）」KPI；
  - `project selection required` 错误文案带平台 hint 与活动项目数。
  - **结果深链改公网**：平台返回的 Git/PR/任务链接是内网地址（如 `http://192.168.1.234:3190/...`），外网不可达；结果文案统一改为客户工作台公网深链 `SF_PUBLIC_BASE/plans/<planId>?projectId=<projectId>`（assign 为 `/issues/<issueId>?…`），历史结果读取时剔除内网 URL 并补同一条深链；实测该深链在公网工作台可直接打开计划详情（含「查看合并请求 #2」「查看代码差异」入口）。

### 2.9.13 `0.7.26` 契约与落地（2026-12-11）

- 平台 `releaseVersion=0.7.26`（构建 `58d8746c2e9f`，后端启动 `2026-12-11T10:32:36Z`）；`GET /web/openapi.json` → **258 条路径**（与 0.7.25 相同，无新增/删除路由），已落盘 `docs/sf-openapi-0.7.26.json`。
- **契约差异**（0.7.25 → 0.7.26 逐操作比对，只有 4 个 operation 变化，且都是描述/管理面）：
  - `GET /web/notifications`：条目新增**可选 `planId`**（交付计划级通知），配合版本说明"可直接打开对应计划"；`importance`/`eventType`/`unreadByImportance` 不变。
  - `GET/PUT /platform/inbox-importance-policy`：白名单事件类型 13 → **14 类**（平台管理面，客户方 `sfu_` 不调用）。
  - `GET /platform/users`：平台管理面的过滤/排序参数说明（与客户方无关）。
- **平台版本说明（v0.7.26，2026-12-11）**：
  - 项目讨论只保留 Foreman 的实质应答，审查分歧先由 Foreman 内部处理；
  - 收件箱只把"需要您处理或被 @"的通知标为重要，并可直接打开对应计划。
- **我方落地**：
  - 收件箱帧解析 `planId`（兼容 `notification.planId` / 顶层 `planId` / `plan.id` 三种形态）；归位优先级改为 **用户 → planId → issueId**（计划级通知的 `issueId` 是计划内部任务 id，与本地映射对不上）；
  - 新增 `getSfTaskLinkByPlanId()`（同 plan 取最新一行）；planId 命中时只 `pollSfLinkOnce` 该任务，不再退化成整轮唤醒；
  - 通知落库 `interaction_logs.payload` 带 `planId`，管理后台「收件箱通知流」新增 planId 列与「计划唤醒」计数；
  - **管理后台补上「终止整条交付计划」**：任务列表/详情带 `sf_plan_id`（`tasks` LEFT JOIN `sf_task_links`），终止弹窗在「强制终止远端」后再选「终止整条交付计划」（`level=plan`）或「仅终止当前运行」（`level=run`），与平台"计划内运行取消 409 → 走计划级取消"口径一致；
  - 重要级仍按平台三档处理（`low` 静默，`high/normal` 唤醒）；`eventType` 未知值原样透传，不做 kind 语义分支。
- **验收**：`tests/sf-inbox.test.ts` 覆盖 planId 解析与归位优先级；`npm test` 全绿。

### 2.9.14 `0.7.29` 契约变化与待回答问题（2026-12-16）

- 实测平台当前 `/web/openapi.json` 为 **0.7.29**、273 条路径；计划详情新增
  `requiresCustomerAction`、`reviewHandling`、`waitingForHardwareAuthorization`、
  `resumeGrantsHardwareAuthorization`、`canRetryReviewTriage` 等字段。
- `pendingQuestions` 是对象数组 `{runId,workItemId,agentName,questionMessageId,excerpt,createdAt}`。
  平台文档明确：先回复 `questionMessageId`，再调用 `resume`。旧实现直接
  `POST /web/delivery-plans/:id/feedback` 回答会得到 409 `请先处理当前实施障碍`。
- 我方新流程：任务卡输入回答 → 取计划详情（fresh）里的 `pendingQuestions` → 对每个
  `questionMessageId` 调 MCP `post_room_message {content, replyToMessageId, requestId}` →
  `POST .../resume {confirmHardware:false}`。`post_room_message` 的运行时 MCP schema 已确认
  支持 `replyToMessageId`；无待回答问题时仍走 `/feedback` 提交返工意见。
- 平台的 `pendingQuestions.excerpt` 会截断长问题（实测缺第 2 个选项）；poller 现在
  调 MCP `list_room_messages` 按 `questionMessageId` 取完整 `body` 作为 `fullText` 展示，
  读取失败则回退 excerpt。
