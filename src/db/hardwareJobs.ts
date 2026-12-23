import { projectRequirement, promptHash } from "../hardware/promptSnapshot";
import { randomUUID } from "node:crypto";
import { limit } from "../hardware/concurrency";
// Async hardware generation jobs.
//
// Chat no longer blocks on a 30–120s generation request: it enqueues a job and
// polls `GET /hardware/jobs/:id` for phase/status. The in-process worker
// (src/hardware/jobs.ts) calls the shared generation pipeline.

import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { createChildLogger } from "../logger";
const leaseLog = createChildLogger("hardware-lease");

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
  base_design_id?: number | null;
  project_id: number;
  conversation_id: number | null;
  kind: HardwareJobKind;
  prompt: string | null;
  project_prompt_hash?: string | null;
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
  await getPool().query(`CREATE TABLE IF NOT EXISTS hardware_run_slots (
    token VARCHAR(36) PRIMARY KEY, user_id INT UNIQUE, project_id INT UNIQUE,
    job_id BIGINT UNIQUE, expires_at DATETIME(3), INDEX (expires_at)
  ) ENGINE=InnoDB`);
  await getPool().query("INSERT IGNORE INTO hardware_run_slots(token) VALUES ('scheduler')");
  const [columns] = await getPool().query<RowDataPacket[]>("SHOW COLUMNS FROM hardware_generation_jobs");
  for (const [column, definition] of [
    ["project_prompt_hash", "project_prompt_hash CHAR(64) NULL"],
    ["base_design_id", "base_design_id BIGINT NULL"],
    ["request_key", "request_key VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NULL, ADD UNIQUE KEY uq_hw_request(project_id,request_key)"],
  ]) {
    if (columns.some(row => row.Field === column)) continue;
    try {
      await getPool().query(`ALTER TABLE hardware_generation_jobs ADD COLUMN ${definition}`);
    } catch (err) {
      if ((err as {code?: string}).code !== "ER_DUP_FIELDNAME") throw err;
    }
  }
  await getPool().query(`CREATE TABLE IF NOT EXISTS hardware_design_questions (
    id BIGINT AUTO_INCREMENT PRIMARY KEY, project_id INT NOT NULL,
    design_id INT NOT NULL, question TEXT NOT NULL, answer MEDIUMTEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    INDEX (project_id, design_id, id),
    FOREIGN KEY (project_id) REFERENCES hardware_projects(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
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
  requestKey?: string;
  expectedPrompt?: string;
  expectedDesignId?: number | null;
  instruction?: string | null;
  /** 用户为本次任务选择的模型标识；null/未传时执行阶段回退硬件场景默认模型 */
  model?: string | null;
}): Promise<HardwareJobRow> {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const [projects] = await conn.execute<RowDataPacket[]>(
      "SELECT current_design_id FROM hardware_projects WHERE id=? AND user_id=? AND status <> 'archived' FOR UPDATE",
      [input.projectId, input.userId]);
    if (!projects.length) throw Object.assign(new Error("项目不存在"), { status: 404 });
    if (input.expectedPrompt !== undefined) {
      const [current] = await conn.execute<RowDataPacket[]>(
        "SELECT source_prompt, description FROM hardware_projects WHERE id=?", [input.projectId]);
      if (projectRequirement({source_prompt: current[0].source_prompt, description: current[0].description}) !== input.expectedPrompt)
        throw Object.assign(new Error("项目需求已更新，请刷新后重试"), {status: 409});
    }
    const key = input.requestKey;
    if (key !== undefined && !/^[A-Za-z0-9_.:-]{1,96}$/.test(key))
      throw Object.assign(new Error("请求标识格式无效"), { status: 400 });
    const [busy] = await conn.execute<RowDataPacket[]>(
      `SELECT * FROM hardware_generation_jobs WHERE project_id=?
       AND (request_key=? OR status IN ('queued','running'))
       ORDER BY (request_key <=> ?) DESC, id DESC LIMIT 1`,
      [input.projectId, key ?? null, key ?? null]);
    const model = input.model?.trim() || null;
    if (busy.length) {
      const row = busy[0];
      if ((key && row.request_key !== key) || row.kind !== input.kind ||
          (row.prompt !== input.prompt && input.kind !== "revise") ||
          row.instruction !== (input.instruction ?? null) || row.model_name !== model)
        throw Object.assign(new Error("请求标识或项目任务冲突"), { status: 409 });
      await conn.commit();
      return row as HardwareJobRow;
    }
    if (input.expectedDesignId !== undefined && input.expectedDesignId !== projects[0].current_design_id)
      throw Object.assign(new Error("设计版本已更新，请刷新后重试"), { status: 409 });
    const [result] = await conn.execute<ResultSetHeader>(
      `INSERT INTO hardware_generation_jobs
        (user_id, project_id, conversation_id, kind, prompt, instruction, model_name, base_design_id, request_key, project_prompt_hash)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [input.userId, input.projectId, input.conversationId ?? null, input.kind,
       input.prompt, input.instruction ?? null, model, projects[0].current_design_id, key ?? null,
       input.expectedPrompt === undefined ? null : promptHash(input.expectedPrompt)]);
    const [rows] = await conn.execute<RowDataPacket[]>(
      "SELECT * FROM hardware_generation_jobs WHERE id=?", [result.insertId]);
    await conn.commit();
    return rows[0] as HardwareJobRow;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
}

