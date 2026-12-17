# 平台问题：v0.7.23 新模板角色（foreman / 工程师）的运行卡在 `running`，不产出任何输出

> **状态：已在平台 `0.7.24` 修复（2026-12-09 08:53 +08 复测通过），本单可归档。**
> 复测证据：`initialize_project` 建的 `Foreman（项目总指挥）` 12s 拆出 3 个任务 → 51s `2/3` → 62s `3/3 ready`
> → `git.mergedCommitSha=a8d3ff01d522229f2dd4f704c44021bafc6d50fe`（PR #1）→ `accept` 后 `completed`
> （`acceptedAt=2026-12-09T00:54:54.715Z`）。同一脚本、同一客户工作区，昨天 15 分钟零产出。
> 平台版本：`0.7.24`（构建 `ea070994d8ee`，`startedAt=2026-12-08T23:38:06Z`）。

> 提报方：cloudAgent ｜ 时间：2026-12-08 10:16–10:50 UTC（18:16–18:50 +08:00）｜ 复测：2026-12-09 00:52–00:55 UTC
> 影响（当时）：**新开通客户 + 用 `initialize_project` 新挂模板的项目，交付计划无法推进**；已确认不是我方轮询/派发问题（对照实验见 §3）。

## 1. 现象

用 `initialize_project` 给项目挂 `fullstack-software-delivery` 后，`POST /web/delivery-plans` + `start` 正常返回
`coordinatorRunId`，但总指挥运行长期停在 `status=running`：

```text
POST /web/delivery-plans/{id}/start → 200 active + coordinatorRunId + blockedReason="项目总指挥正在根据交付计划拆解任务"
GET  /web/delivery-plans/{id}       → 10 分钟以上仍 displayStatus=blocked、done/total=0/0、coordinatorRun.status=running
GET  /platform/external-runs/{runId} → status=running、attempts=1、lastError=null、frozenModelKey=deepseek-flash、frozenEffort=high
GET  /platform/provision/users/{userId}/quota → effectiveTokensTodayUtc=0（一条 token 都没产生）
```

同样地，**不走计划、直接指派新模板的「全栈研发工程师」**也卡住：

```text
POST /web/tasks {title, goal, agentId:<全栈研发工程师>, start:true}
→ 200 {identifier:"CLOUDA-2"}
GET  /web/tasks/{id} × 8 次（56s）→ statusKey=todo、latestRun.status=running（无任何阶段、无提交）
```

## 2. 关键证据：新角色全卡、老角色正常

| 项目 | 角色（来源） | 计划/任务 | 结果 |
|---|---|---|---|
`DEMO01`（`6864399b…`，POC 工厂 `52a053ff…`） | **项目协调总控** `d8ade1ae…`（0.7.20 时代创建） | 计划 `7371a056-8f26-4d6e-8d80-84b5b53fb05c` | ✅ `start` 后 **64s** 拆出 3 个任务（`total=3`，`coordinatorRun.status=success`） |
`CLOUDA`（`ea0336bb…`，同一 POC 工厂） | **Foreman（项目总指挥）** `ac5dcde9…`（今天由 `initialize_project` 新建） | 计划 `db66b067-3acf-46e5-9b28-a6b3e03ca6c9` | ❌ 96s 仍 `0/0`、`coordinatorRun=running` |
新客户 `cloudAgent-5`（工厂 `30ffc3eb…`） | Foreman `8b2e4264…`（新建） | 计划 `82e57e83-1195-4303-b736-e9a52f844acb`（run `7d0f37eb…`） | ❌ 15 分钟仍 `0/0` |
新客户 `cloudAgent-5` | 全栈研发工程师 `4d757ef2…`（新建） | 任务 `CLOUDA-2` | ❌ 56s 仍 `todo`、run `running`、无提交 |

两条卡住的 run（`7d0f37eb…`、`0594cc0c…`）在 `GET /platform/runners` 里体现为
`sf-prod-collab-runner-01` 的 `activeCollabRuns: 2`（`online: true`、`draining: false`、`collabMaxConcurrent: 4`、
`availableImageKeys: ["standard-base","esp-idf","platformio","stm32-arm-openocd","esp32-hil-bench"]`、`hostTelemetry.stateDisk.usedPercent: 96.6`）。

