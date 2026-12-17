> **状态（2026-12-09 更新）**：Studio/OmniHIL 链路已弃用并**删除**（代码、`/api/v1` 路由、`sites` 表、WS 执行器网关、灰度开关一并移除）。本文保留为当时的架构/实现记录；文中所有 `studio|omnihil|sites|EXECUTOR_BACKEND|SF_ROLLOUT_*` 均为历史描述，现实现只剩 SF。

# SF 执行后端接入 · 实现方案（代码级）

> 上游文档：[执行器替换与SF平台接入方案.md](执行器替换与SF平台接入方案.md)（架构/差距/分期）。本文是**编码蓝图**：目录、接口、SQL、函数骨架、插入点、测试与 PR 拆分。架构决策不在此重复。
> 运维上线：见 [SF上线运维手册.md](../SF上线运维手册.md)。平台方确认但文档未收录的契约：见 [sf-contract-notes.md](../sf-contract-notes.md)。对接步骤对照：见 [SF对接步骤-我方版.md](../SF对接步骤-我方版.md)。
>
> ⚠️ **现状（2026-12-08，PR-14 之后，平台 `v0.7.23`）**：原生 analysis/code 调用链已整体删除（平台已把 `start_task`/`get_task_intake`/`confirm_task_brief` 移出客户 MCP 面）。当前只实现**协作交付**，且**默认走交付计划 `plan`**（总指挥拆解 → 实施 → 独立审查 → 平台自动合流主干 → 我方 `accept`），保留轻量直指派 `assign`。下文 E1–E14 里涉及 `preflight`/`start`/`run events`/`workflow delivery`/固件下载的设计、以及 §8/§9/§10 里"草稿 → brief/confirm → PATCH"的旧时序**仅作历史存档**，代码中不再存在；以 PR-14 行的描述与 [SF对接步骤-我方版.md](../SF对接步骤-我方版.md) 为准。
> 仓库约束：ESM + TS `strict` + `tsx` 运行；DB 迁移走 `src/db/connection.ts` 的 `SCHEMA`/`MIGRATIONS`；日志 `createChildLogger`；路由 `express.Router`。

---

## 0. 不变量（实现期硬约束）

1. **默认关闭**：`SF_ENABLED=0` 时新增代码路径零执行（连 import 都不触发网络）。
2. **前端零改动也能跑**：只使用既有 SSE 帧 `task / phase / task_completed / task_failed / task_timeout`；`action_required` 是可选增量。
3. **不改 `src/ws/server.ts` 的 Studio 语义**：只新增两个导出函数（暂停/恢复任务超时），不碰事件解析。
4. **不动 `productJsonFlow.ts`**：本地固件链保底。
5. **用户侧永不自动取消**：`SF_USER_SIDE_AUTO_CANCEL` 只允许 `false`（代码里直接 `throw` 拒绝 true）。
6. **密钥只以密文入库**；任何日志/交互记录不得出现 `sfu_`/`sfp_`/ingress token 明文。

---

## 0.1 实现进度（截至 2026-12-07）

| PR | 状态 | 交付物 |
|---|---|---|
| PR-1 地基 | ✅ 已落地并验证 | `src/config.ts`（`loadConfig().sf` + `validateSfConfig`）、`src/types.ts`（`SfConfig`/`TaskRow.executor`）、`src/executors/types.ts`、`src/executors/sf/secrets.ts`、`src/db/{executorBackends,sfBindings,sfTaskLinks}.ts`、`connection.ts` 3 表 + `tasks` 3 列 + `interaction_logs.channel` 枚举、`db/index.ts` 导出、`.env.example`；**已在本地 MySQL 实测 7 条迁移全部生效、DAO 往返与 `claimSfPoll` 互斥语义通过、测试数据已清理** |
| PR-2 客户端 | ✅ 已落地并验证 | `src/executors/sf/{client,errors}.ts`、`tests/sf-client.test.ts`（18 例）、`scripts/sf-probe.ts`、`npm run sf:probe`；**实测联通控制面**：`GET /health` → `releaseVersion=0.7.21` |
| PR-3 绑定 | ✅ 已落地并验证 | `src/executors/sf/{backend,provision}.ts`、`src/server/routes/sfAdmin.ts`（13 条路由，挂在 `/api/admin/sf`）、`frontend` 管理页 `/admin/sf-bindings`（路由 + 导航 + `sfAdminApi`）；**用 mock fetch + 真实 MySQL 实测**：首开 201 → 绑定加密入库 → 二次调用零请求 → 轮换 → 停用后派发抛可读错误 → 重放(200+apiKey:null)自动补发 → `publicBackend` 无密钥材料；前端 `vue-tsc` 全绿（68 个 .vue） |
| PR-4 派发 | ✅ 已落地并验证 | `src/executors/{types,registry,dispatch}.ts`、`studio/provider.ts`、`sf/{provider,mapping,leads}.ts`、`chat.ts` 派发点改造（`startRemoteTask` + 后端分流，Studio 行为等价）；`tests/sf-mapping.test.ts`（13 例：brief 四字段/截断/事件→阶段/workflow→状态/结果分级/分流与分桶稳定性） |
| PR-5 轮询 | ✅ 已落地并验证 | `sf/poller.ts`（单飞 tick、`claimSfPoll` 互斥、run 状态优先+事件补拉、delivery 对账与 pending_action、产物抓取、`pollSfLinkOnce` 手动同步）、`ws/server.ts` 新增 `persistTaskTerminal/pauseTaskTimeout/resumeTaskTimeout`、`index.ts` 装配与关闭、`timeoutOrphan/StaleTasks` 排除 `executor='sf'`；**用 mock fetch + 真实 MySQL 实测**：run=completed → 事件补拉 → `tasks.status=completed`、`result` 为事件摘要、`event_seq` 持久化、二次轮询拒绝、数据清理 0 |
| PR-6 产物 | ✅ 已落地并验证（基础版） | `sf/artifacts.ts`（列产物→下载→落盘→sha256→`firmware_link`→`meta.json`）、`client.sfDownload`（二进制下载，不进 JSON 解析）、`routes/sfArtifacts.ts`（`/api/software/sf/:taskId/:file`，登录+任务归属+防穿越）、`data/software/sf/<taskId>/`；产物>200MB 跳过落盘并留说明 |
| PR-7 取消 | ✅ 已落地并验证 | `sf/actions.ts`（HIL 启动/计划 resume+裁决/转交/去平台确认/立即同步）、`tasks.ts` 新增 `POST /api/tasks/:taskId/action`、`admin.ts` kill 按 `executor` 分流（SF 默认转交 lead，`force` 才按层级 cancel）、`chat.ts` 停止意图分支（`services/stopIntent.ts`，规则匹配不花 token）、`tests/sf-stop-intent.test.ts`（含 “取消订单接口怎么设计” 反例） |
| PR-8 灰度/前端 | ✅ 大部分完成 | `pushFrameToStream` + poller 发 `action_required` 可选帧；前端 `ChatFrame.action_required` 折成“等待人工”阶段（复用任务卡，零组件改动）；管理台任务列表新增“后端 / 待人工”列 + 二段式强制终止；百分比灰度在 `resolveExecutorKind`；**待做**：影子对账脚本、指标看板 |
| PR-9 协作交付（collab） | ✅ 已落地并**端到端实测** | 新增 `SF_RESULT_MODE=collab` 派发模式：**草稿 → brief/confirm → `PATCH assigneeAgentId`**，不需要 `definitionId`；`sf/provider.ts` 增加 `dispatchCollab/resolveCollabAgent`（工程角色优先，缓存到 `project_map.impl_agent_id`）；`sf/poller.ts` 增加 `pollCollab`（statusKey → 本地状态、timeline → 阶段、results/latestRun/git → 结果取证、`external_run_id ← latestRun.id`）；`mapping.ts` 增加 `mapCollabStatus/mapTimelineToPhases` 与结果里的“提交”行。**真实运行**：DEMO01-4 → `in_progress → in_review`，产出提交 `d1306d1`（分支 `sf/issues/demo01-4/head`），我方状态落为 `running + merge_review` 待办 |
| PR-10 联调修正（链路顺序等） | ✅ 已修 | ① `chat.ts` 改为**先建 tasks 行再派发**（`sf_task_links` 有指向 tasks 的外键，原顺序会让映射写不进去、poller 永远看不到任务）；② 新增 `updateTaskExternalId` 回填远端标识；③ 派发失败时把预建任务置 failed（留痕而不是静默消失） |
| PR-11 对齐 0.7.22（平台答复） | ✅ 已落地 | ① `plan_accept` 动作（项目所有者 `sfu_` 可验收计划）；② `cancel` 增加 disposition 解析（`already_terminal`/`requested`）、409 指引（计划统管）、reason 本地校验（1–500 可见文本、拒绝控制字符）；③ 配额 429 两条固定文案映射 + `isQuotaError`；④ HIL 支持 `bench{kind:esp32-bench-v1,...}` 透传；⑤ **新增收件箱通知流客户端** `sf/inbox.ts`（wss + sfp_ + ingress，`hello.stream=inbox` 校验、`eventId` 去重、按 `externalCustomerId` 定向唤醒 `pollUserOnce`）；⑥ 失败原因取证 `composeRunFailureReason`（outputSummary → lastCheck.missing → delivery.reason）；⑦ 配置新增 `SF_INBOX_ENABLED`/`SF_INBOX_WS`。测试 356/356 |
| PR-12 对齐《对接步骤》（2026-12-08） | ✅ 已落地 | ① `SF_BASE` 默认改公网 HTTPS（内网仅排障）；② 新增 `SF_ALLOW_NATIVE_ANALYSIS`（默认 0）：原生 analysis/code 派发默认关闭并给出平台原话级的可读原因；③ 新增 `SF_COLLAB_FLOW=assign|plan` 与 **计划模式**（草稿→brief→建计划→`/start`→按计划状态轮询→`ready` 挂 `plan_ready` 待办→`plan_accept`），`mapPlanStatus`/`deriveCriteria` 纯函数 + 单测；④ 收件箱补 **close 4001 停止重连**；⑤ 新增 `plan feedback 缺协调员` 的 409 文案映射；⑥ 新增 [SF对接步骤-我方版.md](../SF对接步骤-我方版.md)（平台步骤 ↔ 我方实现对照）。测试 367/367 |
| PR-13 **删除原生 analysis/code 调用链** | ✅ 已完成 | 按平台《对接步骤》"不要调用原生 analysis 的 start_task"彻底移除：`sf/provider.ts` 只保留协作派发（assign/plan），删除 preflight/start/definitionId/agent 映射；`sf/poller.ts` 只保留任务与计划两条协作轮询，删除 run/events/workflow/delivery 与失败取证；`sf/mapping.ts` 删除 `mapRunEventToPhase`/`mapWorkflow`/`TERMINAL_RUN_STATES`/`composeRunFailureReason`；`sf/actions.ts` 删除 `hil_start`/`spec_help`/`acceptance_help`，新增 `plan_feedback`；删除 `sf/artifacts.ts`、`routes/sfArtifacts.ts`（固件下载路由）与 `SfArtifactMeta` 写入；`CancelLevel` 收窄为 `run|plan`；配置移除 `SF_RESULT_MODE`/`SF_ALLOW_NATIVE_ANALYSIS`/`SF_DEFAULT_TEMPLATE`/`SF_DEFAULT_DEFINITION_ID`/`SF_DEFAULT_MODEL_TIER`/`SF_ARTIFACT_DIR`；`SfResultMode` 收窄为 `collab`。测试 366/366（删掉原生链路的 11 个用例） |
| PR-14 **对齐 v0.7.23（计划模式转主路径）** | ✅ 已完成 + 实盘复测 | ① **MCP 通道** `sfMcpTool()`：`initialize_project`/`post_room_message` 只有 MCP 面（`POST /web/projects/:id/initialize` 实测 404），并把 HTTP 200 里的 `result.isError` 显式翻成 `SfError`；② **`ensureForeman()`**：缓存 → `GET /web/projects.intakeAgentId` → `initialize_project{bundleTemplate}`，结果缓存进 `project_map[].coordinator_agent_id`；③ **plan 派发改为 `create plan → start`**：删掉草稿任务与 `intake`/`brief/confirm` 四步（`issue_id` 直接存 planId，不在平台留垃圾草稿），记录 `coordinatorRunId/coordinatorStatus`，派发阶段帧显示"总指挥拆解中"；④ **assign 走轻量路径** `POST /web/tasks {title, goal, agentId, start:true}`（实测回 `{id, identifier, run}`），`goal` 用 `composeTaskGoal()` 拼「目标/约束/验收」；⑤ **计划状态机**：区分"总指挥拆解中（`displayStatus=blocked` 但 `coordinatorRun` 运行中）"与"真受阻"，新增 `plan_review`（`pendingReviewDecision`）与 `plan_blocked`（→ `resume`），`ready` 文案带 `mergedCommitSha`；⑥ **计划任务可见**：每轮读 `/web/delivery-plans/:id/delivery`，`mapPlanTasks`/`diffPlanTasks` 只推新增任务与状态跃迁；⑦ **计划任务禁单任务合入**：`git_accept` 对 `plan_id` 非空直接拒绝；⑧ plan 模式"转交 lead"改走 `post_room_message`（未 @ 角色默认派给 foreman）；⑨ 默认 `SF_COLLAB_FLOW=plan` + 新增 `SF_BUNDLE_TEMPLATE`。测试 380/380 |