export async function listActiveHardwareJobs(userId: number, conversationId: number) {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT id FROM hardware_generation_jobs
     WHERE user_id = ? AND conversation_id = ? AND status IN ('queued', 'running')`,
    [userId, conversationId],
  );
  return rows as { id: number }[];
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

export type HardwareSlot = { token: string; job: HardwareJobRow | null };

// Serialize only admission across replicas. A direct request yields to runnable jobs.
export async function reserveHardwareSlot(directUser?: number): Promise<HardwareSlot | null> {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("SELECT token FROM hardware_run_slots WHERE token='scheduler' FOR UPDATE");
    const [slots] = await conn.query<RowDataPacket[]>(
      "SELECT user_id FROM hardware_run_slots WHERE user_id IS NOT NULL");
    if (slots.length >= limit("HW_JOB_CONCURRENCY", 1) ||
        slots.some(row => row.user_id === directUser)) {
      await conn.rollback();
      return null;
    }
    const [rows] = await conn.query<RowDataPacket[]>(`
      SELECT j.* FROM hardware_generation_jobs j
      WHERE j.status='queued' AND NOT EXISTS (
        SELECT 1 FROM hardware_run_slots s WHERE s.user_id=j.user_id OR s.project_id=j.project_id
      ) ORDER BY j.id LIMIT 1`);
    const job = (rows[0] as HardwareJobRow | undefined) ?? null;
    if (directUser !== undefined ? job : !job) {
      await conn.rollback();
      return null;
    }
    if (job) {
      const [result] = await conn.execute<ResultSetHeader>(
        "UPDATE hardware_generation_jobs SET status='running' WHERE id=? AND status='queued'", [job.id]);
      if (!result.affectedRows) {
        await conn.rollback();
        return null;
      }
      job.status = "running";
    }
    const token = randomUUID();
    await conn.execute(`INSERT INTO hardware_run_slots(token,user_id,project_id,job_id,expires_at)
      VALUES (?,?,?,?,NOW(3)+INTERVAL 90 SECOND)`,
      [token, directUser ?? job!.user_id, job?.project_id ?? null, job?.id ?? null]);
    await conn.commit();
    return { token, job };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally { conn.release(); }
}

export async function withHardwareSlot<T>(
  slot: HardwareSlot, work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let renewing = false;
  let confirmedAt = Date.now();
  let lastTick = confirmedAt;
  const abortExpired = () => {
    const now = Date.now();
    leaseLog.warn({ jobId: slot.job?.id, renewing, sinceRenewalMs: now - confirmedAt,
      sinceHeartbeatMs: now - lastTick }, "75 秒内未确认硬件执行租约，停止当前任务");
    controller.abort();
  };
  let deadline = setTimeout(abortExpired, 75000);
  const heartbeat = setInterval(async () => {
    lastTick = Date.now();
    if (renewing || controller.signal.aborted) return;
    renewing = true;
    const started = Date.now();
    try {
      const [result] = await getPool().execute<ResultSetHeader>(
        `UPDATE hardware_run_slots SET expires_at=NOW(3)+INTERVAL 90 SECOND
         WHERE token=? AND expires_at>NOW(3)`, [slot.token]);
      if (controller.signal.aborted) return;
      if (!result.affectedRows) {
        leaseLog.warn({ jobId: slot.job?.id }, "硬件执行租约不存在或已过期");
        controller.abort();
      }
      if (!controller.signal.aborted) {
        confirmedAt = started;
        clearTimeout(deadline);
        deadline = setTimeout(abortExpired, Math.max(0, 75000 - (Date.now() - started)));
      }
    } catch (err) {
      leaseLog.warn({ jobId: slot.job?.id, code: (err as {code?: string})?.code }, "硬件执行租约续期失败");
      // Transient DB errors can retry until the last confirmed lease nears expiry.
    } finally { renewing = false; }
  }, 15000);
  heartbeat.unref();
  try {
    return await work(controller.signal);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    controller.abort();
    await getPool().execute("DELETE FROM hardware_run_slots WHERE token=?", [slot.token]);
  }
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
): Promise<boolean> {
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
  if (!sets.length) return false;
  params.push(id);
  const guard = patch.status === "cancelled" ? "status IN ('queued','running')" :
    "status='running' AND EXISTS (SELECT 1 FROM hardware_run_slots s WHERE s.job_id=hardware_generation_jobs.id AND s.expires_at>NOW(3))";
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE hardware_generation_jobs SET ${sets.join(", ")} WHERE id=? AND ${guard}`, params);
  return result.affectedRows > 0;
}

