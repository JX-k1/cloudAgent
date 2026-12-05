import { Router, type Request, type Response } from "express";
import { requireAdmin } from "../middleware";
import { registerUser, countAdmins, setUserAdmin } from "../../db/users";
import {
  validatePhone,
  validateUsername,
  validatePassword,
} from "../validation";
import {
  listAllUsers,
  adminDeleteUser,
  listAllConversations,
  adminDeleteConversation,
  getStats,
  getTaskStats,
  updateUserPassword,
} from "../../db/admin";
import { listAllFeedback } from "../../db/feedback";
import {
  adminDeleteProduct,
  adminSetProductStatus,
  listAdminProductPage,
} from "../../db/products";
import {
  listSites,
  getSite,
  createSite,
  updateSite,
  deleteSite,
} from "../../db/sites";
import { listAllCodingTasks, getTask, updateTaskStatus } from "../../db/tasks";
import {
  listAllHardwareProjects,
  getAdminHardwareProject,
  listAdminHardwareDesigns,
  getAdminHardwareDesign,
  adminDeleteHardwareProject,
  getAdminHardwareStats,
  getAdminHardwareArtifact,
  adminDeleteHardwareArtifact,
} from "../../db/hardware";
import { listHardwareArtifacts } from "../../db/hardwareArtifacts";
import { getHardwareTokenUsage } from "../../db/hardwareTokenUsage";
import {
  getModelUsageReport,
  listModelUsageDetails,
  listModelUsageRecords,
  listModelUsageUsers,
} from "../../db/modelUsage";
import {
  getAdminRequirementBrief,
  listAdminRequirementBriefs,
} from "../../db/requirementBriefs";
import {
  getCapabilityGapById,
  listCapabilityGaps,
  updateCapabilityGap,
  type CapabilityGapStatus,
} from "../../db/capabilityGaps";
import {
  listSoftwareKnowledge,
  listSoftwareSkills,
} from "../../db/softwareKnowledge";
import { loadChipDocsConfig, probeDocsMcp, resolveDocsSiteUrl } from "../../mcp/chipDocs";
import {
  getDocsSettings,
  normalizeDocsInitTimeoutMs,
  normalizeDocsMcpUrl,
  normalizeDocsRequestTimeoutMs,
  normalizeDocsSiteUrl,
  updateDocsSettings,
  type DocsSettingsInput,
} from "../../db/docsSettings";
import { listToolAudits } from "../../db/toolAudits";
import {
  getSmsSettings,
  updateSmsSettings,
} from "../../db/smsSettings";
import {
  getHardwareSettings,
  updateHardwareSettings,
  MAX_PART_DOWNLOAD_QUOTA,
  MAX_REQUIREMENT_MAX_CHARS,
  MAX_SPEC_AGENT_DEADLINE_SECONDS,
  MIN_PART_DOWNLOAD_QUOTA,
  MIN_REQUIREMENT_MAX_CHARS,
  MIN_SPEC_AGENT_DEADLINE_SECONDS,
  normalizeConversationHardwareEnabled,
  normalizeHuaqiuSearchEnabled,
  normalizePartDownloadQuota,
  normalizePartGateMode,
  PART_GATE_MODES,
} from "../../db/hardwareSettings";
import {
  getSoftwareSettings,
  updateSoftwareSettings,
} from "../../db/softwareSettings";
import {
  getProductJsonEnv,
  summarizeProductJsonSettings,
  DEFAULT_ARTIFACT_DIR,
  DEFAULT_GENERATOR_DIR,
} from "../../software/productjson/config";
import {
  getAdminHardwareJob,
  listAdminHardwareJobs,
} from "../../db/hardwareJobs";
import { buildLibraryReport } from "../../hardware/kicadLibraryReport";
import { deleteArtifactFile, readArtifactFile } from "../../hardware/storage/artifacts";
import { getMessages } from "../../db/conversations";
import { listInteractionLogs } from "../../db/interactions";
import {
  listAdminEdaChatMessages,
  listAdminEdaChatProjects,
} from "../../db/edaChat";
import { getEdaChatStats, getEdaChatTokenUsage } from "../../db/edaChatUsage";
import {
  getEdaChatSettings,
  updateEdaChatSettings,
} from "../../db/edaSettings";
import { EDA_PLUGIN_CATALOG, EDA_TOOL_CATALOG } from "../../eda/catalog";
import { omnihilProxy, fetchNodeIds } from "../services/omnihil";
import { failTaskStream } from "../../ws";

const router = Router();

router.use(requireAdmin);

router.get("/products", async (req, res) => {
  try {
    const statusRaw = String(req.query.status ?? "all");
    const status =
      statusRaw === "active" || statusRaw === "archived" ? statusRaw : "all";
    const userId = Number(req.query.userId) || undefined;
    res.setHeader("Cache-Control", "no-store");
    const result = await listAdminProductPage({
      page: Number(req.query.page) || 1,
      pageSize: Number(req.query.pageSize) || 20,
      keyword: String(req.query.keyword ?? ""),
      status,
      userId,
    });
    res.json({
      list: result.items,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      counts: result.counts,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "加载产品列表失败" });
  }
});

router.post("/products/:id/archive", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const ok = await adminSetProductStatus(id, "archived");
    if (!ok) return res.status(404).json({ error: "产品不存在" });
    res.json({ archived: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "归档产品失败" });
  }
});

router.post("/products/:id/restore", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const ok = await adminSetProductStatus(id, "active");
    if (!ok) return res.status(404).json({ error: "产品不存在" });
    res.json({ restored: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "恢复产品失败" });
  }
});