> **环境漂移提醒**：交接包与文档站基线为 `v0.7.20`，本次探针实测控制面已是 **`0.7.21`**。实现时以目标环境 `GET /web/openapi.json` 与 `tools/list` 为权威，并在 `docs/sf-contract-notes.md` 记录版本与差异；上线前重新核对 cancel 三级的字段与权限。
>
> **验证边界**：PR-1/PR-2/PR-3 的网络层用 mock fetch、数据库用本地 MySQL（真实迁移 + 真实 DAO），未对生产控制面做任何写操作。`/api/admin/sf/*` 的 HTTP 层只做了路由注册与序列化冒烟（13 条路由），鉴权链路复用既有 `requireAdmin`，未额外构造管理员会话做端到端 HTTP 测试。

---

## 1. 目录与文件清单

```text
src/executors/
  types.ts                 # ExecutorProvider 接口与公共类型
  registry.ts              # resolveExecutorKind() / getProvider()（开关、白名单、auto）
  studio/provider.ts       # Studio 封装（行为等价现状，便于对比与回滚）
  sf/
    secrets.ts             # AES-256-GCM 加解密
    client.ts              # SfAdminClient + SfWorkspaceClient + 错误映射
    errors.ts              # SfError / 可读中文映射表
    mapping.ts             # brief→4字段、事件→phase、workflow.status→tasks.status（纯函数）
    provider.ts            # dispatch / cancel(3 级) / forwardToLeadAgent / health
    poller.ts              # tick、对账、启动恢复、背压
    artifacts.ts           # 产物列出/下载/落盘/sha256/firmware_link
    leads.ts               # lead agent 解析与缓存
  sf/__tests__（或 tests/sf-*.test.ts）
src/db/
  executorBackends.ts
  sfBindings.ts
  sfTaskLinks.ts
src/server/routes/
  sfAdmin.ts               # 管理后台：后端/绑定/就绪/配额/轮换/停用
  sfArtifacts.ts           # 固件与产物下载（按任务归属鉴权）
scripts/
  sf-probe.ts              # P0 联调探针（只读+一次性开通，打印状态码与文案）
docs/
  sf-contract-notes.md     # 平台方确认但文档未收录的契约（cancel 等）
```

修改：`src/config.ts`、`src/db/connection.ts`、`src/db/interactions.ts`、`src/types.ts`、`src/server/index.ts`、`src/server/routes/chat.ts`、`src/server/routes/admin.ts`、`src/ws/server.ts`（+2 导出）、`frontend/src/types.ts`、`frontend/src/stores/chat.ts`、`frontend/src/components/MessageItem.vue`（可选徽标）。

---

## 2. 核心接口（`src/executors/types.ts`）

```ts
import type { TaskPhaseEmit, TaskRow } from "../types";

export type ExecutorKind = "studio" | "productjson" | "sf";

/** 取消层级：run=单次运行 / plan=整条交付计划 / workflow=原生代码交付 */
export type CancelLevel = "run" | "plan" | "workflow";

export interface DispatchContext {
  taskId: string;                 // 本地任务 ID：studio=Studio 返回；sf="sf"+32hex；productjson="pj"+32hex
  userId: number;
  conversationId: number;
  productId: number | null;
  taskName: string;
  taskDescription: string;
  /** 只含软件范围的任务文本（composeSoftwareTaskContent 的产物，可能已拼产品/芯片前缀） */
  taskContent: string;
  moduleChipName?: string;
  moduleChipType?: "chip" | "module";
  /** Studio 用它选执行环境；SF 用它映射 agentId */
  environmentId?: string;
  timeoutMs: number;
}

export interface DispatchResult {
  /** 远端任务标识：Studio=taskId；SF=issueId */
  externalId: string;
  /** 派发后立即产生的阶段（可选，随 {task} 帧一起推） */
  seedPhases?: TaskPhaseEmit[];
}

export interface CancelResult {
  ok: boolean;
  /** 已执行的层级与实际远端 ID，写进 tasks.result 附注 */
  detail?: string;
}

export interface ExecutorProvider {
  readonly kind: ExecutorKind;
  /** 只负责"把任务下到远端并返回句柄"，阶段/终态由 poller 或 WS 推送 */
  dispatch(ctx: DispatchContext): Promise<DispatchResult>;
  /** 仅管理后台"强制终止"路径调用 */
  cancel(taskId: string, level: CancelLevel, reason: string): Promise<CancelResult>;
  /** 用户侧"停止/改需求"统一入口；SF 实现为转发 lead agent */
  forwardToLeadAgent(taskId: string, intent: string): Promise<CancelResult>;
  health(): Promise<{ ok: boolean; detail?: string }>;
}

export function isSfTask(task: Pick<TaskRow, "executor">): boolean {
  return task.executor === "sf";
}
```

