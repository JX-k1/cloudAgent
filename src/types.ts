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
  module_chip_id: number | null;
  product_id: number | null;
  category: ConversationCategory;
  created_at: string;
  updated_at: string;
}

export interface ConversationSummary extends ConversationRow {
  message_count: number;
  task_count?: number;
  product_name?: string | null;
  module_chip_name?: string;
  module_chip_type?: string;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  created_at: string;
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

export interface SiteRow {
  id: number;
  name: string;
  omnihil_url: string;
  omnihil_apikey: string;
  status: string;
  last_check_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface CachedMessage {
  id?: number;
  role: string;
  content: string;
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
  wsPort: number;
  connectorWsPort: number;
  wsAuthToken: string;
  taskTimeoutMs: number;
  omnihilTimeoutMs: number;
  interactionLogRetentionDays: number;
  interactionLogMaxRows: number;
  nodeEnv: string;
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
}

export { type BaseMessage };