router.delete("/products/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产品ID" });
  try {
    const ok = await adminDeleteProduct(id);
    if (!ok) return res.status(404).json({ error: "产品不存在" });
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "删除产品失败" });
  }
});

// ── Stats ──

router.get("/stats", async (_req, res) => {
  try {
    const stats = await getStats();
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/task-stats", async (_req, res) => {
  try {
    const stats = await getTaskStats();
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Users ──

router.get("/users", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const data = await listAllUsers(page, pageSize, keyword);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/users/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的用户ID" });

  const session = (req as any)._session!;
  if (session.userId === id) return res.status(400).json({ error: "不能删除自己" });

  try {
    const deleted = await adminDeleteUser(id);
    res.json({ deleted });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/users", async (req, res) => {
  try {
    const { username, password, phone, isAdmin } = req.body;
    const userErr = validateUsername(username);
    if (userErr) return res.status(400).json({ error: userErr });
    const passErr = validatePassword(password);
    if (passErr) return res.status(400).json({ error: passErr });
    const normalizedPhone = String(phone ?? "").trim();
    if (normalizedPhone) {
      const phoneErr = validatePhone(normalizedPhone);
      if (phoneErr) return res.status(400).json({ error: phoneErr });
    }
    const user = await registerUser(
      username.trim(),
      password,
      isAdmin === true,
      normalizedPhone || null,
    );
    res.json(user);
  } catch (err: any) {
    if (err.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "手机号或用户名已存在" });
    }
    res.status(500).json({ error: err.message });
  }
});

router.put("/users/:id/role", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的用户ID" });

  const { isAdmin } = req.body;
  if (typeof isAdmin !== "boolean") {
    return res.status(400).json({ error: "isAdmin 必须为布尔值" });
  }

  const session = (req as any)._session!;
  if (session.userId === id && !isAdmin) {
    return res.status(400).json({ error: "不能降级自己" });
  }

  try {
    if (!isAdmin) {
      const admins = await countAdmins();
      if (admins <= 1) return res.status(400).json({ error: "至少保留一个管理员" });
    }
    const updated = await setUserAdmin(id, isAdmin);
    res.json({ updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/users/:id/password", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的用户ID" });

  const { password } = req.body;
  const passErr = validatePassword(password);
  if (passErr) {
    return res.status(400).json({ error: passErr });
  }

  try {
    const updated = await updateUserPassword(id, password);
    res.json({ updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Requirement briefs ──

router.get("/eda-chats", async (req, res) => {
  try {
    const pageRaw = parseInt((req.query.page as string) || "1", 10);
    const pageSizeRaw = parseInt((req.query.pageSize as string) || "20", 10);
    const page = Number.isFinite(pageRaw) ? Math.max(1, pageRaw) : 1;
    const pageSize = Number.isFinite(pageSizeRaw)
      ? Math.min(100, Math.max(1, pageSizeRaw))
      : 20;
    const keyword = String(req.query.keyword || "").trim();
    const data = await listAdminEdaChatProjects(page, pageSize, keyword);
    res.json({ ...data, page, pageSize });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/eda-chat-stats", async (_req, res) => {
  try {
    res.json(await getEdaChatStats());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/eda-chat-token-usage", async (req, res) => {
  try {
    const days = parseInt((req.query.days as string) || "7", 10);
    res.json(await getEdaChatTokenUsage(days));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/eda-chat-settings", async (_req, res) => {
  try {
    res.json(await getEdaChatSettings());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/eda-tools", (_req, res) => {
  res.json({
    tools: EDA_TOOL_CATALOG,
    plugins: EDA_PLUGIN_CATALOG,
  });
});

router.put("/eda-chat-settings", async (req, res) => {
  try {
    const data = await updateEdaChatSettings({
      dailyChatLimit: req.body?.dailyChatLimit,
    });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/eda-chats/:id/messages", async (req, res) => {
  try {
    const messages = await listAdminEdaChatMessages(String(req.params.id));
    res.json({ messages });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/requirement-briefs", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const status = String(req.query.status || "").trim();
    const keyword = String(req.query.keyword || "").trim();
    const data = await listAdminRequirementBriefs(page, pageSize, status, keyword);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/requirement-briefs/:id", async (req, res) => {
  const id = String(req.params.id || "").trim();
  if (!id) return res.status(400).json({ error: "无效的简报ID" });
  try {
    const data = await getAdminRequirementBrief(id);
    if (!data) return res.status(404).json({ error: "需求简报不存在" });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/capability-gaps", async (req, res) => {
  try {
    const data = await listCapabilityGaps({
      page: parseInt(String(req.query.page || "1"), 10) || 1,
      pageSize: parseInt(String(req.query.pageSize || "20"), 10) || 20,
      status: String(req.query.status || "").trim() || undefined,
      keyword: String(req.query.keyword || "").trim() || undefined,
      source: String(req.query.source || "").trim() || undefined,
    });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/capability-gaps/:id", async (req, res) => {
  const id = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: "无效的缺口记录ID" });
  }
  try {
    const item = await getCapabilityGapById(id);
    if (!item) return res.status(404).json({ error: "缺口记录不存在" });
    res.json(item);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.patch("/capability-gaps/:id", async (req, res) => {
  const id = parseInt(String(req.params.id || ""), 10);
  if (!Number.isFinite(id) || id <= 0) {
    return res.status(400).json({ error: "无效的缺口记录ID" });
  }
  const statusRaw = String(req.body?.status || "").trim();
  const status = ["open", "triaged", "resolved", "ignored"].includes(statusRaw)
    ? (statusRaw as CapabilityGapStatus)
    : undefined;
  if (req.body?.status !== undefined && !status) {
    return res.status(400).json({ error: "无效的状态" });
  }
  if (req.body?.adminNote !== undefined && String(req.body.adminNote).length > 2000) {
    return res.status(400).json({ error: "备注不能超过 2000 个字符" });
  }
  try {
    const item = await updateCapabilityGap(id, {
      ...(status ? { status } : {}),
      ...(req.body?.adminNote !== undefined
        ? { adminNote: String(req.body.adminNote || "") }
        : {}),
    });
    if (!item) return res.status(404).json({ error: "缺口记录不存在" });
    res.json(item);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Software knowledge / skills / tool audits ──

const SOFTWARE_READONLY_MESSAGE =
  "软件知识/Skill 已迁移至文档站，后台只读；请在文档站编辑并发布。";

function softwareReadOnly(_req: Request, res: Response) {
  res.status(405).json({ error: SOFTWARE_READONLY_MESSAGE });
}

function docsRouteFor(prefix: string, slug: string): string {
  return `${prefix}/${encodeURIComponent(slug)}`;
}

/**
 * 文档站 MCP 配置：一次返回「生效值 / 后台保存值 / 默认值」，
 * 后台页面据此预填默认值，并显示哪些字段被后台改过。
 */
async function buildDocsSettingsPayload() {
  const settings = await getDocsSettings();
  const config = loadChipDocsConfig();
  const defaults = loadChipDocsConfig(process.env, {});
  return {
    mcpUrl: config.url,
    docsSiteUrl: resolveDocsSiteUrl(config),
    enabled: config.enabled,
    requestTimeoutMs: config.requestTimeoutMs,
    initTimeoutMs: config.initTimeoutMs,
    overrides: {
      mcpUrl: settings.url || null,
      docsSiteUrl: settings.siteUrl || null,
      enabled: settings.enabled ?? null,
      requestTimeoutMs: settings.requestTimeoutMs ?? null,
      initTimeoutMs: settings.initTimeoutMs ?? null,
    },
    // 默认值：代码内置，可被 SMARTPI_DOCS_* 环境变量覆盖（老部署兼容）；数据库为空时后台按它预填
    defaults: {
      mcpUrl: defaults.url,
      docsSiteUrl: resolveDocsSiteUrl(defaults, ""),
      enabled: defaults.enabled,
      requestTimeoutMs: defaults.requestTimeoutMs,
      initTimeoutMs: defaults.initTimeoutMs,
    },
    updatedAt: settings.updatedAt,
  };
}

router.get("/knowledge-source", (_req, res) => {
  try {
    const config = loadChipDocsConfig();
    res.json({
      docsSiteUrl: resolveDocsSiteUrl(config),
      mcpUrl: config.url,
      enabled: config.enabled,
      readOnly: true,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── 文档站 MCP 接入配置（后台可改地址/开关/超时；未保存时用默认值）──

router.get("/docs-settings", async (_req, res) => {
  try {
    res.json(await buildDocsSettingsPayload());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/docs-settings", async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
  let input: DocsSettingsInput;
  try {
    input = {};
    if (has("mcpUrl")) input.url = normalizeDocsMcpUrl(body.mcpUrl);
    if (has("docsSiteUrl")) input.siteUrl = normalizeDocsSiteUrl(body.docsSiteUrl);
    if (has("enabled")) {
      input.enabled =
        body.enabled === null || body.enabled === undefined || body.enabled === ""
          ? null
          : Boolean(body.enabled);
    }
    if (has("requestTimeoutMs")) {
      input.requestTimeoutMs =
        body.requestTimeoutMs === null ||
        body.requestTimeoutMs === undefined ||
        body.requestTimeoutMs === ""
          ? null
          : normalizeDocsRequestTimeoutMs(body.requestTimeoutMs);
    }
    if (has("initTimeoutMs")) {
      input.initTimeoutMs =
        body.initTimeoutMs === null ||
        body.initTimeoutMs === undefined ||
        body.initTimeoutMs === ""
          ? null
          : normalizeDocsInitTimeoutMs(body.initTimeoutMs);
    }
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }

  try {
    await updateDocsSettings(input);
    res.json(await buildDocsSettingsPayload());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/** 测试连接：用（可能还没保存的）地址握手并列举页面，便于后台排查填错。 */
router.post("/docs-settings/test", async (req, res) => {
  const config = loadChipDocsConfig();
  const raw = (req.body ?? {}).mcpUrl as unknown;
  let url: string;
  try {
    url =
      raw === undefined || raw === null || String(raw).trim() === ""
        ? config.url
        : normalizeDocsMcpUrl(raw);
  } catch (err: any) {
    return res.status(400).json({ error: err.message });
  }

  try {
    const probe = await probeDocsMcp(url, {
      requestTimeoutMs: Math.min(config.requestTimeoutMs, 15_000),
      initTimeoutMs: Math.min(config.initTimeoutMs, 10_000),
    });
    res.json(probe);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/software-knowledge", async (_req, res) => {
  try {
    const list = (await listSoftwareKnowledge(false)).map((row) => ({
      ...row,
      docsRoute: docsRouteFor("/software/knowledge", row.slug),
    }));
    res.json({ list });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/software-skills", async (_req, res) => {
  try {
    const list = (await listSoftwareSkills(false)).map((row) => ({
      ...row,
      docsRoute: docsRouteFor("/software/skills", row.slug),
    }));
    res.json({ list });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 内容已迁移到文档站：保留旧写接口仅用于明确拒绝，避免其他客户端继续写数据库。
router.post("/software-knowledge", softwareReadOnly);
router.put("/software-knowledge/:id", softwareReadOnly);
router.delete("/software-knowledge/:id", softwareReadOnly);
router.post("/software-skills", softwareReadOnly);
router.put("/software-skills/:id", softwareReadOnly);
router.delete("/software-skills/:id", softwareReadOnly);

router.get("/tool-audits", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "30", 10);
    const data = await listToolAudits(
      page,
      pageSize,
      String(req.query.tool || ""),
      String(req.query.status || ""),
    );
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Conversations ──

router.get("/conversations", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const data = await listAllConversations(page, pageSize, keyword);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/conversations/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });

  try {
    const deleted = await adminDeleteConversation(id);
    res.json({ deleted });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/conversations/:id/messages", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的对话ID" });

  try {
    const messages = await getMessages(id);
    res.json(messages);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── 交互记录（OmniHIL / Studio） ──

router.get("/interactions", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const conversationId = req.query.conversation_id
      ? parseInt(req.query.conversation_id as string, 10)
      : undefined;
    const userId = req.query.user_id ? parseInt(req.query.user_id as string, 10) : undefined;
    const channel = (req.query.channel as string) || undefined;
    const keyword = (req.query.keyword as string) || undefined;
    const data = await listInteractionLogs({
      page,
      pageSize,
      conversationId: Number.isFinite(conversationId) ? conversationId : undefined,
      userId: Number.isFinite(userId) ? userId : undefined,
      channel,
      keyword,
    });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Feedback ──

router.get("/feedback", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const ratingStr = req.query.rating as string;
    const rating = ratingStr ? parseInt(ratingStr, 10) : undefined;
    const data = await listAllFeedback(page, pageSize, keyword, rating);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sites ──

router.get("/sites", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const data = await listSites(page, pageSize, keyword);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/sites/:id", async (req, res) => {
  try {
    const site = await getSite(parseInt(req.params.id as string));
    if (!site) return res.status(404).json({ message: "站点不存在", code: "NOT_FOUND" });
    res.json(site);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/sites", async (req, res) => {
  try {
    const { name, omnihil_url, omnihil_apikey } = req.body;
    if (!name || !omnihil_url || !omnihil_apikey) {
      return res.status(400).json({ message: "名称、URL、API Key 不能为空", code: "BAD_REQUEST" });
    }
    const site = await createSite(name, omnihil_url, omnihil_apikey);
    res.json(site);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/sites/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id as string);
    const { name, omnihil_url, omnihil_apikey } = req.body;
    const fields: any = {};
    if (name !== undefined) fields.name = name;
    if (omnihil_url !== undefined) fields.omnihil_url = omnihil_url;
    if (omnihil_apikey !== undefined) fields.omnihil_apikey = omnihil_apikey;
    await updateSite(id, fields);
    const site = await getSite(id);
    res.json(site);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/sites/:id", async (req, res) => {
  try {
    await deleteSite(parseInt(req.params.id as string));
    res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/sites/:id/health-check", async (req, res) => {
  try {
    const site = await getSite(parseInt(req.params.id as string));
    if (!site) return res.status(404).json({ message: "站点不存在", code: "NOT_FOUND" });
    const proxy = await omnihilProxy("GET", "admin/nodes", undefined, undefined, site.id);
    const status = proxy.status === 200 ? "connected" : proxy.status === 401 || proxy.status === 403 ? "error" : "disconnected";
    await updateSite(site.id, { status, last_check_at: new Date().toISOString().replace("T", " ").slice(0, 19) });
    res.json({ status, responseTime: Date.now() });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/sites-stats", async (_req, res) => {
  try {
    const { list } = await listSites(1, 100);
    const stats = await Promise.all(list.map(async (s) => {
      try {
        const proxy = await omnihilProxy("GET", "admin/nodes", undefined, undefined, s.id);
        if (proxy.status !== 200) return { id: s.id, name: s.name, status: s.status, nodeCount: 0, taskCount: 0 };
        const nodeIds = (proxy.data.nodes || []).map((n: any) => n.id);
        const nodePromises = nodeIds.map(async (nid: string) => {
          try {
            const r = await omnihilProxy("GET", `nodes/${nid}/state`, undefined, undefined, s.id);
            if (r.status !== 200) return { tasks: 0 };
            return { tasks: (r.data.tasks || []).length };
          } catch { return { tasks: 0 }; }
        });
        const nodes = await Promise.all(nodePromises);
        const totalTasks = nodes.reduce((sum, n) => sum + n.tasks, 0);
        return { id: s.id, name: s.name, status: s.status, nodeCount: nodeIds.length, taskCount: totalTasks };
      } catch { return { id: s.id, name: s.name, status: s.status, nodeCount: 0, taskCount: 0 }; }
    }));
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/nodes-config", async (_req, res) => {
  try {
    const { list } = await listSites(1, 1);
    res.json({ configured: list.length > 0, defaultSiteId: list[0]?.id || null });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── OmniHIL: 节点统计 ──

router.get("/nodes-stats", async (req, res) => {
  const siteId = req.query.siteId ? parseInt(req.query.siteId as string) : undefined;
  const nodeList = await fetchNodeIds(siteId);
  if (!nodeList.length) return res.json({ totalNodes: 0, healthy: 0, degraded: 0, error: 0, offline: 0, totalDevices: 0, totalTasks: 0, runningTasks: 0 });

  const infos = await Promise.all(
    nodeList.map(async (n) => {
      try {
        const [healthRes, stateRes] = await Promise.all([
          omnihilProxy("GET", `nodes/${n.id}/health`, undefined, undefined, siteId),
          omnihilProxy("GET", `nodes/${n.id}/state`, undefined, undefined, siteId),
        ]);
        const health = healthRes.status === 200 ? healthRes.data.status : "unknown";
        const ds = stateRes.status === 200 ? stateRes.data.deviceSummary || {} : {};
        const tasks: any[] = stateRes.status === 200 ? stateRes.data.tasks || [] : [];
        const running = tasks.filter((t: any) => t.status === "running").length;
        return { health, totalDevices: ds.total || 0, totalTasks: tasks.length, runningTasks: running };
      } catch { return { health: "offline", totalDevices: 0, totalTasks: 0, runningTasks: 0 }; }
    })
  );

  const totalNodes = nodeList.length;
  let healthy = 0, degraded = 0, error = 0, offline = 0, totalDevices = 0, totalTasks = 0, runningTasks = 0;
  for (const i of infos) {
    if (i.health === "healthy") healthy++;
    else if (i.health === "degraded") degraded++;
    else if (i.health === "error") error++;
    else offline++;
    totalDevices += i.totalDevices;
    totalTasks += i.totalTasks;
    runningTasks += i.runningTasks;
  }
  res.json({ totalNodes, healthy, degraded, error, offline, totalDevices, totalTasks, runningTasks });
});

// ── AI 编程任务 ──

router.get("/coding-tasks/:taskId", async (req, res) => {
  try {
    const task = await getTask(req.params.taskId);
    if (!task) return res.status(404).json({ error: "任务不存在" });
    res.json(task);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/coding-tasks", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const status = (req.query.status as string) || "";
    const convId = req.query.conversation_id ? parseInt(req.query.conversation_id as string, 10) : undefined;
    const data = await listAllCodingTasks(page, pageSize, keyword || undefined, status || undefined, convId);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// 杀死任务：调用 OmniHIL/Studio 的会话删除接口终止活跃回合，并将本地任务置为 failed。
router.post("/coding-tasks/:taskId/kill", async (req, res) => {
  const taskId = req.params.taskId as string;
  try {
    const task = await getTask(taskId);
    if (!task) return res.status(404).json({ error: "任务不存在" });
    if (task.status !== "pending" && task.status !== "running" && task.status !== "timeout") {
      return res.status(400).json({ error: "任务已结束，无需终止" });
    }

    const { list: sites } = await listSites(1, 1);
    const site = sites[0] || null;
    if (!site) return res.status(400).json({ error: "未配置站点，无法终止远端任务" });

    const studioConvId = `conv-${task.conversation_id}`;
    let upstreamStatus = 0;
    let upstreamData: any = null;
    try {
      const proxy = await omnihilProxy(
        "DELETE",
        `chat/conversations/${encodeURIComponent(studioConvId)}`,
        undefined,
        undefined,
        site.id,
        undefined,
        { conversationId: task.conversation_id, userId: task.user_id, taskId }
      );
      upstreamStatus = proxy.status;
      upstreamData = proxy.data;
    } catch (err: any) {
      upstreamStatus = 0;
      upstreamData = { message: err?.message ?? String(err) };
    }

    const reason = "已被管理员终止";
    const streamed = failTaskStream(taskId, reason);
    if (!streamed) {
      await updateTaskStatus(taskId, "failed", reason).catch(() => {});
    }

    res.json({
      ok: upstreamStatus >= 200 && upstreamStatus < 300,
      taskId,
      conversationId: task.conversation_id,
      studioConversationId: studioConvId,
      upstreamStatus,
      upstreamData,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


// ── 硬件设计管理 ──

router.get("/hardware-stats", async (_req, res) => {
  try {
    const stats = await getAdminHardwareStats();
    res.json(stats);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-token-usage", async (req, res) => {
  try {
    const rawDays = parseInt((req.query.days as string) || "7", 10);
    const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, rawDays)) : 7;
    res.json(await getHardwareTokenUsage(days));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── 模型用量统计（对话 / 硬件设计 / 工程问答） ──

router.get("/model-usage/records", async (req, res) => {
  try {
    res.json(
      await listModelUsageRecords({
        days: Number(req.query.days),
        page: Number(req.query.page),
        pageSize: Number(req.query.pageSize),
        scope: req.query.scope == null ? null : String(req.query.scope),
      }),
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/model-usage/users", async (req, res) => {
  try {
    res.json(
      await listModelUsageUsers({
        days: Number(req.query.days),
        page: Number(req.query.page),
        pageSize: Number(req.query.pageSize),
      }),
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/model-usage/details", async (req, res) => {
  try {
    res.json(
      await listModelUsageDetails({
        days: Number(req.query.days),
        page: Number(req.query.page),
        pageSize: Number(req.query.pageSize),
      }),
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/model-usage", async (req, res) => {
  try {
    const rawDays = parseInt((req.query.days as string) || "7", 10);
    const days = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, rawDays)) : 7;
    res.json(await getModelUsageReport(days));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-settings", async (_req, res) => {
  try {
    res.json(await getHardwareSettings());
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 器件库数据：官方 KiCad 库规模 + curated 额外库内容。
 * `?refresh=1` 绕过 60 秒缓存（刚导入/删除库文件后想立刻看到）。
 */
router.get("/hardware-library", async (req, res) => {
  try {
    const force = String(req.query.refresh ?? "") === "1";
    res.json(buildLibraryReport(force));
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "读取器件库失败" });
  }
});

router.put("/hardware-settings", async (req, res) => {
  const artifactDir = String(req.body?.artifactDir ?? "").trim();
  const rawLimit = req.body?.dailyGenerateLimit;
  if (!artifactDir) {
    return res.status(400).json({ error: "产物存储目录不能为空" });
  }
  if (artifactDir.length > 500) {
    return res.status(400).json({ error: "产物存储目录不能超过 500 个字符" });
  }
  if (/[\0\r\n]/.test(artifactDir)) {
    return res.status(400).json({ error: "产物存储目录包含非法字符" });
  }
  const dailyGenerateLimit = Number(rawLimit);
  if (
    !Number.isInteger(dailyGenerateLimit) ||
    dailyGenerateLimit < 0 ||
    dailyGenerateLimit > 1_000_000
  ) {
    return res.status(400).json({
      error: "每日生成上限必须是 0 到 1000000 之间的整数（0 表示不限制）",
    });
  }

  // 新增的三个参数：缺省时沿用当前值，保证老前端/老调用方不会 400
  const current = await getHardwareSettings();
  const readInt = (
    raw: unknown,
    fallback: number,
    min: number,
    max: number,
    label: string,
  ): number | { error: string } => {
    if (raw === undefined || raw === null || raw === "") return fallback;
    const number = Number(raw);
    if (!Number.isInteger(number) || number < min || number > max) {
      return { error: `${label}必须是 ${min} 到 ${max} 之间的整数` };
    }
    return number;
  };
  const specAgentDeadlineSeconds = readInt(
    req.body?.specAgentDeadlineSeconds,
    current.specAgentDeadlineSeconds,
    MIN_SPEC_AGENT_DEADLINE_SECONDS,
    MAX_SPEC_AGENT_DEADLINE_SECONDS,
    "工具循环时间上限（秒）",
  );
  if (typeof specAgentDeadlineSeconds !== "number") {
    return res.status(400).json({ error: specAgentDeadlineSeconds.error });
  }
  const requirementMaxChars = readInt(
    req.body?.requirementMaxChars,
    current.requirementMaxChars,
    MIN_REQUIREMENT_MAX_CHARS,
    MAX_REQUIREMENT_MAX_CHARS,
    "硬件需求字段长度上限",
  );
  if (typeof requirementMaxChars !== "number") {
    return res.status(400).json({ error: requirementMaxChars.error });
  }

  // 网络器件库：开关 / 每次生成下载配额 / 下载件门禁
  const huaqiuRaw = req.body?.huaqiuSearchEnabled;
  if (
    huaqiuRaw !== undefined &&
    huaqiuRaw !== null &&
    huaqiuRaw !== "" &&
    typeof huaqiuRaw !== "boolean" &&
    !["0", "1", 0, 1, "true", "false", "on", "off"].includes(huaqiuRaw)
  ) {
    return res.status(400).json({ error: "网络器件库开关必须是布尔值" });
  }
  const huaqiuSearchEnabled =
    huaqiuRaw === undefined || huaqiuRaw === null || huaqiuRaw === ""
      ? current.huaqiuSearchEnabled
      : normalizeHuaqiuSearchEnabled(huaqiuRaw);

  const partDownloadQuota = readInt(
    req.body?.partDownloadQuota,
    current.partDownloadQuota,
    MIN_PART_DOWNLOAD_QUOTA,
    MAX_PART_DOWNLOAD_QUOTA,
    "每次生成下载配额",
  );
  if (typeof partDownloadQuota !== "number") {
    return res.status(400).json({ error: partDownloadQuota.error });
  }

  const gateRaw = req.body?.partGateMode;
  if (
    gateRaw !== undefined &&
    gateRaw !== null &&
    gateRaw !== "" &&
    !PART_GATE_MODES.includes(String(gateRaw).trim().toLowerCase() as never)
  ) {
    return res.status(400).json({ error: "下载件门禁只能是 strict / warn / off" });
  }
  const partGateMode =
    gateRaw === undefined || gateRaw === null || gateRaw === ""
      ? current.partGateMode
      : normalizePartGateMode(gateRaw);

  // 对话中的硬件生成开关：缺省沿用当前值，方便老前端继续保存其他字段
  const conversationHardwareRaw = req.body?.conversationHardwareEnabled;
  if (
    conversationHardwareRaw !== undefined &&
    conversationHardwareRaw !== null &&
    conversationHardwareRaw !== "" &&
    typeof conversationHardwareRaw !== "boolean" &&
    ![0, 1, "0", "1", "true", "false", "on", "off"].includes(conversationHardwareRaw)
  ) {
    return res.status(400).json({ error: "对话中的硬件生成开关必须是布尔值" });
  }
  const conversationHardwareEnabled =
    conversationHardwareRaw === undefined ||
    conversationHardwareRaw === null ||
    conversationHardwareRaw === ""
      ? current.conversationHardwareEnabled
      : normalizeConversationHardwareEnabled(conversationHardwareRaw);

  try {
    res.json(
      await updateHardwareSettings({
        artifactDir,
        dailyGenerateLimit,
        specAgentDeadlineSeconds,
        requirementMaxChars,
        huaqiuSearchEnabled,
        partDownloadQuota,
        partGateMode,
        conversationHardwareEnabled,
      }),
    );
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

/** 硬件生成任务列表（生成过程与失败排查） */
router.get("/hardware-jobs", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const status = (req.query.status as string) || "";
    const keyword = (req.query.keyword as string) || "";
    res.json(
      await listAdminHardwareJobs({
        page,
        pageSize,
        status,
        keyword,
      }),
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-jobs/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的任务ID" });
  try {
    const job = await getAdminHardwareJob(id);
    if (!job) return res.status(404).json({ error: "任务不存在" });
    res.json(job);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-projects", async (req, res) => {
  try {
    const page = parseInt((req.query.page as string) || "1", 10);
    const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
    const keyword = (req.query.keyword as string) || "";
    const status = (req.query.status as string) || "";
    const data = await listAllHardwareProjects(page, pageSize, keyword, status);
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-projects/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的项目ID" });
  try {
    const project = await getAdminHardwareProject(id);
    if (!project) return res.status(404).json({ error: "项目不存在" });
    const designs = await listAdminHardwareDesigns(id);
    res.json({ project, designs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/hardware-projects/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的项目ID" });
  try {
    const deleted = await adminDeleteHardwareProject(id);
    res.json({ deleted });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-designs/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的设计ID" });
  try {
    const design = await getAdminHardwareDesign(id);
    if (!design) return res.status(404).json({ error: "设计版本不存在" });
    res.json(design);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-designs/:id/artifacts", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的设计ID" });
  try {
    const design = await getAdminHardwareDesign(id);
    if (!design) return res.status(404).json({ error: "设计版本不存在" });
    const artifacts = await listHardwareArtifacts(id);
    res.json(
      artifacts.map((artifact) => ({
        id: artifact.id,
        design_id: artifact.design_id,
        type: artifact.type,
        filename: artifact.filename,
        sha256: artifact.sha256,
        size: artifact.size,
        created_at: artifact.created_at,
        downloadUrl: `/api/admin/hardware-artifacts/${artifact.id}/download`,
      })),
    );
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/hardware-artifacts/:id/download", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产物ID" });
  try {
    const artifact = await getAdminHardwareArtifact(id);
    if (!artifact) return res.status(404).json({ error: "产物不存在" });
    const content = await readArtifactFile(artifact.storage_key);
    const asciiName = artifact.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Length", String(content.length));
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
    );
    res.send(content);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.delete("/hardware-artifacts/:id", async (req, res) => {
  const id = parseInt(req.params.id as string, 10);
  if (isNaN(id)) return res.status(400).json({ error: "无效的产物ID" });
  try {
    const artifact = await adminDeleteHardwareArtifact(id);
    if (!artifact) return res.status(404).json({ error: "产物不存在" });
    await deleteArtifactFile(artifact.storage_key).catch(() => {});
    res.json({ deleted: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

function smsSettingsResponse(settings: Awaited<ReturnType<typeof getSmsSettings>>) {
  return {
    enabled: settings.enabled === 1,
    apiId: settings.api_id,
    apiKeyConfigured: !!settings.api_key,
    apiUrl: settings.api_url,
    codeSecretConfigured: !!settings.code_secret,
    codeTtlSeconds: settings.code_ttl_seconds,
    codeCooldownSeconds: settings.code_cooldown_seconds,
    updatedAt: settings.updated_at,
  };
}

router.get("/sms-settings", async (_req, res) => {
  try {
    res.json(smsSettingsResponse(await getSmsSettings()));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/sms-settings", async (req, res) => {
  try {
    const body = req.body || {};
    const apiId = String(body.apiId ?? "").trim();
    const apiKey = String(body.apiKey ?? "").trim();
    const apiUrl = String(body.apiUrl ?? "").trim();
    const codeSecret = String(body.codeSecret ?? "").trim();
    if (apiId.length > 100) {
      return res.status(400).json({ error: "API ID 不能超过 100 个字符" });
    }
    if (apiKey.length > 255) {
      return res.status(400).json({ error: "API KEY 不能超过 255 个字符" });
    }
    if (apiUrl && !/^https?:\/\//i.test(apiUrl)) {
      return res.status(400).json({ error: "短信接口地址必须以 http:// 或 https:// 开头" });
    }
    if (codeSecret && codeSecret.length < 16) {
      return res.status(400).json({ error: "验证码密钥至少 16 个字符" });
    }
    const ttl = Number.parseInt(String(body.codeTtlSeconds ?? 600), 10);
    const cooldown = Number.parseInt(
      String(body.codeCooldownSeconds ?? 60),
      10,
    );
    if (!Number.isFinite(ttl) || ttl < 60 || ttl > 1800) {
      return res.status(400).json({ error: "验证码有效期需在 60–1800 秒之间" });
    }
    if (!Number.isFinite(cooldown) || cooldown < 10 || cooldown > 600) {
      return res.status(400).json({ error: "发送冷却需在 10–600 秒之间" });
    }

    const updated = await updateSmsSettings({
      enabled: body.enabled !== false,
      apiId,
      apiKey: apiKey || undefined,
      apiUrl: apiUrl || undefined,
      codeSecret: codeSecret || undefined,
      codeTtlSeconds: ttl,
      codeCooldownSeconds: cooldown,
    });
    res.json(smsSettingsResponse(updated));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── 软件固件（产品版本 JSON）配置 ──────────────────────────────────────

function softwareSettingsResponse(
  settings: Awaited<ReturnType<typeof getSoftwareSettings>>,
) {
  const env = getProductJsonEnv();
  return {
    settings: {
      productJsonMode: settings.productJsonMode,
      productJsonLive: settings.productJsonLive,
      productJsonBase: settings.productJsonBase,
      productJsonUser: settings.productJsonUser,
      hasPassword: Boolean(settings.productJsonPassword),
      generatorDir: settings.generatorDir,
      artifactDir: settings.artifactDir,
      trainTimeoutSeconds: settings.trainTimeoutSeconds,
      firmwareTimeoutSeconds: settings.firmwareTimeoutSeconds,
      pollIntervalSeconds: settings.pollIntervalSeconds,
      specAttempts: settings.specAttempts,
      updatedAt: settings.updatedAt,
    },
    /** 合并后台 + 默认值后的生效值（不含明文密码） */
    resolved: summarizeProductJsonSettings(),
    /**
     * 参数默认值：内置默认（历史部署的 PRODUCTJSON_* / SOFTWARE_PRODUCTJSON_* 环境变量可兜底）。
     * 后台没有显式保存时按这里的值预填表单。
     */
    defaults: {
      productJsonMode: env.mode,
      productJsonLive: env.live,
      productJsonBase: env.base,
      productJsonUser: env.user,
      hasPassword: Boolean(env.password),
      generatorDir: (
        String(process.env.SOFTWARE_PRODUCTJSON_DIR ?? "").trim() || DEFAULT_GENERATOR_DIR
      ).replace(/\\/g, "/"),
      artifactDir: (
        String(process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR ?? "").trim() ||
        DEFAULT_ARTIFACT_DIR
      ).replace(/\\/g, "/"),
      trainTimeoutSeconds: env.trainTimeoutSec,
      firmwareTimeoutSeconds: env.firmwareTimeoutSec,
      pollIntervalSeconds: env.pollIntervalSec,
      specAttempts: env.specAttempts,
    },
  };
}

router.get("/software-settings", async (_req, res) => {
  try {
    res.json(softwareSettingsResponse(await getSoftwareSettings()));
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/software-settings", async (req, res) => {
  try {
    const body = req.body || {};
    const mode = String(body.productJsonMode ?? "").trim().toLowerCase();
    const live = String(body.productJsonLive ?? "").trim().toLowerCase();
    if (mode && !["off", "auto", "force"].includes(mode)) {
      return res.status(400).json({ error: "分支开关只能是 off / auto / force（留空使用默认值）" });
    }
    if (live && !["off", "auto", "required"].includes(live)) {
      return res.status(400).json({ error: "在线构建开关只能是 off / auto / required（留空使用默认值）" });
    }
    const base = String(body.productJsonBase ?? "").trim();
    if (base && !/^https?:\/\//i.test(base)) {
      return res.status(400).json({ error: "平台接口地址必须以 http:// 或 https:// 开头" });
    }
    if (base.length > 500) {
      return res.status(400).json({ error: "平台接口地址不能超过 500 个字符" });
    }
    const user = String(body.productJsonUser ?? "").trim();
    if (user.length > 200) {
      return res.status(400).json({ error: "平台账号不能超过 200 个字符" });
    }
    const password = String(body.productJsonPassword ?? "");
    if (password.length > 500) {
      return res.status(400).json({ error: "平台密码不能超过 500 个字符" });
    }
    const generatorDir = String(body.generatorDir ?? "").trim();
    const artifactDir = String(body.artifactDir ?? "").trim();
    for (const [label, value] of [
      ["生成器目录", generatorDir],
      ["产物目录", artifactDir],
    ] as const) {
      if (value.length > 500) {
        return res.status(400).json({ error: `${label}不能超过 500 个字符` });
      }
      if (/[\0\r\n]/.test(value)) {
        return res.status(400).json({ error: `${label}包含非法字符` });
      }
    }

    const readInt = (
      raw: unknown,
      min: number,
      max: number,
      label: string,
    ): number | { error: string } => {
      if (raw === undefined || raw === null || raw === "") return 0;
      const number = Number(raw);
      if (!Number.isInteger(number) || number < min || number > max) {
        return { error: `${label}必须留空或填写 ${min}–${max} 之间的整数` };
      }
      return number;
    };
    const train = readInt(body.trainTimeoutSeconds, 60, 7200, "训练超时（秒）");
    if (typeof train !== "number") return res.status(400).json({ error: train.error });
    const firmware = readInt(body.firmwareTimeoutSeconds, 60, 7200, "固件超时（秒）");
    if (typeof firmware !== "number") return res.status(400).json({ error: firmware.error });
    const poll = readInt(body.pollIntervalSeconds, 2, 300, "轮询间隔（秒）");
    if (typeof poll !== "number") return res.status(400).json({ error: poll.error });
    const attempts = readInt(body.specAttempts, 1, 4, "spec 尝试次数");
    if (typeof attempts !== "number") return res.status(400).json({ error: attempts.error });

    const updated = await updateSoftwareSettings({
      productJsonMode: mode,
      productJsonLive: live,
      productJsonBase: base,
      productJsonUser: user,
      productJsonPassword: password,
      clearPassword: Boolean(body.clearPassword),
      generatorDir,
      artifactDir,
      trainTimeoutSeconds: train,
      firmwareTimeoutSeconds: firmware,
      pollIntervalSeconds: poll,
      specAttempts: attempts,
    });
    res.json(softwareSettingsResponse(updated));
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
