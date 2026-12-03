import mysql from "mysql2/promise";
import { getPool } from "./connection";

export const MAX_RECOMMENDED_QUESTION_LENGTH = 500;

export interface RecommendedQuestionRow {
  id: number;
  content: string;
  sort_order: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export type RecommendedQuestion = RecommendedQuestionRow;

export interface RecommendedQuestionInput {
  content?: string;
  sortOrder?: number;
  enabled?: boolean;
}

function normalizeContent(value: unknown): string {
  return String(value ?? "").trim().slice(0, MAX_RECOMMENDED_QUESTION_LENGTH);
}

function normalizeSortOrder(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

export async function listRecommendedQuestions(): Promise<RecommendedQuestionRow[]> {
  const [rows] = await getPool().execute(
    `SELECT * FROM recommended_questions
      WHERE enabled = 1
      ORDER BY sort_order ASC, id ASC`,
  );
  return rows as RecommendedQuestionRow[];
}

export async function listAllRecommendedQuestions(): Promise<RecommendedQuestionRow[]> {
  const [rows] = await getPool().execute(
    `SELECT * FROM recommended_questions
      ORDER BY sort_order ASC, id ASC`,
  );
  return rows as RecommendedQuestionRow[];
}

export async function getRecommendedQuestionById(
  id: number,
): Promise<RecommendedQuestionRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM recommended_questions WHERE id = ?",
    [id],
  );
  const list = rows as RecommendedQuestionRow[];
  return list.length > 0 ? list[0] : null;
}

export async function createRecommendedQuestion(input: {
  content: string;
  sortOrder?: number;
  enabled?: boolean;
}): Promise<RecommendedQuestionRow> {
  const content = normalizeContent(input.content);
  if (!content) throw new Error("推荐问题不能为空");
  const [result] = await getPool().execute(
    `INSERT INTO recommended_questions (content, sort_order, enabled)
     VALUES (?, ?, ?)`,
    [
      content,
      normalizeSortOrder(input.sortOrder),
      input.enabled === false ? 0 : 1,
    ],
  );
  const insertId = (result as mysql.ResultSetHeader).insertId;
  return (await getRecommendedQuestionById(insertId))!;
}

export async function updateRecommendedQuestion(
  id: number,
  input: RecommendedQuestionInput,
): Promise<boolean> {
  const sets: string[] = [];
  const values: Array<string | number> = [];

  if (input.content !== undefined) {
    const content = normalizeContent(input.content);
    if (!content) throw new Error("推荐问题不能为空");
    sets.push("content = ?");
    values.push(content);
  }
  if (input.sortOrder !== undefined) {
    sets.push("sort_order = ?");
    values.push(normalizeSortOrder(input.sortOrder));
  }
  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    values.push(input.enabled ? 1 : 0);
  }

  if (sets.length === 0) return true;
  values.push(id);
  const [result] = await getPool().execute(
    `UPDATE recommended_questions SET ${sets.join(", ")} WHERE id = ?`,
    values,
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}

export async function deleteRecommendedQuestion(id: number): Promise<boolean> {
  const [result] = await getPool().execute(
    "DELETE FROM recommended_questions WHERE id = ?",
    [id],
  );
  return (result as mysql.ResultSetHeader).affectedRows > 0;
}