`src/executors/registry.ts`：

```ts
import { loadConfig } from "../config";
import type { ExecutorKind, ExecutorProvider } from "./types";
import { StudioProvider } from "./studio/provider";
import { SfProvider } from "./sf/provider";

const providers = new Map<ExecutorKind, ExecutorProvider>();

export function getProvider(kind: ExecutorKind): ExecutorProvider {
  const hit = providers.get(kind);
  if (hit) return hit;
  const created =
    kind === "sf" ? new SfProvider() : kind === "studio" ? new StudioProvider() : null;
  if (!created) throw new Error(`执行后端 ${kind} 尚未实现 provider`);
  providers.set(kind, created);
  return created;
}

/** 分支判定：productjson 优先（命中模组），其次按开关/白名单选 studio|sf */
export function resolveExecutorKind(input: {
  userId: number;
  branch: ExecutorKind;           // softwareBranch 的结果（studio|productjson）
}): ExecutorKind {
  const cfg = loadConfig().sf;
  if (!cfg.enabled || input.branch === "productjson") return input.branch;
  if (cfg.rolloutUserIds.includes(input.userId)) return "sf";
  if (cfg.backend === "sf") return "sf";
  if (cfg.backend === "auto" && cfg.rolloutPercent > 0) {
    // 稳定分桶：userId 哈希，避免同一用户来回切
    const bucket = (input.userId * 2654435761) % 100;
    return bucket < cfg.rolloutPercent ? "sf" : "studio";
  }
  return "studio";
}
```

---

## 3. 配置（`src/config.ts` 增量）

```ts
function bool(v: string | undefined, d = false): boolean {
  return v === undefined ? d : /^(1|true|yes|on)$/i.test(v);
}

// loadConfig() 返回值新增：
sf: {
  enabled: bool(process.env.SF_ENABLED, false),
  backend: (process.env.EXECUTOR_BACKEND || "studio") as "studio" | "sf" | "auto",
  base: process.env.SF_BASE || "",
  publicBase: process.env.SF_PUBLIC_BASE || "",
  provisionKey: readSecret(process.env.SF_PROVISION_KEY_FILE, process.env.SF_PROVISION_KEY),
  ingressToken: readSecret(process.env.SF_INGRESS_TOKEN_FILE, process.env.SF_INGRESS_TOKEN),
  keyEncSecret: process.env.SF_KEY_ENC_SECRET || "",
  requestTimeoutMs: parseInt(process.env.SF_REQUEST_TIMEOUT_MS || "30000", 10),
  maxRetries: parseInt(process.env.SF_MAX_RETRIES || "3", 10),
  pollIntervalMs: parseInt(process.env.SF_POLL_INTERVAL_MS || "5000", 10),
  pollJitterMs: parseInt(process.env.SF_POLL_JITTER_MS || "1500", 10),
  eventsPageLimit: 500,
  maxPollPerTick: parseInt(process.env.SF_MAX_POLL_PER_TICK || "50", 10),
  pauseTimeoutOnAction: bool(process.env.SF_PAUSE_TIMEOUT_ON_ACTION, true),
  userSideAutoCancel: false,                       // 固定 false（见 §0-5）
  defaultTemplate: process.env.SF_DEFAULT_TEMPLATE || "fullstack-software-delivery",
  defaultDefinitionId: process.env.SF_DEFAULT_DEFINITION_ID || "",
  defaultModelTier: (process.env.SF_DEFAULT_MODEL_TIER || "balanced") as "fast" | "balanced" | "deep",
  rolloutUserIds: (process.env.SF_ROLLOUT_USER_IDS || "").split(",").map((s) => Number(s.trim())).filter(Number.isFinite),
  rolloutPercent: parseInt(process.env.SF_ROLLOUT_PERCENT || "0", 10),
  artifactDir: process.env.SF_ARTIFACT_DIR || "data/software/sf",
}
```

启动自检（`src/server/index.ts`）：`cfg.sf.enabled` 时校验 `base/publicBase/keyEncSecret` 非空，缺一个就 `logger.error` 并**强制 `enabled=false`**（不让半配置状态进入派发）。

---

## 4. 数据模型（`src/db/connection.ts`）

`SCHEMA` 末尾追加三张表（注意 `SCHEMA` 按 `;` 分割，语句内不要出现分号）：

```sql
CREATE TABLE IF NOT EXISTS executor_backends (
  id INT AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(16) NOT NULL DEFAULT 'studio',
  name VARCHAR(100) NOT NULL,
  base_url VARCHAR(500) NOT NULL,
  api_key_cipher VARBINARY(2048) NULL,
  ingress_token_cipher VARBINARY(2048) NULL,
  integration_id CHAR(36) NULL,
  options_json JSON NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'unknown',
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  last_check_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='执行后端注册表（studio/sf）'

CREATE TABLE IF NOT EXISTS sf_bindings (
  user_id INT NOT NULL PRIMARY KEY,
  backend_id INT NOT NULL,
  sf_user_id CHAR(36) NOT NULL,
  factory_id CHAR(36) NOT NULL,
  default_project_id CHAR(36) NOT NULL,
  project_map JSON NULL,
  key_id CHAR(36) NULL,
  key_cipher VARBINARY(2048) NULL,
  key_prefix VARCHAR(20) NULL,
  scopes_json JSON NULL,
  state VARCHAR(16) NOT NULL DEFAULT 'active',
  provisioned_at DATETIME NULL,
  rotated_at DATETIME NULL,
  last_checked_at DATETIME NULL,
  UNIQUE KEY uk_sf_user (sf_user_id),
  CONSTRAINT fk_sf_binding_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='cloudAgent 用户与 SF 工作区/密钥的绑定'

CREATE TABLE IF NOT EXISTS sf_task_links (
  task_id VARCHAR(36) NOT NULL PRIMARY KEY,
  backend_id INT NOT NULL,
  user_id INT NOT NULL,
  project_id CHAR(36) NOT NULL,
  issue_id CHAR(36) NOT NULL,
  result_mode VARCHAR(16) NOT NULL,
  definition_id CHAR(36) NULL,
  agent_id CHAR(36) NULL,
  model_tier VARCHAR(10) NULL,
  binding_digest CHAR(64) NULL,
  brief_revision INT NULL,
  confirmed_revision INT NULL,
  run_id CHAR(36) NULL,
  workflow_id CHAR(36) NULL,
  plan_id CHAR(36) NULL,
  external_run_id VARCHAR(64) NULL,
  workflow_generation INT NULL,
  workflow_revision INT NULL,
  event_seq BIGINT NOT NULL DEFAULT 0,
  poll_state VARCHAR(16) NOT NULL DEFAULT 'idle',
  pending_action VARCHAR(32) NULL,
  pending_payload JSON NULL,
  artifacts_json JSON NULL,
  request_ids JSON NULL,
  elapsed_ms BIGINT NOT NULL DEFAULT 0,
  last_poll_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_sf_issue (issue_id),
  KEY idx_sf_poll (poll_state, last_poll_at),
  KEY idx_sf_user (user_id),
  CONSTRAINT fk_sf_link_task FOREIGN KEY (task_id) REFERENCES tasks(task_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='本地任务与 SF issue/run/workflow 的映射'
```

`MIGRATIONS` 追加（错误被忽略，天然幂等）：

```sql
ALTER TABLE tasks ADD COLUMN executor VARCHAR(16) NOT NULL DEFAULT 'studio' COMMENT '执行后端：studio/productjson/sf' AFTER status
ALTER TABLE tasks ADD COLUMN external_id VARCHAR(64) NULL COMMENT '远端任务标识' AFTER executor
ALTER TABLE tasks ADD COLUMN pending_action VARCHAR(32) NULL COMMENT '待人工动作：hil/spec_approval/acceptance/merge_review' AFTER external_id
ALTER TABLE interaction_logs MODIFY COLUMN channel ENUM('omnihil','ws','sf') NOT NULL COMMENT '交互渠道：omnihil=OmniHIL，ws=WebSocket，sf=Software Factory'
```

同步补 `COLUMN_COMMENTS` / `TABLE_COMMENTS`（该文件有注释校验表，漏了会缺中文注释但不报错）。

> `tasks.status` ENUM **不加值**：人工等待用 `running + pending_action` 表达，避免大表 `MODIFY` 与前端枚举回归。

---

## 5. DAO（3 个文件，签名即契约）

