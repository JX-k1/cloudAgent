---
name: software-factory-platform
description: 用 HTTP 或 MCP 驱动 software-factory 平台：从认证选项目、提出需求、长轮询跟进、中途拍板/停止、真机 HIL、获取产物公网链接，到验收发布与持续追加，覆盖实时契约入口与必守护栏。
---

# software-factory 平台使用 （HTTP + MCP 双通道视图）

由 `https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api` 的实时契约生成（契约版本 `0.7.26`）。当前选定项目：`CLOUDA`（cloudAgent-1） · UUID `00518e0e-eb06-4e1f-8109-7b545da1f20d`（项目级请求头 `x-project-id` / 参数 `projectId` 传项目 UUID，而非项目键）。

## 1. 认证、项目选择与最小调用

- 浏览器会话：`POST https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api/web/auth/login`，随后自动携带 `sf_member_session` HttpOnly Cookie。
- 脚本与 Agent：在工作区 API 密钥页创建 `sfu_` 密钥，发送 `Authorization: Bearer <key>`（也兼容 `x-api-key`）。
- 多项目工作区选定项目：HTTP 用 `x-project-id: <project-uuid>`，`tools/call` 也可在参数中传 `projectId`；跨项目工具无需选定，项目级缺失时返回 JSON-RPC `-32602`。
- 装载工作区事实：`GET https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api/web/bootstrap`。

