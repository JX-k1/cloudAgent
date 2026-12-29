import type { HardwareCardData, HardwareJobView } from "../api/hardware";

export function briefHardwareState({project, job, design}: HardwareCardData) {
  if (!project.sourceBriefId) return null;
  const status = isJobRunning(job) ? "running" : isPendingDraft(job) ? "draft"
    : design || project.currentDesignId ? "ready" : job?.status === "failed" ? "failed" : "idle";
  return { briefId: project.sourceBriefId, projectId: project.id, productId: project.productId, status } as const;
}

export type BriefHardwareState = NonNullable<ReturnType<typeof briefHardwareState>>;

export function isPendingDraft(item?: HardwareJobView | null): boolean {
  if (!item?.result?.degraded || !item.result.previewId) return false;
  // 旧任务只在错误明确为需求待确认时回显复核项，保留实际工程错误。
  return item.result.pendingReview === true || (item.status === "failed" &&
    item.error === "需求待确认，仅供诊断，禁止投板。" &&
    item.result.requirementIR?.reviewPolicy?.diagnosticOnly === true);
}

export function pendingNotes(notes: string[] = []) {
  return notes.filter(note => /^待(?:确认|核实)/.test(note.trimStart()));
}

// 硬件设计页恢复「生成中」状态的判定。
//
// 生成已改为任务队列（hardware_generation_jobs，kind=preview），页面离开再回来
// 时按任务状态决定是否恢复：还在跑就继续轮询；已结束且比当前版本新才展示结果，
// 避免每次进来都翻出旧的、已经处理过的预览。

export interface PreviewJobLike {
  id: number;
  status: string;
  previewPrompt?: string;
  updatedAt?: string | null;
  createdAt?: string | null;
}

export type PreviewDesignLike = { createdAt?: string | null } | null;

/** 后端返回 "YYYY-MM-DD HH:mm:ss"（+08:00 会话时区），转成可比较的时间戳 */
export function jobTimestamp(value?: string | null): number {
  if (!value) return 0;
  const text = String(value).trim();
  if (!text) return 0;
  const parsed = Date.parse(text.includes("T") ? text : text.replace(" ", "T"));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isJobRunning(job: PreviewJobLike | null | undefined): boolean {
  return job?.status === "queued" || job?.status === "running";
}

/**
 * 是否需要把这条预览任务显示出来：
 * - 排队/运行中：一定要显示（这是用户离开时正在等的进度）
 * - 成功/失败：只有任务比当前已保存版本更新时才显示（未保存的新结果）
 * - 已取消：不显示
 */
export function shouldRestorePreviewJob(
  job: PreviewJobLike | null | undefined,
  design: PreviewDesignLike,
  projectPrompt?: string,
): boolean {
  if (!job) return false;
  if (isJobRunning(job)) return true;
  if (job.status === "cancelled") return false;
  if (projectPrompt !== undefined && job.previewPrompt && job.previewPrompt.trim() !== projectPrompt.trim()) return false;
  const jobTime = jobTimestamp(job.updatedAt || job.createdAt);
  const designTime = jobTimestamp(design?.createdAt);
  return jobTime > designTime;
}

// ── 生成日志合并 ──
//
// 页面每 2 秒按 afterId 增量拉取日志；轮询可能重复返回同一条（例如任务刚好结束），
// 这里按 id 去重、保持顺序、只保留最近 N 行，避免长任务把内存堆满。

export interface JobLogLike {
  id: number;
}

export interface MergeJobLogsResult<T extends JobLogLike> {
  logs: T[];
  cursor: number;
}

export function mergeJobLogs<T extends JobLogLike>(
  existing: T[],
  incoming: T[],
  max = 300,
): MergeJobLogsResult<T> {
  if (!incoming.length) {
    return {
      logs: existing,
      cursor: existing.length ? existing[existing.length - 1].id : 0,
    };
  }
  const known = new Set(existing.map((item) => item.id));
  const merged = existing.slice();
  let cursor = merged.length ? merged[merged.length - 1].id : 0;
  for (const item of incoming) {
    if (known.has(item.id)) continue;
    known.add(item.id);
    merged.push(item);
    if (item.id > cursor) cursor = item.id;
  }
  const trimmed = merged.length > max ? merged.slice(-max) : merged;
  return { logs: trimmed, cursor };
}

/** 日志时间显示成 HH:mm:ss（后端 DATETIME 或 ISO 都兼容） */
export function formatLogTime(value?: string | null): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const match = /(\d{2}:\d{2}:\d{2})/.exec(text);
  return match ? match[1] : text.slice(-8);
}