```ts
// src/db/sfBindings.ts
export interface SfBindingRow {
  user_id: number; backend_id: number;
  sf_user_id: string; factory_id: string; default_project_id: string;
  project_map: Record<string, { project_id: string; lead_agent_id?: string }> | null;
  key_id: string | null; key_prefix: string | null; scopes_json: string[] | null;
  state: "active" | "disabled" | "error";
  provisioned_at: string | null; rotated_at: string | null; last_checked_at: string | null;
}
export async function getSfBinding(userId: number): Promise<SfBindingRow | null>;
export async function upsertSfBinding(row: SfBindingRow): Promise<void>;
export async function setSfBindingState(userId: number, state: SfBindingRow["state"]): Promise<void>;
export async function updateSfBindingKey(
  userId: number, v: { key_id: string; key_prefix: string; key_cipher: Buffer; rotated_at: string },
): Promise<void>;

// src/db/sfTaskLinks.ts
export interface SfTaskLinkRow { /* 与表列一一对应，JSON 列已反序列化 */ }
export async function createSfTaskLink(row: SfTaskLinkRow): Promise<void>;
export async function getSfTaskLink(taskId: string): Promise<SfTaskLinkRow | null>;
export async function listPollableSfLinks(limit: number): Promise<SfTaskLinkRow[]>;
export async function updateSfTaskLink(
  taskId: string,
  patch: Partial<Pick<SfTaskLinkRow,
    "issue_id"|"run_id"|"workflow_id"|"plan_id"|"external_run_id"|"workflow_generation"|
    "workflow_revision"|"event_seq"|"poll_state"|"pending_action"|"pending_payload"|
    "artifacts_json"|"request_ids"|"elapsed_ms"|"definition_id"|"agent_id"|"model_tier"|
    "binding_digest"|"brief_revision"|"confirmed_revision">>,
): Promise<boolean>;
export async function claimSfLink(taskId: string, fromPollState: string): Promise<boolean>;  // 乐观锁，防多实例重复轮询
export async function touchSfPoll(taskId: string, seq: number): Promise<void>;

// src/db/executorBackends.ts
export async function getDefaultBackend(kind: "sf" | "studio"): Promise<ExecutorBackendRow | null>;
export async function ensureDefaultSfBackend(input: {...}): Promise<ExecutorBackendRow>;  // 首次开通时幂等创建
```

`claimSfLink` 用 `UPDATE sf_task_links SET poll_state='polling', last_poll_at=NOW() WHERE task_id=? AND poll_state=?` + `affectedRows===1`，保证**多实例部署时同一条只被一个进程轮询**（推荐后续再做 `SELECT ... FOR UPDATE SKIP LOCKED` 的批量版）。

---

## 6. 密钥（`src/executors/sf/secrets.ts`）

```ts
import crypto from "node:crypto";
import { loadConfig } from "../../config";

function key(): Buffer {
  const raw = loadConfig().sf.keyEncSecret;
  if (!raw) throw new Error("SF_KEY_ENC_SECRET 未配置");
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new Error("SF_KEY_ENC_SECRET 必须是 32 字节 base64");
  return buf;
}

/** 密文格式：iv(12) | tag(16) | ciphertext */
export function encryptSecret(plain: string): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]);
}

export function decryptSecret(blob: Buffer): string {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const dec = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  dec.setAuthTag(tag);
  return Buffer.concat([dec.update(blob.subarray(28)), dec.final()]).toString("utf8");
}

/** 日志脱敏：sfu_abcdef… → sfu_abcdef…（保留前 10 位，其余打码） */
export function maskKey(s: string | null | undefined): string {
  if (!s) return "";
  return s.length <= 10 ? "***" : `${s.slice(0, 10)}…`;
}
```

`readSecret(file, env)`：优先读文件（`fs.readFileSync(trim)`），否则读 env；两者都空返回 `""`。

---

## 7. REST 客户端（`src/executors/sf/client.ts`）

统一请求层，**所有 SF 调用只走这里**（便于脱敏、重试、错误映射、交互日志）：

```ts
export interface SfRequestOptions {
  credential: "admin" | "workspace";
  /** workspace 请求必填 */
  binding?: SfBindingRow;
  projectId?: string;
  method?: "GET" | "POST" | "DELETE" | "PATCH";
  path: string;                       // 以 / 开头，如 "/web/tasks"
  body?: unknown;
  query?: Record<string, string | number | undefined>;
  timeoutMs?: number;
  /** 幂等语义：给出则写入 sf_task_links.request_ids 并用于重放 */
  requestId?: string;
  /** 交互日志归属 */
  trace?: { conversationId?: number | null; userId?: number | null; taskId?: string | null };
}

export async function sfRequest<T = any>(opts: SfRequestOptions): Promise<T>;
```

实现要点（伪代码）：

```text
1  后端行 = getDefaultBackend("sf")（带 60s 进程内缓存）
2  base = backend.base_url.replace(/\/$/, "")
3  url  = base + path + (query ? "?" + qs : "")
4  headers = { accept: "application/json" }
   admin:     authorization = `Bearer ${provisionKey}`;  x-sf-provision-ingress = ingressToken
   workspace: authorization = `Bearer ${decryptSecret(binding.key_cipher)}`
   若有 body → content-type: application/json（DELETE 无 body 绝不设）
   **绝不设置 Origin**
5  attempt = 0..maxRetries:
     resp = fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) })
6  429/5xx/网络错误 → 退避重试（1s/3s/9s + 抖动，仅幂等方法或带 requestId 的写）
   ！4xx（除 429）不重试
7  写 interaction_logs（channel:"sf", eventType:`${method} ${path}`, statusCode, ok, payload:redact(body))
   失败始终 resolve 为 reject(SfError)，不吞
8  非 2xx → throw SfError(status, messageFromBody, body)
```

`errors.ts` 把平台文案映射为中文可读原因（**只映射、不改语义**）：

```ts
const MAP: Array<[RegExp, string]> = [
  [/platform sign-in required/, "平台鉴权失败：密钥用错通道或已吊销"],
  [/provision key required/, "开通密钥无效或已吊销"],
  [/cross-origin request rejected/, "请求 Origin 不匹配（本系统不应带 Origin）"],
  [/project selection required/, "需要显式指定 SF 项目（x-project-id）"],
  [/valid definitionId and optional agentId required/, "项目未配置执行定义（需平台管理员登记仓库+执行定义+交付 profile）"],
  [/invalid constraints/, "brief 字段不完整（constraints 必须为字符串，可为空串）"],
  [/API key is missing the (\S+) scope/, "工作区密钥缺少权限：$1"],
  [/customer not found|api key not found/, "集成域内不存在该客户/密钥"],
  [/external customer ID belongs to a different email/, "同一外部客户 ID 已绑定其他邮箱"],
  [/too many active API keys/, "该客户活跃密钥已达上限（20）"],
  [/user is disabled/, "SF 客户已停用"],
];
export function readableSfError(err: SfError): string;
```

**幂等落库约定**：`requestId` 由调用方生成并**先写库再请求**（`request_ids: { "brief-confirm": "ca-<taskId>-brief-1", start: "ca-<taskId>-start" }`），丢响应时读库重放同一 ID。

---

## 8. 派发实现（`src/executors/sf/provider.ts` · dispatch）

```ts
export class SfProvider implements ExecutorProvider {
  readonly kind = "sf" as const;

  async dispatch(ctx: DispatchContext): Promise<DispatchResult> {
    const cfg = loadConfig().sf;
    const binding = await this.ensureBinding(ctx.userId);           // 见 §8.1
    const client = { binding };
    const projectId = await this.resolveProject(ctx, binding);      // product→project 或 default
    const mode: "analysis" | "code" = this.resolveResultMode(ctx);  // 有 definition+code 能力才 code
    const brief = buildSfBrief(ctx);                                 // §9.1，带长度截断
    const reqIds = { confirm: `ca-${ctx.taskId}-brief-1`, start: `ca-${ctx.taskId}-start` };

    // 1) 草稿
    const task = await sfRequest<{ id: string }>({
      credential: "workspace", binding, projectId, method: "POST",
      path: "/web/tasks", body: { title: brief.title, start: false },
      trace: { userId: ctx.userId, conversationId: ctx.conversationId, taskId: ctx.taskId },
    });

    // 2) 读 intake（拿真实 revision，避免并发写导致的 409）
    const intake = await sfRequest<{ briefRevision: number }>({
      credential: "workspace", binding, projectId,
      path: `/web/tasks/${task.id}/intake`,
    });

    // 3) 确认 brief
    const confirmed = await sfRequest<{ revision: number }>({
      credential: "workspace", binding, projectId, method: "POST",
      path: `/web/tasks/${task.id}/brief/confirm`,
      body: {
        requestId: reqIds.confirm,
        expectedBriefRevision: intake.briefRevision,
        resultMode: mode,
        brief: brief.fields,
      },
      requestId: reqIds.confirm,
    });

    // 4) 预检
    const definitionId = await this.resolveDefinition(binding, projectId, ctx);
    const agentId = await this.resolveAgent(ctx);                     // environmentId → SF agent
    const pre = await sfRequest<{ state: string; bindingDigest: string | null; checks: {key:string;status:string;detail:string}[] }>({
      credential: "workspace", binding, projectId,
      path: `/web/tasks/${task.id}/preflight`,
      query: { definitionId, purpose: mode, agentId, modelTier: cfg.defaultModelTier },
    });
    if (pre.state === "blocked" || !pre.bindingDigest) {
      const why = pre.checks.filter((c) => c.status === "fail").map((c) => c.detail).join("；");
      throw new SfError(409, `执行条件未就绪：${why || "预检未返回可用绑定"}`);
    }

    // 5) 启动
    const started = await sfRequest<{ runId?: string; workflowId?: string }>({
      credential: "workspace", binding, projectId, method: "POST",
      path: `/web/tasks/${task.id}/start`,
      body: {
        requestId: reqIds.start, definitionId,
        expectedBriefRevision: confirmed.revision,
        expectedBindingDigest: pre.bindingDigest,
        agentId, modelTier: cfg.defaultModelTier,
      },
      requestId: reqIds.start,
    });

    // 6) 落映射（顺序：先 link 再返回，保证 poller 一定能找到）
    await createSfTaskLink({
      task_id: ctx.taskId, backend_id: binding.backend_id, user_id: ctx.userId,
      project_id: projectId, issue_id: task.id, result_mode: mode,
      definition_id: definitionId, agent_id: agentId ?? null, model_tier: cfg.defaultModelTier,
      binding_digest: pre.bindingDigest, brief_revision: intake.briefRevision,
      confirmed_revision: confirmed.revision,
      run_id: started.runId ?? null, workflow_id: started.workflowId ?? null,
      event_seq: 0, poll_state: "polling", request_ids: reqIds,
    });

    return { externalId: task.id, seedPhases: [{ phase_name: "派发", step: "sf_started", detail: `runId=${started.runId ?? started.workflowId}` }] };
  }
}
```

