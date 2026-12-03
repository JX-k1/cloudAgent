import { http } from "./client";

export interface RecommendedQuestion {
  id: number;
  content: string;
  sort_order: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface RecommendedQuestionInput {
  content?: string;
  sortOrder?: number;
  enabled?: boolean;
}

/** 对话页使用：仅返回已启用的推荐问题 */
export async function listRecommendedQuestions(): Promise<RecommendedQuestion[]> {
  const { data } = await http.get<RecommendedQuestion[]>("/recommended-questions");
  return data;
}

/** 管理后台使用：包含停用项 */
export async function listAllRecommendedQuestions(): Promise<RecommendedQuestion[]> {
  const { data } = await http.get<RecommendedQuestion[]>("/recommended-questions/all");
  return data;
}

export async function createRecommendedQuestion(
  input: RecommendedQuestionInput & { content: string },
): Promise<RecommendedQuestion> {
  const { data } = await http.post<RecommendedQuestion>("/recommended-questions", input);
  return data;
}

export async function updateRecommendedQuestion(
  id: number,
  input: RecommendedQuestionInput,
): Promise<RecommendedQuestion> {
  const { data } = await http.put<RecommendedQuestion>(
    `/recommended-questions/${id}`,
    input,
  );
  return data;
}

export async function deleteRecommendedQuestion(id: number): Promise<void> {
  await http.delete(`/recommended-questions/${id}`);
}