最小 MCP `tools/call` 示例：
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "list_projects",
    "arguments": {}
  }
}
```

## 2. 必守规则与常见陷阱

- **需求入口三选一**：多步骤研发交付用交付计划（建草案 → `start` 启动）；轻量单件用独立工作项（不建计划）；直接与总指挥沟通发项目讨论消息（`post_room_message` 禁用 `@Agent`）。
- **编号与项目键**：工作项统一编号为 `T-<n>`（查询兼容历史 `<KEY>-<n>` 与 UUID）；新建项目时 `key` 可省略，平台默认自动分配 `P1`/`P2`…。
- **计划状态与验收门禁**：总指挥拆解任务或处理反馈期间，计划保持 `active`（不再误标 `blocked`）；仅当 `status="active"` 且 `displayStatus="ready"` 时才可验收（`accept`）；真正进入 `blocked` 时检查 `blockedReason` 与 `pendingQuestions`。
- **长轮询与通知**：跟进运行优先传 `view="compact"` 与 `waitSeconds<=25`、`waitFor="status_change"`，禁止高频空轮询；收件箱按 `high`/`normal`/`low` 分级并默认仅推行动型通知（~200 字预览，查全文走时间线或讨论游标）。
- **停止阶梯**：计划内运行调用单次运行取消（`cancel_run` / `POST /web/runs/{id}/cancel`）会返回 `409`，必须改用计划级取消；原生交付阶段用 `POST /web/tasks/{id}/delivery/cancel`。
- **产物与公网链接**：获取计划交付产物优先查全计划产物清单（`list_delivery_plan_artifacts` 或 `get_delivery_plan`），直接拿到主件标记、SHA-256 与已发布时的官方 `publicUrl`。

## 3. 接入主路径（12 步）

按第 1 步到第 12 步的顺序推进；以下入口均来自当前部署实时发布的契约。

### 1. 取得凭据 —— 会话 Cookie 或 sfu_ 密钥
- `POST /web/auth/login` — 邮箱密码登录并建立会话 Cookie
- `POST /web/api-keys`（明文密钥仅创建时返回一次） — 创建 sfu_ 工作区 API 密钥

### 2. 选定项目并装载事实 —— 多项目工作区必须显式选定
- `GET /web/projects` — 列出可访问项目及项目 UUID
- `GET /web/bootstrap` — 一次性装载成员、项目、字典、Agent 等工作区事实
- MCP `list_projects`（includeArchived=true 含已归档项目） — 列出可访问项目与 UUID（无需 x-project-id）

### 3. 建项目 / 初始化工厂团队 —— 开户自带的默认项目或新建
- `POST /web/projects`（key 可省略（默认 P1/P2…）· Idempotency-Key 头） — 创建新项目并自动初始化团队与讨论区
- MCP `create_project`（key 可省略（默认 P1/P2…）· 需 requestId） — 新建项目并同事务物化工厂团队与讨论区
- MCP `initialize_project`（bundleTemplate 选工厂模板） — 幂等初始化既有项目的团队与讨论区
- MCP `list_factory_bundle_templates`（含 fast-delivery 轻量档） — 列出内置与自定义工厂模板
- MCP `list_workspace_environments` — 查看可用标准镜像、能力档位与在线硬件池

### 4. （可选）从存量代码起家 —— 外部 Git 仓库或官方模板
- `GET /web/catalog/repositories` — 浏览官方公开代码模板仓库
- `POST /web/projects/{id}/git/import`（仅未演进的初始仓库） — 向未改动初始仓库受控导入外部 HTTPS Git 仓
- MCP `search_catalog_repos` — 检索官方公开代码模板仓库
- MCP `inspect_catalog_repo` — 查看官方代码模板的目录与源码
- MCP `import_project_git_repository` — 向未改动的初始项目仓受控导入外部 HTTPS Git 仓库

### 5. 提出需求 —— 结构化交付 / 轻量单件 / 直接对话，三选一
- `POST /web/delivery-plans` — 创建待确认的交付计划草案（proposed）
- `POST /web/tasks`（start=true 可直接开跑） — 创建独立工作项（支持按档位直接开跑）
- `GET /web/projects/{id}/room` — 获取项目讨论主会话 ID（用于发消息给总指挥）
- `POST /web/tasks/{id}/comments`（@Agent 触发协作运行） — 在工作项或项目讨论中发表消息
- MCP `create_delivery_plan` — 创建待确认的交付计划草案（proposed）
- MCP `create_issue`（轻量单件，不建多阶段计划） — 创建独立工作项草稿（不建多阶段计划）
- MCP `post_room_message`（普通消息自动派给项目总指挥，禁用 @Agent） — 向项目讨论发送消息，自动派给总指挥
- MCP `comment_issue`（@Agent 可触发协作运行） — 在工作项下评论，可 @Agent 触发协作运行

### 6. 启动 —— 计划开工、工作项开跑
- `POST /web/delivery-plans/{id}/start` — 确认并启动待执行的交付计划
- `POST /web/tasks/{id}/start` — 启动已确认的分析任务或原生代码交付
- MCP `transition_delivery_plan`（action="start"） — 启动计划并自动派发总指挥拆解或直接开跑

### 7. 跟进进度与通知 —— 长轮询、计划状态与收件箱分级通知
- `GET /web/runs/{id}`（?view=compact&eventLimit=0） — 读取单次运行状态与摘要
- `GET /web/runs/{id}/events`（?since=<序号> 增量拉取） — 按序号增量拉取运行事件流
- `GET /web/runs` — 分页查看项目内部与外部运行历史
- `GET /web/queue` — 查看排队等待或定时待触发的运行队列
- `GET /web/delivery-plans` — 列出当前项目的全部交付计划与进度
- `GET /web/delivery-plans/{id}`（看 displayStatus / blockedReason / artifacts） — 读取单个计划进度、状态与汇总产物
- `GET /web/tasks`（?plan=<planId> 按 plan_position 升序） — 按状态、计划或关键词筛选工作项（T-<n>）
- `GET /web/notifications`（按 high/normal/low 分级，~200 字预览） — 查询收件箱通知与未读计数
- MCP `get_run`（view="compact" · waitSeconds≤25 · waitFor="status_change"） — 读取单次运行状态与进度，支持长轮询等待
- MCP `get_delivery_plan`（看 displayStatus / blockedReason / artifacts） — 查看计划实时状态、子任务进度、总指挥运行与产物
- MCP `list_delivery_plans` — 列出当前项目的全部交付计划与进度
- MCP `list_issues`（planId 按 plan_position 升序过滤计划内任务） — 查询项目任务列表（统一编号 T-<n>）
- MCP `list_notifications`（按 high/normal/low 分级，~200 字预览） — 读取收件箱行动型通知与未读计数

### 8. 中途介入：拍板与停止 —— 审查、团队变更、返工、停止与恢复
- `POST /web/delivery-plans/{id}/review-decision` — 提交待裁决审查事项的拍板结论
- `POST /web/projects/{id}/team-mutations/{mutationId}/approve` — 批准总指挥的团队与环境变更提案
- `POST /web/delivery-plans/{id}/feedback` — 提交计划返工意见并派发总指挥追加修复任务
- `POST /web/delivery-plans/{id}/resume` — 恢复中断的协调器或受阻交付计划
- MCP `submit_plan_review_decision` — 提交待裁决审查项的拍板结论并恢复修复
- MCP `list_pending_team_mutations` — 查看总指挥发起的待确认团队/环境变更提案
- MCP `decide_team_mutation` — 批准或驳回团队与运行环境变更提案
- MCP `submit_delivery_plan_feedback` — 提交计划返工/修改意见并派发总指挥追加任务

**停止**
- `POST /web/runs/{id}/cancel`（计划内运行返回 409） — 请求停止直接任务运行（非计划内）
- `POST /web/delivery-plans/{id}/cancel` — 取消整条交付计划并停止在途任务
- `POST /web/tasks/{id}/delivery/cancel`（停止正在运行的交付阶段（MCP 无等价工具）） — 取消正在运行的原生代码交付阶段
- `GET /web/runs/{id}/control`（查停止权限、取消请求与资源释放） — 查看停止权限、取消状态与资源释放
- `POST /web/projects/{id}/archive` — 归档项目并原子取消全部在途工作
- MCP `cancel_run`（计划内运行返回 409，改用 action="cancel"） — 停止独立任务运行（仅非计划内运行）
- MCP `transition_delivery_plan`（action="cancel" —— 计划级停止） — 取消整条交付计划并停止在途任务
- MCP `archive_project` — 归档项目并原子取消该项目全部在途工作

### 9. 真机硬件验证（HIL） —— 仅固件工厂，授权之后才动硬件
- `POST /web/delivery-plans/{id}/authorize-hil` — 显式授权计划执行真机 HIL 验证（支持预授权）
- `GET /web/delivery-plans/{id}/hil` — 查看计划内 HIL 候选成果与运行记录
- `GET /web/tasks/{id}/hil` — 查看单个任务的 HIL 资格与分步证据
- `POST /web/tasks/{id}/hil/start` — 发起受控 ESP32 硬件验证（HIL）运行
- MCP `transition_delivery_plan`（action="authorize_hil"） — 显式授权计划执行真机 HIL 烧录与验证
- MCP `get_delivery_plan_hil` — 查看计划内已通过审查的 HIL 候选与运行记录
- MCP `get_task_hil` — 查看单个任务的 HIL 资格与受控验证记录
- MCP `start_task_hil` — 对通过审查的成果发起受控真机 HIL 验证

### 10. 读取成果 —— 源码、产物（含公网链接）、时间线与证据
- `GET /web/tasks/{id}/results` — 读取工作项当前及历史交付成果
- `GET /web/tasks/{id}/timeline` — 读取工作项完整时间线与附件
- `GET /web/delivery-plans/{id}/delivery`（含主件产物与公网 publicUrl） — 读取计划各任务交付成果、时间线与产物链接
- `GET /web/projects/{id}/artifacts` — 列出项目内已验证的原生交付产物
- `GET /web/projects/{id}/git/tree` — 列出受管 Git 仓指定分支与目录的文件
- `GET /web/projects/{id}/git/compare`（?base=main&head=<sha>） — 对比两个分支或提交的变更与 Unified Diff
- MCP `get_issue_results` — 读取工作项分析报告、变更摘要与验收状态
- MCP `get_issue_timeline` — 读取工作项完整时间线（讨论/运行/审查/HIL/附件）
- MCP `list_delivery_plan_artifacts`（含主件标记、SHA-256 与官方 publicUrl） — 一次拉取全计划外部产物清单、校验和与公网链接
- MCP `get_issue_artifact` — 读取单个附件或外部产物内容（上限 4 MiB）
- MCP `list_project_repo_files` — 列出项目受管 Git 仓指定路径下的文件
- MCP `read_project_repo_file` — 读取项目受管 Git 仓单个源码文件
- MCP `compare_project_repo_commits` — 对比项目 Git 仓两个分支/提交的 Diff

### 11. 验收与发布 —— 确认交付、合入主干、打版本
- `POST /web/delivery-plans/{id}/accept` — 验收 displayStatus="ready" 的交付计划
- `POST /web/tasks/{id}/results/acceptance` — 确认独立工作项当前成果验收通过
- `POST /web/tasks/{id}/git-delivery/accept` — 将独立工作项代码提交验收并合入主干
- `POST /web/projects/{id}/releases`（需项目所有者，固件工厂校验 HIL 门禁） — 基于主干创建正式发布版本与 Git Tag
- `GET /web/projects/{id}/releases` — 列出已发布正式版本、源码归档与固件清单
- MCP `transition_delivery_plan`（action="accept"） — 验收 displayStatus="ready" 的交付计划
- MCP `accept_issue_git_delivery` — 验收独立工作项的代码提交并合入主干
- MCP `create_project_release` — 基于主干创建不可变正式版本与 Git Tag
- MCP `list_project_releases` — 列出项目已发布的正式版本、归档与固件清单

### 12. 追加修改、回退与恢复 —— 同一项目持续演进
- `POST /web/delivery-plans/{id}/feedback`（对已完成计划自动重开） — 对已验收计划提交追加修改意见并自动重开
- `POST /web/tasks/{id}/feedback` — 保存独立任务反馈并启动下一轮续跑
- `POST /web/projects/{id}/git/revert` — 对主干指定提交生成受控反向回退提交
- `POST /web/projects/{id}/unarchive` — 将已归档项目恢复为活动状态
- MCP `submit_delivery_plan_feedback`（对已完成计划自动重开） — 对已验收计划追加修改意见并自动重开
- MCP `continue_issue` — 基于独立工作项上次运行附带反馈续跑
- MCP `revert_project_git_merge` — 对默认主干的提交或合并提交执行受控回退
- MCP `unarchive_project` — 将已归档项目恢复为活动状态

## 4. MCP 调用规范

- 入口：`POST https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api/web/mcp`，JSON-RPC 2.0。
- 生命周期：`initialize` → `notifications/initialized` → `tools/list` / `tools/call`。
- 当前部署经 `tools/list` 发布 59 项工具。
- 所有工具 `inputSchema` 为 `additionalProperties: false`，多余参数返回 `result.isError: true`。
- 写工具必须带稳定 `requestId`（1–200 字符）；幂等键为「项目 + 成员 + 工具 + requestId」，同键重放返回首次结果。

## 5. 完整契约

- `GET https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api/web/openapi.json`：全部 177 个客户面操作与字段 schema。
- `GET https://soft--lumincc-north-multi-v1--7jgxq8y8tx2h.code.run/api/web/mcp-info`：会话侧读取本项目的工具目录与调用参数。