**错误处理**：
- 预检 `blocked` → `SfError(409)`，`chat.ts` 捕获后走既有 `markRequirementBriefExecutionFailed()`（不建任务卡）。
- `start` 409 冲突 → 重新 `intake` + `preflight`（**新** `requestId: ca-<taskId>-start-2`）重试一次。
- 409/429 的配额类 → 不发终态，改为「排队重试」（见 §8.2）。

### 8.1 `ensureBinding(userId)`（一次性开通，进程内互斥）

```ts
async ensureBinding(userId: number): Promise<SfBindingRow> {
  const existing = await getSfBinding(userId);
  if (existing?.state === "active" && existing.key_cipher) return existing;
  return provisionMutex.runExclusive(userId, async () => {           // 简单 Promise 队列即可
    const again = await getSfBinding(userId);
    if (again?.state === "active" && again.key_cipher) return again;
    const admin = await getDefaultBackend("sf");                     // 无则 ensureDefaultSfBackend(cfg)
    // a) 开通（幂等：externalCustomerId）
    const res = await sfRequest<{ userId: string; factoryId: string; projectId: string; apiKey?: { key: string; id: string; prefix: string; scopes: string[] } }>({
      credential: "admin", method: "POST", path: "/platform/provision",
      body: { name: `cloudAgent-${userId}`, externalCustomerId: `ca-user-${userId}`, workspaceName: `cloudAgent-${userId}` },
    });
    // b) 201 才有明文；200（重放）没有 → 走补发接口拿新钥
    let apiKey = res.apiKey;
    if (!apiKey) {
      const issued = await sfRequest<{ apiKey: { key: string; id: string; prefix: string; scopes: string[] } }>({
        credential: "admin", method: "POST", path: `/platform/provision/users/${res.userId}/api-keys`,
        body: { label: "cloudagent-bootstrap" },
      });
      apiKey = issued.apiKey;
    }
    const row: SfBindingRow = {
      user_id: userId, backend_id: admin.id,
      sf_user_id: res.userId, factory_id: res.factoryId, default_project_id: res.projectId,
      project_map: null, key_id: apiKey!.id, key_prefix: apiKey!.prefix,
      key_cipher: encryptSecret(apiKey!.key), scopes_json: apiKey!.scopes,
      state: "active", provisioned_at: new Date().toISOString(),
      rotated_at: null, last_checked_at: null,
    };
    await upsertSfBinding(row);
    return row;
  });
}
```

> 重放分支必须留痕：`200` 时平台不给明文，所以**只能补发**；补发会让同客户多一把活跃 key（上限 20），故补发失败时置 `state='error'` 并告警，交由人工在管理台"轮换"处理。

### 8.2 配额/容量排队（不判失败）

```ts
if (pre.state === "waiting_capacity") {
  pushPhaseToStream(ctx.taskId, { phase_name: "排队", step: "sf_waiting_capacity", detail: "平台容量已满，等待调度" });
  // 仍继续 start（平台允许提交等待），只是阶段先告知
}
```
`429`/预算耗尽：返回 `DispatchResult` 前把 link 置 `poll_state="paused"`，由 poller 每 60s 重试 `start`（同一 `requestId`），阶段文案「平台配额已满，排队重试中」。

---

## 9. 映射（`src/executors/sf/mapping.ts`，纯函数，全部单测）

### 9.1 brief 四字段（限长按 JS 字符数）

```ts
const LIMIT = { title: 200, goal: 8000, constraints: 4000, completionCriteria: 4000 };
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

export function buildSfBrief(ctx: Pick<DispatchContext, "taskName"|"taskDescription"|"taskContent">) {
  // taskContent 形如：「【已确认的需求简报 · 仅软件范围】\n任务：…\n软件需求：…\n目标：…\n约束：…\n验收标准：…」
  const sections = parseTaskContent(ctx.taskContent);   // 按「字段：」切段，返回 { requirement, goals[], constraints[], acceptance[] }
  return {
    title: cut(ctx.taskName || "软件任务", LIMIT.title),
    fields: {
      title: cut(ctx.taskName || "软件任务", LIMIT.title),
      goal: cut([sections.requirement, ...sections.goals.map(g => `- ${g}`)].filter(Boolean).join("\n"), LIMIT.goal),
      constraints: cut(sections.constraints.join("；"), LIMIT.constraints),
      completionCriteria: cut(sections.acceptance.join("；"), LIMIT.completionCriteria),
    },
  };
}
```

> HTTP 的四个字段**必须都出现**（空串可以）；`goal` 为空时用 `taskDescription` 兜底，杜绝 `400 invalid constraints`。

### 9.2 事件 → 阶段

```ts
export function mapRunEventToPhase(ev: { type: string; payload?: Record<string, any> }): TaskPhaseEmit | null {
  const p = ev.payload ?? {};
  switch (ev.type) {
    case "status_changed":  return { phase_name: "回合", step: "turn_running", detail: String(p.status ?? "") };
    case "stage_outcome":   return { phase_name: "阶段", step: `stage_${p.stage ?? p.name ?? "unknown"}`, detail: oneLine(p.summary ?? p.detail, 200) };
    case "message":         return { phase_name: "Agent", step: "agent_message", detail: oneLine(p.content, 200) || "产出消息" };
    case "tool_call":       return { phase_name: "工具", step: String(p.name ?? "tool"), detail: oneLine(p.arguments ?? p.input, 120) };
    case "tool_result":     return { phase_name: "工具", step: String(p.name ?? "tool"), detail: oneLine(p.summary ?? p.output, 120) };
    case "run_finished":    return null;               // 终态由 poller 处理
    default:                return null;               // 契约要求：忽略未知类型
  }
}
```

### 9.3 `workflow.status` → 本地状态

```ts
const TERMINAL_RUN = new Set(["completed", "succeeded", "failed", "error", "cancelled", "canceled", "timeout"]);
const TERMINAL_WORKFLOW = new Set(["done", "completed", "failed", "error", "cancelled", "canceled"]);

export function mapWorkflow(input: { status?: string; blockedReason?: string }) {
  const s = String(input.status ?? "").toLowerCase();
  if (s === "waiting_hil") return { status: "running" as const, action: "hil" as const };
  if (s.includes("approval") || s.includes("decision")) return { status: "running" as const, action: "spec_approval" as const };
  if (TERMINAL_WORKFLOW.has(s)) {
    return s === "done" || s === "completed"
      ? { status: "completed" as const }
      : { status: "failed" as const, reason: input.blockedReason };
  }
  return { status: "running" as const };
}
```

### 9.4 结果文本拼装（**分级取证**，见架构文档 §9.1-5）

```ts
export function composeResultText(input: {
  runSummary?: string; git?: { branch?: string; pullRequestUrl?: string }; mergeBlockedReason?: string;
  build?: { runId?: string; file?: string; sha256?: string }; hilRuns?: number;
}): string {
  const lines = [
    input.runSummary?.slice(0, 2000),
    input.git?.branch && `分支：${input.git.branch}`,
    input.git?.pullRequestUrl && `合并请求：${input.git.pullRequestUrl}`,
    input.mergeBlockedReason && `合入状态：未合入（${input.mergeBlockedReason}）`,
    input.build && `构建：runId=${input.build.runId}${input.build.file ? `，产物 ${input.build.file}` : ""}${input.build.sha256 ? `，sha256=${input.build.sha256}` : ""}`,
    input.hilRuns ? `真机验证：${input.hilRuns} 次运行记录` : "",
  ].filter(Boolean);
  return lines.join("\n");
}
```

