# Software Factory 对接确认单 · cloudAgent

> 用途：cloudAgent（对话 + 需求简报 + 任务编排层）计划用 Software Factory 替代原 Studio/OmniHIL 远程执行器。本文列**平台方需要提供/确认的事项**，每项都附我方现状、影响与降级方案，便于一次性回复。
>
> | 项 | 值 |
> |---|---|
> | 对接方 | cloudAgent（对话服务，`agent.aimachip.com` 侧） |
> | 平台方版本 | `releaseVersion=0.7.21`（实测，`http://192.168.1.234:8183/health`）；**2026-12-08 已升级 `0.7.23`（构建 `13f9ec5dc4cf`）** |
> | 对接身份 | `integrationId = 8eb3e53a-69de-4fbf-a726-dbafbb71ceb9`（`sfp_` label `to-other-client`） |
> | POC 客户 | `userId = ae3d7038-a197-4aed-8a8c-35c7fc4206ba`，`externalCustomerId = ca-user-*`（cloudAgent 按用户开通） |
> | 试点项目 | `CLOUDA = ea0336bb-0ad6-41c1-9418-af1aa30ec6eb`；`DEMO01 = 6864399b-34a3-4e00-ae4f-a487be2adbbc` |
> | 文档基线 | `v0.7.20`（文档站）→ 实测 `0.7.21` → **`v0.7.23`《对接步骤》已吸收** |
> | 日期 | 2026-12-07（提交）/ 2026-12-08（`v0.7.23` 收口） |

---

## ⚠️ 2026-12-08 收口：本单所有 P0/P1 均已被 `v0.7.23` 解决

> 下面 §2 的 P0/P1/P2 清单是 2026-12-07 提交时的历史快照，**不需要再逐项回复**。平台在 `v0.7.23`《对接步骤》里给出了做法，我方同日实盘复测通过。

| 原编号 | 现状 | 依据 |
|---|---|---|
| P0-1 执行定义 | ⛔ **作废**：原生 `analysis`/`code` 不再走。`start_task`/`get_task_intake`/`confirm_task_brief` 已从客户 MCP 面移除（`tools/list` 实测 58 项，三者均不在册） | v0.7.23 §2.4；我方 PR-13 删除整条原生链路 |
| P0-2 验收/裁决通道 | ✅ **解决**：`delivery-plans/{id}/accept`、`/feedback`、`/review-decision`、`/resume` 均可由项目所有者 `sfu_` 调用；实测 `accept` → `status=completed`、`acceptedAt` 落库 | 本单 §4 实测 + [契约备忘 §2.9](../sf-contract-notes.md) |
| P0-3 原生 analysis 秒失败 | ✅ **关闭**：平台确认不要调用；我方已删除 | [SF追问-原生analysis秒失败.md](../sf-contract-notes.md) |
| P1-1 三级取消 | ✅ 已明确：`runId`/`externalRunId` 按来源；`disposition` 语义；计划内运行 409 → 走计划级 | 已实现（`callCancel`/`describeCancelResult`） |
| P1-2 事件/通知 | ✅ 事件持久化；通知走 `wss /web/ws` 收件箱流（5 种 kind，仅作唤醒） | 已实现 `sf/inbox.ts` |
| P1-3 配额 | ✅ `maxConcurrentRuns=4`、`dailyRunLimit=200`（UTC 日界）；**计划内运行全部计入** | v0.7.23 §6；已实测 |
| P1-4 活跃密钥 | ✅ 已收敛为 `other-client-bootstrap` 一把 | 交接包签发记录 |
| P2-1 收件箱流 | ✅ 已握手验证；我方只维持 1 条连接，`4001` 停止重连 | 已实现 |
| P2-2 产物/固件 | ✅ 明确不提供签名直链；原生产物链路已随原生任务一并移除 | PR-13 |
| P2-3 版本差异 | ✅ 0.7.20→0.7.22→**0.7.23** 影响已吸收 | [对接步骤-我方版](../SF对接步骤-我方版.md) |
| P2-4 HIL | ⛔ 本期不涉及（原生链路已删除，HIL 属原生受控工作流） | — |

