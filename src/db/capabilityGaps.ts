import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export type CapabilityGapStatus = "open" | "triaged" | "resolved" | "ignored";
export type CapabilityGapSeverity = "blocking" | "degraded" | "nice_to_have";

export interface CapabilityGapRow {
  id: number;
  source: string;
  user_id: number | null;
  product_id: number | null;
  conversation_id: number | null;
  brief_id: string | null;
  hardware_project_id: number | null;
  capability: string;
  capability_key: string;
  requested_text: string | null;
  reason: string | null;
  impact: string | null;
  fallback: string | null;
  severity: CapabilityGapSeverity;
  status: CapabilityGapStatus;
  admin_note: string | null;
  occurrences: number;
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

export interface CapabilityGapInput {
  capability: string;
  capabilityKey: string;
  why?: string | null;
  impact?: string | null;
  fallback?: string | null;
  severity?: CapabilityGapSeverity;
}

export interface RecordBriefGapsInput {
  gaps: CapabilityGapInput[];
  userId: number;
  productId?: number | null;
  conversationId?: number | null;
  briefId: string;
  requestedText?: string | null;
  source?: string;
}

export interface ListCapabilityGapsInput {
  page?: number;
  pageSize?: number;
  status?: string;
  keyword?: string;
  source?: string;
}

function cleanText(value: unknown, max: number): string | null {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

export function normalizeCapabilityKey(value: string): string {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s/\\|,，.。;；:：()（）[\]{}]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 160);
}

function normalizeSeverity(value: unknown): CapabilityGapSeverity {
  return value === "blocking" || value === "nice_to_have" ? value : "degraded";
}

export async function recordBriefGaps(input: RecordBriefGapsInput): Promise<number> {
  if (!input.gaps.length) return 0;
  const source = input.source || "brief";
  const requestedText = cleanText(input.requestedText, 2000);
  let written = 0;

  for (const gap of input.gaps) {
    const capability = cleanText(gap.capability, 120);
    const key = normalizeCapabilityKey(gap.capabilityKey || capability || "");
    if (!capability || !key) continue;
    try {
      const [result] = await getPool().execute<ResultSetHeader>(
        `INSERT INTO capability_gaps
           (source, user_id, product_id, conversation_id, brief_id,
            capability, capability_key, requested_text, reason, impact, fallback,
            severity, status, occurrences, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 1, NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           occurrences = occurrences + 1,
           reason = COALESCE(VALUES(reason), reason),
           impact = COALESCE(VALUES(impact), impact),
           fallback = COALESCE(VALUES(fallback), fallback),
           severity = VALUES(severity),
           requested_text = COALESCE(VALUES(requested_text), requested_text),
           last_seen_at = NOW()`,
        [
          source,
          input.userId,
          input.productId ?? null,
          input.conversationId ?? null,
          input.briefId,
          capability,
          key,
          requestedText,
          cleanText(gap.why, 2000),
          cleanText(gap.impact, 1000),
          cleanText(gap.fallback, 1000),
          normalizeSeverity(gap.severity),
        ],
      );
      if (result.affectedRows > 0) written++;
    } catch {
      // 缺口采集失败不影响主流程
    }
  }
  return written;
}

export async function listCapabilityGaps(
  input: ListCapabilityGapsInput = {},
): Promise<{ list: CapabilityGapRow[]; total: number; counts: Record<string, number> }> {
  const page = Math.max(1, Math.trunc(input.page || 1));
  const pageSize = Math.min(200, Math.max(1, Math.trunc(input.pageSize || 20)));
  const offset = (page - 1) * pageSize;
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (input.status) {
    conditions.push("status = ?");
    params.push(input.status);
  }
  if (input.source) {
    conditions.push("source = ?");
    params.push(input.source);
  }
  if (input.keyword?.trim()) {
    const like = `%${input.keyword.trim()}%`;
    conditions.push("(capability LIKE ? OR capability_key LIKE ? OR reason LIKE ? OR requested_text LIKE ?)");
    params.push(like, like, like, like);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRows] = await getPool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM capability_gaps ${where}`,
    params,
  );
  const total = Number((countRows as Array<{ total: number }>)[0]?.total || 0);

  const [rows] = await getPool().query(
    `SELECT * FROM capability_gaps ${where}
      ORDER BY last_seen_at DESC, id DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );

  const [countRowsByStatus] = await getPool().query<RowDataPacket[]>(
    `SELECT status, COUNT(*) AS total FROM capability_gaps GROUP BY status`,
  );
  const counts: Record<string, number> = {};
  for (const row of countRowsByStatus as Array<{ status: string; total: number }>) {
    counts[row.status] = Number(row.total || 0);
  }

  return { list: rows as CapabilityGapRow[], total, counts };
}

export async function getCapabilityGapById(id: number): Promise<CapabilityGapRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM capability_gaps WHERE id = ?",
    [id],
  );
  return (rows as CapabilityGapRow[])[0] || null;
}

export async function updateCapabilityGap(
  id: number,
  input: { status?: CapabilityGapStatus; adminNote?: string | null },
): Promise<CapabilityGapRow | null> {
  const sets: string[] = [];
  const values: any[] = [];

  if (input.status !== undefined) {
    sets.push("status = ?");
    values.push(input.status);
    if (input.status === "resolved" || input.status === "ignored") {
      sets.push("resolved_at = NOW()");
    } else {
      sets.push("resolved_at = NULL");
    }
  }
  if (input.adminNote !== undefined) {
    sets.push("admin_note = ?");
    values.push(cleanText(input.adminNote, 2000));
  }
  if (!sets.length) return getCapabilityGapById(id);
  values.push(id);
  await getPool().execute(
    `UPDATE capability_gaps SET ${sets.join(", ")} WHERE id = ?`,
    values,
  );
  return getCapabilityGapById(id);
}