---

## 10. 轮询器（`src/executors/sf/poller.ts`）

```ts
let timer: NodeJS.Timeout | null = null;
let running = false;

export function startSfPoller(): void {
  const cfg = loadConfig().sf;
  if (!cfg.enabled) { log.info("SF 执行后端未启用，跳过轮询器"); return; }
  timer = setInterval(() => { void tick(); }, cfg.pollIntervalMs + rand(cfg.pollJitterMs));
  timer.unref?.();
  void reconcileOnBoot();      // 先对账，避免沿用旧判定
  log.info({ intervalMs: cfg.pollIntervalMs }, "SF 轮询器已启动");
}

export function stopSfPoller(): void { if (timer) { clearInterval(timer); timer = null; } }

async function tick(): Promise<void> {
  if (running) return;                       // 单飞，防重叠
  running = true;
  try {
    const links = await listPollableSfLinks(loadConfig().sf.maxPollPerTick);
    await runWithConcurrency(links, 4, async (link) => {
      if (!(await claimSfLink(link.task_id, "polling"))) return;   // 多实例互斥
      try { await pollOne(link); }
      catch (err) { log.warn({ taskId: link.task_id, err: msg(err) }, "SF 轮询失败"); }
    });
  } finally { running = false; }
}

async function pollOne(link: SfTaskLinkRow): Promise<void> {
  const binding = await getSfBinding(link.user_id);
  if (!binding) return;
  const base = { credential: "workspace" as const, binding, projectId: link.project_id,
                 trace: { userId: link.user_id, taskId: link.task_id } };

  // A) 运行/工作流状态（官方：分析以 run 状态为准）
  if (link.run_id) {
    const st = await sfRequest<{ status: string }>({ ...base, path: `/web/runs/${link.run_id}` });
    if (TERMINAL_RUN.has(st.status.toLowerCase())) {
      await pullEvents(link, base);                       // 终态后补拉明细（限 3 页）
      return finalize(link, st.status);
    }
  }
  if (link.workflow_id) {
    const d = await sfRequest<any>({ ...base, path: `/web/tasks/${link.issue_id}/delivery` });
    await persistWorkflowSnapshot(link, d);               // 存 generation/revision/planId/attempts
    const mapped = mapWorkflow({ status: d?.workflow?.status, blockedReason: d?.git?.mergeBlockedReason });
    if (mapped.action && link.pending_action !== mapped.action) {
      await updateSfTaskLink(link.task_id, { pending_action: mapped.action, poll_state: "paused" });
      await pauseTaskTimeout(link.task_id);               // §11
      pushPhaseToStream(link.task_id, { phase_name: "等待人工", step: `action_${mapped.action}`, detail: ACTIONS[mapped.action].label });
    }
    if (!mapped.action && link.pending_action) {
      await updateSfTaskLink(link.task_id, { pending_action: null, poll_state: "polling" });
      await resumeTaskTimeout(link.task_id);
    }
    if (mapped.status === "completed" || mapped.status === "failed") {
      await pullEvents(link, base);
      const artifacts = mapped.status === "completed" ? await collectArtifacts(link, d) : null;
      return finalize(link, mapped.status, composeResultText({ ... }), artifacts?.firmwareLink);
    }
  }
  await pullEvents(link, base);
}

async function pullEvents(link: SfTaskLinkRow, base: SfRequestOptions): Promise<void> {
  const cfg = loadConfig().sf;
  let seq = Number(link.event_seq);
  for (let page = 0; page < 3; page++) {
    const res = await sfRequest<{ events: any[] }>({
      ...base, path: `/web/runs/${link.run_id}/events`,
      query: { since: seq, limit: cfg.eventsPageLimit },
    });
    if (!res.events?.length) break;
    for (const ev of res.events) {
      const phase = mapRunEventToPhase(ev);
      if (phase) pushPhaseToStream(link.task_id, phase);
      seq = Math.max(seq, Number(ev.seq) || seq);
    }
    await touchSfPoll(link.task_id, seq);
    if (res.events.length < cfg.eventsPageLimit) break;
  }
}
```

`finalize(link, status, result?, firmwareLink?)`：复用现有 API，不新增写库逻辑。

```ts
if (status === "completed") completeTaskStream(link.task_id, result, firmwareLink);
else failTaskStream(link.task_id, result || "远端执行失败");
await updateSfTaskLink(link.task_id, { poll_state: "done" });
```

> **重要**：`completeTaskStream/failTaskStream` 只在内存里有流时生效；无流时它们返回 `false`——此时复用 `src/ws/server.ts` 里已有的 `persistTerminal` 逻辑（建议导出为 `persistTaskTerminal()` 供 SF 侧共用，避免复制）：`updateTaskStatus` + `updateTaskPhases` + `markProductTemplateSoftwareSuccessForTask`。
> 现网 `completeTaskStream` 内部已做落库，因此 SF 侧只需 `if (!completeTaskStream(...)) await persistTaskTerminal(...)`。

### 10.1 启动恢复（`reconcileOnBoot`）

```text
1 for each tasks where status in ('pending','running') and executor='sf':
     link = getSfTaskLink(task_id)
     if (!link) → 才判 timeout（说明派发中途崩溃，远端未知）
     else → 立即 pollOne 一次（不判死）
2 保持现有 timeoutOrphanTasks 只作用于 executor<>'sf' 的任务
   —— 改法：timeoutOrphanTasks 增加 `AND executor <> 'sf'` 条件（一行 SQL）
```

### 10.2 背压与限流

- 每后端令牌桶 10 rps（`src/executors/sf/rateLimit.ts`，20 行即可）；429 → 全局退避 30s。
- `pollOne` 单任务最多 6 次 HTTP/轮（1 状态 + 3 事件页 + 1 delivery + 1 产物），单轮总请求上限 `maxPollPerTick * 6`。

---

## 11. 超时暂停（`src/ws/server.ts` 增量，约 25 行）

```ts
// ---- 新增导出（不改任何既有函数体）----
const pausedAt = new Map<string, number>();

export function pauseTaskTimeout(taskId: string): void {
  const s = taskStreams.get(taskId);
  if (!s || s.timeout === undefined) return;
  clearTimeout(s.timeout);
  s.timeout = undefined;
  pausedAt.set(taskId, Date.now());
}

export async function resumeTaskTimeout(taskId: string, fallbackMs: number): Promise<void> {
  const s = taskStreams.get(taskId);
  if (!s) return;
  const paused = pausedAt.get(taskId);
  pausedAt.delete(taskId);
  if (!paused) return;
  const elapsed = Date.now() - paused;
  const remain = Math.max(60_000, fallbackMs - elapsed);
  s.timeout = setTimeout(async () => {
    s.res.write?.(`data: ${JSON.stringify({ task_timeout: { taskId } })}\n\n`);
    settleTaskStream(taskId);
    await updateTaskStatus(taskId, "timeout");
  }, remain);
}
```

`ActiveTaskStream` 增可选 `elapsedMs?: number`（`src/types.ts`），仅用于日志与恢复展示；真正剩余时间以 DB `sf_task_links.elapsed_ms` 为准（进程重启后仍能算）。

---

## 12. 取消与转发（`src/executors/sf/provider.ts`）

```ts
async cancel(taskId: string, level: CancelLevel, reason: string): Promise<CancelResult> {
  const link = await getSfTaskLink(taskId);
  const binding = link && await getSfBinding(link.user_id);
  if (!link || !binding) return { ok: false, detail: "无 SF 映射，无法取消远端" };
  const base = { credential: "workspace" as const, binding, projectId: link.project_id };
  const rid = `ca-${taskId}-cancel-${level}`;

  if (level === "run") {
    if (!link.run_id && !link.external_run_id) return { ok: false, detail: "缺少 runId/externalRunId" };
    await sfRequest({ ...base, method: "POST", path: `/web/runs/${link.external_run_id ?? link.run_id}/cancel`,
                      body: { reason }, requestId: rid });
    return { ok: true, detail: `已取消运行 ${link.external_run_id ?? link.run_id}` };
  }
  if (level === "plan") {
    if (!link.plan_id) return { ok: false, detail: "缺少 planId（未建立交付计划）" };
    await sfRequest({ ...base, method: "POST", path: `/web/delivery-plans/${link.plan_id}/cancel`,
                      body: { requestId: rid }, requestId: rid });
    return { ok: true, detail: `已取消交付计划 ${link.plan_id}（含其未完成执行）` };
  }
  // workflow
  if (!link.workflow_id || link.workflow_generation == null || link.workflow_revision == null)
    return { ok: false, detail: "缺少 workflowId/generation/revision（需先完成一次 delivery 对账）" };
  await sfRequest({ ...base, method: "POST", path: `/web/tasks/${link.issue_id}/delivery/cancel`,
                    body: { workflowId: link.workflow_id, generation: link.workflow_generation,
                            revision: link.workflow_revision, reason }, requestId: rid });
  return { ok: true, detail: `已取消工作流 ${link.workflow_id}` };
}

async forwardToLeadAgent(taskId: string, intent: string): Promise<CancelResult> {
  const cfg = loadConfig().sf;
  if (cfg.userSideAutoCancel) throw new Error("策略禁止：用户侧不得自动取消");
  const link = await getSfTaskLink(taskId);
  const binding = link && await getSfBinding(link.user_id);
  if (!link || !binding) return { ok: false, detail: "无 SF 映射" };
  const leadAgentId = await resolveLeadAgent(binding, link.project_id);   // §12.1
  if (!leadAgentId) return { ok: false, detail: "未能解析项目 lead agent" };

  await sfRequest({
    credential: "workspace", binding, projectId: link.project_id, method: "PATCH",
    path: `/web/tasks/${link.issue_id}`,
    body: { assigneeAgentId: leadAgentId },
    requestId: `ca-${taskId}-forward-${Date.now()}`,
  });
  await updateSfTaskLink(taskId, {
    pending_action: "forwarded_lead",
    pending_payload: { intent: intent.slice(0, 500), leadAgentId },
  });
  pushPhaseToStream(taskId, { phase_name: "已转交", step: "forwarded_lead",
                              detail: "已把变更转给项目 lead，由其决定是否终止或重排" });
  return { ok: true, detail: "已转交 lead agent" };
}
```

