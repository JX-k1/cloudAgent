export type ConversationCategory = "none" | "chat" | "code";

export interface AuthUser {
  userId: number;
  username: string;
  phone: string | null;
  isAdmin: boolean;
  /** 头像地址（/api/user-media/<key>）；为空表示没上传，前端回退到首字母 */
  avatarUrl?: string | null;
}

export interface LoginResult {
  token: string;
  userId: number;
  username: string;
  phone: string | null;
  isAdmin: boolean;
  avatarUrl?: string | null;
}

export interface Conversation {
  id: number;
  user_id?: number;
  title: string;
  product_id?: number | null;
  category: ConversationCategory;
  created_at: string;
  updated_at: string;
  message_count?: number;
  task_count?: number;
  isCurrent?: boolean;
}

export interface MessageRow {
  id?: number;
  role: "human" | "ai" | "system" | string;
  content: string;
  /** 用户消息携带的附件（图片 / 普通文件） */
  attachments?: ChatAttachment[] | null;
}

/** 对话附件：图片走缩略图，其他文件走下载卡片 */
export interface ChatAttachment {
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  /** 只读访问地址（/api/chat-attachments/<id>） */
  url: string;
}

/** 计划内审查的裁决项（后端从 pendingReviewDecision 解析后下发） */
export interface TaskReviewItem {
  category?: string;
  summary: string;
  impact?: string;
  suggestion?: string;
  path?: string;
  line?: number;
}

/** plan_review 的简化选择卡：智能体先尝试代决，确实需要用户取舍时才出现 */
export interface TaskReviewOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface TaskReviewGuide {
  source: "agent" | "fallback";
  title: string;
  summary: string;
  reason?: string;
  options: TaskReviewOption[];
}

/** 总指挥向用户提出的待回答问题，task card 用于把问题原文展示在反馈框上方 */
export interface TaskPendingQuestion {
  excerpt: string;
  fullText?: string;
  agentName?: string;
  questionMessageId?: string;
  runId?: string;
  workItemId?: string;
  createdAt?: string;
}

export interface TaskPhase {
  phase_name: string;
  step: string;
  detail: string;
  level?: string;
  parentLevel?: string;
  /** 服务端分配的单调序号；重连回放时按它去重，避免阶段重复 */
  seq?: number;
  /** 仅 plan_review 阶段：需要用户裁决的审查项 */
  review?: TaskReviewItem[];
  /** 仅 plan_review 阶段：面向普通用户的简化选项卡 */
  reviewGuide?: TaskReviewGuide;
  /** plan_blocked 等待客户回答时：平台 pendingQuestions 的摘要原文 */
  questions?: TaskPendingQuestion[];
}

export type TaskStatus = "pending" | "running" | "completed" | "failed" | "timeout";

export interface TaskProgress {
  taskId: string;
  name: string;
  description: string;
  status: TaskStatus;
  result: string;
  firmwareLink: string;
  phases: TaskPhase[];
  convId?: number | string;
  userMessage?: string;
}

export interface FeedbackEntry {
  rating: number;
  comment: string | null;
}

/** 平台版本更新信息 */
export interface VersionUpdate {
  id: number;
  version: string;
  title: string;
  content: string;
  published_at: string;
  remind_from: string | null;
  remind_until: string | null;
  enabled: number;
  remind_active?: number;
  ack_count?: number;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: number;
  user_id: number;
  name: string;
  brief: string | null;
  status: "active" | "archived";
  primary_brief_id?: string | null;
  template_id: number | null;
  template_version: number | null;
  template_snapshot_json: string | null;
  product_family: string | null;
  product_scope: "software" | "hardware" | "both";
  reference_mode: "ai" | "kicad_project";
  /** 封面图地址（相对路径）；为空表示未上传封面 */
  cover_url?: string | null;
  created_at: string;
  updated_at: string;
}

/** 产品图片：封面图（role=cover）或产品图（role=gallery） */
export interface ProductImage {
  id: number;
  role: "cover" | "gallery";
  /** 可直接用于 <img src> 的相对地址 */
  url: string;
  caption: string | null;
  sizeBytes: number;
  createdAt: string;
}

export interface ProductImageUploadInput {
  dataUrl: string;
  role: "cover" | "gallery";
  caption?: string | null;
}

export interface ProductSummary extends Product {
  conversation_count: number;
  hardware_count: number;
  eda_count: number;
}

export interface ProductFirmwareArtifact {
  /** firmware=平台构建的固件；product_json=本服务生成的产品版本 JSON；doc/doc_csv=本地生成的协议文档与指令表；doc_manual=生成 JSON 时同步输出的产品说明文档 */
  kind: "firmware" | "product_json" | "doc" | "doc_csv" | "doc_manual" | string;
  task_id: string;
  task_name: string;
  firmware_link: string | null;
  conversation_id: number;
  conversation_title: string;
  created_at: string;
  /** product_json 才有 */
  filename?: string | null;
  size_bytes?: number | null;
  /** product_json 才有：下载地址（需 x-auth-token） */
  download_url?: string | null;
  /** SF 计划交付产物：主件标记与来源 */
  primary?: boolean;
  source?: string;
}

