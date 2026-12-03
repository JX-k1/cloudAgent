import { Router } from "express";
import { requireAuth, requireAdmin } from "../middleware";
import {
  listModuleChips,
  getModuleChipById,
  createModuleChip,
  updateModuleChip,
  deleteModuleChip,
} from "../../db/moduleChips";

const router = Router();

function readCapabilities(body: any): string[] {
  const raw = body?.capabilities ?? body?.capabilities_json;
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item).trim()).filter(Boolean).slice(0, 20);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 20);
  }
  return [];
}

function readConstraints(body: any): Record<string, unknown> {
  const raw = body?.constraints ?? body?.constraints_json;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return {};
}

function readPriority(body: any): number | undefined {
  if (body?.priority === undefined) return undefined;
  const value = Number(body.priority);
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : undefined;
}

function readEnabled(body: any): number | undefined {
  if (body?.enabled === undefined) return undefined;
  return body.enabled === false || body.enabled === 0 || body.enabled === "0"
    ? 0
    : 1;
}

router.get("/", requireAuth, async (_req, res) => {
  try {
    const list = await listModuleChips();
    res.json(list);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", requireAuth, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const item = await getModuleChipById(id);
    if (!item) return res.status(404).json({ error: "未找到" });
    res.json(item);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  const { name, type, description, sort_order, environmentId, environment_id } = req.body;
  if (!name || !type) {
    return res.status(400).json({ error: "名称和类型不能为空" });
  }
  if (type !== "module" && type !== "chip") {
    return res.status(400).json({ error: "类型必须是 module 或 chip" });
  }
  try {
    const item = await createModuleChip({
      name,
      type,
      description,
      sort_order,
      environment_id: environmentId ?? environment_id ?? null,
      capabilities_json: readCapabilities(req.body),
      constraints_json: readConstraints(req.body),
      keywords: String(req.body?.keywords || "").trim().slice(0, 500) || null,
      priority: readPriority(req.body),
      enabled: readEnabled(req.body),
      cost_level: String(req.body?.cost_level ?? req.body?.costLevel ?? "").trim().slice(0, 30) || null,
      lifecycle: String(req.body?.lifecycle || "").trim().slice(0, 30) || null,
    });
    res.status(201).json(item);
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "名称已存在" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  const { name, type, description, sort_order, environmentId, environment_id } = req.body;
  try {
    const ok = await updateModuleChip(id, {
      name,
      type,
      description,
      sort_order,
      environment_id: environmentId !== undefined ? environmentId : environment_id,
      ...(req.body?.capabilities !== undefined || req.body?.capabilities_json !== undefined
        ? { capabilities_json: readCapabilities(req.body) }
        : {}),
      ...(req.body?.constraints !== undefined || req.body?.constraints_json !== undefined
        ? { constraints_json: readConstraints(req.body) }
        : {}),
      ...(req.body?.keywords !== undefined
        ? { keywords: String(req.body.keywords || "").trim().slice(0, 500) || null }
        : {}),
      ...(req.body?.priority !== undefined ? { priority: readPriority(req.body) } : {}),
      ...(req.body?.enabled !== undefined ? { enabled: readEnabled(req.body) } : {}),
      ...(req.body?.cost_level !== undefined || req.body?.costLevel !== undefined
        ? {
            cost_level:
              String(req.body?.cost_level ?? req.body?.costLevel ?? "")
                .trim()
                .slice(0, 30) || null,
          }
        : {}),
      ...(req.body?.lifecycle !== undefined
        ? { lifecycle: String(req.body.lifecycle || "").trim().slice(0, 30) || null }
        : {}),
    });
    if (!ok) return res.status(404).json({ error: "未找到" });
    const updated = await getModuleChipById(id);
    res.json(updated);
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "名称已存在" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const ok = await deleteModuleChip(id);
    if (!ok) return res.status(404).json({ error: "未找到" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
