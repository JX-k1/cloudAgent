# Studio 客户端 WS 事件协议与参数说明

> 版本：v1（schemaVersion 1，对应 #410/#411/#412/#415 契约）
> 依据：2026-09-17 双会话全链路实测帧（chat→code 两步流程）+ 源码权威定义
> `studio/server/modules/activity/activity-envelope.ts`、`studio/server/routes/ws-client.ts`

本文面向接收 Studio WS 事件流的客户端（浏览器控制台、外部集成方），说明连接方式、
鉴权、订阅、事件信封字段与每种事件类型的参数。

---

## 1. 连接端点

| 项 | 值 |
|---|---|
| URL | `ws://<studio-host>:<port>/ws/executor` |
| 角色 | Studio BFF 为 WS **服务端**，客户端为 **客户**端 |
| 子协议 | 无；纯 JSON 文本帧 |
| Origin | 升级时校验，必须在 Studio `corsOrigins` 白名单内 |

## 2. 连接与鉴权握手

浏览器 WS 无法携带自定义 Header，鉴权在连接内完成（文档 HMAC，非 API Key）：

```
1. Client → connect /ws/executor
2. Server → { "type": "welcome", "challenge": "<随机串>", "ts": <unix秒> }
3. Client → { "type": "auth", "signature": "<hex>" }
        signature = HMAC-SHA256(共享密钥, "challenge:ts")   // 字符串拼接，ts 为十进制秒
4. Server → { "type": "auth_ok" }        鉴权通过
        或  { "type": "auth_failed" } + 关闭连接
```

| 参数 | 说明 |
|---|---|
| `challenge` | 服务端随机质询串，单连接一次性 |
| `ts` | 服务端时间戳；客户端验签时允许 ±5 分钟偏差 |
| 签名密钥 | 部署方下发的共享密钥（`WS_CLIENT_AUTH_TOKEN`），不随 URL 传输 |
| 鉴权时限 | welcome 后 10 秒内必须完成 auth，超时断开 |

## 3. 订阅与取消订阅

鉴权通过后按选择器订阅，服务端只下发**匹配**的事件：

```json
{ "type": "subscribe", "conversationIds": ["rc-587d-0917"] }
{ "type": "subscribe", "taskIds": ["custask_mu59lip1_9f6bd390"] }
{ "type": "unsubscribe", "conversationIds": ["rc-587d-0917"] }
```

| 规则 | 值 |
|---|---|
| 选择器类别 | `taskIds` / `conversationIds`，可增量增删 |
| 每类别上限 | 64 个（#411） |
| 确认帧 | `{"type":"subscribed"}` |
| 单帧上限 | 入站消息 ≤ 16 KiB |
| 旁路 | 控制类事件（`recovery.required`）不受选择器过滤 |

## 4. 心跳与慢消费保护

- 服务端每 **30 秒**发应用层 `ping`，客户端须回 `pong`。
- 发送队列积压超过 **1 MiB**（慢消费者）→ 先推 `recovery.required` 提示帧，随后以
  close code **1013** 断开；客户端应重建连接并用 REST 快照对齐状态。

---

## 5. 事件信封通用字段

每条事件帧（服务端 → 客户端）的结构（`PublicActivityEventV1`）：

| 字段 | 类型 | 必有 | 说明 |
|---|---|---|---|
| `schemaVersion` | `1` | ✓ | 协议版本，当前恒为 `1` |
| `type` | string | ✓ | 事件类型，见 §6 |
| `eventId` | string | ✓ | 64 位 hex。源事实的 sha256 单向摘要：**同一事实重投（重连/重放）ID 不变**，是跨通道去重键（REST 快照与 WS 用同一配方，#412） |
| `occurredAt` | string | ✓ | 事实发生时间，ISO-8601 UTC（如 `2026-09-17T08:39:09.923Z`） |
| `source` | string | ✓ | 事实来源：`studio` / `node` / `forgejo` / `stack-runner` |
| `payload` | object | ✓ | 类型相关参数，见 §7 |
| `taskId` | string | − | 任务 ID（`custask_*`）；身份贫乏的帧可能缺省 |
| `conversationId` | string | − | 会话 ID（`rc-*`） |
| `userId` | string | − | 发起用户 ID |
| `messageId` | string | − | 消息类事件的消息摘要 ID；评论编辑时 messageId 不变、eventId 变 |
| `sourceVersion` | number | − | 同一消息的递增版本，last-version-wins |

实现附加的顶层便捷字段（实测下发中出现，语义等同 payload 内同名字段）：
`role`（string）、`mentions`（string[]）、`reason`（string，仅 `agent.failed`）。

## 6. 事件类型总览