### 12.1 `leads.ts`

```ts
export async function resolveLeadAgent(binding: SfBindingRow, projectId: string): Promise<string | null> {
  const cached = binding.project_map?.[projectId]?.lead_agent_id;
  if (cached) return cached;
  const res = await sfRequest<{ agents: Array<{ id: string; name: string; role?: string; enabled?: boolean }> }>({
    credential: "workspace", binding, projectId, path: "/web/agents",
  });
  const enabled = (res.agents ?? []).filter((a) => a.enabled !== false);
  const lead = enabled.find((a) => /lead|owner|intake|triage/i.test(`${a.role ?? ""} ${a.name}`)) ?? enabled[0];
  if (!lead) return null;
  const map = { ...(binding.project_map ?? {}) };
  map[projectId] = { project_id: projectId, lead_agent_id: lead.id };
  await upsertSfBinding({ ...binding, project_map: map });
  return lead.id;
}
```

### 12.2 管理后台 kill 改造（`src/server/routes/admin.ts:903`）

```ts
const executor = task.executor ?? "studio";
if (executor === "sf") {
  const force = Boolean(req.body?.force);
  const level = (req.body?.level ?? "run") as CancelLevel;   // run|plan|workflow
  let upstream: CancelResult = { ok: false, detail: "未请求强制终止（已转交 lead agent）" };
  if (force) upstream = await getProvider("sf").cancel(taskId, level, "已被管理员终止");
  else upstream = await getProvider("sf").forwardToLeadAgent(taskId, "管理员要求停止");
  const streamed = failTaskStream(taskId, force
    ? `已被管理员终止${upstream.ok ? `（${upstream.detail}）` : `；远端终止失败：${upstream.detail}`}`
    : "已转交项目 lead agent 处理");
  if (!streamed) await updateTaskStatus(taskId, "failed", /* same text */).catch(() => {});
  return res.json({ ok: true, taskId, force, upstream });
}
// studio 分支保持原样（DELETE chat/conversations/...）
```

`src/server/routes/chat.ts` 的"停止意图"分支（放在分类之后、派发之前）：

```ts
if (isStopIntent(message) && session.conversationId) {
  const running = await listRunningTasksByConversation(session.conversationId);   // 新增 DAO
  if (running.length) {
    const r = await getProvider("sf").forwardToLeadAgent(running[0].task_id, message);
    const text = r.ok
      ? "已把你的变更转给项目 lead agent，由它决定是否终止或重排当前任务。"
      : `暂未转交成功（${r.detail ?? "原因未知"}）。你可以稍后在对话里再试，或到平台处理。`;
    safeWrite(`data: ${JSON.stringify({ text })}\n\n`);
    await addMessage(convId, "ai", text).catch(() => {});
    safeWrite("data: [DONE]\n\n"); safeEnd(); return;
  }
}
```

> `isStopIntent` 用规则匹配（"停|停止|取消|别做了|不做了|先不做|需求改|换个方向"）而不是再调一次模型——**避免为了取消多花一次 token**，也避免模型误判把正常需求当停止。

---

## 13. 路由

### 13.1 `src/server/routes/sfAdmin.ts`（`/api/admin/sf`，`requireAdmin`）

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/health` | `provider.health()`：打 `/health`（内网基址）取 `releaseVersion` + 一次 admin 只读（`/platform/provision/customers?externalCustomerId=...` 用探针键） |
| GET | `/bindings` | 分页列出 `sf_bindings`（**只返回 key_prefix**） |
| POST | `/bindings/:userId/provision` | 手工为某用户开通/补发（幂等） |
| POST | `/bindings/:userId/rotate` | `rotateFromKeyId` 原子轮换 |
| POST | `/bindings/:userId/disable` | `disable`（吊销全部 + 断连） |
| GET | `/readiness/:userId` | `GET /platform/provision/users/:userId/readiness` |
| GET | `/quota/:userId` | `GET /platform/provision/users/:userId/quota` |
| GET | `/backends` / PUT | `executor_backends` 的 base_url/状态/default（**密钥字段不回显**，写空表示不改） |

### 13.2 `src/server/routes/sfArtifacts.ts`（`/api/software/sf`，`requireAuth`）

```ts
router.get("/:taskId/:file", async (req, res) => {
  const session = (req as any)._session as Session;
  const task = await getTask(String(req.params.taskId));
  if (!task || task.user_id !== session.userId) return res.status(404).json({ error: "任务不存在" });
  const file = path.basename(String(req.params.file));            // 防目录穿越
  const abs = path.join(loadConfig().sf.artifactDir, task.task_id, file);
  if (!abs.startsWith(path.resolve(loadConfig().sf.artifactDir))) return res.status(400).json({ error: "非法路径" });
  if (!fs.existsSync(abs)) return res.status(404).json({ error: "产物不存在" });
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(file)}"`);
  fs.createReadStream(abs).pipe(res);
});
```

### 13.3 `src/server/routes/tasks.ts` 增 `POST /api/tasks/:taskId/action`

```ts
router.post("/:taskId/action", async (req, res) => {
  const session = (req as any)._session as Session;
  const task = await getTask(req.params.taskId);
  if (!task || task.user_id !== session.userId) return res.status(404).json({ error: "任务不存在" });
  const kind = String(req.body?.kind ?? "");
  if (task.executor !== "sf") return res.status(400).json({ error: "当前任务不是 SF 任务" });
  const result = await handleSfAction(task.task_id, kind, req.body?.payload ?? {});
  res.json(result);
});
```

`handleSfAction`（`src/executors/sf/actions.ts`）：`hil_start`（`POST /web/tasks/:id/hil/start`）→ 返回 `{ok, runId}`；`plan_resume` / `plan_review`（`delivery-plans/:id/resume|review-decision`）；`acceptance_help` / `spec_help` 返回 `{ok:false, needMemberSession:true, url: SF_BASE}`（前端展示"去平台确认"）。

---

## 14. 装配（`src/server/index.ts`）

```ts
import { startSfPoller, stopSfPoller } from "../executors/sf/poller";
import { sfAdminRouter } from "./routes/sfAdmin";
import { sfArtifactRouter } from "./routes/sfArtifacts";

// 顺序要求：两个新路由必须挂在它们的前缀父路由之前
//   /api/admin/sf    在 app.use("/api/admin", adminRoutes) 之前
//   /api/software/sf 在 app.use("/api/software", createSoftwareRouter()) 之前
app.use("/api/admin/sf", sfAdminRouter);          // 自带 requireAdmin
app.use("/api/software/sf", sfArtifactRouter);    // 自带 requireAuth