export interface ProductDetail {
  product: Product;
  conversations: Conversation[];
  hardwareProjects: import("./api/hardware").HardwareProject[];
  /** 只含本地产物（固件链接 / 产品 JSON / 协议文档）；平台 SF 产物另行按需拉取 */
  firmwareArtifacts: ProductFirmwareArtifact[];
  /** 产品下是否存在已完成的 SF 计划任务（平台产物要到「软件固件」页再拉） */
  sfFirmwareReady?: boolean;
  images?: ProductImage[];
  requirementBrief?: {
    id: string;
    taskName: string;
    status: string;
    executionStatus: string | null;
    summary: string;
    updatedAt: string;
  } | null;
  briefs?: ProductBriefGroups | null;
}

export interface ProductDesignMetrics {
  parts: number | null;
  ercErrors: number | null;
  ercWarnings: number | null;
  drcErrors: number | null;
  drcWarnings: number | null;
  unconnected: number | null;
  gerberFiles: number | null;
}

export interface ProductDesignBoard {
  widthMm: number | null;
  heightMm: number | null;
  layers: number | null;
}

export interface ProductDesignFiles {
  schematic: string | null;
  pcb: string | null;
  project: string | null;
  gerber: string | null;
  netlist: string | null;
  erc: string | null;
  drc: string | null;
}

export interface ProductDesignArtifact {
  id: number;
  type: string;
  filename: string;
  size: number;
}

/** 产品页「成果预览」：硬件项目当前版本的设计摘要与交付文件 */
export interface ProductDesign {
  projectId: number;
  projectName: string;
  projectStatus: string;
  designId: number | null;
  revision: number | null;
  designStatus: string | null;
  designKind: string | null;
  description: string | null;
  componentCount: number | null;
  board: ProductDesignBoard | null;
  metrics: ProductDesignMetrics | null;
  files: ProductDesignFiles | null;
  artifacts: ProductDesignArtifact[];
  updatedAt: string;
}

export interface ProductOverview extends ProductDetail {
  designs: ProductDesign[];
  edaProjects: import("./api/eda").EdaProjectSummary[];
  images: ProductImage[];
}

export type ProductBriefRole = "primary" | "change" | "pending" | "history";

export interface ProductBriefItem {
  id: string;
  conversationId: number;
  conversationTitle: string;
  status: RequirementBriefStatus;
  version: number;
  summary: string;
  goals: string[];
  constraints: string[];
  acceptance: string[];
  deliverables: string[];
  questionCount: number;
  planCount: number;
  taskName: string;
  taskId: string | null;
  executionStatus: string | null;
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  isPrimary: boolean;
  role: ProductBriefRole;
}

export interface ProductBriefGroups {
  primary: ProductBriefItem | null;
  pending: ProductBriefItem[];
  changes: ProductBriefItem[];
  history: ProductBriefItem[];
  counts: {
    total: number;
    confirmed: number;
    pending: number;
    changes: number;
    cancelled: number;
  };
}

export interface ProductTemplate {
  id: number;
  name: string;
  icon: string;
  tag: string | null;
  category: string | null;
  category_label?: string | null;
  scope: "software" | "hardware" | "both";
  product_family: string | null;
  capabilities_json: string[] | null;
  constraints_json: Record<string, unknown> | null;
  brief_json: Record<string, unknown> | null;
  hardware_spec_json: Record<string, unknown> | null;
  deliverables_json: Array<string | Record<string, unknown>> | null;
  questions_json: Array<string | Record<string, unknown>> | null;
  difficulty: "beginner" | "intermediate" | "advanced";
  estimated_minutes: number | null;
  version: number;
  status: "draft" | "published" | "deprecated";
  reference_mode: "ai" | "kicad_project";
  usage_count: number;
  product_count: number;
  success_count: number;
  bom_json: Array<Record<string, unknown>> | null;
  reference_block_ids_json: number[] | null;
  success_by_source_json: Record<string, number> | null;
  description: string | null;
  cover_url?: string | null;
  highlights_json?: string[] | null;
  gallery_json?: Array<{ url: string; caption?: string }> | null;
  acceptance_json?: string[] | null;
  faq_json?: Array<{ q: string; a: string }> | null;
  tags_json?: string[] | null;
  author?: string | null;
  published_at?: string | null;
  demo_product_id?: number | null;
  source_product_id?: number | null;
  prompt: string;
  sort_order: number;
  enabled: number;
  featured?: number;
  created_at: string;
  updated_at: string;
}

/** /api/chat SSE 帧 */
export type RequirementBriefStatus =
  | "clarifying"
  | "awaiting_confirmation"
  | "confirmed"
  | "cancelled";

export interface RequirementBriefOption {
  label: string;
  value: string;
  description?: string;
  recommended?: boolean;
}

export interface RequirementBriefQuestion {
  id: string;
  question: string;
  why?: string;
  options: RequirementBriefOption[];
  recommended?: string;
}

export interface RequirementBriefAnswer {
  question: string;
  answer: string;
}

export type RequirementFeasibilityLevel = "ok" | "caution" | "blocked";

