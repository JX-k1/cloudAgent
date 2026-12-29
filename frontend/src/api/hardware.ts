import { http } from "./client";

export type HardwareProjectStatus = "draft" | "ready" | "archived";
export type HardwareDesignStatus = "draft" | "compiled" | "checked" | "failed";

export interface HardwareProject {
  id: number;
  user_id: number;
  product_id?: number | null;
  source_conversation_id?: number | null;
  source_brief_id?: string | null;
  source_prompt?: string | null;
  name: string;
  description: string | null;
  status: HardwareProjectStatus;
  current_design_id: number | null;
  created_at: string;
  updated_at: string;
  current_revision?: number | null;
  design_status?: HardwareDesignStatus | null;
}

export interface HardwareDesign {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  spec_json: unknown;
  status: HardwareDesignStatus;
  design_kind?: "kicad" | string;
  kicad_preview_id?: string | null;
  kicad_yaml?: string | null;
  kicad_files_json?: unknown;
  created_at: string;
}

export interface HardwareProjectDetail {
  project: HardwareProject;
  design: HardwareDesign | null;
  reused?: boolean;
}

export interface HardwareTokenCall {
  label: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface HardwareTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  calls: HardwareTokenCall[];
}

export interface HardwareArtifact {
  id: number;
  design_id: number;
  type: string;
  filename: string;
  sha256: string;
  size: number;
  created_at: string;
  downloadUrl: string;
}

export interface HardwareUsage {
  used: number;
  limit: number;
  remaining: number | null;
  tokensToday?: number;
}

export interface HardwareDesignVersion {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  status: HardwareDesignStatus;
  spec_json: unknown;
  design_kind?: "kicad" | string;
  kicad_preview_id?: string | null;
  created_at: string;
}

export async function restoreHardwareProject(
  projectId: number,
): Promise<HardwareProject> {
  const { data } = await http.post<HardwareProject>(
    `/hardware/projects/${projectId}/restore`,
  );
  return data;
}

export async function createHardwareProject(
  name: string,
  description = "",
  productId?: number,
  options: { briefId?: string; prompt?: string } = {},
): Promise<HardwareProjectDetail> {
  const { data } = await http.post<HardwareProjectDetail>("/hardware/projects", {
    name,
    description,
    productId,
    ...options,
  });
  return data;
}

export async function findHardwareProjectByBrief(
  briefId: string,
): Promise<HardwareProjectDetail | null> {
  try {
    const { data } = await http.get<HardwareProjectDetail>(
      `/hardware/projects/by-brief/${encodeURIComponent(briefId)}`,
    );
    return data;
  } catch (err: any) {
    if (err?.response?.status === 404) return null;
    throw err;
  }
}

export async function getHardwareProject(projectId: number): Promise<HardwareProjectDetail> {
  const { data } = await http.get<HardwareProjectDetail>(`/hardware/projects/${projectId}`);
  return data;
}

export async function updateHardwareProject(
  projectId: number,
  input: { name?: string; description?: string },
): Promise<HardwareProject> {
  const { data } = await http.patch<HardwareProject>(
    `/hardware/projects/${projectId}`,
    input,
  );
  return data;
}

export async function deleteHardwareProject(projectId: number): Promise<boolean> {
  const { data } = await http.delete<{ deleted: boolean }>(`/hardware/projects/${projectId}`);
  return data.deleted;
}

export async function listHardwareDesignVersions(
  projectId: number,
): Promise<HardwareDesignVersion[]> {
  const { data } = await http.get<HardwareDesignVersion[]>(
    `/hardware/projects/${projectId}/designs`,
  );
  return data;
}

/** 修改版本备注（手写备注会覆盖保存时自动生成的摘要，传空串即清空）。 */
export async function updateHardwareDesignDescription(
  designId: number,
  description: string | null,
): Promise<HardwareDesignVersion> {
  const { data } = await http.patch<{ design: HardwareDesignVersion }>(
    `/hardware/designs/${designId}`,
    { description },
  );
  return data.design;
}

export async function listHardwareArtifacts(designId: number): Promise<HardwareArtifact[]> {
  const { data } = await http.get<HardwareArtifact[]>(
    `/hardware/designs/${designId}/artifacts`,
  );
  return data;
}

