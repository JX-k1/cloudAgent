import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export interface ToolAuditInput {
  userId?: number | null;
  conversationId?: number | null;
  toolName: string;
  permission: string;
  args: unknown;
  result?: string;
  status: "success" | "error" | "denied";
  error?: string;
  durationMs?: number;
}

export interface ToolAuditRow {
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

const SECRET_KEYS = /password|passwd|token|secret|api[_-]?key|authorization|cookie/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SECRET_KEYS.test(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return result;
  }
  if (typeof value === "string") return value.slice(0, 4000);
  return value;
}

export async function recordToolAudit(input: ToolAuditInput): Promise<void> {
  try {
    let argsJson = "";
    try {
      argsJson = JSON.stringify(redact(input.args)).slice(0, 8000);
    } catch {
      argsJson = "[unserializable]";
    }
    await getPool().query(
      `INSERT INTO tool_call_audits
        (user_id, conversation_id, tool_name, permission, args_json,
         result_preview, status, error, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.userId ?? null,
        input.conversationId ?? null,
        input.toolName,
        input.permission,
        argsJson,
        (input.result || "").slice(0, 1000),
        input.status,
        input.error ? input.error.slice(0, 2000) : null,
        Math.max(0, Math.round(input.durationMs || 0)),
      ],
    );
  } catch {
    // 审计失败不应阻塞工具调用
  }
}

export async function listToolAudits(
  page = 1,
  pageSize = 30,
  toolName = "",
  status = "",
): Promise<{ list: ToolAuditRow[]; total: number; page: number; pageSize: number }> {
  const pool = getPool();
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.min(100, Math.max(1, Number(pageSize) || 30));
  const offset = (safePage - 1) * safePageSize;
  const clauses: string[] = ["1 = 1"];
  const params: unknown[] = [];
  if (toolName.trim()) {
    clauses.push("tool_name = ?");
    params.push(toolName.trim());
  }
  if (status.trim()) {
    clauses.push("status = ?");
    params.push(status.trim());
  }
  const where = clauses.join(" AND ");
  const [[countRow]] = (await pool.query(
    `SELECT COUNT(*) AS total FROM tool_call_audits WHERE ${where}`,
    params,
  )) as any;
  const [rows] = (await pool.query(
    `SELECT * FROM tool_call_audits
      WHERE ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
    [...params, safePageSize, offset],
  )) as any;
  return {
    list: rows as ToolAuditRow[],
    total: Number(countRow?.total || 0),
    page: safePage,
    pageSize: safePageSize,
  };
}
