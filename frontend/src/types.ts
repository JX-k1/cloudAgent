export type ConversationCategory = "none" | "chat" | "code";

export interface AuthUser {
  userId: number;
  username: string;
  phone: string | null;
  isAdmin: boolean;
}

export interface LoginResult {
  token: string;
  userId: number;
  username: string;
  phone: string | null;
  isAdmin: boolean;
}

export interface Conversation {
  id: number;
  user_id?: number;
  title: string;
  module_chip_id?: number | null;
  product_id?: number | null;
  category: ConversationCategory;
  created_at: string;
  updated_at: string;
  message_count?: number;
  task_count?: number;
  module_chip_name?: string;
  module_chip_type?: string;
  isCurrent?: boolean;
}

export interface MessageRow {
  id?: number;
  role: "human" | "ai" | "system" | string;
  content: string;
}

export interface ModuleChip {
  id: number;
  name: string;
  type: "module" | "chip";
  description?: string | null;
  sort_order?: number;
  environment_id?: string | null;
  capabilities_json?: string[] | null;
  constraints_json?: Record<string, unknown> | null;
  keywords?: string | null;
  priority?: number;
  enabled?: number;
  cost_level?: string | null;
  lifecycle?: string | null;
  created_at?: string;
}

export interface TaskPhase {
  phase_name: string;
  step: string;
  detail: string;
  level?: string;
  parentLevel?: string;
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
  /** firmware=平台构建的固件；product_json=本服务生成的产品版本 JSON */
  kind: "firmware" | "product_json" | string;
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
}

export interface ProductDetail {
  product: Product;
  conversations: Conversation[];
  hardwareProjects: import("./api/hardware").HardwareProject[];
  firmwareArtifacts: ProductFirmwareArtifact[];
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
  chipName: string | null;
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
  module_chip_id: number | null;
  sort_order: number;
  enabled: number;
  created_at: string;
  updated_at: string;
  module_chip_name?: string | null;
  module_chip_type?: string | null;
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

export interface RequirementBrief {
  id: string;
  status: RequirementBriefStatus;
  summary: string;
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

export interface ChatFrame {
  task?: { taskId: string; name: string; description: string };
  phase?: TaskPhase;
  task_completed?: { taskId: string; result?: string; firmwareLink?: string };
  task_failed?: { taskId: string; result?: string };
  task_timeout?: { taskId: string; result?: string };
  brief?: RequirementBrief;
  /** 服务端阶段提示：brief=正在生成需求简报，brief_update=正在更新需求简报 */
  status?: string;
  /** 对话内硬件设计：新建或开始一次修改任务 */
  hardware?: { projectId: number; jobId?: number; name?: string };
  text?: string;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number };
  error?: string;
}