## 3. 已排除的可能（我方自查）

| 可能原因 | 排查结果 |
|---|---|
我方 `start` / 轮询写错 | 同一套代码 09:34–09:42 在 `DEMO01` 跑通两条完整计划（含自动合流 `a3564ada`、PR #1、`accept`） |
计划本身有问题 | `create` + `start` 均 200，`coordinatorRunId` 正常下发；同一 goal 在 `DEMO01` 老协调员上 64s 拆解成功 |
`resume` 可救 | 对卡住计划调 `POST /web/delivery-plans/{id}/resume` → **409** `no interrupted or unstarted task can resume; send feedback to the coordinator`（平台认为它在跑） |
客户/项目未启用 | 客户 `enable` 正常；`GET /platform/provision/users/:id/readiness` → `agent_trigger:configured`，3 个 Agent `presence=online` |
**新角色与老角色的唯一已知差异** | 老角色由 0.7.20/0.7.21 的模板创建；新角色由 0.7.23 `initialize_project` 创建（角色名 `Foreman（项目总指挥）`、username `clouda-foreman` / `clouda-fullstack-engineer`） |

## 4. 请平台确认 / 处理

1. **是否已知 `0.7.23` 新建角色的运行无法执行**（foreman / 工程师 / 审查员都卡在 `running`、0 token）？
   若是镜像/执行定义问题，请告知新角色需要的 imageKey（当前 runner 只有 `standard-base` 等 5 个）。
2. **老项目能否继续用老角色**：`DEMO01` 的 `项目协调总控` 能跑，说明执行器本身没坏；新建角色挂的模板/定义是否与 runner 不匹配？
3. **临时绕过**：能否让 `initialize_project` 产出与 `DEMO01` 相同的可执行角色（同 harness/同定义）？或者提供一个"老模板 revision"，我们初始化时指定它。
4. 若属平台侧待修：请给修复时间窗；我方会在此期间**只用 `DEMO01` 验证**，新客户保持 `SF_ENABLED=0`（或 `SF_COLLAB_FLOW=assign` 并用已验证角色）。

## 5. 我方当前状态（不阻塞平台排查）

- 灰度配置已就绪：`SF_COLLAB_FLOW=plan`、`SF_BUNDLE_TEMPLATE=fullstack-software-delivery`、`SF_ROLLOUT_USER_IDS=<1 人>`、`SF_ROLLOUT_PERCENT=0`。
- 首单脚本：`scripts/sf-rollout-smoke.ts --user-id <id>`（走真实派发 + 真实轮询器）。
- 一旦 §4 第 1/3 项给出结论，我方可在 10 分钟内用同一脚本复测并放量。

## 6. 排查请求附带信息（按平台要求）

| 项 | 值 |
|---|---|
请求 | `POST /web/delivery-plans`、`POST /web/delivery-plans/{id}/start`；`POST /web/tasks {start:true}` |
状态码 | 201 / 200（创建与启动均成功，卡在执行） |
`projectId` | `db66b067` 所在 `ea0336bb-0ad6-41c1-9418-af1aa30ec6eb`；`82e57e83` 所在 `cf7a5775-6b10-4c25-b475-5013f1a3fb9a` |
`planId` | `db66b067-3acf-46e5-9b28-a6b3e03ca6c9`、`82e57e83-1195-4303-b736-e9a52f844acb`（均已取消，可查记录） |
`coordinatorRunId` / `runId` | `0594cc0c-6a25-45a0-884a-fcbf83a30b02`、`7d0f37eb-c6fb-45ce-a206-fc31b698be53`、`7dab3db0-1e08-48b5-a5f3-730dfbd74765`（已取消） |
时间戳 | 10:16:08 / 10:27:22 / 10:34:05（UTC 创建） |
客户 | `aed604db-70b4-41a1-9058-5a06776017ae`（cloudAgent-5，工厂 `30ffc3eb…`）、`ae3d7038-a197-4aed-8a8c-35c7fc4206ba`（POC） |

> 本文不含任何密钥明文。
