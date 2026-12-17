import type { BaseMessage } from "@langchain/core/messages";

export interface MySQLConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  connectionLimit: number;
}

export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  db?: number;
}

export interface UserRow {
  id: number;
  username: string;
  phone: string | null;
  password_hash: string;
  is_admin: number;
  /** 头像文件随机 key；为空表示未上传 */
  avatar_key?: string | null;
  avatar_mime?: string | null;
  created_at: string;
}

export interface SafeUserRow {
  id: number;
  username: string;
  phone: string | null;
  is_admin: number;
  created_at: string;
}

export interface UserSummary extends UserRow {
  conversation_count: number;
  message_count: number;
}

export type ConversationCategory = "none" | "chat" | "code";

export interface ConversationRow {
  id: number;
  user_id: number;
  title: string;
  product_id: number | null;
  category: ConversationCategory;
  created_at: string;
  updated_at: string;
}

export interface ConversationSummary extends ConversationRow {
  message_count: number;
  task_count?: number;
  product_name?: string | null;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  /** 用户消息携带的附件快照（图片 / 普通文件）；老数据为 null */
  attachments?: MessageAttachment[] | null;
  created_at: string;
}

/** 消息里保存的附件快照（不依赖 chat_attachments 行，删库也能说明当时发了什么） */
export interface MessageAttachment {
  /** 附件 ID（chat_attachments.id，也是文件内容地址的末段） */
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  /** 只读访问地址，前端 <img src> / 下载直接引用 */
  url: string;
}

export interface FeedbackRow {
  id: number;
  message_id: number;
  user_id: number;
  rating: number;
  comment: string | null;
  created_at: string;
}

export interface FeedbackSummary {
  id: number;
  message_id: number;
  user_id: number;
  username: string;
  rating: number;
  comment: string | null;
  message_preview: string;
  created_at: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

/** SF（Software Factory）执行后端配置；SF_ENABLED=0 时整条链路不生效 */
export interface SfConfig {
  enabled: boolean;
  base: string;
  publicBase: string;
  provisionKey: string;
  ingressToken: string;
  keyEncSecret: string;
  requestTimeoutMs: number;
  maxRetries: number;
  pollIntervalMs: number;
  pollJitterMs: number;
  eventsPageLimit: number;
  maxPollPerTick: number;
  pauseTimeoutOnAction: boolean;
  /** 恒为 false：用户侧 Agent 永不主动取消远端任务，只转发项目 lead agent */
  userSideAutoCancel: false;
  /** 集成收件箱通知流（一把 sfp_ 覆盖本集成全部客户） */
  inboxEnabled: boolean;
  inboxWs: string;
  /** 协作交付的推进方式：plan=经交付计划（平台主路径，总指挥拆解+自动合流）；assign=轻量直指派 */
  collabFlow: "plan" | "assign";
  /** 初始化项目时挂载的工厂模板 slug（initialize_project 的 bundleTemplate） */
  bundleTemplate: string;
  /** 计划内审查先由对话模型尝试代用户决策；关闭或失败时才下发简化选项给用户 */
  reviewAgentEnabled: boolean;
  /** 审查裁决助手单次判断的墙钟上限（毫秒） */
  reviewAgentTimeoutMs: number;
}

export interface CachedMessage {
  id?: number;
  role: string;
  content: string;
  /** 用户消息的附件快照（见 MessageRow.attachments） */
  attachments?: MessageAttachment[] | null;
}

export interface Session {
  userId: number;
  username: string;
  conversationId: number | null;
  isAdmin: boolean;
}

export interface AppConfig {
  corsOrigins: string[];
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  mysql: MySQLConfig;
  redis: RedisConfig;
  connectorWsPort: number;
  taskTimeoutMs: number;
  interactionLogRetentionDays: number;
  interactionLogMaxRows: number;
  nodeEnv: string;
  sf: SfConfig;
}

export interface TaskPhaseEmit {
  phase_name: string;
  step: string;
  detail: string;
  level?: string;
  parentLevel?: string;
}

export interface TaskRow {
  id: number;
  task_id: string;
  conversation_id: number;
  user_id: number;
  task_name: string;
  task_description: string | null;
  user_message: string | null;
  status: "pending" | "running" | "completed" | "failed" | "timeout";
  /** 执行后端：sf=Software Factory 远端；productjson=本地产品版本 JSON 链 */
  executor: "sf" | "productjson";
  /** 远端任务标识（SF 的 planId）；本地链路为空 */
  external_id: string | null;
  /** 待人工处理的动作：hil / spec_approval / acceptance / merge_review / forwarded_lead */
  pending_action: string | null;
  result: string | null;
  firmware_link: string | null;
  phases: TaskPhaseEmit[] | null;
  created_at: string;
  updated_at: string;
}

export interface ActiveTaskStream {
  res: any;
  conversationId: number;
  userId: number;
  phasesEmitted: any[];
  timeout?: ReturnType<typeof setTimeout>;
  doneResolve?: () => void;
  donePromise?: Promise<void>;
  /** 任务是否已进入终态（完成/失败/超时），用于避免 SSE 关闭时重复落库 */
  settled?: boolean;
  /** 已消耗的执行时长（毫秒），进入人工等待时暂停累计 */
  elapsedMs?: number;
}

export { type BaseMessage };
