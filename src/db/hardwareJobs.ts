// Async hardware generation jobs.
//
// Chat no longer blocks on a 30–120s generation request: it enqueues a job and
// polls `GET /hardware/jobs/:id` for phase/status. The in-process worker
// (src/hardware/jobs.ts) calls the shared generation pipeline.

import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export type HardwareJobKind = "generate" | "revise" | "preview";
export type HardwareJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface HardwareJobRow {
  id: number;
  user_id: number;
  project_id: number;
  conversation_id: number | null;
  kind: HardwareJobKind;
  prompt: string | null;
  instruction: string | null;
  /** 本次任务使用的模型标识；历史任务可能为空（回退硬件场景默认模型） */
  model_name: string | null;
  status: HardwareJobStatus;
  phase: string | null;
  error: string | null;
  design_id: number | null;
  result_json: string | null;
  created_at: string;
  updated_at: string;
}

export async function ensureHardwareJobsTable(): Promise<void> {
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS hardware_generation_jobs (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '任务 ID',
      user_id INT NOT NULL COMMENT '发起用户 ID',
      project_id INT NOT NULL COMMENT '硬件项目 ID',
      conversation_id INT NULL COMMENT '来源对话 ID',
      kind ENUM('generate','revise','preview') NOT NULL DEFAULT 'generate' COMMENT '任务类型',
      prompt MEDIUMTEXT NULL COMMENT '生成提示词',
      instruction TEXT NULL COMMENT '修改指令（kind=revise）',
      model_name VARCHAR(100) NULL COMMENT '本次任务使用的模型标识',
      status ENUM('queued','running','succeeded','failed','cancelled') NOT NULL DEFAULT 'queued' COMMENT '任务状态',
      phase VARCHAR(60) NULL COMMENT '当前阶段：spec/catalog/reference/generate/save',
      error VARCHAR(1000) NULL COMMENT '失败原因',
      design_id INT NULL COMMENT '产出的设计版本 ID',
      result_json MEDIUMTEXT NULL COMMENT '生成结果摘要（模型/token/耗时）',
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
      INDEX idx_hw_jobs_project (project_id, id),
      INDEX idx_hw_jobs_user (user_id, id),
      INDEX idx_hw_jobs_status (status, id),
      FOREIGN KEY (project_id) REFERENCES hardware_projects(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  // 生成过程日志：给用户看的进度流水（阶段切换、每轮 ERC/DRC、修复与导出细节）
  await getPool().query(`
    CREATE TABLE IF NOT EXISTS hardware_job_logs (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '日志 ID',
      job_id BIGINT NOT NULL COMMENT '所属任务 ID',
      message VARCHAR(1000) NOT NULL COMMENT '日志内容',
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '记录时间',
      INDEX idx_hw_job_logs_job (job_id, id),
      FOREIGN KEY (job_id) REFERENCES hardware_generation_jobs(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export interface HardwareJobLog {
  id: number;
  jobId: number;
  message: string;
  createdAt: string;
}

/** 追加一条生成日志；失败不抛出（日志不能影响生成本身） */
export async function appendHardwareJobLog(
  jobId: number,
  message: string,
): Promise<void> {
  const text = String(message ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 900);
  if (!text) return;
  try {
    await getPool().query(
      "INSERT INTO hardware_job_logs (job_id, message) VALUES (?, ?)",
      [jobId, text],
    );
  } catch {
    // 日志表不可用时静默跳过
  }
}

/** 增量拉取任务日志（afterId 之后的），供前端轮询 */
export async function listHardwareJobLogs(
  jobId: number,
  afterId = 0,
  limit = 200,
): Promise<HardwareJobLog[]> {
  const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit) || 200));
  try {
    // 注意：MySQL 8.0.22+ 对 `LIMIT ?` 的预编译参数很严格，mysql2 的 execute 会报
    // "Incorrect arguments to mysqld_stmt_execute"；safeLimit 是服务端算出的整数，直接拼接。
    const [rows] = await getPool().execute<RowDataPacket[]>(
      `SELECT id, job_id, message, created_at
         FROM hardware_job_logs
        WHERE job_id = ? AND id > ?
        ORDER BY id ASC
        LIMIT ${safeLimit}`,
      [jobId, Math.max(0, Math.trunc(afterId) || 0)],
    );
    return (rows as any[]).map((row) => ({
      id: Number(row.id),
      jobId: Number(row.job_id),
      message: String(row.message),
      createdAt: String(row.created_at || ""),
    }));
  } catch {
    // 旧库还没建日志表时不影响页面：当作没有日志
    return [];
  }
}

export async function createHardwareJob(input: {
  userId: number;
  projectId: number;
  conversationId?: number | null;
  kind: HardwareJobKind;
  prompt: string;
  instruction?: string | null;
  /** 用户为本次任务选择的模型标识；null/未传时执行阶段回退硬件场景默认模型 */
  model?: string | null;
}): Promise<HardwareJobRow> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO hardware_generation_jobs
       (user_id, project_id, conversation_id, kind, prompt, instruction, model_name)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      input.userId,
      input.projectId,
      input.conversationId ?? null,
      input.kind,
      input.prompt,
      input.instruction ?? null,
      input.model?.trim() || null,
    ],
  );
  const job = await getHardwareJob(result.insertId);
  if (!job) throw new Error("创建设计任务失败");
  return job;
}

export async function getHardwareJob(id: number): Promise<HardwareJobRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    "SELECT * FROM hardware_generation_jobs WHERE id = ?",
    [id],
  );
  return (rows[0] as HardwareJobRow) ?? null;
}

export async function getHardwareJobForUser(
  id: number,
  userId: number,
): Promise<HardwareJobRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    "SELECT * FROM hardware_generation_jobs WHERE id = ? AND user_id = ?",
    [id, userId],
  );
  return (rows[0] as HardwareJobRow) ?? null;
}

/**
 * 最新任务。默认不限类型；对话卡片/走查链路只关心 generate/revise，
 * 工作台的「预览生成」用 preview，两者不能互相复用。
 */
export async function getLatestHardwareJob(
  projectId: number,
  kinds?: HardwareJobKind[],
): Promise<HardwareJobRow | null> {
  const params: any[] = [projectId];
  let kindFilter = "";
  if (kinds?.length) {
    kindFilter = ` AND kind IN (${kinds.map(() => "?").join(", ")})`;
    params.push(...kinds);
  }
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT * FROM hardware_generation_jobs WHERE project_id = ?${kindFilter} ORDER BY id DESC LIMIT 1`,
    params,
  );
  return (rows[0] as HardwareJobRow) ?? null;
}

/** Atomically take the oldest queued job (single worker, but safe for retries). */
export async function claimNextHardwareJob(): Promise<HardwareJobRow | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    "SELECT id FROM hardware_generation_jobs WHERE status = 'queued' ORDER BY id ASC LIMIT 1",
  );
  const id = Number(rows[0]?.id || 0);
  if (!id) return null;

  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE hardware_generation_jobs SET status = 'running', phase = 'queued' WHERE id = ? AND status = 'queued'",
    [id],
  );
  if (!result.affectedRows) return null;
  return getHardwareJob(id);
}