**结论**：本单可归档。当前主路径与实施状态见 [对接步骤-我方版](../SF对接步骤-我方版.md)；仅剩 4 条非阻塞建议（计划状态历史、通知带 `planId`、计划详情内联任务、REST/MCP 参数名统一）见 [计划模式对接需求 §3](SF计划模式对接需求.md)。

---

---

## 答复状态（2026-12-08 已收到平台答复，基线 `v0.7.22`）

> 说明：下文 §1「我方现状」是 2026-12-07 提交时的能力快照；其中原 `analysis/code`、固件、HIL 相关条目已于 2026-12-08 随 PR-13 删除（平台《对接步骤》明确不要调用原生 `start_task`），现只保留协作交付。
> **协作交付里 `plan`（交付计划）模式目前缺什么、需要平台配置什么**，已单独整理为 [SF计划模式对接需求.md](SF计划模式对接需求.md)（R1–R8，含勾选清单与验收步骤）。

| 编号 | 结论 | 落地动作 |
|---|---|---|
| P0-1 执行定义 | ✅ 已配置：`DEMO01` 的 `definitionId=8805b681-b9d0-4008-b23a-c2bb2f2aedcb`（`cloudagent-pilot-analysis` 1.0.0，`analysis`，executor=worker，完成规则需含「结论」「建议」） | 已作为 `SF_DEFAULT_DEFINITION_ID` 默认值路径；`code`/固件 profile 待我方给板型与构建配方 |
| P0-2 验收裁决 | 🟡 部分满足：**计划 `accept` / `feedback` 可用项目所有者 `sfu_ + issues:write`**（无需成员会话）；原生 `results/acceptance`、`delivery/decision` 仍只认成员会话 | 新增 `plan_accept` 动作；原生两种决定继续"待办 + 工作台入口" |
| P1-1 取消 | ✅ 已明确（`runId`/`externalRunId` 按来源；`cancelled`/`canceled`；`already_terminal` 200；计划内运行 409；reason 1–500 可见文本） | 已实现 disposition 解析、409 指引、reason 校验 |
| P1-2 事件/通知 | ✅ 事件持久保存、500/页；退化为轮询可行；通知走收件箱流（wss + ingress，已握手验证） | 已实现收件箱客户端与定向唤醒 |
| P1-3 配额 | ✅ `maxConcurrentRuns=4`、`dailyRunLimit=200`（UTC 日界）、token 项 null | 已映射两条 429 文案为可操作建议 |
| P1-4 密钥 | ✅ 只需保留 `other-client-bootstrap`；同名旧记录与 `cloudagent-poc` 已吊销 | 按 key ID 区分，无需轮换 |
| P2-1 收件箱流 | ✅ 已给地址/帧型/纪律 | 已实现（`SF_INBOX_ENABLED`） |
| P2-2 产物 | ✅ 不提供签名直链 | 继续后端鉴权代理 |
| P2-3 版本 | ✅ 0.7.20→0.7.22 变更已给 | 已更新契约备忘 |
| P2-4 HIL | ✅ 无 `hil:*` scope；`sfu_+issues:write` 可调；`bench.kind=esp32-bench-v1` | 已实现 bench 透传 |

**P0-3（已关闭）**：平台《对接步骤》明确“不要调用原生 analysis 的 `start_task`，那个入口会在一两秒内失败”；我方已**删除原生 analysis/code 调用逻辑**，生产统一协作交付。原实测证据保留在 [契约备忘 §2.7](../sf-contract-notes.md) 备查。
请答复：① `DEMO01` 是否支持原生 analysis；② 若支持，缺的是模型绑定/Worker Job 类型/专用执行器哪一项；③ 若不支持，请给一个支持原生 analysis 的项目供复测。
该问题已单独整理为可直接发送的追问单：[SF追问-原生analysis秒失败.md](../sf-contract-notes.md)。

---

## 0. 可直接复制的说明（发给人时用这段）

