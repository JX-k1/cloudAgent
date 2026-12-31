import { http } from "./client";
import type { ChatAttachment, RequirementBrief } from "@/types";
import type { PlatformScope } from "@/utils/platformScope";
import type { HomeStarterIdea } from "@/utils/homeStarterIdeas";
import type { ProductInspiration } from "../../../src/productInspirations";

export interface PageResult<T> {
  list: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DbStats {
  userCount: number;
  conversationCount: number;
  messageCount: number;
}

export interface TaskStats {
  total: number;
  pending: number;
  running: number;
  completed: number;
  failed: number;
}

export interface AdminUser {
  id: number;
  username: string;
  phone: string | null;
  is_admin: number;
  created_at: string;
  conversation_count: number;
  message_count: number;
}

export interface AdminConversation {
  id: number;
  title: string;
  username: string;
  user_id: number;
  category: string;
  product_id?: number | null;
  product_name?: string | null;
  message_count: number;
  task_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminConversationMessage {
  id: number;
  conversation_id: number;
  role: string;
  content: string;
  attachments?: ChatAttachment[] | null;
  created_at: string | null;
}

export interface AdminProduct {
  id: number;
  user_id: number;
  username: string;
  name: string;
  brief: string | null;
  status: "active" | "archived";
  cover_url?: string | null;
  conversation_count: number;
  hardware_count: number;
  eda_count: number;
  created_at: string;
  updated_at: string;
}

/** 后台「产品封面」：内置/自定义封面预设，新产品没有封面时随机取一张 */
export interface AdminProductCoverPreset {
  id: number;
  label: string;
  url: string;
  mime: string;
  sizeBytes: number;
  /** 内置封面（来自 assets/product-covers，只能停用不能删除） */
  builtin: boolean;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
}

export interface AdminRequirementBriefEvent {
  id: number;
  briefId: string;
  conversationId: number;
  userId: number;
  eventType: string;
  version: number;
  actor: string;
  payload: unknown;
  createdAt: string;
}

export interface AdminRequirementBriefSummary {
  id: string;
  messageId: number | null;
  conversationId: number;
  userId: number;
  username: string;
  conversationTitle: string;
  productId: number | null;
  productName: string | null;
  status: RequirementBrief["status"];
  version: number;
  feasibilityLevel: "ok" | "caution" | "blocked";
  taskId: string | null;
  executionStatus: string | null;
  summary: string;
  taskName: string;
  questionCount: number;
  planCount: number;
  updatedAt: string;
  createdAt: string;
  confirmedAt: string | null;
}

export interface AdminRequirementBriefDetail
  extends AdminRequirementBriefSummary {
  brief: RequirementBrief;
  events: AdminRequirementBriefEvent[];
}

export interface AdminRequirementBriefStats {
  clarifying: number;
  awaiting_confirmation: number;
  confirmed: number;
  cancelled: number;
  total: number;
}

export interface AdminRequirementBriefList {
  list: AdminRequirementBriefSummary[];
  total: number;
  page: number;
  pageSize: number;
  stats: AdminRequirementBriefStats;
}

export interface SoftwareKnowledgeItem {
  id: number;
  slug: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
  docsRoute?: string;
}

export interface SoftwareSkillItem {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  tags: string;
  steps_json: string | null;
  checklist_json: string | null;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
  docsRoute?: string;
}

export interface KnowledgeSource {
  docsSiteUrl: string;
  mcpUrl: string;
  enabled: boolean;
  readOnly: boolean;
}

/** 文档站 MCP 接入配置：overrides 为后台保存值，defaults 为内置默认值 */
export interface DocsSettingsOverrides {
  mcpUrl: string | null;
  docsSiteUrl: string | null;
  enabled: boolean | null;
  requestTimeoutMs: number | null;
  initTimeoutMs: number | null;
}

export interface DocsSettingsDefaults {
  mcpUrl: string;
  docsSiteUrl: string;
  enabled: boolean;
  requestTimeoutMs: number;
  initTimeoutMs: number;
}

export interface DocsSettings {
  /** 当前生效值 */
  mcpUrl: string;
  docsSiteUrl: string;
  enabled: boolean;
  requestTimeoutMs: number;
  initTimeoutMs: number;
  overrides: DocsSettingsOverrides;
  defaults: DocsSettingsDefaults;
  updatedAt?: string;
}

export interface DocsSettingsInput {
  mcpUrl?: string | null;
  docsSiteUrl?: string | null;
  enabled?: boolean | null;
  requestTimeoutMs?: number | null;
  initTimeoutMs?: number | null;
}

export interface DocsMcpProbe {
  ok: boolean;
  url: string;
  tools: string[];
  pageCount: number;
  samples: string[];
  warning?: string;
  error?: string;
}

export interface ToolAuditItem {
  id: number;
  user_id: number | null;
  conversation_id: number | null;
  tool_name: string;
  permission: string;
  args_json: string | null;
  result_preview: string | null;
  status: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
}

export interface AdminFeedback {
  id: number;
  username: string;
  rating: number;
  message_preview: string;
  comment: string | null;
  created_at: string;
}

export interface CodingTask {
  id: number;
  task_id: string;
  conversation_id: number;
  user_id: number;
  task_name: string;
  task_description: string | null;
  status: string;
  /** 执行后端：sf / productjson */
  executor?: string;
  /** 远端任务标识（SF issueId） */
  external_id?: string | null;
  /** SF 交付计划 planId（plan 模式才有；终止整条计划用） */
  sf_plan_id?: string | null;
  /** 待人工动作：hil / spec_approval / acceptance / forwarded_lead */
  pending_action?: string | null;
  result: string | null;
  firmware_link: string | null;
  created_at: string;
  updated_at: string;
}

export interface AdminInteractionLog {
  id: number;
  conversation_id: number | null;
  user_id: number | null;
  task_id: string | null;
  channel: string;
  direction: "out" | "in" | string;
  event_type: string;
  method: string | null;
  path: string | null;
  status_code: number | null;
  ok: number | null;
  payload: string | null;
  created_at: string;
}

export interface AdminSmsSettings {
  enabled: boolean;
  apiId: string;
  apiKeyConfigured: boolean;
  apiUrl: string;
  codeSecretConfigured: boolean;
  codeTtlSeconds: number;
  codeCooldownSeconds: number;
  updatedAt?: string;
}

export interface AdminSmsSettingsInput {
  enabled: boolean;
  apiId: string;
  apiKey?: string;
  apiUrl: string;
  codeSecret?: string;
  codeTtlSeconds: number;
  codeCooldownSeconds: number;
}

export interface AdminPlatformSettings {
  name: string;
  versionLabel: string;
  logoUrl: string | null;
  scope: PlatformScope;
  homeStarterIdeas: HomeStarterIdea[];
  productInspirations: ProductInspiration[];
  updatedAt?: string;
}

export interface AdminHardwareSettings {
  artifactDir: string;
  dailyGenerateLimit: number;
  /** 器件选型工具循环：墙钟时间上限（秒，120–1800） */
  specAgentDeadlineSeconds: number;
  /** 需求简报 hardwareRequirement 字段最大字符数（100–4000） */
  requirementMaxChars: number;
  /** 是否启用网络器件库（Huaqiu）检索 */
  huaqiuSearchEnabled: boolean;
  /** 每次生成最多下载导入多少颗网络器件（0–10，0 = 只搜不下载） */
  partDownloadQuota: number;
  /** 下载件试跑门禁：strict / warn / off */
  reviewMode: "strict" | "standard" | "relaxed";
  partGateMode: "strict" | "warn" | "off";
  /** 是否允许在对话里自动生成硬件设计（关闭后对话只跑软件生成） */
  conversationHardwareEnabled: boolean;
  /** PCB 布局分散代价权重（0 = 关闭，走事后铺开；20 为推荐值） */
  spreadCost: number;
  /** 分散代价启用阈值：板面积/器件数（mm²/器件） */
  spreadMinSlack: number;
  updatedAt?: string;
}

export interface AdminSoftwareSettings {
  /** 数据库里的显式配置（空串/0 表示使用默认值） */
  settings: {
    productJsonMode: "" | "off" | "auto" | "force";
    productJsonLive: "" | "off" | "auto" | "required";
    productJsonBase: string;
    productJsonUser: string;
    hasPassword: boolean;
    generatorDir: string;
    artifactDir: string;
    trainTimeoutSeconds: number;
    firmwareTimeoutSeconds: number;
    pollIntervalSeconds: number;
    specAttempts: number;
    updatedAt?: string;
  };
  /** 合并后台 + 默认值后的生效值（不含明文密码） */
  resolved: {
    mode: "off" | "auto" | "force";
    live: "off" | "auto" | "required";
    base: string;
    user: string;
    hasPassword: boolean;
    dir: string;
    artifactDir: string;
    trainTimeoutSec: number;
    firmwareTimeoutSec: number;
    pollIntervalSec: number;
    specAttempts: number;
  };
  /** 参数默认值（后台未显式保存时表单按它预填） */
  defaults: {
    productJsonMode: "off" | "auto" | "force";
    productJsonLive: "off" | "auto" | "required";
    productJsonBase: string;
    productJsonUser: string;
    hasPassword: boolean;
    generatorDir: string;
    artifactDir: string;
    trainTimeoutSeconds: number;
    firmwareTimeoutSeconds: number;
    pollIntervalSeconds: number;
    specAttempts: number;
  };
}

export interface AdminSoftwareSettingsInput {
  productJsonMode?: "" | "off" | "auto" | "force";
  productJsonLive?: "" | "off" | "auto" | "required";
  productJsonBase?: string;
  productJsonUser?: string;
  /** 留空表示不修改 */
  productJsonPassword?: string;
  clearPassword?: boolean;
  generatorDir?: string;
  artifactDir?: string;
  trainTimeoutSeconds?: number;
  firmwareTimeoutSeconds?: number;
  pollIntervalSeconds?: number;
  specAttempts?: number;
}

export interface AdminLibraryReport {  generatedAt: string;
  official: {
    symbolsDir: string;
    footprintsDir: string;
    libraryCount: number;
    symbolCount: number;
    footprintLibraryCount: number;
    footprintCount: number;
    top: Array<{ library: string; symbols: number }>;
  } | null;
  curated: {
    dirs: string[];
    libraryCount: number;
    symbolCount: number;
    libraries: Array<{
      lib: string;
      path: string;
      file: string;
      symbolCount: number;
      symbols: Array<{ name: string; pins: number; footprint: string | null }>;
    }>;
  };
}

export interface AdminModelConfig {
  id: number;
  displayName: string;
  modelName: string;
  apiKeyConfigured: boolean;
  baseURL: string;
  temperature: number;
  systemPrompt: string;
  maxHistoryTokens: number;
  maxOutputTokens: number;
  enabled: boolean;
  isDefault: boolean;
  sortOrder: number;
  updatedAt?: string;
}

export interface AdminModelScopeDefault {
  scope: "chat" | "hardware" | "eda";
  modelConfigId: number | null;
  modelName: string | null;
}

export interface AdminModelConfigInput {
  displayName?: string;
  modelName?: string;
  apiKey?: string;
  baseURL?: string;
  temperature?: number;
  systemPrompt?: string;
  maxHistoryTokens?: number;
  maxOutputTokens?: number;
  enabled?: boolean;
  isDefault?: boolean;
  sortOrder?: number;
}

export interface AdminHardwareTokenSummary {
  calls: number;
  generateCalls: number;
  repairCalls: number;
  /** 其中结果失败的任务数（失败同样计次数与 token） */
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface AdminHardwareTokenDaily {
  date: string;
  calls: number;
  generateCalls: number;
  repairCalls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminHardwareTokenByModel {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface AdminHardwareTokenByUser {
  userId: number | null;
  username: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminHardwareTokenLog {
  id: number;
  userId: number;
  username: string;
  model: string;
  kind: string;
  /** success=产出可用设计，failed=失败（失败同样计次数与 token） */
  status: string;
  error: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface AdminHardwareTokenReport {
  days: number;
  today: AdminHardwareTokenSummary;
  period: AdminHardwareTokenSummary;
  daily: AdminHardwareTokenDaily[];
  byModel: AdminHardwareTokenByModel[];
  byUser: AdminHardwareTokenByUser[];
  recent: AdminHardwareTokenLog[];
}

export interface AdminEdaChatProject {
  id: string;
  name: string;
  device_id: string;
  user_id: number;
  username: string | null;
  product_id: number | null;
  product_name: string | null;
  message_count: number;
  call_count: number;
  total_tokens: number;
  last_message_at: string | null;
}

export interface AdminEdaChatStats {
  projectCount: number;
  messageCount: number;
  totalCalls: number;
  totalTokens: number;
  todayCalls: number;
  todayTokens: number;
}

export interface AdminEdaChatSettings {
  dailyChatLimit: number;
  updatedAt?: string;
}

export interface AdminEdaTool {
  name: string;
  label: string;
  mode: "read" | "write";
  channel: "project" | "schematic" | "pcb" | "supplier";
  description: string;
}

export interface AdminEdaPlugin {
  name: string;
  kind: "kicad" | "connector" | "external";
  required: boolean;
  description: string;
  requirement: string;
}

export interface AdminEdaTools {
  tools: AdminEdaTool[];
  plugins: AdminEdaPlugin[];
}

export interface AdminEdaChatTokenSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface AdminEdaChatTokenDaily {
  date: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminEdaChatTokenByModel {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  avgDurationMs: number | null;
}

export interface AdminEdaChatTokenByUser {
  userId: number | null;
  username: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminEdaChatTokenLog {
  id: number;
  userId: number;
  username: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface AdminEdaChatTokenReport {
  days: number;
  today: AdminEdaChatTokenSummary;
  period: AdminEdaChatTokenSummary;
  daily: AdminEdaChatTokenDaily[];
  byModel: AdminEdaChatTokenByModel[];
  byUser: AdminEdaChatTokenByUser[];
  recent: AdminEdaChatTokenLog[];
}

export type AdminModelUsageScope = "chat" | "hardware" | "eda";

export interface AdminModelUsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AdminModelUsageScopeTotals extends AdminModelUsageTotals {
  scope: AdminModelUsageScope;
}

export interface AdminModelUsageScopeDetail extends AdminModelUsageTotals {
  models: string[];
}

export interface AdminModelUsageByUser extends AdminModelUsageTotals {
  userId: number | null;
  username: string;
  scopes: Record<AdminModelUsageScope, AdminModelUsageScopeDetail>;
}

export interface AdminModelUsageByModel extends AdminModelUsageTotals {
  scope: AdminModelUsageScope;
  model: string;
  users: number;
}

export interface AdminModelUsageByUserModel extends AdminModelUsageTotals {
  userId: number | null;
  username: string;
  scope: AdminModelUsageScope;
  model: string;
}

export interface AdminModelUsageDaily {
  date: string;
  calls: number;
  totalTokens: number;
  chatTokens: number;
  hardwareTokens: number;
  edaTokens: number;
}

export interface AdminModelUsageRecent {
  userId: number | null;
  username: string;
  scope: AdminModelUsageScope;
  model: string;
  kind: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  createdAt: string;
}

export interface AdminModelUsagePeriod {
  totals: AdminModelUsageTotals;
  scopes: AdminModelUsageScopeTotals[];
}

export interface AdminModelUsageReport {
  days: number;
  generatedAt: string;
  today: AdminModelUsagePeriod;
  period: AdminModelUsagePeriod;
  byModel: AdminModelUsageByModel[];
  daily: AdminModelUsageDaily[];
}

export interface AdminModelUsageRecordPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: AdminModelUsageRecent[];
}

export interface AdminModelUsageUserPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: AdminModelUsageByUser[];
}

export interface AdminModelUsageDetailPage {
  days: number;
  page: number;
  pageSize: number;
  total: number;
  list: AdminModelUsageByUserModel[];
}

export interface AdminEdaChatMessage {
  id: number;
  role: "human" | "ai";
  content: string;
  created_at: string;
}

export const adminApi = {
  edaChats: (page: number, pageSize: number, keyword = "") =>
    http
      .get<{ list: AdminEdaChatProject[]; total: number; page: number; pageSize: number }>(
        "/admin/eda-chats",
        { params: { page, pageSize, keyword } },
      )
      .then((r) => r.data),
  edaChatMessages: (projectId: string) =>
    http
      .get<{ messages: AdminEdaChatMessage[] }>(`/admin/eda-chats/${projectId}/messages`)
      .then((r) => r.data),
  edaChatStats: () =>
    http.get<AdminEdaChatStats>("/admin/eda-chat-stats").then((r) => r.data),
  edaChatSettings: () =>
    http.get<AdminEdaChatSettings>("/admin/eda-chat-settings").then((r) => r.data),
  edaTools: () =>
    http.get<AdminEdaTools>("/admin/eda-tools").then((r) => r.data),
  edaChatTokenUsage: (days = 7) =>
    http
      .get<AdminEdaChatTokenReport>("/admin/eda-chat-token-usage", { params: { days } })
      .then((r) => r.data),
  updateEdaChatSettings: (dailyChatLimit: number) =>
    http
      .put<AdminEdaChatSettings>("/admin/eda-chat-settings", { dailyChatLimit })
      .then((r) => r.data),

  stats: () => http.get<DbStats>("/admin/stats").then((r) => r.data),
  taskStats: () => http.get<TaskStats>("/admin/task-stats").then((r) => r.data),

  users: (page: number, pageSize: number, keyword = "") =>
    http.get<PageResult<AdminUser>>("/admin/users", { params: { page, pageSize, keyword } }).then((r) => r.data),
  addUser: (username: string, password: string, phone = "", isAdmin = false) =>
    http
      .post("/admin/users", { username, password, phone, isAdmin })
      .then((r) => r.data),
  setUserRole: (id: number, isAdmin: boolean) =>
    http.put(`/admin/users/${id}/role`, { isAdmin }).then((r) => r.data),
  deleteUser: (id: number) => http.delete(`/admin/users/${id}`).then((r) => r.data),
  changePassword: (id: number, password: string) =>
    http.put(`/admin/users/${id}/password`, { password }).then((r) => r.data),

  conversations: (page: number, pageSize: number, keyword = "") =>
    http.get<PageResult<AdminConversation>>("/admin/conversations", { params: { page, pageSize, keyword } }).then((r) => r.data),
  deleteConversation: (id: number) => http.delete(`/admin/conversations/${id}`).then((r) => r.data),
  conversationMessages: (id: number) =>
    http.get<AdminConversationMessage[]>(`/admin/conversations/${id}/messages`).then((r) => r.data),

  products: (params: {
    page: number;
    pageSize: number;
    keyword?: string;
    status?: "active" | "archived" | "all";
    userId?: number;
  }) =>
    http
      .get<PageResult<AdminProduct> & { counts: { active: number; archived: number } }>(
        "/admin/products",
        { params },
      )
      .then((r) => r.data),
  archiveProduct: (id: number) =>
    http.post(`/admin/products/${id}/archive`).then((r) => r.data),
  restoreProduct: (id: number) =>
    http.post(`/admin/products/${id}/restore`).then((r) => r.data),
  deleteProduct: (id: number) =>
    http.delete(`/admin/products/${id}`).then((r) => r.data),

  productCovers: () =>
    http
      .get<{ presets: AdminProductCoverPreset[] }>("/admin/product-covers")
      .then((r) => r.data.presets),
  uploadProductCover: (dataUrl: string, label?: string) =>
    http
      .post<{ preset: AdminProductCoverPreset }>("/admin/product-covers", { dataUrl, label })
      .then((r) => r.data.preset),
  updateProductCover: (
    id: number,
    payload: { label?: string; enabled?: boolean; sortOrder?: number },
  ) =>
    http
      .patch<{ preset: AdminProductCoverPreset }>(`/admin/product-covers/${id}`, payload)
      .then((r) => r.data.preset),
  deleteProductCover: (id: number) =>
    http.delete(`/admin/product-covers/${id}`).then((r) => r.data),
  backfillProductCovers: () =>
    http
      .post<{ assigned: number; total: number }>("/admin/product-covers/backfill")
      .then((r) => r.data),

  requirementBriefs: (params: {
    page: number;
    pageSize: number;
    status?: string;
    keyword?: string;
  }) =>
    http
      .get<AdminRequirementBriefList>("/admin/requirement-briefs", { params })
      .then((r) => r.data),
  requirementBrief: (briefId: string) =>
    http
      .get<AdminRequirementBriefDetail>(`/admin/requirement-briefs/${encodeURIComponent(briefId)}`)
      .then((r) => r.data),
  knowledgeSource: () =>
    http.get<KnowledgeSource>("/admin/knowledge-source").then((r) => r.data),

  docsSettings: () =>
    http.get<DocsSettings>("/admin/docs-settings").then((r) => r.data),
  updateDocsSettings: (payload: DocsSettingsInput) =>
    http.put<DocsSettings>("/admin/docs-settings", payload).then((r) => r.data),
  testDocsMcp: (mcpUrl?: string) =>
    http.post<DocsMcpProbe>("/admin/docs-settings/test", { mcpUrl }).then((r) => r.data),

  softwareKnowledge: () =>
    http
      .get<{ list: SoftwareKnowledgeItem[] }>("/admin/software-knowledge")
      .then((r) => r.data.list),

  softwareSkills: () =>
    http
      .get<{ list: SoftwareSkillItem[] }>("/admin/software-skills")
      .then((r) => r.data.list),

  toolAudits: (params: {
    page: number;
    pageSize: number;
    tool?: string;
    status?: string;
  }) =>
    http
      .get<PageResult<ToolAuditItem>>("/admin/tool-audits", { params })
      .then((r) => r.data),

  feedback: (page: number, pageSize: number, keyword = "", rating?: number) =>
    http
      .get<PageResult<AdminFeedback>>("/admin/feedback", { params: { page, pageSize, keyword, rating } })
      .then((r) => r.data),


  codingTasks: (page: number, pageSize: number, keyword = "", status = "", conversationId?: number) =>
    http
      .get<PageResult<CodingTask>>("/admin/coding-tasks", {
        params: { page, pageSize, keyword, status, conversation_id: conversationId },
      })
      .then((r) => r.data),
  codingTask: (taskId: string) => http.get<CodingTask>(`/admin/coding-tasks/${taskId}`).then((r) => r.data),
  killTask: (taskId: string, options?: { force?: boolean; level?: "run" | "plan" }) =>
    http.post(`/admin/coding-tasks/${taskId}/kill`, options ?? {}).then((r) => r.data),

  hardwareProjects: (page: number, pageSize: number, keyword = "", status = "") =>
    http
      .get<PageResult<AdminHardwareProject>>("/admin/hardware-projects", {
        params: { page, pageSize, keyword, status },
      })
      .then((r) => r.data),
  hardwareJobs: (
    page: number,
    pageSize: number,
    keyword = "",
    status = "",
  ) =>
    http
      .get<AdminHardwareJobPage>("/admin/hardware-jobs", {
        params: { page, pageSize, keyword, status },
      })
      .then((r) => r.data),
  hardwareJob: (id: number) =>
    http
      .get<AdminHardwareJobDetail>(`/admin/hardware-jobs/${id}`)
      .then((r) => r.data),
  hardwareStats: () =>
    http.get<AdminHardwareStats>("/admin/hardware-stats").then((r) => r.data),
  hardwareTokenUsage: (days = 7) =>
    http
      .get<AdminHardwareTokenReport>("/admin/hardware-token-usage", {
        params: { days },
      })
      .then((r) => r.data),
  modelUsage: (days = 7) =>
    http
      .get<AdminModelUsageReport>("/admin/model-usage", {
        params: { days },
      })
      .then((r) => r.data),
  modelUsageRecords: (params: {
    days: number;
    page: number;
    pageSize: number;
    scope?: AdminModelUsageScope | "";
  }) =>
    http
      .get<AdminModelUsageRecordPage>("/admin/model-usage/records", { params })
      .then((r) => r.data),
  modelUsageUsers: (params: { days: number; page: number; pageSize: number }) =>
    http
      .get<AdminModelUsageUserPage>("/admin/model-usage/users", { params })
      .then((r) => r.data),
  modelUsageDetails: (params: { days: number; page: number; pageSize: number }) =>
    http
      .get<AdminModelUsageDetailPage>("/admin/model-usage/details", { params })
      .then((r) => r.data),
  hardwareProject: (id: number) =>
    http
      .get<{
        project: AdminHardwareProject;
        designs: AdminHardwareDesignSummary[];
        requirement?: string;
        records?: import("./hardware").DesignRecord[];
      }>(`/admin/hardware-projects/${id}`)
      .then((r) => r.data),
  hardwareDesign: (id: number) =>
    http.get<AdminHardwareDesign>(`/admin/hardware-designs/${id}`).then((r) => r.data),
  hardwareDesignArtifacts: (id: number) =>
    http
      .get<AdminHardwareArtifact[]>(`/admin/hardware-designs/${id}/artifacts`)
      .then((r) => r.data),
  deleteHardwareArtifact: (id: number) =>
    http.delete(`/admin/hardware-artifacts/${id}`).then((r) => r.data),
  downloadHardwareArtifact: async (id: number) => {
    const res = await http.get<Blob>(`/admin/hardware-artifacts/${id}/download`, {
      responseType: "blob",
      timeout: 180000,
    });
    const disposition = String(res.headers["content-disposition"] || "");
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const plainMatch = disposition.match(/filename="([^"]+)"/i);
    const raw = utf8Match?.[1] || plainMatch?.[1] || `artifact-${id}.zip`;
    let filename = raw;
    try {
      filename = decodeURIComponent(raw);
    } catch {}
    return { blob: res.data, filename };
  },
  deleteHardwareProject: (id: number) =>
    http.delete(`/admin/hardware-projects/${id}`).then((r) => r.data),

  platform: () =>
    http.get<AdminPlatformSettings>("/admin/platform").then((r) => r.data),
  updatePlatform: (name: string, versionLabel: string) =>
    http
      .put<AdminPlatformSettings>("/admin/platform", { name, versionLabel })
      .then((r) => r.data),
  updatePlatformScope: (scope: PlatformScope) =>
    http
      .put<AdminPlatformSettings>("/admin/platform/scope", { scope })
      .then((r) => r.data),
  updateHomeStarterIdeas: (ideas: HomeStarterIdea[]) =>
    http
      .put<AdminPlatformSettings>("/admin/platform/starter-ideas", { ideas })
      .then((r) => r.data),
  updateProductInspirations: (items: ProductInspiration[]) =>
    http
      .put<AdminPlatformSettings>("/admin/platform/product-inspirations", { items })
      .then((r) => r.data),
  uploadPlatformLogo: (dataUrl: string) =>
    http
      .post<AdminPlatformSettings>("/admin/platform/logo", { dataUrl })
      .then((r) => r.data),
  removePlatformLogo: () =>
    http
      .delete<AdminPlatformSettings>("/admin/platform/logo")
      .then((r) => r.data),

  smsSettings: () =>
    http.get<AdminSmsSettings>("/admin/sms-settings").then((r) => r.data),
  updateSmsSettings: (input: AdminSmsSettingsInput) =>
    http
      .put<AdminSmsSettings>("/admin/sms-settings", input)
      .then((r) => r.data),

  hardwareSettings: () =>
    http.get<AdminHardwareSettings>("/admin/hardware-settings").then((r) => r.data),
  updateHardwareSettings: (input: {
    artifactDir: string;
    dailyGenerateLimit: number;
    specAgentDeadlineSeconds?: number;
    requirementMaxChars?: number;
    huaqiuSearchEnabled?: boolean;
    partDownloadQuota?: number;
    reviewMode?: AdminHardwareSettings["reviewMode"];
    partGateMode?: "strict" | "warn" | "off";
    conversationHardwareEnabled?: boolean;
    spreadCost?: number;
    spreadMinSlack?: number;
  }) =>
    http
      .put<AdminHardwareSettings>("/admin/hardware-settings", input)
      .then((r) => r.data),

  /** 器件库数据：官方 KiCad 库规模 + curated 额外库内容（refresh=true 绕过 60s 缓存） */
  hardwareLibrary: (refresh = false) =>
    http
      .get<AdminLibraryReport>("/admin/hardware-library", { params: { refresh: refresh ? 1 : undefined } })
      .then((r) => r.data),

  /** 软件固件（产品版本 JSON）配置 */
  softwareSettings: () =>
    http.get<AdminSoftwareSettings>("/admin/software-settings").then((r) => r.data),
  updateSoftwareSettings: (input: AdminSoftwareSettingsInput) =>
    http
      .put<AdminSoftwareSettings>("/admin/software-settings", input)
      .then((r) => r.data),

  modelConfigs: () =>
    http.get<AdminModelConfig[]>("/admin/model-configs").then((r) => r.data),
  createModelConfig: (input: AdminModelConfigInput) =>
    http
      .post<AdminModelConfig>("/admin/model-configs", input)
      .then((r) => r.data),
  updateModelConfig: (id: number, input: AdminModelConfigInput) =>
    http
      .put<AdminModelConfig>(`/admin/model-configs/${id}`, input)
      .then((r) => r.data),
  setDefaultModelConfig: (id: number) =>
    http
      .post<AdminModelConfig>(`/admin/model-configs/${id}/default`)
      .then((r) => r.data),
  deleteModelConfig: (id: number) =>
    http.delete(`/admin/model-configs/${id}`).then((r) => r.data),
  modelScopeDefaults: () =>
    http
      .get<AdminModelScopeDefault[]>("/admin/model-configs/scope-defaults")
      .then((r) => r.data),
  setModelScopeDefault: (scope: "chat" | "hardware" | "eda", modelConfigId: number | null) =>
    http
      .put<AdminModelScopeDefault[]>("/admin/model-configs/scope-defaults", {
        scope,
        modelConfigId,
      })
      .then((r) => r.data),

  interactions: (
    params: {
      page: number;
      pageSize: number;
      keyword?: string;
      conversation_id?: number;
      channel?: string;
      user_id?: number;
      /** 精确任务筛选（本地 task_id 或远端 issue id 都可以） */
      task_id?: string;
      /** 1 = 关键词同时匹配 payload（整表扫描，较慢） */
      include_payload?: number;
    },
    timeoutMs?: number,
  ) =>
    http
      .get<PageResult<AdminInteractionLog>>("/admin/interactions", {
        params,
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
      })
      .then((r) => r.data),

};

export interface AdminHardwareProject {
  id: number;
  user_id: number;
  username: string;
  name: string;
  description: string | null;
  source_prompt: string | null;
  source_brief_id: string | null;
  product_id: number | null;
  product_name: string | null;
  status: string;
  current_design_id: number | null;
  current_revision: number | null;
  design_status: string | null;
  design_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminHardwareDesignSummary {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  status: string;
  artifact_count: number;
  created_at: string;
}

export interface AdminHardwareJobSummary {
  baseRevision: number | null;
  revision: number | null;
  id: number;
  userId: number;
  username: string | null;
  projectId: number;
  projectName: string | null;
  kind: "generate" | "revise" | "preview";
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  phase: string | null;
  error: string | null;
  designId: number | null;
  promptPreview: string;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminHardwareJobLog {
  id: number;
  jobId: number;
  message: string;
  createdAt: string;
}

export interface AdminHardwareJobDetail extends AdminHardwareJobSummary {
  instruction: string | null;
  baseRequirement: string | null;
  requirement: string | null;
  prompt: string;
  resultJson: string | null;
  logs: AdminHardwareJobLog[];
}

export interface AdminHardwareJobPage {
  page: number;
  pageSize: number;
  total: number;
  list: AdminHardwareJobSummary[];
}

export interface AdminHardwareArtifact {
  id: number;
  design_id: number;
  type: string;
  filename: string;
  sha256: string;
  size: number;
  created_at: string;
  downloadUrl: string;
}

export interface AdminHardwareStats {
  project_count: number;
  archived_count: number;
  design_count: number;
  artifact_count: number;
  artifact_bytes: number;
  generations_today: number;
}

export interface AdminHardwareDesign {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  spec_json: unknown;
  status: string;
  design_kind?: string;
  kicad_preview_id?: string | null;
  kicad_files_json?: unknown;
  created_at: string;
}

/* ── Software Factory 执行后端（/api/admin/sf/*）─────────────────────────── */

export interface SfBackendSummary {
  id: number;
  kind: string;
  name: string;
  baseUrl: string;
  integrationId: string | null;
  options: Record<string, unknown> | null;
  status: string;
  isDefault: boolean;
  lastCheckAt: string | null;
  hasProvisionKey: boolean;
  hasIngressToken: boolean;
}

export interface SfBinding {
  userId: number;
  backendId: number;
  sfUserId: string;
  factoryId: string;
  defaultProjectId: string;
  projectMap: Record<string, { project_id: string; lead_agent_id?: string }> | null;
  keyPrefix: string | null;
  hasKey: boolean;
  scopes: string[] | null;
  state: "active" | "disabled" | "error" | string;
  provisionedAt: string | null;
  rotatedAt: string | null;
  lastCheckedAt: string | null;
}

export interface SfHealth {
  ok: boolean;
  baseUrl: string;
  releaseVersion: string | null;
  admin: { ok: boolean; detail?: string };
  backend: SfBackendSummary;
}

/** 收件箱通知流的运行时快照（后端进程内计数，不含密钥） */
export interface SfInboxStatus {
  enabled: boolean;
  running: boolean;
  connected: boolean;
  url: string;
  integrationId: string | null;
  resumeFromSeq: number | null;
  lastSeq: number | null;
  lastConnectedAt: string | null;
  lastFrameAt: string | null;
  lastNotificationAt: string | null;
  lastKind: string | null;
  lastImportance: "high" | "normal" | "low" | null;
  received: number;
  duplicates: number;
  high: number;
  normal: number;
  low: number;
  skippedLow: number;
  userWakeups: number;
  issueWakeups: number;
  /** v0.7.26：按通知里的 planId 定向唤醒的次数 */
  planWakeups: number;
  fallbackWakeups: number;
  unmapped: number;
  reconnects: number;
  lastError: string | null;
  lastErrorAt: string | null;
}

export interface SfInboxRecent {
  id: number;
  createdAt: string;
  eventType: string;
  kind: string;
  issueId: string | null;
  /** v0.7.26：计划级通知带的 planId */
  planId: string | null;
  seq: number | null;
  actorName: string | null;
  body: string | null;
}

export const sfAdminApi = {
  overview: () =>
    http
      .get<{ configured: boolean; backend: SfBackendSummary | null }>("/admin/sf/overview")
      .then((r) => r.data),
  backends: () =>
    http.get<{ list: SfBackendSummary[] }>("/admin/sf/backends").then((r) => r.data),
  reloadBackend: () =>
    http
      .post<{ ok: boolean; backend: SfBackendSummary }>("/admin/sf/backends/reload")
      .then((r) => r.data),
  health: (externalCustomerId?: string) =>
    http
      .get<SfHealth>("/admin/sf/health", {
        params: externalCustomerId ? { externalCustomerId } : {},
      })
      .then((r) => r.data),
  bindings: (page: number, pageSize: number, keyword = "") =>
    http
      .get<PageResult<SfBinding>>("/admin/sf/bindings", { params: { page, pageSize, keyword } })
      .then((r) => r.data),
  provision: (userId: number) =>
    http.post<SfBinding>(`/admin/sf/bindings/${userId}/provision`).then((r) => r.data),
  repair: (userId: number) =>
    http.post<SfBinding>(`/admin/sf/bindings/${userId}/repair`).then((r) => r.data),
  rotate: (userId: number) =>
    http.post<SfBinding>(`/admin/sf/bindings/${userId}/rotate`).then((r) => r.data),
  disable: (userId: number) =>
    http.post<SfBinding>(`/admin/sf/bindings/${userId}/disable`).then((r) => r.data),
  enable: (userId: number) =>
    http.post<SfBinding>(`/admin/sf/bindings/${userId}/enable`).then((r) => r.data),
  readiness: (userId: number) =>
    http.get<unknown>(`/admin/sf/bindings/${userId}/readiness`).then((r) => r.data),
  quota: (userId: number) =>
    http.get<unknown>(`/admin/sf/bindings/${userId}/quota`).then((r) => r.data),
  inbox: () =>
    http
      .get<{ status: SfInboxStatus; recent: SfInboxRecent[] }>("/admin/sf/inbox")
      .then((r) => r.data),
};
