# 对话执行时序图（SF plan 主路径）

> 配套：[对接步骤-我方版](SF对接步骤-我方版.md)、[上线运维手册](SF上线运维手册.md)。
> Studio/OmniHIL 链路已于 2026-12-09 删除，本文只描述现存链路（SF plan 主路径 + assign 轻量路径）。
> 图中的 `→` 是请求/下游调用，`⇢` 是回执；`SSE` 指 `POST /api/chat` 打开的 text/event-stream，前端一直读到任务终态。
>
> **2026-12-16 更新**：poller 收到 `pendingReviewDecision` 后先调用审查裁决助手（`src/executors/sf/reviewAgent.ts`）。能依据已确认需求决定时直接自动调用 `/review-decision`，不进入下方的人工节点；只有助手选择问用户或调用/提交失败降级时，才出现 `action_required kind=plan_review` 的简单选项。下文时序图描述的是需要人工时的分支。

## 1. 主路径：一句话需求 → 合入主干 → 客户验收

![对话执行时序（plan 主路径）](assets/sf-sequence-main.png)

> 下面是对应的 Mermaid 源码（GitHub/VS Code/文档站可直接渲染；改图改这里，重新导出的 PNG 放 `docs/assets/`）。

```mermaid
sequenceDiagram
    autonumber
    actor U as 用户
    participant FE as 前端 SSE
    participant API as cloudAgent API
    participant LLM as 分类/简报 LLM
    participant P as SF Provider
    participant SF as SF 控制面
    participant F as 项目总指挥 foreman
    participant T as 实施/审查 Agent
    participant G as Git 主干
    participant PL as SF Poller
    participant DB as MySQL

    U->>FE: 输入需求
    FE->>API: POST /api/chat message
    API->>LLM: detectTaskCategory
    LLM-->>API: category=code
    API->>LLM: buildRequirementBrief
    LLM-->>API: brief + questions
    API->>DB: requirement_briefs status=clarifying/awaiting_confirmation
    API-->>FE: SSE status=brief / brief / text
    opt 需要澄清
        U->>FE: 回答关键问题
        FE->>API: POST /api/chat message
        API-->>FE: SSE brief status=awaiting_confirmation
    end
    U->>FE: 点「确认并开始」
    FE->>API: POST /api/chat action=confirm
    API->>DB: tasks 行（executor=sf，先落库，外键要求）
    API->>P: dispatch(ctx)
    P->>SF: GET /web/projects（读 intakeAgentId）
    opt 项目无总指挥
        P->>SF: MCP initialize_project（bundleTemplate）
        SF-->>P: intakeAgentId + roomReady
    end
    P->>SF: POST /web/delivery-plans（title/goal/criteria）
    SF-->>P: planId，status=proposed
    P->>SF: POST /web/delivery-plans/:id/start
    SF->>F: 同事务入队拆解运行
    SF-->>P: coordinatorRunId + coordinatorRun + blockedReason
    P->>DB: sf_task_links（plan_id、issue_id=planId、coordinatorRunId）
    API-->>FE: SSE task + 种子阶段帧（已建计划/总指挥拆解中）
    Note over FE,API: SSE 保持打开，直到任务终态
    F->>SF: coordinate_plan → 拆解为带依赖的波次任务
    SF-->>PL: total>0，任务按 planPosition 推进
    T->>G: 实施提交 → 独立审查 → 平台自动合流
    SF->>G: ready 之前写 git.mergedCommitSha
    SF-->>PL: displayStatus=ready
    PL->>DB: pending_action=plan_ready（暂停本地超时）
    PL-->>FE: action_required kind=plan_ready + 阶段帧
    U->>FE: 点「确认验收」
    FE->>API: POST /api/tasks/:id/action kind=plan_accept
    API->>SF: POST /web/delivery-plans/:id/accept
    SF-->>API: status=completed + acceptedAt
    PL->>DB: tasks.status=completed + result（分支/提交/PR/已合入）
    API-->>FE: SSE task_completed
```

**纯文本时序（无渲染环境时看这段）**

```text
用户 → 前端：需求原话
前端 → /api/chat（SSE）：message
  → LLM 分类 = code
  → LLM 生成需求简报（可能带 clarifying 问题）
  → 落 requirement_briefs；推 {status:"brief"}{brief}{text}
（可选）用户回答澄清 → 再发一条 message → 简报转 awaiting_confirmation
用户点确认 → /api/chat {action:"confirm", briefId}
  → 先建 tasks 行（executor=sf）
  → Provider：ensureBinding → ensureForeman（必要时 initialize_project）
  → POST /web/delivery-plans → POST .../start（平台派发总指挥）
  → 写 sf_task_links；推种子阶段帧 + {task}
平台：总指挥拆解 → 实施 → 独立审查 → 自动合流 → displayStatus=ready
Poller（5s）：读 plan + /delivery → 推阶段帧 → 挂 plan_ready 待办（暂停超时）
用户点确认验收 → /api/tasks/:id/action {kind:"plan_accept"}
  → POST .../accept → status=completed
Poller：落终态 + 结果文本 → SSE {task_completed}
```