export async function updateHardwareJob(
  id: number,
  patch: {
    status?: HardwareJobStatus;
    phase?: string | null;
    error?: string | null;
    designId?: number | null;
    resultJson?: string | null;
  },
): Promise<void> {
  const sets: string[] = [];
  const params: any[] = [];
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.phase !== undefined) {
    sets.push("phase = ?");
    params.push(patch.phase);
  }
  if (patch.error !== undefined) {
    sets.push("error = ?");
    params.push(patch.error);
  }
  if (patch.designId !== undefined) {
    sets.push("design_id = ?");
    params.push(patch.designId);
  }
  if (patch.resultJson !== undefined) {
    sets.push("result_json = ?");
    params.push(patch.resultJson);
  }
  if (!sets.length) return;
  params.push(id);
  await getPool().execute(
    `UPDATE hardware_generation_jobs SET ${sets.join(", ")} WHERE id = ?`,
    params,
  );
}

/** Jobs left running by a crash/restart are marked failed so the UI can retry. */
export async function recoverStaleHardwareJobs(): Promise<number> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE hardware_generation_jobs SET status = 'failed', error = '服务重启，任务中断，请重试' WHERE status = 'running'",
  );
  return result.affectedRows;
}

// ── 管理后台：任务列表与详情 ──

const ADMIN_JOB_STATUSES = new Set([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);

export interface AdminHardwareJobSummary {
  id: number;
  userId: number;
  username: string | null;
  projectId: number;
  projectName: string | null;
  kind: HardwareJobKind;
  status: HardwareJobStatus;
  phase: string | null;
  error: string | null;
  designId: number | null;
  promptPreview: string;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminHardwareJobDetail extends AdminHardwareJobSummary {
  prompt: string;
  resultJson: string | null;
  logs: HardwareJobLog[];
}

export interface AdminHardwareJobPage {
  page: number;
  pageSize: number;
  total: number;
  list: AdminHardwareJobSummary[];
}

function parseDurationMs(resultJson: string | null): number | null {
  if (!resultJson) return null;
  try {
    const parsed = JSON.parse(resultJson);
    const value = Number(parsed?.durationMs);
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  } catch {
    return null;
  }
}

function rowToAdminJob(row: any): AdminHardwareJobSummary {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    username: row.username == null ? null : String(row.username),
    projectId: Number(row.project_id),
    projectName: row.project_name == null ? null : String(row.project_name),
    kind: String(row.kind) as HardwareJobKind,
    status: String(row.status) as HardwareJobStatus,
    phase: row.phase == null ? null : String(row.phase),
    error: row.error == null ? null : String(row.error),
    designId: row.design_id == null ? null : Number(row.design_id),
    promptPreview: String(row.prompt_preview || ""),
    durationMs: parseDurationMs(row.result_json == null ? null : String(row.result_json)),
    createdAt: String(row.created_at || ""),
    updatedAt: String(row.updated_at || ""),
  };
}

/** 管理后台任务列表：按状态/关键字筛选，分页倒序 */
export async function listAdminHardwareJobs(query: {
  page?: number;
  pageSize?: number;
  status?: string | null;
  keyword?: string | null;
}): Promise<AdminHardwareJobPage> {
  const pageSize = Math.min(100, Math.max(10, Math.trunc(Number(query.pageSize)) || 20));
  const page = Math.max(1, Math.trunc(Number(query.page)) || 1);
  const status = String(query.status || "").trim();
  const keyword = String(query.keyword || "").trim();

  const where: string[] = [];
  const params: any[] = [];
  if (status && ADMIN_JOB_STATUSES.has(status)) {
    where.push("j.status = ?");
    params.push(status);
  }
  if (keyword) {
    const like = `%${keyword}%`;
    where.push("(p.name LIKE ? OR u.username LIKE ? OR j.prompt LIKE ?)");
    params.push(like, like, like);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [countRows] = await getPool().execute<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
       FROM hardware_generation_jobs j
       LEFT JOIN hardware_projects p ON p.id = j.project_id
       LEFT JOIN users u ON u.id = j.user_id
       ${whereSql}`,
    params,
  );
  const total = Number(countRows[0]?.total || 0);
  const safePage = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
  const offset = (safePage - 1) * pageSize;

  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT j.id, j.user_id, u.username, j.project_id, p.name AS project_name,
            j.kind, j.status, j.phase, j.error, j.design_id,
            LEFT(COALESCE(j.prompt, ''), 180) AS prompt_preview,
            j.result_json, j.created_at, j.updated_at
       FROM hardware_generation_jobs j
       LEFT JOIN hardware_projects p ON p.id = j.project_id
       LEFT JOIN users u ON u.id = j.user_id
       ${whereSql}
      ORDER BY j.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params,
  );

  return {
    page: safePage,
    pageSize,
    total,
    list: rows.map(rowToAdminJob),
  };
}

/** 单个任务详情（含完整提示词、结果摘要与生成日志） */
export async function getAdminHardwareJob(
  id: number,
): Promise<AdminHardwareJobDetail | null> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT j.id, j.user_id, u.username, j.project_id, p.name AS project_name,
            j.kind, j.status, j.phase, j.error, j.design_id,
            COALESCE(j.prompt, '') AS prompt,
            j.result_json, j.created_at, j.updated_at
       FROM hardware_generation_jobs j
       LEFT JOIN hardware_projects p ON p.id = j.project_id
       LEFT JOIN users u ON u.id = j.user_id
      WHERE j.id = ?`,
    [id],
  );
  const row: any = rows[0];
  if (!row) return null;
  return {
    ...rowToAdminJob(row),
    prompt: String(row.prompt || ""),
    resultJson: row.result_json == null ? null : String(row.result_json),
    logs: await listHardwareJobLogs(id, 0, 500),
  };
}
