// 本地任务 ↔ SF issue/run/workflow 映射 DAO。
//
// 这张表是 SF 链路的唯一事实映射：
//   - poller 靠它找“该轮询谁”；
//   - 取消靠它取 runId / workflowId+generation+revision / planId；
//   - 重启恢复靠它判断“任务是否还在远端跑”。
//
// 多实例互斥：check-claim-release（claimed_at + 过期自动失效），
// 不依赖内存状态，进程崩溃后 60s 自动可被重新认领。

import type { ResultSetHeader } from "mysql2";

import { getPool } from "./connection";

/** 只保留协作交付（原生 analysis/code 已移除；历史行仍可能带旧值，读取时按字符串处理） */
export type SfResultMode = "collab";
export type SfPollState = "idle" | "polling" | "paused" | "done";

export interface SfArtifactMeta {
  filename: string;
  storageKey: string;
  sizeBytes: number;
  sha256: string;
  sourceRunId?: string;
  downloadPath?: string;
}

export interface SfTaskLinkRow {
  task_id: string;
  backend_id: number;
  user_id: number;
  project_id: string;
  issue_id: string;
  result_mode: SfResultMode;
  definition_id: string | null;
  agent_id: string | null;
  model_tier: string | null;
  binding_digest: string | null;
  brief_revision: number | null;
  confirmed_revision: number | null;
  run_id: string | null;
  workflow_id: string | null;
  plan_id: string | null;
  external_run_id: string | null;
  workflow_generation: number | null;
  workflow_revision: number | null;
  event_seq: number;
  poll_state: SfPollState;
  pending_action: string | null;
  pending_payload: Record<string, unknown> | null;
  artifacts_json: SfArtifactMeta[] | null;
  request_ids: Record<string, string> | null;
  elapsed_ms: number;
  last_poll_at: string | null;
  created_at: string;
  updated_at: string;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

function normalize(row: any): SfTaskLinkRow {
  return {
    task_id: String(row.task_id),
    backend_id: Number(row.backend_id),
    user_id: Number(row.user_id),
    project_id: String(row.project_id),
    issue_id: String(row.issue_id),
    result_mode: (row.result_mode as SfResultMode) || "analysis",
    definition_id: row.definition_id ?? null,
    agent_id: row.agent_id ?? null,
    model_tier: row.model_tier ?? null,
    binding_digest: row.binding_digest ?? null,
    brief_revision: row.brief_revision === null ? null : Number(row.brief_revision),
    confirmed_revision: row.confirmed_revision === null ? null : Number(row.confirmed_revision),
    run_id: row.run_id ?? null,
    workflow_id: row.workflow_id ?? null,
    plan_id: row.plan_id ?? null,
    external_run_id: row.external_run_id ?? null,
    workflow_generation: row.workflow_generation === null ? null : Number(row.workflow_generation),
    workflow_revision: row.workflow_revision === null ? null : Number(row.workflow_revision),
    event_seq: Number(row.event_seq || 0),
    poll_state: (row.poll_state as SfPollState) || "idle",
    pending_action: row.pending_action ?? null,
    pending_payload: parseJson<Record<string, unknown> | null>(row.pending_payload, null),
    artifacts_json: parseJson<SfArtifactMeta[] | null>(row.artifacts_json, null),
    request_ids: parseJson<Record<string, string> | null>(row.request_ids, null),
    elapsed_ms: Number(row.elapsed_ms || 0),
    last_poll_at: row.last_poll_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface CreateSfTaskLinkInput {
  taskId: string;
  backendId: number;
  userId: number;
  projectId: string;
  issueId: string;
  resultMode: SfResultMode;
  agentId?: string | null;
  briefRevision?: number | null;
  confirmedRevision?: number | null;
  planId?: string | null;
  requestIds?: Record<string, string> | null;
  pollState?: SfPollState;
}

export async function createSfTaskLink(input: CreateSfTaskLinkInput): Promise<void> {
  await persistDispatch(getPool(), input);
}

/** 只重试本地事务。提交响应丢失时，已有映射是成功凭据，不能重置轮询或终态。 */
export async function persistDispatch(pool: ReturnType<typeof getPool>, input: CreateSfTaskLinkInput): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await commitDispatch(pool, input);
      return;
    } catch (err) {
      if (attempt >= 2 || err instanceof DispatchConflict) throw err;
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
}

class DispatchConflict extends Error {}

async function commitDispatch(pool: ReturnType<typeof getPool>, input: CreateSfTaskLinkInput) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      `SELECT status, external_id FROM tasks
       WHERE task_id = ? AND user_id = ? AND executor = 'sf' FOR UPDATE`,
      [input.taskId, input.userId],
    );
    const [task] = rows as { status: string; external_id: string | null }[];
    if (!task) throw new DispatchConflict("SF 本地任务不存在");
    if (task.external_id === input.issueId) {
      const [links] = await conn.execute(
        "SELECT task_id FROM sf_task_links WHERE task_id = ? AND issue_id = ? AND backend_id = ?",
        [input.taskId, input.issueId, input.backendId],
      );
      if (Array.isArray(links) && links.length) {
        await conn.commit();
        return;
      }
    }
    if (task.status !== "pending" || task.external_id !== null) {
      throw new DispatchConflict("SF 任务已结束或已关联其他派发");
    }
    await conn.execute(
      `INSERT INTO sf_task_links
         (task_id, backend_id, user_id, project_id, issue_id, result_mode, agent_id,
          brief_revision, confirmed_revision, plan_id, request_ids, poll_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.taskId,
        input.backendId,
        input.userId,
        input.projectId,
        input.issueId,
        input.resultMode,
        input.agentId ?? null,
        input.briefRevision ?? null,
        input.confirmedRevision ?? null,
        input.planId ?? null,
        input.requestIds ? JSON.stringify(input.requestIds) : null,
        input.pollState ?? "polling",
      ],
    );
    await conn.execute(
      "UPDATE tasks SET external_id = ?, status = 'running' WHERE task_id = ?",
      [input.issueId, input.taskId],
    );
    await conn.commit();
  } catch (err) {
    try { await conn.rollback(); } catch { conn.destroy(); }
    throw err;
  } finally {
    conn.release();
  }
}

export async function getSfTaskLink(taskId: string): Promise<SfTaskLinkRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(`SELECT * FROM sf_task_links WHERE task_id = ? LIMIT 1`, [taskId]);
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

export async function getSfTaskLinkByIssue(issueId: string): Promise<SfTaskLinkRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(`SELECT * FROM sf_task_links WHERE issue_id = ? LIMIT 1`, [
    issueId,
  ]);
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

/**
 * 按交付计划 planId 反查本地任务（v0.7.26 收件箱通知开始带 `planId`）。
 *
 * 同一 plan 理论上只有一行；若历史上重复派发过，取最新一行，避免把通知打到旧映射上。
 */
export async function getSfTaskLinkByPlanId(planId: string): Promise<SfTaskLinkRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT * FROM sf_task_links WHERE plan_id = ? ORDER BY created_at DESC LIMIT 1`,
    [planId],
  );
  const row = (rows as any[])[0];
  return row ? normalize(row) : null;
}

