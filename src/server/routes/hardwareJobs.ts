// 对话内硬件设计（异步任务）接口。
//
// 对话卡片点「一键生成硬件」后走这里：建项目 → 入队 → 卡片轮询 job 状态。
// 真正的生成由 src/hardware/jobs.ts 的 worker 用 KiCad 引擎完成。

import { validateSubmission, projectRequirement } from "../../hardware/promptSnapshot";
import type { AppConfig } from "../../types";
import { SystemMessage, HumanMessage } from "@langchain/core/messages";
import { getPool } from "../../db/connection";
import { invokeHardwareModel, resolveHardwareModelName } from "../../hardware/model";
import { createTokenUsageMeter } from "../../hardware/modelUsage";
import { logKicadGeneration } from "../../hardware/kicadDesign";
import { publishDesignUpdate, readDesignContext } from "../../hardware/designContext";
import { reserveHardwareSlot, withHardwareSlot } from "../../db/hardwareJobs";
import { Router } from "express";
import { requireAuth, type Session } from "../middleware";
import { getCurrentHardwareDesign, getHardwareProject } from "../../db/hardware";
import {
  createHardwareJob,
  getHardwareJobForUser,
  getLatestHardwareJob,
  listHardwareJobLogs,
  updateHardwareJob,
  type HardwareJobRow,
} from "../../db/hardwareJobs";
import {
  enqueueHardwareRevise,
  HardwareChatError,
  startHardwareDesignFromBrief,
} from "../../hardware/chatFlow";
import { assertKicadQuota, kicadErrorStatus } from "../../hardware/kicadDesign";
import { cancelHardwareJobRun } from "../../hardware/jobs";
import {
  getEnabledModelConfigByIdSync,
  resolveModelConfigForUser,
} from "../../db/modelConfigs";
import { readArtifactFile } from "../../hardware/storage/artifacts";
import type { FailedSpecArtifact } from "../../hardware/failedArtifact";
import { logger } from "../../logger";

// MySQL 的 JSON 列由 mysql2 直接返回对象/数组，只有历史行或手工写入的才是字符串，
// 两种都要兼容，否则卡片拿不到 spec / kicad_files。
function parseJson(raw: unknown): unknown {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw;
}

function publicJob(job: HardwareJobRow | null) {
  if (!job) return null;
  return {
    id: job.id,
    projectId: job.project_id,
    kind: job.kind,
    instruction: job.kind === "revise" ? job.instruction : undefined,
    previewPrompt: job.kind === "preview" ? job.prompt : undefined,
    status: job.status,
    phase: job.phase,
    error: job.error,
    designId: job.design_id,
    model: job.model_name,
    result: parseJson(job.result_json),
    createdAt: job.created_at,
    updatedAt: job.updated_at,
  };
}

/**
 * 本次硬件任务使用的模型：
 * - 请求显式带了 modelConfigId：校验后使用（不存在/未启用返回 400）
 * - 没带：用用户选择的硬件设计模型，最后回退管理员默认
 */
async function resolveJobModelName(
  userId: number,
  rawModelConfigId: unknown,
): Promise<string | null> {
  if (rawModelConfigId !== undefined && rawModelConfigId !== null && rawModelConfigId !== "") {
    const id = Number(rawModelConfigId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new HardwareChatError(400, "无效的模型 ID");
    }
    const config = getEnabledModelConfigByIdSync(id);
    if (!config) throw new HardwareChatError(400, "模型不存在或未启用");
    return config.modelName;
  }
  return (await resolveModelConfigForUser(userId, "hardware"))?.modelName ?? null;
}

function publicProject(project: {
  id: number;
  name: string;
  description: string | null;
  product_id: number | null;
  status: string;
  current_design_id: number | null;
  source_brief_id: string | null;
  source_conversation_id: number | null;
  updated_at: string;
}) {
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    productId: project.product_id,
    status: project.status,
    currentDesignId: project.current_design_id,
    sourceBriefId: project.source_brief_id,
    conversationId: project.source_conversation_id,
    updatedAt: project.updated_at,
  };
}

