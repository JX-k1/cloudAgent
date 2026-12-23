// Chat-driven hardware flows shared by the hardware job router and the chat
// intent route: start a design from a confirmed requirement brief, or enqueue a
// revision based on a conversational instruction.

import { addMessage, getConversation, getMessages, getPool } from "../db";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { getRequirementBrief } from "../db/requirementBriefs";
import {
  bindHardwareProjectConversation,
  createHardwareProject,
  findHardwareProjectByBrief,
  getCurrentHardwareDesign,
  getHardwareProject,
  type HardwareProjectRow,
} from "../db/hardware";
import { createHardwareJob, getLatestHardwareJob } from "../db/hardwareJobs";
import { resolveModelConfigForUser } from "../db/modelConfigs";
import { getProduct, isProductArchived } from "../db/products";
import type { RequirementBrief } from "../server/services/requirementBrief";
import {
  HARDWARE_PROMPT_LIMIT,
  hardwareConstraints,
  hasSoftwareDeliverable,
  isHardwareScopeClean,
  stripSoftwareDeliverables,
} from "./requirementScope";

/**
 * 本次硬件任务要用的模型标识：显式传入优先（接口带 modelConfigId 时），
 * 否则用用户选择的硬件设计模型，最后回退管理员默认。
 */
async function resolveJobModel(
  userId: number,
  explicit?: string | null,
): Promise<string | null> {
  if (explicit !== undefined) return explicit;
  return (await resolveModelConfigForUser(userId, "hardware"))?.modelName ?? null;
}

export class HardwareChatError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HardwareChatError";
    this.status = status;
  }
}

export interface StartHardwareResult {
  project: HardwareProjectRow;
  /** 没有新建任务时为 null（已有版本直接复用，或已有任务在跑） */
  jobId: number | null;
  name: string;
  messageId: number | null;
  /** true = 项目已有版本，本次没有重新生成 */
  reusedDesign: boolean;
}

/**
 * 管理后台「硬件工作台 → 运行配置」里的「对话中的硬件生成」开关。
 * 关闭时对话链路（`/hardware/chat/start`）直接拒绝，方便单独测试软件生成。
 * 硬件工作台里手动创建任务不受这里限制。
 */
export function assertConversationHardwareEnabled(): void {
  if (getHardwareSettingsSync().conversationHardwareEnabled) return;
  throw new HardwareChatError(
    409,
    "管理后台已关闭「对话中的硬件生成」，当前无法在对话里生成硬件设计；如需开启，请到 管理后台 → 硬件工作台 → 运行配置。",
  );
}

