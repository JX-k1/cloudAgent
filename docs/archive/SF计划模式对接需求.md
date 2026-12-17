# 计划模式对接需求（R1–R8）· 已全部答复

> 提报：cloudAgent ｜ 2026-12-08 ｜ 状态：**已关闭**
> 平台在 `v0.7.23`《对接步骤》里逐条回答并落地，我方同日实盘复测通过（`releaseVersion=0.7.23`，构建 `13f9ec5dc4cf`）。
> 本文保留为**答复对照 + 实测证据**，不再需要平台回复；末尾只剩 4 条非阻塞建议。

## 0. 一句话结论

`plan` 模式从"被 3 处缺口挡住"变成"端到端可跑"，**`SF_COLLAB_FLOW` 默认值已切到 `plan`**。

```text
09:34:48 POST /web/delivery-plans            → 200 proposed (total=0)
09:34:48 POST /web/delivery-plans/{id}/start → 200 active + coordinatorRunId(ed560447…) + blockedReason="项目总指挥正在根据交付计划拆解任务"
09:35:11 GET  /web/delivery-plans/{id}       → displayStatus=active, total=3
         DEMO01-8 in_progress(全栈研发工程师) / DEMO01-9 todo(独立代码审查员) / DEMO01-10 todo(项目协调总控)
```

## 1. 逐条对照

| # | 我方原提问 | 平台 v0.7.23 的答复 | 实测证据（2026-12-08） | 我方落地 |
|---|---|---|---|---|
| **R1** | 为项目启用协调员与讨论区（否则 `/feedback` 409） | 4 套内置模板统一配备**项目总指挥 `foreman`**；`create_project`/`initialize_project` 同事务建讨论区并 `roomReady`；`409` 清单里写明"先 `initialize_project`" | MCP `initialize_project` → `alreadyInitialized=true`、`intakeAgentId=d8ade1ae-a26b-4e77-b576-29a845da86a1`（项目协调总控）、`roomReady=true`、roles=`fullstack-engineer/code-reviewer/coordinator` | 新增 `ensureForeman()`：缓存 → `GET /web/projects.intakeAgentId` → MCP `initialize_project`；缓存进 `sf_bindings.project_map[].coordinator_agent_id` |
| **R2** | 计划可枚举任务 | `GET /web/delivery-plans/:id/delivery` 返回 `deliveries[]`/`items[]`（`task.{id,identifier,title,statusKey,planPosition,assigneeAgent,latestRun}` + 事件）；`GET /web/tasks?plan=<planId>`（MCP `list_issues` 用 `planId`） | `/delivery` → `{items:[{task,events}]}`，3 条；`GET /web/tasks?plan=` → 3 条（`identifier/statusKey` 可用） | poller 每轮读 `/delivery`，`mapPlanTasks` + `diffPlanTasks` 只推增量阶段帧（新任务/状态跃迁） |
| **R3** | `start` 后不派发 / 需显式触发 / 至少回协调运行 | `start` **同事务**为 foreman 入队拆解运行；响应带 `coordinatorRunId`、`coordinatorRun`（初始 `pending`）、`blockedReason`；**不再需要补调 feedback** | `coordinatorRunId=ed560447…`，`startedAt=09:34:48.791`，`success=09:35:07.363`（18.6s） | 派发时记录 `coordinatorRunId/coordinatorStatus`；阶段帧推"总指挥拆解中/完成/失败" |
| **R4** | `ready → 合入` 的标准序列 | 受管 Git 模式下**平台在 `ready` 之前自动合流主干**并写 `plan.git.mergedCommitSha`；计划内任务禁调 `git-delivery/accept`（409）；`accept` 只认 `displayStatus=ready` | 计划 `4108bf29`（README 追加一行）到 `ready` 时：`mergedCommitSha=a3564adab3c7`、`mergedAt=2026-12-08T09:42:03.600Z`、`pullRequestNumber=1`（`…/pulls/1`），`accept` → `status=completed`。对照：计划 `e350db8e` 无代码改动，`ready` 时 `mergedCommitSha=null` | `mapPlanStatus` 在 `ready` 的待办文案里带 `mergedCommitSha` 前 8 位与 PR 号，无合流提交时写"无合流提交（本次未产生代码变更）"；`git_accept` 对 `plan_id` 非空任务直接拒绝，不发请求 |
| **R5** | 计划相关通知的 kind 与字段 | `kind` 全集只有 `assigned/comment/status/attention/delivery`；**没有** `plan_task_created/plan_ready/plan_completed`；计划级通知 `issueId` 为空、不保证带 `planId`；通知只负责"提醒去拉最新状态" | `tools/list` 58 项、`notification` 帧与文档一致 | 收件箱**不解析 kind 语义**，只按 `customer.externalCustomerId` 定向唤醒该用户未完成任务；`eventId` 去重 |
| **R6** | 已完成计划"重开"对既有合入的影响 | 对 `completed` 计划 feedback 会重开为 `active`，**清空 `acceptedAt`/`acceptedByMemberId`**，历史验收记录、已完成任务、已合入提交**全部保留**；新一轮合流时计划行上的 `mergedCommitSha/mergedAt/PR` 重置 | 文档口径 | `plan_feedback` 动作文案标注"重开会保留已合入提交、清空 acceptedAt" |
| **R7** | 计划内运行是否计入配额 | 全部计入：并发默认 4、日运行默认 200（UTC 日界）；触顶 429 | `quota` → `maxConcurrentRuns=4`、`dailyRunLimit=200`；一个计划 = 拆解 + 实施 + 审查 + 修复若干次运行 | 文档与运维手册标注"一个计划约 3–5 次运行"，避免小配额工作区打满 |
| **R8** | 讨论区创建的身份要求 | `GET /web/projects/:id/room` 是浏览器成员会话路由，`sfu_` 返回 401 **属正常**；对接方无须调用，`create_project`/`initialize_project` 保证讨论区就绪 | `sfu_` 实测 401（文档口径一致） | 代码里已无 `/room` 调用；plan 模式的"转交变更"改用 MCP `post_room_message`（未 @ 角色默认派给 foreman） |