export async function downloadHardwareArtifact(
  artifactId: number,
): Promise<{ blob: Blob; filename: string }> {
  const res = await http.get<Blob>(`/hardware/artifacts/${artifactId}/download`, {
    responseType: "blob",
    timeout: 180000,
  });
  const disposition = String(res.headers["content-disposition"] || "");
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  const raw = utf8Match?.[1] || plainMatch?.[1] || `artifact-${artifactId}.zip`;
  let filename = raw;
  try {
    filename = decodeURIComponent(raw);
  } catch {}
  return { blob: res.data, filename };
}

export type HardwareJobAttemptKind = "design" | "issues";

/**
 * 下载失败任务留下的设计草稿（design）或未解决清单（issues）。
 * 这类文件没有通过器件/网络校验，只供查看与手工接续，不能当设计版本下单。
 */
export async function downloadJobAttemptArtifact(
  jobId: number,
  kind: HardwareJobAttemptKind,
): Promise<string> {
  const res = await http.get<Blob>(`/hardware/jobs/${jobId}/attempt/${kind}`, {
    responseType: "blob",
    timeout: 60000,
  });
  const disposition = String(res.headers["content-disposition"] || "");
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  const filename =
    plainMatch?.[1] || (kind === "design" ? `design-${jobId}.yaml` : `unresolved-${jobId}.txt`);
  const url = URL.createObjectURL(res.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return filename;
}

export interface SendToKicadResult {
  path: string | null;
  files: number;
  projectFile: string | null;
  warnings: string[];
  draft: boolean;
}

export async function sendHardwareDesignToKicad(
  designId: number,
  deviceId: string,
): Promise<SendToKicadResult> {
  const { data } = await http.post<SendToKicadResult>(
    `/hardware/designs/${designId}/send-to-kicad`,
    { deviceId },
    { timeout: 180000 },
  );
  return data;
}

export async function getHardwareUsage(): Promise<HardwareUsage> {
  const { data } = await http.get<HardwareUsage>("/hardware/usage");
  return data;
}

export interface HardwareModelOptions {
  models: string[];
  defaultModel: string;
  labels?: Record<string, string>;
  /** 当前用户选择的模型配置 ID（null = 跟随默认） */
  selectedModelConfigId?: number | null;
}

export async function getHardwareModelOptions(): Promise<HardwareModelOptions> {
  const { data } = await http.get<HardwareModelOptions>("/hardware/models");
  return data;
}

export async function getHardwareModel(): Promise<string> {
  const { data } = await http.get<{ model: string }>("/hardware/model");
  return data.model;
}

// ── 对话内硬件设计（异步任务） ──

export type HardwareJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface HardwareJobView {
  instruction?: string;
  previewPrompt?: string;
  id: number;
  projectId: number;
  kind: "generate" | "revise" | "preview";
  status: HardwareJobStatus;
  phase: string | null;
  error: string | null;
  designId: number | null;
  /** 本次任务使用的模型标识（用户选择 / 后台默认） */
  model?: string | null;
  result: {
    model?: string;
    usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null;
    durationMs?: number;
    review?: {
      code: "MISSING_PARAMETER" | "UNSUPPORTED_FEATURE" | "EXTRACTION_MISMATCH" | "ELECTRICAL_CONFLICT";
      inventory: { unresolved: string[] };
      issues: string[];
    };
    attempts?: import("./kicadPreview").KicadAttempt[];
    metrics?: {
      parts: number;
      board: { width: number; height: number };
      ercErrors: number;
      ercWarnings: number;
      drcErrors: number;
      drcWarnings: number;
      unconnected: number;
      gerberFiles: number;
    };
    previewId?: string;
    error?: string | null;
    /** 仅有预览，不能作为正式版本投板 */
    degraded?: boolean;
    pendingReview?: boolean;
    requirementIR?: { reviewPolicy?: { notes?: string[]; diagnosticOnly?: boolean } };
    warning?: string | null;
    /** 校验失败时留下的设计草稿/未解决清单（不可下单，仅可下载） */
    acceptance?: import("../../../src/hardware/qualityTypes").AcceptanceReport;
    failedArtifact?: {
      design?: { filename: string; sizeBytes: number } | null;
      issues?: { filename: string; sizeBytes: number } | null;
      problems?: string[];
    } | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface HardwareCardProject {
  id: number;
  name: string;
  description: string | null;
  productId: number | null;
  status: HardwareProjectStatus;
  currentDesignId: number | null;
  sourceBriefId: string | null;
  conversationId?: number | null;
  updatedAt: string;
}

export interface HardwareCardKicadFiles {
  schematic: string;
  pcb: string;
  project: string;
  gerber: string;
  netlist: string;
  erc: string;
  drc: string;
}

export interface HardwareCardDesign {
  id: number;
  revision: number;
  status: HardwareDesignStatus;
  description?: string | null;
  designKind?: "kicad" | string;
  spec: unknown;
  kicadPreviewId?: string | null;
  kicadFiles?: HardwareCardKicadFiles | null;
  usage?: HardwareTokenUsage | null;
  model?: string | null;
  componentCount?: number | null;
  createdAt: string;
}

export interface HardwareCardData {
  project: HardwareCardProject;
  design: HardwareCardDesign | null;
  job: HardwareJobView | null;
  /** 工作台「生成预览」任务，与对话卡片的生成任务分开 */
  previewJob?: HardwareJobView | null;
}

export interface HardwareChatStartResult {
  project: HardwareCardProject;
  job: HardwareJobView | null;
  messageId: number | null;
  /** true = 项目已有版本，本次没有重新生成 */
  reusedDesign?: boolean;
}

export async function startHardwareChatDesign(
  conversationId: number,
  briefId: string,
  options: { force?: boolean } = {},
): Promise<HardwareChatStartResult> {
  const { data } = await http.post<HardwareChatStartResult>(
    "/hardware/chat/start",
    { conversationId, briefId, ...(options.force ? { force: true } : {}) },
    { timeout: 60000 },
  );
  return data;
}

export async function getHardwareCard(projectId: number): Promise<HardwareCardData> {
  const { data } = await http.get<HardwareCardData>(
    `/hardware/projects/${projectId}/card`,
  );
  return data;
}

export async function getHardwareJob(jobId: number): Promise<HardwareJobView> {
  const { data } = await http.get<{ job: HardwareJobView }>(`/hardware/jobs/${jobId}`);
  return data.job;
}

export interface HardwareJobLog {
  id: number;
  jobId: number;
  message: string;
  createdAt: string;
}

/** 生成过程日志（增量）：返回 afterId 之后的新日志与当前任务状态 */
export async function getHardwareJobLogs(
  jobId: number,
  afterId = 0,
): Promise<{ job: HardwareJobView; logs: HardwareJobLog[] }> {
  const { data } = await http.get<{ job: HardwareJobView; logs: HardwareJobLog[] }>(
    `/hardware/jobs/${jobId}/logs`,
    { params: { afterId } },
  );
  return data;
}

export interface DesignRecord {
  designId: number;
  revision: number;
  createdAt: string;
  title: string;
  answer: string | null;
}

export async function getDesignRecords(projectId: number) {
  return (await http.get<{ records: DesignRecord[]; requirement: string; designId: number | null }>(
    `/hardware/projects/${projectId}/records`,
  )).data;
}

export async function askDesignQuestion(projectId: number, question: string, baseDesignId: number, modelConfigId?: number | null) {
  return (await http.post<{ answer: string }>(`/hardware/projects/${projectId}/question`,
    { question, baseDesignId, modelConfigId }, { timeout: 180000 })).data.answer;
}

export async function createHardwareJob(
  projectId: number,
  input: {
    requestKey?: string;
    projectPrompt?: string;
    confirmOverride?: boolean;
    kind?: "generate" | "revise" | "preview";
    prompt?: string;
    baseDesignId?: number;
    instruction?: string;
    /** 指定本次使用的模型；不传则用用户选择的硬件设计模型 */
    modelConfigId?: number | null;
  },
): Promise<HardwareJobView> {
  const { data } = await http.post<{ job: HardwareJobView }>(
    `/hardware/projects/${projectId}/jobs`,
    input,
    { timeout: 30000, headers: {
      "Idempotency-Key": input.requestKey ?? globalThis.crypto?.randomUUID?.(),
    } },
  );
  return data.job;
}

export async function cancelHardwareJob(jobId: number): Promise<void> {
  await http.post(`/hardware/jobs/${jobId}/cancel`);
}