> 我方已完成 Software Factory 的接入实现与两轮实测（含一次真实 Agent 协作任务：产出提交 `d1306d1`，任务停在 `in_review`）。目前有三处能力边界需要贵方确认后才能继续推进到"可交付固件/可自动合入"：
> 1）试点项目的**执行定义 + 交付 profile** 尚未配置（`definitions=0`，`direct_task`/`code_delivery` 均 missing），原生 analysis/code 任务无法启动；
> 2）**验收与裁决**（`results/acceptance`、`delivery-plans/{id}/accept`、`delivery/decision`）只认客户成员会话，API key 无法完成合入；
> 3）试点工作区**配额全为 null**，且当前有 3 把活跃 `sfu_`，需确认额度与密钥处置。
> 详见下方 P0/P1 清单，逐项回复即可。

---

## 1. 背景与我方现状

cloudAgent 的对话链路：用户对话 → LLM 判断任务类型 → 生成需求简报（含澄清问题）→ 用户确认 → 派发执行 → 阶段与终态回传 → 成果（代码/固件）交付。

原执行器是 Studio（REST 派发 + WS 事件推送）。接入 SF 后我方已实现：

| 能力 | 状态 |
|---|---|
| 用户级自动开通（`/platform/provision`，`externalCustomerId = ca-user-<userId>`，幂等） | ✅ 已实现 |
| 工作区密钥密文入库 + 轮换 + 停用/启用（`rotateFromKeyId` / `disable` / `enable`） | ✅ 已实现 |
| 派发：`草稿 → brief/confirm → preflight → start`（原生 analysis/code） | ✅ 代码就绪，**受阻于 P0-1** |
| 派发：`草稿 → brief/confirm → PATCH assigneeAgentId`（协作交付，无需执行定义） | ✅ **已真实跑通** |
| 轮询：`GET /web/runs/{id}` + `events?since=seq`（原生）/ `GET /web/tasks/{id}` + `timeline`（协作） | ✅ 已实现 |
| 阶段生成（事件 / timeline → 前端阶段帧）、终态落库、结果取证（分支/提交/PR/合入状态） | ✅ 已实现 |
| 人工待办（`waiting_hil` / Spec 审批 / 合入评审 / 结果验收）识别与入口 | ✅ 已实现（部分动作受 P0-2 限制） |
| 三级取消（run / delivery-plan / workflow） | ✅ 已实现，字段按 OpenAPI 校对 |
| 产物下载（`/web/runs/{id}/artifacts` → 落盘 → 签名/鉴权代理） | ✅ 已实现（受阻于 P0-1 才没有真实 `.bin`） |

---

## 2. 待确认清单

> 每项格式：**问题 → 为什么需要 → 我方现状/证据 → 期望答复 → 若无法满足的降级方案**

### P0（阻塞，需要先答复）

#### P0-1 试点项目的执行定义与交付 profile

- **问题**：能否为 cloudAgent 的试点项目配置可用的执行定义（`definitionId`）与代码交付 profile？请告知**为哪个项目配置、参数与时间表**。
- **为什么需要**：原生 `analysis` / `code` 任务与固件产物都依赖它；没有它，我方只能跑"协作交付（指派 Agent）"。
- **我方现状/证据**（`GET /platform/provision/users/:id/readiness` 实测）：
  - `CLOUDA`：`definitions=0`，`direct_task=missing`、`code_delivery=missing`、`agent_trigger=missing`
  - `DEMO01`：`definitions=0`，`direct_task=missing`、`code_delivery=missing`，**`agent_trigger=configured`**（3 个 Agent 在线）
  - 用占位 `definitionId` 调 `GET /web/tasks/{id}/preflight` 返回 **404 `task definition not found`**（文档写的是 400 `valid definitionId and optional agentId required`，实测不同）
- **期望答复**：填下表