/** 待轮询：polling（运行中）与 paused（等待人工，仍需观察是否恢复） */
export async function listPollableSfLinks(limit: number): Promise<SfTaskLinkRow[]> {
  const pool = getPool();
  // LIMIT 用整数拼接：MySQL 8.0.22+ 的 prepared statement 不接受 double 类型的 LIMIT 参数
  const safeLimit = Math.max(1, Math.floor(limit));
  const [rows] = await pool.query(
    `SELECT * FROM sf_task_links
      WHERE poll_state IN ('polling','paused')
      ORDER BY last_poll_at IS NULL DESC, last_poll_at ASC
      LIMIT ${safeLimit}`,
  );
  return (rows as any[]).map(normalize);
}

/**
 * 认领一次轮询（多实例互斥）。claimed_at 超过 staleSeconds 视为崩溃遗留，可被重新认领。
 * 返回 true 表示本次认领成功。
 */
export async function claimSfPoll(taskId: string, staleSeconds = 60): Promise<boolean> {
  const pool = getPool();
  const [r] = await pool.execute(
    `UPDATE sf_task_links
        SET claimed_at = NOW()
      WHERE task_id = ? AND poll_state <> 'done'
        AND (claimed_at IS NULL OR claimed_at < DATE_SUB(NOW(), INTERVAL ? SECOND))`,
    [taskId, Math.max(10, staleSeconds)],
  );
  return (r as ResultSetHeader).affectedRows === 1;
}