// A failed job is retried under a new id, never reassigned in place.
export async function recoverStaleHardwareJobs(): Promise<number> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE hardware_generation_jobs j LEFT JOIN hardware_run_slots s ON s.job_id=j.id
     SET j.status='failed', j.error='执行租约已失效，请重试'
     WHERE j.status='running' AND (s.token IS NULL OR s.expires_at<=NOW(3))`);
  await getPool().execute("DELETE FROM hardware_run_slots WHERE expires_at<=NOW(3)");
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
  baseRevision: number | null;
  revision: number | null;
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
  instruction: string | null;
  baseRequirement: string | null;
  requirement: string | null;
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
    baseRevision: row.base_revision ?? null,
    revision: row.revision ?? null,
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
    where.push("(p.name LIKE ? OR u.username LIKE ? OR j.prompt LIKE ? OR j.instruction LIKE ?)");
    params.push(like, like, like, like);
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
            b.revision AS base_revision, d.revision,
            LEFT(COALESCE(NULLIF(j.instruction,''), j.prompt, ''), 180) AS prompt_preview,
            j.result_json, j.created_at, j.updated_at
       FROM hardware_generation_jobs j
       LEFT JOIN hardware_projects p ON p.id = j.project_id
       LEFT JOIN users u ON u.id = j.user_id
       LEFT JOIN hardware_designs b ON b.id=j.base_design_id AND b.project_id=j.project_id
       LEFT JOIN hardware_designs d ON d.id=j.design_id AND d.project_id=j.project_id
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
            b.revision AS base_revision, d.revision,
            j.instruction, COALESCE(j.prompt, '') AS prompt,
            JSON_UNQUOTE(JSON_EXTRACT(b.spec_json,'$.requirement')) AS base_requirement,
            JSON_UNQUOTE(JSON_EXTRACT(d.spec_json,'$.requirement')) AS requirement,
            j.result_json, j.created_at, j.updated_at
       FROM hardware_generation_jobs j
       LEFT JOIN hardware_projects p ON p.id = j.project_id
       LEFT JOIN users u ON u.id = j.user_id
       LEFT JOIN hardware_designs b ON b.id=j.base_design_id AND b.project_id=j.project_id
       LEFT JOIN hardware_designs d ON d.id=j.design_id AND d.project_id=j.project_id
      WHERE j.id = ?`,
    [id],
  );
  const row: any = rows[0];
  if (!row) return null;
  return {
    ...rowToAdminJob(row),
    instruction: row.instruction ?? null,
    baseRequirement: row.base_requirement ?? null,
    requirement: row.requirement ?? null,
    prompt: String(row.prompt || ""),
    resultJson: row.result_json == null ? null : String(row.result_json),
    logs: await listHardwareJobLogs(id, 0, 500),
  };
}
