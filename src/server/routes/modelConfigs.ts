import { Router } from "express";
import { requireAdmin } from "../middleware";
import {
  createModelConfig,
  deleteModelConfig,
  ensureModelConfigs,
  listModelConfigsAdmin,
  listModelScopeDefaults,
  setDefaultModelConfig,
  setModelScopeDefault,
  updateModelConfig,
  type ModelConfigInput,
} from "../../db/modelConfigs";

const router = Router();

router.use(requireAdmin);

function parseIntField(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = Number(value);
  return Number.isInteger(number) ? number : NaN;
}

function parseInput(body: any, partial: boolean): {
  input?: ModelConfigInput;
  error?: string;
} {
  const input: ModelConfigInput = {};

  if (body?.modelName !== undefined || !partial) {
    const modelName = String(body?.modelName ?? "").trim();
    if (!modelName) return { error: "模型标识不能为空" };
    if (modelName.length > 100) return { error: "模型标识不能超过 100 个字符" };
    input.modelName = modelName;
  }
  if (body?.displayName !== undefined) {
    const displayName = String(body.displayName ?? "").trim();
    if (displayName.length > 100) return { error: "显示名称不能超过 100 个字符" };
    input.displayName = displayName;
  }
  if (body?.apiKey !== undefined) {
    const apiKey = String(body.apiKey ?? "").trim();
    if (apiKey.length > 1000) return { error: "API Key 不能超过 1000 个字符" };
    input.apiKey = apiKey;
  }
  if (body?.baseURL !== undefined) {
    const baseURL = String(body.baseURL ?? "").trim();
    if (baseURL.length > 500) return { error: "Base URL 不能超过 500 个字符" };
    input.baseURL = baseURL;
  }
  if (body?.temperature !== undefined) {
    const temperature = Number(body.temperature);
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      return { error: "Temperature 必须是 0 到 2 之间的数字" };
    }
    input.temperature = temperature;
  }
  if (body?.systemPrompt !== undefined) {
    const systemPrompt = String(body.systemPrompt ?? "").trim();
    if (systemPrompt.length > 20000) {
      return { error: "系统提示词不能超过 20000 个字符" };
    }
    input.systemPrompt = systemPrompt;
  }
  if (body?.maxHistoryTokens !== undefined) {
    const maxHistoryTokens = Number(body.maxHistoryTokens);
    if (
      !Number.isInteger(maxHistoryTokens) ||
      maxHistoryTokens < 100 ||
      maxHistoryTokens > 1_000_000
    ) {
      return { error: "历史 Token 上限必须是 100 到 1000000 之间的整数" };
    }
    input.maxHistoryTokens = maxHistoryTokens;
  }
  if (body?.maxOutputTokens !== undefined) {
    const maxOutputTokens = Number(body.maxOutputTokens);
    if (
      !Number.isInteger(maxOutputTokens) ||
      maxOutputTokens < 0 ||
      maxOutputTokens > 1_000_000
    ) {
      return { error: "最大输出 Tokens 必须是 0 到 1000000 之间的整数（0=自动）" };
    }
    input.maxOutputTokens = maxOutputTokens;
  }
  if (body?.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") return { error: "启用状态无效" };
    input.enabled = body.enabled;
  }
  if (body?.isDefault !== undefined) {
    if (typeof body.isDefault !== "boolean") return { error: "默认模型状态无效" };
    input.isDefault = body.isDefault;
  }
  if (body?.sortOrder !== undefined) {
    const sortOrder = parseIntField(body.sortOrder);
    if (!Number.isInteger(sortOrder)) return { error: "排序必须是整数" };
    input.sortOrder = sortOrder as number;
  }

  return { input };
}

router.get("/", async (_req, res) => {
  try {
    res.json(await listModelConfigsAdmin());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/scope-defaults", async (_req, res) => {
  try {
    await ensureModelConfigs();
    res.json(listModelScopeDefaults());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/scope-defaults", async (req, res) => {
  const scope = String(req.body?.scope || "").trim();
  const raw = req.body?.modelConfigId;
  const modelConfigId =
    raw == null || raw === "" ? null : Number(raw);
  if (modelConfigId !== null && (!Number.isInteger(modelConfigId) || modelConfigId <= 0)) {
    return res.status(400).json({ error: "无效的模型 ID" });
  }
  try {
    await setModelScopeDefault(scope, modelConfigId);
    res.json(listModelScopeDefaults());
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/", async (req, res) => {
  const parsed = parseInput(req.body, false);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const created = await createModelConfig(parsed.input!);
    res.status(201).json(created);
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "该模型标识已存在" });
    }
    res.status(400).json({ error: err.message });
  }
});

router.put("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的配置ID" });
  const parsed = parseInput(req.body, true);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const updated = await updateModelConfig(id, parsed.input!);
    if (!updated) return res.status(404).json({ error: "模型配置不存在" });
    res.json(updated);
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "该模型标识已存在" });
    }
    res.status(400).json({ error: err.message });
  }
});

router.post("/:id/default", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的配置ID" });
  try {
    const updated = await setDefaultModelConfig(id);
    if (!updated) return res.status(404).json({ error: "模型配置不存在" });
    res.json(updated);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

router.delete("/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的配置ID" });
  try {
    const deleted = await deleteModelConfig(id);
    if (!deleted) return res.status(404).json({ error: "模型配置不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