| 参数 | 期望值 | 平台方填写 |
|---|---|---|
| 目标项目（projectKey / projectId） | 建议 `DEMO01`（已有 3 Agent 与仓库） | |
| `definitionId` | UUID | |
| 用途 | `analysis` / `code` | |
| 仓库与默认分支 | 如 `u-clouda-ae3d70/sf-demo01-<id>` / `main` | |
| 镜像 | | |
| executor | `worker` / `pipeline` | |
| 验收规则 / completion 规则 | | |
| 资源策略（CPU/内存/超时） | | |
| 生效时间 | | |

- **降级方案**：维持 `SF_RESULT_MODE=collab`（已跑通）。代价：交付物只有"代码提交 + 分支/PR 链接"，**没有 `.bin` 固件**，也就无法进入"固件交付"场景。

#### P0-2 验收与裁决是否有 API key 通道 / 能否放开

- **问题**：`results/acceptance`、`delivery-plans/{id}/accept`、`delivery/decision` 是否可对"项目所有者 `sfu_` + `issues:write`"开放？或在模板层允许"项目所有者 API key 直接合入独立工作项"？
- **为什么需要**：这决定 cloudAgent 能否**自动**推进到"已合入/已验收"，而不是让用户去控制台点。
- **我方现状/证据**（逐条实测，2026-12-07）：
  - `POST /web/tasks/{id}/git-delivery/accept`（项目所有者 `sfu_`）→ **409** `当前项目工厂模板要求通过交付计划完成独立代码审查后再合入主干，请在项目讨论中发起交付计划。`
  - `POST /web/delivery-plans`（`sfu_`）→ 200 `proposed`；`POST .../start`（`sfu_`）→ 200 `active`；`POST .../cancel`（`sfu_`）→ 200 `cancelled`
  - OpenAPI 明文：`delivery/decision` = *session cookie only*；`results/acceptance` = *customer session cookie only；API keys cannot accept*；`delivery-plans/{id}/accept` = *Only the customer can complete*
- **期望答复**（三选一或组合）：
  1. 放开 `sfu_` 调 `results/acceptance` 与 `delivery-plans/{id}/accept`（推荐：可审计、可幂等）；
  2. 模板允许"项目所有者 API key 直接合入独立工作项"（`git-delivery/accept` 不再 409）；
  3. 明确"合入必须人工"，我方按待办展示 + 平台深链（当前降级）。
- **降级方案**：任务停在 `merge_review` 待办，用户到控制台完成；cloudAgent 不承诺"自动合入/自动验收"。

### P1（影响体验与容量，建议本期答复）

#### P1-1 三级取消的命名空间与终态

- **问题**：
  1. `POST /web/runs/{id}/cancel` 的 `id` 是 `runId` 还是指派响应的 `externalRunId`？
  2. 取消后 run/workflow 的终态枚举（`cancelled` / `canceled`？）与是否补发 `run_finished` 事件？
  3. 取消已终态对象的返回码（幂等 200 还是 409）？
- **为什么需要**：我方在 `sf_task_links` 里同时保存了 `run_id` 与 `external_run_id`，需要知道用哪个；终态枚举用于状态映射与去重。
- **我方现状**：已按 OpenAPI 实现三个取消端点（`runs/{id}/cancel` 可选 `reason`；`delivery-plans/{id}/cancel` 无 body；`tasks/{id}/delivery/cancel` 必填 `workflowId/generation/revision/reason`），并做了"取消层级默认 run、整条计划需二次确认"的保守设计。

#### P1-2 事件保留、轮询限流与 Webhook

- **问题**：
  1. `GET /web/runs/{id}/events` 的事件保留天数？
  2. 轮询限流阈值（每分钟请求数）？是否支持条件请求/长轮询？
  3. `/web/notification-webhook` 能否用 `sfu_` 配置（目前 OpenAPI 标注需成员会话）？
- **为什么需要**：真实运行 1–3 分钟，我方 5–10s 轮询；必要时靠 `delivery` 对账兜底。若保留期短，需要调整补拉策略。
- **我方现状**：poller 单飞 + 每轮最多 50 条 + 并发 4 + 抖动；终态后从 `0` 补拉并按 `(runId, seq)` 去重。

