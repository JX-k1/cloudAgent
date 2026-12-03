import { Router } from "express";
import { requireAdmin } from "../middleware";
import {
  createCloudService,
  deleteCloudService,
  getCloudServiceById,
  listCloudServices,
  updateCloudService,
} from "../../db/cloudServices";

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

router.get("/", requireAdmin, async (_req, res) => {
  try {
    res.json(await listCloudServices());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/", requireAdmin, async (req, res) => {
  const code = String(req.body?.code || "").trim().slice(0, 64);
  const name = String(req.body?.name || "").trim().slice(0, 120);
  if (!code || !name) {
    return res.status(400).json({ error: "code 和 name 不能为空" });
  }
  try {
    const item = await createCloudService({
      code,
      name,
      description: String(req.body?.description || "").trim().slice(0, 500) || null,
      capabilities_json: readCapabilities(req.body),
      constraints_json: readConstraints(req.body),
      keywords: String(req.body?.keywords || "").trim().slice(0, 500) || null,
      priority: readPriority(req.body),
      enabled: readEnabled(req.body),
      docs_url: String(req.body?.docs_url ?? req.body?.docsUrl ?? "").trim().slice(0, 500) || null,
    });
    res.status(201).json(item);
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "云服务 code 已存在" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const updated = await updateCloudService(id, {
      ...(req.body?.code !== undefined
        ? { code: String(req.body.code || "").trim().slice(0, 64) }
        : {}),
      ...(req.body?.name !== undefined
        ? { name: String(req.body.name || "").trim().slice(0, 120) }
        : {}),
      ...(req.body?.description !== undefined
        ? { description: String(req.body.description || "").trim().slice(0, 500) || null }
        : {}),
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
      ...(req.body?.docs_url !== undefined || req.body?.docsUrl !== undefined
        ? {
            docs_url:
              String(req.body?.docs_url ?? req.body?.docsUrl ?? "")
                .trim()
                .slice(0, 500) || null,
          }
        : {}),
    });
    if (!updated) return res.status(404).json({ error: "未找到" });
    res.json(updated);
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "云服务 code 已存在" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.delete("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const ok = await deleteCloudService(id);
    if (!ok) return res.status(404).json({ error: "未找到" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的ID" });
  try {
    const item = await getCloudServiceById(id);
    if (!item) return res.status(404).json({ error: "未找到" });
    res.json(item);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
