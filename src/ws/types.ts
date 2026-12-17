/** 计划内审查的裁决项（前端在待办卡片里逐条渲染） */
export interface TaskReviewItem {
  category?: string;
  summary: string;
  impact?: string;
  suggestion?: string;
  path?: string;
  line?: number;
}

/** 面向普通用户的裁决选项：只展示 label / description，真正回写 SF 的 decision 由服务端查表 */
export interface TaskReviewOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  /** 选中该选项时提交给 SF `/review-decision` 的完整指令 */
  decision: string;
}

/**
 * 审查裁决助手生成的“人话版”选择卡。
 * 智能体先尝试代用户决策；只有确实需要用户取舍时才下发该结构。
 */
export interface TaskReviewGuide {
  source: "agent" | "fallback";
  title: string;
  summary: string;
  reason?: string;
  options: TaskReviewOption[];
}

/** 总指挥向用户提出的待回答问题的可展示字段 */
export interface TaskPendingQuestion {
  excerpt: string;
  fullText?: string;
  agentName?: string;
  questionMessageId?: string;
  runId?: string;
  workItemId?: string;
  createdAt?: string;
}

/** 阶段帧的内容（前端直接渲染；由轮询器/派发逻辑写入） */
export interface TaskPhaseUpdate {
  step: string;
  phase_name: string;
  detail: string;
  level?: string;
  parentLevel?: string;
  /**
   * 同一任务内的单调序号（从 1 开始），由 ws 推送层统一分配。
   * 页面重连时服务端会回放全部阶段，客户端按 seq 去重，避免“刷新后思考内容重复”。
   */
  seq?: number;
  /** 仅 plan_review 阶段携带：需要用户裁决的审查项（summary/impact/suggestion） */
  review?: TaskReviewItem[];
  /** 仅 plan_review 阶段：简单易懂的选项式裁决卡（优先于原始 review 项展示） */
  reviewGuide?: TaskReviewGuide;
  /** plan_blocked 且等待客户回答时：完整的待回答问题列表（平台 pendingQuestions） */
  questions?: TaskPendingQuestion[];
}
