import { getPool } from "./connection";
import type { HardwareTokenUsage } from "../hardware/modelUsage";

export async function countHardwareGenerationsToday(userId: number): Promise<number> {
  const [rows] = await getPool().execute(
    `SELECT COUNT(*) AS total
       FROM hardware_generation_logs
      WHERE user_id = ? AND created_at >= CURDATE()`,
    [userId],
  );
  return Number((rows as Array<{ total: number }>)[0]?.total || 0);
}

export async function sumHardwareTokensToday(userId: number): Promise<number> {
  const [rows] = await getPool().execute(
    `SELECT COALESCE(SUM(total_tokens), 0) AS total
       FROM hardware_generation_logs
      WHERE user_id = ? AND created_at >= CURDATE()`,
    [userId],
  );
  return Number((rows as Array<{ total: number }>)[0]?.total || 0);
}

export type HardwareGenerationStatus = "success" | "failed";

export interface HardwareGenerationLogInput {
  userId: number;
  model: string;
  usage?: HardwareTokenUsage | null;
  kind?: "generate" | "repair";
  durationMs?: number | null;
  /**
   * 生成结果。失败也必须落一条记录：每日额度按记录数统计，token 汇总按
   * total_tokens 求和，模型已经烧掉的调用不能因为「结果失败」就不记账。
   */
  status?: HardwareGenerationStatus;
  error?: string | null;
}

/** 记录一次 KiCad 生成/修复的用量（每日额度也按当天记录数统计） */
export async function logHardwareGeneration(
  input: HardwareGenerationLogInput,
  db: Pick<import("mysql2/promise").Pool, "execute"> = getPool(),
): Promise<void> {
  const usage = input.usage ?? null;
  await db.execute(
    `INSERT INTO hardware_generation_logs
      (user_id, model, kind, status, input_tokens, output_tokens, total_tokens, duration_ms, usage_json, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.userId,
      (input.model || "kicad").slice(0, 100),
      input.kind === "repair" ? "repair" : "generate",
      input.status === "failed" ? "failed" : "success",
      usage?.inputTokens ?? null,
      usage?.outputTokens ?? null,
      usage?.totalTokens ?? null,
      input.durationMs ?? null,
      usage?.calls?.length ? JSON.stringify(usage.calls) : null,
      input.error ? input.error.slice(0, 500) : null,
    ],
  );
}