#### P1-3 配额

- **问题**：试点工作区能否配置额度？请告知 `maxConcurrentRuns`、`dailyRunLimit`、`dailyTokenLimit`、`monthlyTokenLimit`。
- **我方现状**：`GET /platform/provision/users/:id/quota` 返回**全 null**（未配置），我方无法做本地排队阈值，只能被动接 429。
- **期望答复**：建议值或"按默认不限额"确认。

#### P1-4 活跃密钥核对与轮换流程

- **问题**：`GET /platform/provision/users/:id/api-keys` 显示该客户有 **3 把活跃 `sfu_`**（`sfu_G7Kh-cbB…`、`sfu_dojHnMri…`、`sfu_21InFFbg…`），但签发记录只登记 1 把（`other-client-bootstrap`）。请确认另外两把是否为历史遗留、可否吊销。
- **为什么需要**：密钥最小化；且我方按"每用户 1 把 + 原子轮换"设计，多余密钥会干扰排障与审计。
- **降级方案**：我方只使用登记在册的那把，其余保持不变（但仍在活跃列表里）。

### P2（后续/二期，可先回复"已知悉"）

#### P2-1 `/web/ws` 正式通道

- 正式 `wss://` 基址、Origin 策略、帧型稳定性；能否替代轮询（我方目前不依赖）。

#### P2-2 产物下载方式

- 固件 `.bin` 能否提供**短期签名直链**（浏览器可直接下载）？否则我方需落盘代理（已实现，单文件上限 200MB）。

#### P2-3 版本差异

- 交接包与文档站基线为 `v0.7.20`，生产实测 `0.7.21`。请提供 `0.7.20 → 0.7.21` 的**对接方影响说明**（新增/变更的字段、状态码、权限）。

#### P2-4 HIL 设备与 bench

- `hil/start` 的 `case.bench` 结构、可申请板型与排期；`hil:*` 权限如何授予 `sfu_`（当前 scope 列表里没有 `hil:*`）。

---

## 3. 我方已确认的契约（供交叉核对，无需回复）

| 项 | 我方核实结果 |
|---|---|
| 取消端点 | `POST /web/runs/{id}/cancel`（可选 `reason` 1–500）、`POST /web/delivery-plans/{id}/cancel`（无 body）、`POST /web/tasks/{id}/delivery/cancel`（必填 `workflowId/generation≥1/revision≥0/reason`）、运维侧 `POST /platform/runs/{id}/cancel` |
| 状态枚举 | Run：`queued/scheduled/running/completed/failed/cancelled/timeout`；交付计划：`proposed/active/completed/cancelled`；外部运行：`pending/running/success/failed/canceled`；Agent 计划：`running/waiting_input/blocked/completed/accepted/cancelled` |
| `PATCH /web/tasks/{id}` | 支持 `assigneeAgentId`（nullable）、`statusKey`（自由字符串）、`priority`、`parentId`、`labelIds` |
| readiness 响应 | `{userId, factoryId, generatedAt, externalChecksPerformed, projects:[{projectId, projectKey, projectName, archived, capabilities, definitions, agents, delivery}]}` |
| 任务详情 | `{id, identifier, brief:{title,revision}, statusKey, assigneeAgent, git{…}, definition, runCount, latestRun, …}`；`/runs` 可能为空，外部运行看 `latestRun` / `results.externalRuns` |
| OpenAPI | 已拉取运行时不落盘版本：256 条路径（`docs/sf-openapi-0.7.21.json`，我方内部留档） |

---

## 4. 我方已完成的两轮实测（可作为贵方验收参考）