## 2. 我方据此做的代码改动

| 改动 | 位置 |
|---|---|
默认流程切 `plan`，新增 `SF_BUNDLE_TEMPLATE` | `src/config.ts`、`src/types.ts`、`.env.example` |
MCP 通道（唯一用于 `initialize_project`/`post_room_message`，含 `isError` 显式翻错） | `src/executors/sf/client.ts` · `sfMcpTool` |
`ensureForeman()`：缓存 → `GET /web/projects` → `initialize_project` | `src/executors/sf/provider.ts` |
计划派发改为 `create plan → start`，去掉草稿任务与 brief/confirm 四步 | `src/executors/sf/provider.ts` · `dispatchPlan` |
轻量指派改为 `POST /web/tasks {title, goal, agentId, start:true}` | `src/executors/sf/provider.ts` · `dispatchAssign` + `composeTaskGoal` |
plan 模式"转交 lead"改走 `post_room_message` | `src/executors/sf/provider.ts` · `forwardToLeadAgent` |
计划状态机：区分"总指挥拆解中"与"真受阻"、`pendingReviewDecision`、`ready` 带合入证据 | `src/executors/sf/mapping.ts` · `mapPlanStatus` |
计划内任务增量阶段帧（`plan_task_created` / `plan_task_status`） | `src/executors/sf/mapping.ts` · `mapPlanTasks`/`diffPlanTasks`，`poller.ts` |
计划任务禁止单任务合入 | `src/executors/sf/actions.ts` · `git_accept` 守卫 |

单测：`tests/sf-mapping.test.ts`（新增 9 条：拆解中不算受阻、未拆解受阻、裁决、任务增量、`composeTaskGoal`）、`tests/sf-client.test.ts`（新增 4 条：MCP `structuredContent`/`content[].text`/`isError`/JSON-RPC error）。

## 3. 遗留建议（非阻塞，供平台后续排期）

| # | 建议 | 为什么 |
|---|---|---|
**S1** | 暴露计划**状态历史**（如 `GET /web/delivery-plans/:id/history`，或 detail 里加 `statusTransitions[]`） | 独立审查员在核验"`proposed→active` 迁移"时找不到任何可读证据（`work.plans=[]`、无 status 字段），只能上升为客户裁决；这类"审计不可自证"会让每次计划都多一轮人工裁决 |
**S2** | 通知帧补 `planId`（计划级通知目前 `issueId` 为空、也不保证带 `planId`） | 现在我方只能按用户整轮唤醒；有 `planId` 可精确唤醒单计划、少做无谓轮询 |
**S3** | `GET /web/delivery-plans/:id` 内联 `deliveries[]`，或让 `start` 回包含任务摘要 | 现在计划详情 + `/delivery` 要两跳；5s 轮询下请求量翻倍 |
**S4** | REST 与 MCP 的计划任务查询参数名统一（REST `plan` / MCP `planId`） | 已按文档分别实现，但两个名字在同一份文档里紧邻出现，易写错 |

## 4. 与其它文档的关系

- 我方步骤与实测时间线：[对接步骤-我方版](../SF对接步骤-我方版.md)
- 接口/错误原文证据：[契约备忘](../sf-contract-notes.md)（§2.8 为 0.7.22 实盘，§2.9 为 0.7.23 实盘）
- 提交时的问题单：[对接确认单](SF平台对接确认单.md)（历史，含 P0/P1/P2）