| type | 触发时机 | 本次实测 |
|---|---|---|
| `subscribed` | 订阅选择器生效确认 | ✓ |
| `user.message.created` | 用户（客户）在会话中发出消息 | ✓ |
| `agent.started` | 某角色 Agent 开始一轮工作 | ✓ |
| `agent.message.created` | 某角色 Agent 产出一条消息 | ✓ |
| `agent.completed` | 某角色 Agent 完成一轮工作 | ✓ |
| `agent.failed` | 某角色 Agent 执行失败（含自动重试场景的首败） | ✓ |
| `turn.state.changed` | 任务回合状态迁移 | ✓ |
| `turn.phase.changed` | 回合内阶段迁移 | 契约内定义，本次未触发 |
| `pull_request.opened` | dev 建 PR | ✓ |
| `pull_request.merged` | PR 合入 | ✓ |
| `review.submitted` | reviewer 提交评审 | 契约内定义，本次未触发 |
| `release.created` | Forgejo 产出 Release | 契约内定义，本次未触发 |
| `delivery.ready` | 任务交付物就绪（固件链接可下载） | ✓ |
| `recovery.required` | 慢消费/需恢复提示（控制帧，旁路选择器） | 本次未触发 |

## 7. 各类型 payload 参数明细（附实测样例）

以下样例均摘自 2026-09-17 实测抓帧，长文本以 `…` 截断。

### 7.1 `subscribed`

无业务字段：`{"type":"subscribed"}`。

### 7.2 `user.message.created`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `content` | string | 用户消息全文（以 `@角色` 开头指定受理角色） |
| `mentions` | string[] | 从 content 解析出的被提及角色 |

```json
{
  "type": "user.message.created",
  "eventId": "03315c903a3a…8637af2",
  "messageId": "dec9084aca6b…4823f4254",
  "taskId": "custask_mu598ccg_c27eb4d8",
  "conversationId": "rc-587c-0917",
  "userId": "ref-587a",
  "occurredAt": "2026-09-17T08:15:35.685Z",
  "mentions": ["lead"],
  "payload": {
    "content": "@lead-agent 我的 ESP32 板子只有一个 LED。请确认:能否用不同闪烁节奏…",
    "mentions": ["lead"]
  },
  "schemaVersion": 1
}
```

### 7.3 `agent.started`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `role` | string | `lead` / `dev` / `reviewer` |
| `description` | string | 人类可读描述 |

```json
{ "type": "agent.started", "role": "lead",
  "payload": { "role": "lead", "description": "Lead Agent 开始工作" },
  "taskId": "custask_mu598ccg_c27eb4d8", "conversationId": "rc-587c-0917",
  "occurredAt": "2026-09-17T08:15:35.946Z", "schemaVersion": 1 }
```

### 7.4 `agent.message.created`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `role` | string | 产出消息的角色 |
| `content` | string | 消息全文 |
| `mentions` | string[] | 被提及角色（`customer` 表示面向客户的答复） |
| `requiresResponse` | boolean | 仅当源帧显式携带时出现；透传，不从文本猜测 |

```json
{ "type": "agent.message.created", "role": "lead", "messageId": "e499272d…d107703",
  "payload": { "role": "lead", "content": "@customer 可以，单颗 LED 完全能用不同闪烁节奏区分…",
               "mentions": ["customer"], "requiresResponse": false },
  "conversationId": "rc-587d-0917", "occurredAt": "2026-09-17T08:17:09.894Z", "schemaVersion": 1 }
```

### 7.5 `agent.completed`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `role` | string | 完成角色 |
| `description` | string | 人类可读描述 |
| `success` | boolean | 本轮是否成功 |

```json
{ "type": "agent.completed",
  "payload": { "role": "lead", "description": "Lead Agent 完成任务", "success": true },
  "taskId": "custask_mu598t78_b8b3b85a", "occurredAt": "2026-09-17T08:17:12.345Z", "schemaVersion": 1 }
```

### 7.6 `agent.failed`

| 字段 | 位置 | 说明 |
|---|---|---|
| `role` / `description` / `success:false` | payload | 同上 |
| `reason` | payload + 顶层 | 失败原因摘要 |

失败后系统会自动重试：实测 dev 首败后约 250ms 收到新的 `agent.started`，客户端不应把
`agent.failed` 直接视为任务终态，以 `turn.state.changed → error` / REST 任务状态为准。

```json
{ "type": "agent.failed", "role": "dev", "reason": "Agent 执行过程中遇到错误",
  "payload": { "role": "dev", "description": "Developer Agent 执行失败", "success": false,
               "reason": "Agent 执行过程中遇到错误" },
  "taskId": "custask_mu598ccg_c27eb4d8", "occurredAt": "2026-09-17T08:27:21.574Z", "schemaVersion": 1 }
```

### 7.7 `turn.state.changed`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `state` | string | `running` / `done` / `error` |

任务回合级状态机；`done`/`error` 为回合终态。