export interface RequirementFeasibility {
  level: RequirementFeasibilityLevel;
  softwareOnly: boolean;
  /** 纯硬件需求：确认后跳过软件任务 */
  hardwareOnly: boolean;
  reasons: string[];
  risks: string[];
  requiredCapabilities: string[];
}

export type BriefRecommendationKind =
  | "chip"
  | "module"
  | "cloud"
  | "template"
  | "component"
  | "other";

export interface BriefRecommendation {
  kind: BriefRecommendationKind;
  catalogId: string | null;
  name: string;
  source: "catalog" | "ai";
  reason?: string;
  required: boolean;
}

export type BriefGapSeverity = "blocking" | "degraded" | "nice_to_have";

export interface BriefCapabilityGap {
  capability: string;
  capabilityKey: string;
  why?: string;
  impact?: string;
  fallback?: string;
  severity: BriefGapSeverity;
}

export type RequirementVoiceMode = "offline" | "online" | "hybrid" | "not_voice";

export interface RequirementBrief {
  pinPlan?: {
    module: string;
    template: string | null;
    pins: Array<{id: string; label: string; port: string; pin: string; pad: number; fn: string; frequency?: number}>;
  };
  softwareRequirement?: string;
  hardwareRequirement?: string;
  hardwareConfirmedFirst?: boolean;
  id: string;
  status: RequirementBriefStatus;
  summary: string;
  /** 语音需求的连接形态：offline / online / hybrid / not_voice（旧简报可能没有） */
  voiceMode?: RequirementVoiceMode;
  /** 是否必须由模组直接通过 PWM 恢复上次亮度。旧简报可能未填写。 */
  pwmBrightnessMemory?: "required" | "not_required";
  goals: string[];
  constraints: string[];
  assumptions: string[];
  questions: RequirementBriefQuestion[];
  plan: string[];
  deliverables: string[];
  acceptance: string[];
  recommendations: BriefRecommendation[];
  gaps: BriefCapabilityGap[];
  taskName: string;
  taskDescription: string;
  userMessage: string;
  updatedAt: string;
  feasibility?: RequirementFeasibility;
}

/** 思考过程条目（工具调用等内部动作，不进正文） */
export interface ThinkingEntry {
  kind: string;
  detail: string;
  names?: string[];
  /** 前端收到的时间戳，用于展示顺序 */
  at?: number;
}

export interface ChatFrame {
  task?: { taskId: string; name: string; description: string };
  phase?: TaskPhase;
  /** SF 等执行后端的“等待人工”提示（可选，老后端不会发） */
  action_required?: {
    taskId: string;
    kind: string;
    label?: string;
    url?: string;
    /** plan_review：需要用户裁决的审查项 */
    review?: TaskReviewItem[];
    /** plan_review：面向普通用户的简化选项卡 */
    reviewGuide?: TaskReviewGuide;
    /** plan_blocked：总指挥向用户提出的问题原文 */
    questions?: TaskPendingQuestion[];
  };
  task_completed?: { taskId: string; result?: string; firmwareLink?: string };
  task_failed?: { taskId: string; result?: string };
  task_timeout?: { taskId: string; result?: string };
  brief?: RequirementBrief;
  /** 思考过程：工具调用等内部动作（放在「正在思考」面板里，不拼进正文） */
  thinking?: ThinkingEntry;
  /** 服务端阶段提示：brief=正在生成需求简报，brief_update=正在更新需求简报 */
  status?: string;
  /** 对话内硬件设计：新建或开始一次修改任务 */
  hardware?: { projectId: number; jobId?: number; name?: string };
  text?: string;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  error?: string;
}

export interface VoiceSpeakerOption {
  id: number;
  name: string;
  pinyin: string;
  type?: string;
  lang: string;
  previewUrl: string;
}

export interface VoiceLanguageOptions {
  language: string;
  wakeWords: string[];
  wakeReplies?: string[];
  welcomes: string[];
  speakers: VoiceSpeakerOption[];
}

export interface VoicePreference {
  toyImages?: string[];
  toySlots?: Array<{key:string;label:string}>;
  language: string;
  /** 兼容仅识别单条唤醒词的旧服务，取 wakeupWords 首项。 */
  wakeupWord: string;
  wakeupWords?: string[];
  wakeupSensitive?: "low" | "middle" | "high";
  wakeReplies?: string[];
  speaker: string;
  volume?: number;
  welcome: string;
  speakerName?: string;
}

/** 生成前语音配置：required=false 表示当前需求不走产品版本 JSON 分支 */
export interface VoiceOptions {
  maxWakeupWords?: number;
  toyFacesEnabled?: boolean;
  toyDefaults?: string[];
  maxDogFaces?: number;
  toySlots?: Array<{key:string;label:string}>;
  briefId?: string;
  required: boolean;
  module?: {
    name: string;
    moduleId: number;
    pSystem: string;
    chipType: string;
    family: string;
    languages: string[];
    defaultLanguage: string;
  };
  defaultLanguage?: string;
  groups?: Record<string, VoiceLanguageOptions>;
  defaults?: VoicePreference;
}