/** 释放认领并记录轮询时间（无论本轮成功与否都要调用） */
export async function releaseSfPoll(taskId: string): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `UPDATE sf_task_links SET claimed_at = NULL, last_poll_at = NOW() WHERE task_id = ?`,
    [taskId],
  );
}

/**
 * 可更新字段白名单（协作交付版）。
 * 原生链路的 run_id/workflow_id/generation/revision 列仍留在表里（历史行兼容），
 * 但不再由业务写入，因此不在白名单内。
 */
export interface SfTaskLinkPatch {
  plan_id?: string | null;
  external_run_id?: string | null;
  event_seq?: number;
  poll_state?: SfPollState;
  pending_action?: string | null;
  pending_payload?: Record<string, unknown> | null;
  request_ids?: Record<string, string> | null;
  elapsed_ms?: number;
  agent_id?: string | null;
  brief_revision?: number | null;
  confirmed_revision?: number | null;
}

const JSON_COLUMNS = new Set(["pending_payload", "artifacts_json", "request_ids"]);

export async function updateSfTaskLink(taskId: string, patch: SfTaskLinkPatch): Promise<boolean> {
  const sets: string[] = [];
  const params: any[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    sets.push(`\`${key}\` = ?`);
    params.push(JSON_COLUMNS.has(key) && value !== null ? JSON.stringify(value) : value);
  }
  if (!sets.length) return false;
  params.push(taskId);
  const pool = getPool();
  const [r] = await pool.execute(
    `UPDATE sf_task_links SET ${sets.join(", ")} WHERE task_id = ?`,
    params,
  );
  return (r as ResultSetHeader).affectedRows > 0;
}

export async function markSfLinkDone(taskId: string): Promise<void> {
  const pool = getPool();
  await pool.execute(
    `UPDATE sf_task_links SET poll_state = 'done', claimed_at = NULL, last_poll_at = NOW() WHERE task_id = ?`,
    [taskId],
  );
}

/** 服务启动时用于恢复：拿到所有未完成映射（poll_state<>'done'） */
export async function listActiveSfLinks(limit = 500): Promise<SfTaskLinkRow[]> {
  const pool = getPool();
  const safeLimit = Math.max(1, Math.floor(limit));
  const [rows] = await pool.query(
    `SELECT * FROM sf_task_links WHERE poll_state <> 'done' ORDER BY created_at ASC LIMIT ${safeLimit}`,
  );
  return (rows as any[]).map(normalize);
}

/** 某个用户的未完成映射（收件箱通知到达时定向唤醒） */
export async function listActiveSfLinksByUser(userId: number, limit = 20): Promise<SfTaskLinkRow[]> {
  const pool = getPool();
  const safeLimit = Math.max(1, Math.floor(limit));
  const [rows] = await pool.query(
    `SELECT * FROM sf_task_links WHERE user_id = ? AND poll_state <> 'done' ORDER BY created_at DESC LIMIT ${safeLimit}`,
    [userId],
  );
  return (rows as any[]).map(normalize);
}