## 2. 受阻/待办的四种恢复路径

![待办与恢复路径](assets/sf-sequence-recovery.png)

```mermaid
sequenceDiagram
    autonumber
    participant PL as SF Poller
    participant FE as 前端
    participant API as cloudAgent API
    participant SF as SF 控制面

    PL->>SF: GET /web/delivery-plans/:id
    alt 拆解中：displayStatus=blocked 且 coordinatorRun 运行中
        PL-->>FE: 只推阶段帧（不挂待办）
    else 等待客户回答
        PL-->>FE: action_required kind=plan_blocked（文案：用「提交计划反馈」回答）
        FE->>API: action kind=plan_feedback + 回答文本
        API->>SF: POST .../feedback
    else 总指挥未提交拆解 / 执行失败波次
        PL-->>FE: action_required kind=plan_blocked（文案：可 resume）
        FE->>API: action kind=plan_resume
        API->>SF: POST .../resume
    else 审查要求产品取舍
        PL-->>FE: action_required kind=plan_review
        FE->>API: action kind=plan_review + decision
        API->>SF: POST .../review-decision
    else 总指挥 running 且 10 分钟零产出
        PL-->>FE: action_required kind=plan_stalled（取消该计划后重派）
    else 计划 ready
        PL-->>FE: action_required kind=plan_ready
        FE->>API: action kind=plan_accept
        API->>SF: POST .../accept
    end
```

> 实测两类高频受阻：`blockedReason="等待客户回答"`（要 feedback，resume 无效）、
> `missing_mcp_publish_action`（总指挥读完上下文没调 `coordinate_plan`，resume 后 84s 补齐）。

## 3. 与轻量路径（assign）的对照

### 3.1 assign（单任务直指派，`SF_COLLAB_FLOW=assign`）

```mermaid
sequenceDiagram
    autonumber
    participant API as cloudAgent API
    participant SF as SF 控制面
    participant PL as SF Poller

    API->>SF: POST /web/tasks（title/goal/agentId/start=true）
    SF-->>API: id + identifier + run
    API->>PL: 记 sf_task_links（issue_id=taskId、external_run_id）
    PL->>SF: GET /web/tasks/:id + /timeline
    alt in_review
        PL-->>API: 待办 merge_review（本模板要求走计划审查，人工合入）
    else done
        PL-->>API: 终态 + 提交/分支/PR
    end
```

## 4. 关键帧与接口速查

| 方向 | 名称 | 说明 |
|---|---|---|
前端 → 服务 | `POST /api/chat` | `{message}` 或 `{action:"confirm"/"retry"/"cancel", briefId}` |
服务 → 前端 | `{status:"brief"}` / `{brief}` / `{text}` / `{error}` / `[DONE]` | 简报阶段帧 |
服务 → 前端 | `{task}` | 任务卡出现（本地 taskId） |
服务 → 前端 | `{phase:{phase_name, step, detail}}` | 阶段帧（派发/计划拆解/计划推进/等待人工） |
服务 → 前端 | `{action_required:{taskId, kind, label}}` | 待办入口 |
服务 → 前端 | `{task_completed}` / `{task_failed}` / `{task_timeout}` | 终态 |
前端 → 服务 | `POST /api/tasks/:id/action` | `plan_accept`/`plan_feedback`/`plan_resume`/`plan_review`/`git_accept`/`forward_lead`/`sync_now` |
服务 → SF | `POST /web/delivery-plans` → `/start` | 建计划并派发总指挥 |
服务 → SF | `GET /web/delivery-plans/:id` + `/delivery` | 轮询状态机与计划内任务 |
服务 → SF | `/feedback` / `/resume` / `/review-decision` / `/accept` / `/cancel` | 四类待办与取消 |
服务 → SF | MCP `initialize_project` / `post_room_message` | 挂模板 & 讨论区转交（仅 MCP 面提供） |

## 5. 时序里的三条不变量

1. **先落 `tasks` 行再派发 SF**：`sf_task_links` 对 `tasks` 有外键，顺序反了 poller 永远看不到任务。
2. **待办必暂停超时**：进 `pending_action` 调 `pauseTaskTimeout`，人工处理后 `resumeTaskTimeout`，所以 1h 超时不会误杀在等人审的计划。
3. **事实源在平台，本地只是投影**：阶段/待办/终态都由 poller 用 REST 事实推导；SSE 只是展示，断线重连以 DB 为准。
