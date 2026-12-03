import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware";
import {
  MAX_RECOMMENDED_QUESTION_LENGTH,
  createRecommendedQuestion,
  deleteRecommendedQuestion,
  getRecommendedQuestionById,
  listAllRecommendedQuestions,
  listRecommendedQuestions,
  updateRecommendedQuestion,
} from "../../db/recommendedQuestions";

const router = Router();

function parseContent(value: unknown): { content?: string; error?: string } {
  const content = String(value ?? "").trim();
  if (!content) return { error: "推荐问题不能为空" };
  if (content.length > MAX_RECOMMENDED_QUESTION_LENGTH) {
    return { error: `推荐问题不能超过 ${MAX_RECOMMENDED_QUESTION_LENGTH} 个字符` };
  }
  return { content };
}

function parseSortOrder(value: unknown): { sortOrder?: number; error?: string } {
  if (value === undefined || value === null || value === "") return {};
  const sortOrder = Number(value);
  if (!Number.isInteger(sortOrder)) {
    return { error: "排序必须是整数" };
  }
  return { sortOrder };
}

// 对话页只读取已启用的推荐问题
router.get("/", requireAuth, async (_req, res) => {
  try {
    res.json(await listRecommendedQuestions());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/all", requireAdmin, async (_req, res) => {
  try {
    res.json(await listAllRecommendedQuestions());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  const parsedContent = parseContent(req.body?.content);
  if (parsedContent.error) return res.status(400).json({ error: parsedContent.error });
  const parsedSortOrder = parseSortOrder(req.body?.sortOrder);
  if (parsedSortOrder.error) {
    return res.status(400).json({ error: parsedSortOrder.error });
  }
  try {
    const item = await createRecommendedQuestion({
      content: parsedContent.content!,
      sortOrder: parsedSortOrder.sortOrder,
      enabled: req.body?.enabled !== false,
    });
    res.status(201).json(item);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.put("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });

  const patch: {
    content?: string;
    sortOrder?: number;
    enabled?: boolean;
  } = {};

  if (req.body?.content !== undefined) {
    const parsedContent = parseContent(req.body.content);
    if (parsedContent.error) return res.status(400).json({ error: parsedContent.error });
    patch.content = parsedContent.content!;
  }
  if (req.body?.sortOrder !== undefined) {
    const parsedSortOrder = parseSortOrder(req.body.sortOrder);
    if (parsedSortOrder.error) {
      return res.status(400).json({ error: parsedSortOrder.error });
    }
    patch.sortOrder = parsedSortOrder.sortOrder ?? 0;
  }
  if (req.body?.enabled !== undefined) {
    patch.enabled = req.body.enabled === true;
  }
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: "没有需要更新的内容" });
  }

  try {
    const updated = await updateRecommendedQuestion(id, patch);
    if (!updated) return res.status(404).json({ error: "推荐问题不存在" });
    const item = await getRecommendedQuestionById(id);
    res.json(item);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const deleted = await deleteRecommendedQuestion(id);
    if (!deleted) return res.status(404).json({ error: "推荐问题不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