export function hardwareDesignMessageContent(
  projectId: number,
  name: string,
  jobId: number | null,
): string {
  return JSON.stringify({
    type: "hardware_design",
    projectId,
    name,
    jobId: jobId ?? undefined,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * 简报 → 硬件卡片的「需求输入」：只用硬件范围的需求 + 目标芯片。
 * 新简报会带 hardwareRequirement（模型按硬件范围单独写的）；老简报没有该字段，
 * 就对摘要做一次确定性的软件产物剥离。
 */
export function hardwarePromptFromBrief(brief: RequirementBrief): string {
  const targetChips = brief.recommendations.filter(
    (item) => item.kind === "chip" || item.kind === "module",
  );
  // 硬件卡片只吃硬件范围：优先用模型给出的 hardwareRequirement；
  // 老简报没有该字段时，对摘要做一次确定性的软件产物剥离。
  let requirement =
    (brief.hardwareRequirement || "").trim() ||
    stripSoftwareDeliverables(brief.summary || brief.userMessage);
  // 历史简报可能在尺寸分隔符处截断。只采用同一简报中唯一、完整的原文尺寸。
  const partial = requirement.match(/板框不超过\s*\d+(?:\.\d+)?\s*[×xX*]$/)?.[0];
  if (partial) {
    const matches = new Set((brief.constraints ?? []).flatMap(item =>
      item.match(/板框不超过\s*\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?\s*(?:mm|毫米)/gi) ?? []));
    const [full] = matches;
    if (matches.size === 1 && full.startsWith(partial)) requirement += full.slice(partial.length);
  }
  const constraints = hardwareConstraints(brief.constraints ?? [], requirement);
  return [
    requirement,
    ...constraints.map(text => "硬件约束：" + text),
    targetChips.length
      ? `目标芯片/模组：${targetChips
          .map((item) => `${item.name}（${item.kind === "chip" ? "芯片" : "模组"}）`)
          .join("；")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function isLegacyProjectPrompt(value: string): boolean {
  return ["原始需求：", "需求摘要：", "计划：", "交付物：", "验收标准："].some(
    (marker) => value.includes(marker),
  );
}

export async function resolveHardwareProjectPrompt(
  project: HardwareProjectRow,
): Promise<string> {
  const current = (project.source_prompt || "").trim();
  // 用户已经在工作台里改成精简内容时优先保留，不要用简报覆盖
  if (current && !isLegacyProjectPrompt(current)) return current;
  if (project.source_brief_id) {
    try {
      const record = await getRequirementBrief(
        project.source_brief_id,
        project.user_id,
      );
      if (record?.brief) {
        const prompt = hardwarePromptFromBrief(record.brief);
        if (prompt) return prompt;
      }
    } catch {
      // 简报读取失败时回退到项目里保存的提示词
    }
  }
  return (
    current ||
    [project.name, project.description].filter(Boolean).join("\n")
  );
}

/**
 * 启动时把旧版硬件项目里冗长的 source_prompt 换成精简需求。
 * 只处理仍带旧版分段标记的自动生成提示词，避免覆盖用户手改内容。
 */
export async function refreshHardwareProjectPromptsFromBriefs(): Promise<number> {
  const [rows] = (await getPool().query(
    `SELECT id, user_id, source_brief_id, source_prompt
       FROM hardware_projects
      WHERE source_brief_id IS NOT NULL`,
  )) as any;
  let updated = 0;
  for (const row of rows as Array<{
    id: number;
    user_id: number;
    source_brief_id: string;
    source_prompt: string | null;
  }>) {
    const current = String(row.source_prompt || "");
    if (!isLegacyProjectPrompt(current)) continue;
    try {
      const record = await getRequirementBrief(row.source_brief_id, row.user_id);
      if (!record?.brief) continue;
      const next = hardwarePromptFromBrief(record.brief);
      if (!next || next === current) continue;
      await getPool().execute(
        "UPDATE hardware_projects SET source_prompt = ? WHERE id = ?",
        [next, row.id],
      );
      updated += 1;
    } catch {
      // 单个项目迁移失败不影响启动
    }
  }
  return updated;
}

/**
 * 历史项目的 source_prompt 是「简报摘要 + 目标芯片」直接拼出来的，摘要里混着
 * 固件、网页、App 等软件内容，会原样显示在硬件设计页的「需求输入」里。
 * 这里把自动生成的提示词收窄成硬件范围：仍带自动生成标记（目标芯片行）的才处理，
 * 用户在工作台里手改过的内容保持原样。
 * 收窄结果必须「干净」（没有残留软件词、没有删词残渣）才写回；否则尝试用简报复算，
 * 仍然不干净就跳过，避免把提示词改成半句话。
 */
export async function migrateHardwarePromptsToHardwareScope(): Promise<number> {
  const AUTO_PROMPT_MARKER = /目标芯片(?:[\/／]模组)?[：:]/;
  const [rows] = (await getPool().query(
    `SELECT id, user_id, source_brief_id, source_prompt
       FROM hardware_projects WHERE source_prompt IS NOT NULL`,
  )) as any;
  let updated = 0;
  for (const row of rows as Array<{
    id: number;
    user_id: number;
    source_brief_id: string | null;
    source_prompt: string | null;
  }>) {
    const current = String(row.source_prompt || "").trim();
    if (!current || !AUTO_PROMPT_MARKER.test(current)) continue;
    // 已经干净、没有软件产物的提示词不动
    if (isHardwareScopeClean(current) && !hasSoftwareDeliverable(current)) continue;

    let next = stripSoftwareDeliverables(current);
    if (!isHardwareScopeClean(next) && row.source_brief_id) {
      try {
        const record = await getRequirementBrief(row.source_brief_id, row.user_id);
        if (record?.brief) {
          const rebuilt = hardwarePromptFromBrief(record.brief);
          if (isHardwareScopeClean(rebuilt)) next = rebuilt;
        }
      } catch {
        // 简报读取失败时保留收窄结果
      }
    }
    if (!next || next === current || !isHardwareScopeClean(next)) continue;
    try {
      await getPool().execute(
        "UPDATE hardware_projects SET source_prompt = ? WHERE id = ?",
        [next, row.id],
      );
      updated += 1;
    } catch {
      // 单个项目失败不影响启动
    }
  }
  return updated;
}

async function assertProductAllowsHardware(
  userId: number,
  productId: number | null,
): Promise<void> {  if (!productId) {
    throw new HardwareChatError(409, "当前对话没有关联产品，无法进行硬件设计");
  }
  const product = await getProduct(userId, productId);
  if (!product) throw new HardwareChatError(404, "产品不存在");
  if (product.status === "archived") {
    throw new HardwareChatError(409, "产品已归档，仅支持查看，不能新增硬件设计");
  }
  if (product.product_scope === "software") {
    throw new HardwareChatError(409, "该产品仅支持软件设计，不能创建硬件设计");
  }
  if (product.reference_mode === "kicad_project") {
    throw new HardwareChatError(409, "该产品使用本地 KiCAD 工程模式，请到专用入口修改");
  }
}

export async function startHardwareDesignFromBrief(input: {
  userId: number;
  conversationId: number;
  briefId: string;
  /**
   * true = 明确要求重新生成（例如用户点了「重新生成」）。
   * 默认 false：项目已有版本时只复用现有结果，不再烧 token 生成一遍。
   */
  force?: boolean;
  /** 显式指定的模型标识；不传则用用户的硬件设计模型 / 管理员默认 */
  model?: string | null;
}): Promise<StartHardwareResult> {
  assertConversationHardwareEnabled();
  const conversation = await getConversation(input.userId, input.conversationId);
  if (!conversation) throw new HardwareChatError(404, "会话不存在");
  await assertProductAllowsHardware(input.userId, conversation.product_id ?? null);

  const record = await getRequirementBrief(input.briefId, input.userId);
  if (!record || record.conversationId !== input.conversationId) {
    throw new HardwareChatError(404, "需求简报不存在或不属于当前会话");
  }

  const brief = record.brief;
  const name = (brief.taskName || brief.summary || "硬件设计").slice(0, 120);

  // 硬件生成只使用用户需求（摘要/目标/约束/目标芯片），
  // 不再拼接最近对话补充、执行计划和交付物，避免提示词过长和跑偏。
  const recent = await getMessages(input.conversationId).catch(() => []);
  const prompt = hardwarePromptFromBrief(brief);
  const limit = getHardwareSettingsSync().requirementMaxChars;
  if ((brief.hardwareRequirement?.length ?? 0) > limit || prompt.length > HARDWARE_PROMPT_LIMIT)
    throw new HardwareChatError(400, "硬件需求过长，请整理后重试。正文上限 " + limit + " 字，含范围说明合计上限 20000 字。");

  let project =
    (await findHardwareProjectByBrief(input.userId, brief.id)) ||
    (await createHardwareProject(
      input.userId,
      name,
      brief.summary?.slice(0, 2000) || undefined,
      conversation.product_id ?? null,
      {
        briefId: brief.id,
        prompt,
        conversationId: input.conversationId,
      },
    ));

  await bindHardwareProjectConversation(project.id, input.conversationId);

  // 已有排队/运行中的任务时复用，避免重复点击产生多条生成
  const latest = await getLatestHardwareJob(project.id, ["generate", "revise"]);
  const running =
    latest && (latest.status === "queued" || latest.status === "running")
      ? latest
      : null;
  const currentDesign = running ? null : await getCurrentHardwareDesign(project.id);

  let job: Awaited<ReturnType<typeof createHardwareJob>> | null = running;
  let reusedDesign = false;

  if (!job) {
    if (currentDesign && !input.force) {
      // 已有正式版本：只把卡片指回这个版本，不再重新生成
      reusedDesign = true;
    } else {
      job = await createHardwareJob({
        userId: input.userId,
        projectId: project.id,
        conversationId: input.conversationId,
        kind: "generate",
        prompt,
        model: await resolveJobModel(input.userId, input.model),
      });
    }
  }

  const message = recent.some((row) => {
    if (row.role !== "system") return false;
    try {
      const data = JSON.parse(row.content);
      return data?.type === "hardware_design" && Number(data?.projectId) === project.id;
    } catch {
      return false;
    }
  })
    ? null
    : await addMessage(
        input.conversationId,
        "system",
        hardwareDesignMessageContent(project.id, project.name, job?.id ?? null),
      ).catch(() => null);

  project = (await getHardwareProject(input.userId, project.id)) || project;

  return {
    project,
    jobId: job?.id ?? null,
    name: project.name,
    messageId: message?.id ?? null,
    reusedDesign,
  };
}

export async function enqueueHardwareRevise(input: {
  requestKey?: string;
  userId: number;
  project: HardwareProjectRow;
  instruction: string;
  conversationId?: number | null;
  /** 显式指定的模型标识；不传则用用户的硬件设计模型 / 管理员默认 */
  model?: string | null;
}): Promise<{ jobId: number }> {
  const instruction = input.instruction.trim();
  if (instruction.length > 2000) throw new HardwareChatError(400, "修改要求超过 2000 字，请整理后重试");
  if (!instruction) throw new HardwareChatError(400, "缺少修改要求");

  const basePrompt = await resolveHardwareProjectPrompt(input.project);

  const job = await createHardwareJob({
    userId: input.userId,
    projectId: input.project.id,
    expectedDesignId: input.project.current_design_id,
    requestKey: input.requestKey,
    conversationId: input.conversationId ?? null,
    kind: "revise",
    prompt: basePrompt,
    instruction,
    model: await resolveJobModel(input.userId, input.model),
  });

  return { jobId: job.id };
}