```json
{ "type": "turn.state.changed",
  "payload": { "state": "running" },
  "taskId": "custask_mu598ccg_c27eb4d8", "conversationId": "rc-587c-0917",
  "occurredAt": "2026-09-17T08:15:34.686Z", "schemaVersion": 1 }
```

### 7.8 `pull_request.opened` / `pull_request.merged`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `prNumber` | number | Forgejo PR 编号（会话内递增） |
| `title` | string | PR 标题（conventional commit 风格） |
| `description` | string | 人类可读摘要（如 `PR #3 已创建` / `PR #3 已合并`） |

```json
{ "type": "pull_request.merged",
  "payload": { "prNumber": 3, "title": "feat(status_led): add three-state blink status LED indicator",
               "description": "PR #3 已合并" },
  "taskId": "custask_mu59lip1_9f6bd390", "conversationId": "rc-587d-0917",
  "occurredAt": "2026-09-17T08:46:16.218Z", "schemaVersion": 1 }
```

### 7.9 `delivery.ready`

| payload 字段 | 类型 | 说明 |
|---|---|---|
| `firmwareLink` | string | 固件下载链接：由**常驻 uploader 下载服务**签发的稳定 URL，客户端可直接 HTTP GET 下载固件文件 |

`firmwareLink` 由 Studio 侧交付流程产出：从任务 Release 列出产物 → 选出主固件 .bin →
上传至 uploader 服务（经 sha256 digest 校验）→ 返回常驻下载 URL。该 URL 的
host:port 为部署方提供的下载服务地址（与部署环境一致），**不是**会话/容器内部地址，
客户端按"可直接 GET 的文件下载链接"消费即可。

```json
{ "type": "delivery.ready",
  "payload": { "firmwareLink": "http://<uploader-host>:<port>/<下载路径>" },
  "taskId": "custask_mu59lip1_9f6bd390", "userId": "ref-587b",
  "occurredAt": "2026-09-17T08:49:55.205Z", "schemaVersion": 1 }
```

### 7.10 `recovery.required`（控制帧）

慢消费或需要客户端恢复时下发；**不受订阅选择器过滤**。收到后应按 §4 处理。

## 8. 枚举值

| 枚举 | 取值 |
|---|---|
| `role` | `lead`（需求分解/客户对接）、`dev`（编码实现）、`reviewer`（代码评审） |
| `mentions` | `customer`、`lead`、`dev`、`reviewer`（由 `@xxx` 解析归一） |
| `turn.state` | `running`、`done`、`error` |
| `source` | `studio`、`node`、`forgejo`、`stack-runner` |

## 9. 典型两步流程时序（chat → code）

同一 `conversationId` 内，客户端预期按序收到：

```
chat 轮（type=chat 提交）
  user.message.created            客户提问（@lead-agent）
  turn.state.changed  running
  agent.started/message.created/completed  (lead)     方案要点答复
  （lead 首答以 @customer 开头 = chat 轮终态）

code 轮（type=code 提交，同 conversationId）
  user.message.created            客户下达实现指令
  turn.state.changed  running
  agent.started… (dev)            编码实现（可能多轮迭代、可能 agent.failed→自动重启）
  agent.started… (reviewer)       评审
  pull_request.opened             dev 建 PR
  pull_request.merged             PR 合入
  delivery.ready                  firmwareLink 可下载
  turn.state.changed  done        回合终态
```

## 10. 顺序、去重与恢复语义

| 语义 | 说明 |
|---|---|
| 顺序 | 同一会话内 `occurredAt` 非递减（实测 0 回退）。`eventId` 是内容哈希、非序号，**不承担单调语义** |
| 去重 | 以 `eventId` 为键；同一事实经 WS/SSE/REST 任一通道重投，ID 相同 |
| 消息编辑 | 同 `messageId` + 新 `eventId` + 递增 `sourceVersion`，按 last-version-wins 收敛 |
| 重放 | 首连**不重放**历史（桥接从头尾开始）；断线恢复由桥接侧 cursor 续传 |
| 恢复权威 | WS 断开期间，REST 快照（`GET /api/v1/chat/<taskId>` 等）是状态恢复的权威来源 |
| 身份缺省 | `taskId`/`conversationId`/`userId` 为可选字段；缺省时以 REST 快照 join 身份（#412） |

## 11. 附：采集日志的本地附加字段

测试侧抓帧工具（ws-tail）落盘时会在帧外附加字段，**不属于协议**，对接时请忽略：
`loggedAt`（本地落盘时间）、`dir`（`recv`）、`roundMarker`/`conversation`/`at`（测试轮次书签）。

## 12. 源码参考

- 信封与投影：`studio/server/modules/activity/activity-envelope.ts`（`PublicActivityEventV1`）
- WS 端点/鉴权/订阅：`studio/server/routes/ws-client.ts`
- 协议背景：`studio/docs/ws-outbound-messages.md`、`studio/server/ws-executor/client.ts` 头注