| 轮次 | 内容 | 结果 |
|---|---|---|
| 只读联调 | `/health`、`api-keys`、`quota`、`templates`、`projects`、`agents`、`readiness` | 全部 200；确认 `definitions=0`、`agent_trigger=configured`、quota 全 null |
| 草稿链路 | `POST /web/tasks` → `intake` → `brief/confirm` → `preflight` | 草稿与 brief 成功（`revision=2`）；`preflight` 404 `task definition not found` |
| 真实协作任务 | `PATCH assigneeAgentId` → 指派"全栈研发工程师" | `in_progress`（09:13）→ 产出提交 `d1306d1`（09:14:11）→ `in_review`（09:14:14），`latestRun.status=completed` |
| 合入尝试 | `git-delivery/accept`；建计划/启动/取消计划 | 合入 409（模板门禁）；计划 create/start/cancel 均 200 |
| 残留 | `DEMO01-3`（草稿）、`DEMO01-4`（in_review）；联调计划 `7fe6e87e…` 已 cancel | 需贵方或我方在控制台删除，请告知是否保留作为验收样例 |

---

## 5. 安全与合规确认

| 项 | 我方做法 | 需贵方确认 |
|---|---|---|
| 密钥 | `sfp_`/入口令牌只读文件；`sfu_` AES-256-GCM 密文入库；接口只返回前缀 | 轮换 `SF_MACHINE_PROVISION_INGRESS_TOKEN` 的通知机制 |
| 日志 | 请求体脱敏后落交互日志（保留 7 天，可调） | 与贵方数据治理条款是否有冲突 |
| 数据 | 需求正文会进入 SF 任务 brief | 数据处理方、存储地域、留存与删除流程 |
| 网络 | 当前走内网 `http://192.168.1.234:8183`；生产建议 HTTPS 域名 | 正式 HTTPS 基址与路由放行清单 |

---

## 6. 回复模板（复制填写）

```text
【P0-1】目标项目：____  definitionId：____  purpose：____  仓库/分支：____  镜像：____  executor：____  验收规则：____  生效时间：____
【P0-2】选择：①开放 sfu_ 调 acceptance/accept ②模板允许独立合入 ③维持人工合入（我方按待办展示）
【P1-1】runs/{id}/cancel 使用：runId / externalRunId；取消终态枚举：____；取消终态对象返回：____
【P1-2】事件保留：____ 天；轮询限流：____ rpm；webhook 可由 sfu_ 配置：是/否
【P1-3】配额：maxConcurrentRuns=____ dailyRunLimit=____ dailyTokenLimit=____ monthlyTokenLimit=____
【P1-4】另外两把 sfu_：可吊销 / 需保留（原因：____）
【P2-1】wss 正式基址：____ Origin 策略：____
【P2-2】产物签名直链：支持 / 不支持
【P2-3】0.7.20→0.7.21 对接方影响：____
【P2-4】HIL bench 结构/板型/权限：____
【其他】残留联调任务处置：保留 / 删除
```

---

## 附录 A · 本次实测用到的非秘密标识

| 项 | 值 |
|---|---|
| 控制面 | `http://192.168.1.234:8183`（我方实测可用；外部 HTTPS 入口 `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run` 按交接包记录已实测可登录，我方未复测） |
| `releaseVersion` | `0.7.21` |
| POC 客户 | `ae3d7038-a197-4aed-8a8c-35c7fc4206ba`（`ca-poc-20261207a`） |
| 项目 | `CLOUDA` `ea0336bb-0ad6-41c1-9418-af1aa30ec6eb`；`DEMO01` `6864399b-34a3-4e00-ae4f-a487be2adbbc` |
| Agent | 项目协调总控 `d8ade1ae-a26b-4e77-b576-29a845da86a1`；全栈研发工程师 `71130994-3b74-475a-815a-a73f507d0654`；独立代码审查员 `a731851c-3fde-453e-afb9-2aa714fb5559` |
| 联调任务 | `DEMO01-3` `22bb952e-0e0f-4dc2-921c-5bd5b5ca89fe`（草稿）；`DEMO01-4` `6107b56e-a1e5-4d5c-bb57-c882ca297fef`（in_review，提交 `d1306d1`，分支 `sf/issues/demo01-4/head`） |
| 联调计划 | `7fe6e87e-a489-4965-9d3b-23b2ebfeac3b`（已 cancelled） |

> 本文不含任何密钥明文、密码或令牌值。