function errorStatus(err: unknown): number {
  if (err instanceof HardwareChatError) return err.status;
  return kicadErrorStatus(err, 500);
}

export function createHardwareJobsRouter(getConfig: () => AppConfig): Router {
  const router = Router();
  router.use(requireAuth);

  /** 对话里点「一键生成硬件」：建项目 + 排队生成 + 落一条卡片消息 */
  router.post("/chat/start", async (req, res) => {
    const session = (req as any)._session as Session;
    const conversationId = Number(req.body?.conversationId);
    const briefId = String(req.body?.briefId || "").trim();
    if (!Number.isInteger(conversationId) || conversationId <= 0 || !briefId) {
      return res.status(400).json({ error: "缺少会话或需求简报" });
    }
    try {
      const model = await resolveJobModelName(session.userId, req.body?.modelConfigId);
      const result = await startHardwareDesignFromBrief({
        userId: session.userId,
        conversationId,
        briefId,
        force: Boolean(req.body?.force),
        model,
      });
      res.status(201).json({
        project: publicProject(result.project),
        // 复用已有版本时不再回传历史 job，避免卡片把旧任务的状态当成这次的结果
        job: result.reusedDesign
          ? null
          : publicJob(await getLatestHardwareJob(result.project.id, ["generate", "revise"])),
        messageId: result.messageId,
        reusedDesign: result.reusedDesign,
      });
    } catch (err) {
      const status = errorStatus(err);
      if (status >= 500) logger.error({ err }, "对话内启动硬件设计失败");
      res.status(status).json({
        error: err instanceof Error ? err.message : "启动硬件设计失败",
      });
    }
  });

  router.get("/projects/:id/records", async (req, res) => {
    const { userId } = (req as any)._session as Session;
    try {
      const project = await getHardwareProject(userId, Number(req.params.id));
      if (!project) return res.status(404).json({ error: "项目不存在" });
      const [records] = await getPool().execute(
        `SELECT d.id AS designId, d.revision, d.created_at AS createdAt,
                COALESCE(j.instruction,d.description,'保存设计') AS title, NULL AS answer
           FROM hardware_designs d LEFT JOIN hardware_generation_jobs j
             ON j.project_id=d.project_id AND j.design_id=d.id AND j.status='succeeded'
          WHERE d.project_id=?
          UNION ALL
         SELECT d.id, d.revision, q.created_at, q.question, q.answer
           FROM hardware_design_questions q JOIN hardware_designs d
             ON d.id=q.design_id AND d.project_id=q.project_id
          WHERE q.project_id=?
          ORDER BY createdAt DESC, revision DESC LIMIT 100`, [project.id, project.id]);
      const context = await readDesignContext(project, project.current_design_id);
      res.json({ records, requirement: context.requirement, designId: project.current_design_id });
    } catch (err) {
      res.status(errorStatus(err)).json({ error: "读取记录失败，请刷新后重试" });
    }
  });

  router.post("/projects/:id/question", async (req, res) => {
    const { userId } = (req as any)._session as Session;
    try {
      const project = await getHardwareProject(userId, Number(req.params.id));
      if (!project) return res.status(404).json({ error: "项目不存在" });
      const question = String(req.body?.question ?? "").trim();
      if (!question || question.length > 2000 || !project.current_design_id)
        return res.status(400).json({ error: "请先保存设计，并输入 1 到 2000 字的问题" });
      const context = await readDesignContext(project, req.body.baseDesignId);
      const model = resolveHardwareModelName(await resolveJobModelName(userId, req.body.modelConfigId));
      const slot = await reserveHardwareSlot(userId);
      if (!slot) return res.status(409).json({ error: "硬件服务忙，请稍后提问" });
      const answer = await withHardwareSlot(slot, async signal => {
        await assertKicadQuota(userId);
        const meter = createTokenUsageMeter();
        let success = false;
        try {
          const reply = await invokeHardwareModel(getConfig(), [
            new SystemMessage("你是硬件工程助手。根据当前工程及讨论简明回答问题，资料不足请说明。仅讨论，不能执行修改、声称已经修改或通过检查。"),
            new HumanMessage(JSON.stringify({ ...context, question })),
          ], { preferredModel: model, modelLabel: "question", signal, maxTokens: 2048,
            onUsage: call => meter.add(call) });
          success = true;
          return reply.content;
        } finally {
          await logKicadGeneration({ userId, model: model || "hardware", usage: meter.snapshot(),
            status: success ? "success" : "failed" });
        }
      });
      await getPool().execute(
        "INSERT INTO hardware_design_questions(project_id,design_id,question,answer) VALUES (?,?,?,?)",
        [project.id, project.current_design_id, question, answer]);
      await publishDesignUpdate(project, `v${context.revision} 提问：${question}\n${answer}`);
      res.json({ answer });
    } catch (err) {
      res.status(errorStatus(err)).json({ error: err instanceof Error ? err.message : "提问失败" });
    }
  });

  /** 手动重新生成 / 按对话指令修改 */
  router.post("/projects/:id/jobs", async (req, res) => {
    const session = (req as any)._session as Session;
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ error: "无效的项目 ID" });
    }
    try {
      const project = await getHardwareProject(session.userId, projectId);
      if (!project) return res.status(404).json({ error: "硬件项目不存在" });

      const requestKey = req.get("Idempotency-Key");
      const rawKind = String(req.body?.kind || "generate");
      const kind =
        rawKind === "revise" ? "revise" : rawKind === "preview" ? "preview" : "generate";
      const instruction = String(req.body?.instruction || "").trim();

      // 先校验模型参数：模型 ID 非法时直接 400，不消耗当日额度
      const model = await resolveJobModelName(session.userId, req.body?.modelConfigId);
      await assertKicadQuota(session.userId);

      if (kind === "revise") {
        if (req.body.baseDesignId !== undefined && req.body.baseDesignId !== project.current_design_id)
          return res.status(409).json({ error: "设计版本已更新，请刷新后重试" });
        const { jobId } = await enqueueHardwareRevise({
          requestKey,
          userId: session.userId,
          project,
          instruction,
          conversationId: project.source_conversation_id ?? null,
          model,
        });
        const job = await getHardwareJobForUser(jobId, session.userId);
        return res.status(201).json({ job: publicJob(job) });
      }

      const prompt =
        String(req.body?.prompt || "").trim() ||
        projectRequirement(project) || project.name.trim();
      if (!prompt) return res.status(400).json({ error: "缺少设计需求" });

      validateSubmission(projectRequirement(project), prompt, req.body?.projectPrompt, req.body?.confirmOverride);
      const job = await createHardwareJob({
        expectedPrompt: projectRequirement(project),
        requestKey,
        expectedDesignId: project.current_design_id,
        userId: session.userId,
        projectId: project.id,
        conversationId: project.source_conversation_id ?? null,
        kind,
        prompt: prompt.slice(0, 20_000),
        model,
      });
      res.status(201).json({ job: publicJob(job) });
    } catch (err) {
      const status = errorStatus(err);
      if (status >= 500) logger.error({ err }, "创建硬件任务失败");
      res.status(status).json({
        error: err instanceof Error ? err.message : "创建硬件任务失败",
      });
    }
  });

  /** 生成过程日志（增量）：afterId 之后的新日志 + 当前任务状态，供页面轮询 */
  router.get("/jobs/:id/logs", async (req, res) => {
    const session = (req as any)._session as Session;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "无效的任务 ID" });
    }
    const job = await getHardwareJobForUser(id, session.userId);
    if (!job) return res.status(404).json({ error: "任务不存在" });
    const afterId = Number(req.query.afterId ?? 0);
    try {
      const logs = await listHardwareJobLogs(
        job.id,
        Number.isFinite(afterId) ? afterId : 0,
      );
      res.json({ job: publicJob(job), logs });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "读取生成日志失败",
      });
    }
  });

  router.get("/jobs/:id", async (req, res) => {
    const session = (req as any)._session as Session;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "无效的任务 ID" });
    }
    const job = await getHardwareJobForUser(id, session.userId);
    if (!job) return res.status(404).json({ error: "任务不存在" });
    res.json({ job: publicJob(job) });
  });

  /**
   * 下载校验失败时留下的设计草稿（kind=design）与未解决清单（kind=issues）。
   * 只存在于失败任务上：这类草稿没有通过器件/网络校验，不能作为设计版本下单。
   */
  router.get("/jobs/:id/attempt/:kind", async (req, res) => {
    const session = (req as any)._session as Session;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "无效的任务 ID" });
    }
    const kind = String(req.params.kind);
    if (kind !== "design" && kind !== "issues") {
      return res.status(400).json({ error: "不支持的附件类型" });
    }
    const job = await getHardwareJobForUser(id, session.userId);
    if (!job) return res.status(404).json({ error: "任务不存在" });
    const result = parseJson(job.result_json) as { failedArtifact?: FailedSpecArtifact } | null;
    const entry = result?.failedArtifact?.[kind];
    if (!entry) return res.status(404).json({ error: "该任务没有可下载的设计草稿" });
    try {
      const buffer = await readArtifactFile(entry.key);
      res.setHeader(
        "Content-Type",
        kind === "design" ? "text/yaml; charset=utf-8" : "text/plain; charset=utf-8",
      );
      res.setHeader("Content-Disposition", `attachment; filename="${entry.filename}"`);
      res.send(buffer);
    } catch (err) {
      logger.warn({ err, jobId: job.id, kind }, "读取失败任务的设计草稿失败");
      res.status(404).json({ error: "附件已过期或被清理" });
    }
  });

  router.post("/jobs/:id/cancel", async (req, res) => {
    const session = (req as any)._session as Session;
    const id = Number(req.params.id);
    const job = Number.isInteger(id)
      ? await getHardwareJobForUser(id, session.userId)
      : null;
    if (!job) return res.status(404).json({ error: "任务不存在" });
    if (job.status !== "queued" && job.status !== "running") {
      return res.status(409).json({ error: "任务已结束，无法取消" });
    }
    if (!await updateHardwareJob(job.id, { status: "cancelled", phase: "cancelled" })) {
      return res.status(409).json({ error: "任务已结束，无法取消" });
    }
    // 立刻中断正在跑的任务，让 worker 尽快执行后面的任务（否则新任务会长时间显示"排队中"）
    cancelHardwareJobRun(job.id);
    res.json({ ok: true });
  });

  /** 卡片加载/刷新：项目 + 当前版本（含 KiCad 预览信息）+ 最近任务 */
  router.get("/projects/:id/card", async (req, res) => {
    const session = (req as any)._session as Session;
    const projectId = Number(req.params.id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return res.status(400).json({ error: "无效的项目 ID" });
    }
    try {
      const project = await getHardwareProject(session.userId, projectId);
      if (!project) return res.status(404).json({ error: "硬件项目不存在" });
      const [design, job, previewJob] = await Promise.all([
        getCurrentHardwareDesign(project.id),
        // 对话卡片只看正式生成/修改任务；工作台的「生成预览」单独回传
        getLatestHardwareJob(project.id, ["generate", "revise"]),
        getLatestHardwareJob(project.id, ["preview"]),
      ]);
      res.json({
        project: publicProject(project),
        design: design
          ? {
              id: design.id,
              revision: design.revision,
              status: design.status,
              description: design.description,
              designKind: design.design_kind,
              spec: parseJson(design.spec_json),
              kicadPreviewId: design.kicad_preview_id,
              kicadFiles: parseJson(design.kicad_files_json),
              componentCount: design.component_count,
              model: design.model,
              usage: parseJson(design.usage_json),
              createdAt: design.created_at,
            }
          : null,
        job: publicJob(job),
        previewJob: publicJob(previewJob),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "加载硬件卡片失败",
      });
    }
  });

  return router;
}