const wsHttpServer = startWsServer(config);
startSfPoller();                                   // 开关关闭时立即返回
// shutdown：进程退出前 stopSfPoller()（无网络请求在飞）
```

`timeoutOrphanTasks()` 与 `timeoutStaleTasks()` 增加 `AND (executor IS NULL OR executor <> 'sf')`（两处 SQL，各加一个条件）。

---

## 15. 前端最小增量（可独立 PR）

```ts
// frontend/src/types.ts
export interface ChatFrame {
  // …既有…
  action_required?: { taskId: string; kind: "hil"|"spec_approval"|"acceptance"|"forwarded_lead"; label?: string; url?: string };
}
```

```ts
// frontend/src/stores/chat.ts（两处 switch 内，与 task_completed 并列）
if (frame.action_required) {
  const { taskId, kind, label, url } = frame.action_required;
  patchTask(taskId, { pendingAction: kind, actionLabel: label || kind, actionUrl: url || "" } as any);
}
```

`MessageItem.vue` 任务卡：`pendingAction` 存在时显示一行按钮文案（`hil` → "去发起真机验证" 调 `/api/tasks/:id/action`；`spec_approval`/`acceptance` → "去平台确认" 打开 `actionUrl`）。**不改布局，只加一行。**

---

## 16. 测试方案

| 层 | 文件 | 覆盖 |
|---|---|---|
| 纯函数单测 | `tests/sf-mapping.test.ts` | brief 四字段（含超长截断、空串、`goal` 兜底）、事件→phase、workflow→status、`composeResultText` 分级文案 |
| 契约单测 | `tests/sf-client.test.ts` | 错误文案映射表（10 条）、`maskKey`、`encrypt/decrypt` 往返、`DELETE` 不带 content-type、不设 Origin（mock fetch 断言 headers） |
| 状态机单测 | `tests/sf-poller.test.ts` | `claimSfLink` 乐观锁、终态只 finalize 一次、`waiting_hil` 触发 pause、恢复后 resume、事件 `seq` 去重与补拉 |
| 集成（可选） | `tests/sf-provider.int.test.ts` | 用 `node --test` + 本地 mock HTTP（`tests/fixtures/fake-sf.ts`）跑 dispatch 四步 + 409 重试 |
| 联调脚本 | `scripts/sf-probe.ts` | P0：provision→模板→建项目→草稿→brief→preflight→（若有定义）start→events，逐绿打印状态码与文案 |
| 手工验收 | — | §17 的 10 条验收 |

`package.json` 的 `test` 脚本追加 `tests/sf-mapping.test.ts tests/sf-client.test.ts tests/sf-poller.test.ts`（既有脚本是显式列文件，不写 glob）。

`src/ws/index.ts` 的 barrel 需补两个导出，供 poller 调用：

```ts
export { pauseTaskTimeout, resumeTaskTimeout } from "./server";
```

---

## 17. PR 拆分与验收（每个 PR 独立可回滚）

| PR | 内容 | 验收 | 人日 |
|---|---|---|---|
| **PR-1 地基** | `config.sf`、`secrets.ts`、3 张表 + `tasks` 增列 + `interaction_logs` 枚举、3 个 DAO、`executor_backends` 默认行 | 服务启动无报错；表存在；`SF_ENABLED=0` 时行为与现状逐字节一致（回归 `npm test` + 手工对话一次） | 3 |
| **PR-2 客户端** | `sf/client.ts`、`errors.ts`、`rateLimit.ts`、`scripts/sf-probe.ts`、单测 | probe 在真环境跑到 `preflight` 并打印 `blocked/ready`；错误文案映射断言通过 | 3 |
| **PR-3 绑定** | `ensureBinding`、`sfAdmin.ts`、管理台页面（后端/绑定/配额/就绪/轮换/停用） | 一个新用户首次使用自动开通；重放不重复建；轮换后旧钥 401；停用后再派发给出可读错误 | 5 |
| **PR-4 派发** | `types.ts`、`registry.ts`、`sf/provider.ts`（analysis）、`chat.ts` 插入点、`studio/provider.ts` 重构 | 白名单用户对话确认后进入 SF；任务卡出现"派发/回合"；Studio 用户行为不变 | 5 |
| **PR-5 轮询** | `poller.ts`、`mapping.ts`、`ws/server.ts` 暂停/恢复、`index.ts` 装配 | 分析任务跑到 `completed`；刷新页面能回放阶段；等待人工 >1h 不被超时；重启后继续轮询 | 6 |
| **PR-6 产物** | `artifacts.ts`、`sfArtifacts.ts`、`firmware_link` 写入、结果文案分级 | 一次真实构建产出 `.bin`，sha256 对得上，`/api/software/sf/...` 可下载且越权 404 | 5 |
| **PR-7 取消** | `cancel()`（三级）、`forwardToLeadAgent`、`leads.ts`、`admin.ts` kill 改造、`tasks/:id/action` | 用户说"不做了"只产生 PATCH 指派、**无 cancel 调用**（日志断言）；后台强制终止按层级成功；句柄缺失时降级文案正确 | 4 |
| **PR-8 灰度** | 前端待办 UI、`resolveExecutorKind` 百分比、影子对账脚本、运维文档 | 5%→30% 无回归；关闭开关即回到 Studio | 4 |

**总计约 35 人日**（不含平台方 `definitionId` 配置等待）。

### 验收清单（DoD）

1. `SF_ENABLED=0` 全量回归通过，`git diff` 无行为变化（尤其 `chat.ts` 的 Studio 分支）。
2. 白名单用户 1 次真实需求：`pending→running→completed`，`tasks.executor='sf'`，`sf_task_links` 有 `issue_id/run_id`。
3. 页面刷新后 `GET /api/tasks/:id/stream` 能回放全部阶段（内存流丢失时也能从 `tasks.phases` 展示）。
4. 平台侧 `waiting_hil` 时：本地仍 `running`，`pending_action='hil'`，**超时不触发**；发起 HIL 后恢复计时。
5. 用户说"停一下"：平台侧只出现一次 `PATCH /web/tasks/:id`（`assigneeAgentId`），**零 cancel 调用**。
6. 管理后台强制终止 run 级：远端 `cancelled`，本地 `failed` 且 `result` 含"已被管理员终止（已取消运行 …）"。
7. 强制终止 workflow 级但缺 `generation`：返回"需先完成一次 delivery 对账"，本地仍终止成功。
8. 配额 429：不产生失败终态，阶段显示"排队重试中"，退避后自动恢复。
9. 密钥轮换后旧 `sfu_` 立即 401，下一次派发自动使用新钥（无需重启）。
10. `/api/admin/sf/bindings` 响应中**不含**任何密钥明文（含日志抽查）。

---

## 18. 上线步骤

```text
1  DB：先发 PR-1（新增表/列可空，旧代码不受影响）
2  配置：SF_ENABLED=0 部署（代码到位但关闭）
3  配密钥：SF_PROVISION_KEY_FILE / SF_INGRESS_TOKEN_FILE（0600），SF_KEY_ENC_SECRET（32B base64）
4  probe：docker exec app npm run -s … 或直接 npx tsx scripts/sf-probe.ts，确认 provision/preflight 状态
5  开通 1 个内部账号：管理后台"SF 绑定 → 开通"，核对 projectId 与 quota
6  灰度：SF_ENABLED=1 + SF_ROLLOUT_USER_IDS=<内部账号>，只开 analysis 路径
7  观察 48h：派发成功率、轮询失败率、阶段延迟、超时误杀=0
8  平台方配好 definitionId 后开 SF_RESULT_MODE=code，P2 灰度
9  按百分比 5%→30%→100%
回滚：SF_ENABLED=0（秒级；在飞 SF 任务由 poller 停止轮询并在下次刷新显示"远端可能仍在执行"）
```

---

## 19. 风险与对策（实现期特有）

| 风险 | 表现 | 对策 |
|---|---|---|
| `SCHEMA` 按 `;` 分割 | 新建表语句里若出现分号会被切碎 | 建表语句内禁止分号与注释中的分号；写完跑一次 `initMySQL` 本地验证 |
| 多实例重复轮询 | 同一任务的阶段被推两次、终态落库竞争 | `claimSfLink` 乐观锁 + `completeTaskStream` 幂等（已删流即返回 false） |
| 事件 `seq` 乱序 | 阶段顺序抖动 | 阶段只做展示（前端按到达顺序绘制）；终态以 `run/finished` 与 `delivery` 为准 |
| 用户误触"停止" | 直接把整条计划取消 | 用户侧只转发（§12）；取消必须在管理后台且勾选 force |
| `sfu_` 解密失败（换了 `SF_KEY_ENC_SECRET`） | 所有派发 401 | 启动自检 + 明确错误文案"密钥不可解密，请重新开通/轮换"；密钥轮换走环境变量灰度而非覆盖 |
| 产物落盘撑爆磁盘 | `data/software/sf` 无限增长 | 复用 `softwareArtifacts` 的清理策略；单文件上限 200MB，超限改流式代理不落盘 |
| 人工待办无人处理 | 任务长期挂起占单用户并发额度 | 已有"单用户 1 任务"限制会阻塞新任务 → 待办超 2h 自动发系统消息提醒；48h 自动转 `failed("等待人工超时")` |

---

## 20. 与现有文档的关系

- 架构/差距/分期/验收视角：[执行器替换与SF平台接入方案.md](执行器替换与SF平台接入方案.md)（第一~九部分）。
- 本文替换其「第五部分 E1–E14」的实现细节，两者冲突时**以本文为准**（本文更新的点：`tasks.status` 不加枚举值、`claimSfLink` 乐观锁、`timeoutOrphanTasks` 加 `executor<>'sf'`、取消走 `forwardToLeadAgent`）。
- 平台方口头确认的接口契约单独记在 `docs/sf-contract-notes.md`（cancel 三级、`generation/revision` 来源待核）。
