import { accepted, snapshotId } from "./requirement/acceptance";
// KiCad 生成结果的共享落库逻辑：每日额度校验、Token 记账、版本保存与产物归档。
//
// 同步接口（POST /api/kicad-preview/auto）和对话内异步任务（hardware_generation_jobs
// worker）都走这里，避免两条入口的配额、用量统计和产物归档不一致。

import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";

import { logger } from "../logger";
import { canArchivePreview, validateElectrical } from "./designQuality";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import {
  countHardwareGenerationsToday,
  logHardwareGeneration,
  type HardwareGenerationStatus,
} from "../db/hardwareUsage";
import {
  createHardwareDesign,
  getHardwareProject,
  type HardwareDesignRow,
} from "../db/hardware";
import { createHardwareArtifact } from "../db/hardwareArtifacts";
import { HardwareGenerationError } from "./model";
import {
  kicadPreviewAsset,
  readKicadPreviewYaml, readPreviewRequirement,
  type KicadPreviewResult,
} from "./kicadPreview";
import type { HardwareTokenUsage } from "./modelUsage";
import { buildKicadSpecSummary } from "./specSummary";
import { designVersionDescription } from "./designNote";
import { saveArtifactFile, deleteArtifactFile } from "./storage/artifacts";

/** kicadAuto / kicadSpec 返回的扁平用量结构 */
export interface KicadTokenUsageLike {
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
}

export function kicadTokenUsage(
  usage: KicadTokenUsageLike | null | undefined,
  model: string,
): HardwareTokenUsage | null {
  if (!usage) return null;
  const inputTokens = usage.inputTokens ?? null;
  const outputTokens = usage.outputTokens ?? null;
  const totalTokens =
    usage.totalTokens ??
    (inputTokens !== null && outputTokens !== null
      ? inputTokens + outputTokens
      : null);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    calls: [{ label: "kicad", model, inputTokens, outputTokens, totalTokens }],
  };
}

/**
 * 每日 AI 生成上限（管理后台 → 硬件工作台 → 运行配置）。
 * 计数口径与旧链一致：hardware_generation_logs 中该用户当天的记录数。
 * 记账发生在生成开始之后，成功与失败都会落一条，所以「失败的生成也占额度」——
 * 模型调用已经发生，费用已经产生。0 表示不限制。
 */
export async function assertKicadQuota(userId: number, usedNow = 0): Promise<void> {
  const { dailyGenerateLimit } = getHardwareSettingsSync();
  if (dailyGenerateLimit <= 0) return;
  const used = (await countHardwareGenerationsToday(userId)) + usedNow;
  if (used >= dailyGenerateLimit) {
    throw new HardwareGenerationError(
      429,
      `今日 AI 生成次数已达上限（${dailyGenerateLimit} 次），请明天再试`,
    );
  }
}

export function kicadErrorStatus(err: unknown, fallback = 502): number {
  if (err instanceof HardwareGenerationError) return err.status;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 600
    ? status
    : fallback;
}

export async function logKicadGeneration(input: {
  userId: number;
  model: string;
  usage: HardwareTokenUsage | null;
  kind?: "generate" | "repair";
  durationMs?: number | null;
  /** 生成结果：失败也要落一条（计次数 + 已消耗 token），不能因为结果失败就跳过记账 */
  status?: HardwareGenerationStatus;
  error?: string | null;
  attempts?: unknown;
}): Promise<void> {
  try {
    await logHardwareGeneration({
      userId: input.userId,
      model: input.model || "kicad",
      usage: input.usage,
      kind: input.kind === "repair" ? "repair" : "generate",
      durationMs: input.durationMs ?? null,
      status: input.status === "failed" ? "failed" : "success",
      error: input.error ?? null,
    });
  } catch (err) {
    logger.warn({ err, userId: input.userId }, "KiCad 用量记账失败");
  }
}

const KICAD_ARTIFACTS: Array<{ asset: string; type: string; suffix: string }> = [
  { asset: "quality.json", type: "kicad_quality_json", suffix: "kicad-quality.json" },
  { asset: "project.zip", type: "kicad_project_zip", suffix: "kicad-project.zip" },
  { asset: "gerber.zip", type: "kicad_gerber_zip", suffix: "kicad-gerber.zip" },
  { asset: "schematic.svg", type: "kicad_schematic_svg", suffix: "kicad-schematic.svg" },
  { asset: "pcb.png", type: "kicad_pcb_png", suffix: "kicad-pcb.png" },
  { asset: "netlist.net", type: "kicad_netlist_net", suffix: "kicad-netlist.net" },
];

/** 把一次 KiCad 预览保存成正式版本，并把工程/Gerber/图纸归档为产物。 */
export async function saveKicadPreviewAsDesign(input: {
  userId: number;
  projectId: number;
  preview: KicadPreviewResult;
  job?: {
    id: number;
    baseDesignId: number | null;
    requirement?: string;
    resultJson: string;
    log: import("../db/hardwareUsage").HardwareGenerationLogInput;
  };
  model?: string | null;
  usage?: unknown;
  description?: string;
}): Promise<HardwareDesignRow> {
  const project = await getHardwareProject(input.userId, input.projectId);
  if (!project) throw new HardwareGenerationError(404, "硬件项目不存在");

  const preview = input.preview;
  const yaml = await readKicadPreviewYaml(preview.id);
  const requirementIR = await readPreviewRequirement(preview.id);
  const acceptance = preview.quality?.acceptance;
  if (requirementIR?.version === 2 || acceptance) {
    if (requirementIR?.version !== 2 || !accepted(acceptance) || acceptance?.snapshot !== snapshotId(requirementIR))
      throw new HardwareGenerationError(409, "需求验收报告缺失或与当前版本不匹配");
    validateElectrical(yaml, input.job?.requirement, requirementIR);
  }
  if (!canArchivePreview(preview, yaml)) {
    throw new HardwareGenerationError(409, "工程尚未通过电气与板图检查，不能保存为已检查版本");
  }
  // 板框/器件摘要单独存一份：对话里的「改电路」意图识别要读它，
  // 直接从 design.yaml 解析会多一次磁盘 IO，且旧版本只有 metrics。
  const summary = buildKicadSpecSummary(yaml, preview.metrics);
  const description = designVersionDescription(
    input.description,
    `KiCad AI · ${preview.metrics.parts} 器件 · ${preview.metrics.board.width}×${preview.metrics.board.height}`,
  );

  const prefix = `hardware/${input.projectId}/${crypto.randomUUID()}`;
  const files: Array<{ type: string; suffix: string; storageKey: string; sha256: string; size: number }> = [];
  let committing = false;
  try {
    for (const item of KICAD_ARTIFACTS) {
      const source = kicadPreviewAsset(preview.id, item.asset);
      if (!fsSync.existsSync(source)) continue;
      const buffer = await fs.readFile(source);
      const storageKey = `${prefix}/${item.suffix}`;
      files.push({ ...item, storageKey, size: buffer.length,
        sha256: crypto.createHash("sha256").update(buffer).digest("hex") });
      await saveArtifactFile(storageKey, buffer);
    }

    return await createHardwareDesign(input.projectId, {
      description,
      specJson: {
        kicadPreviewId: preview.id,
        requirementIR,
        ...(input.job?.requirement ? { requirement: input.job.requirement } : {}),
        metrics: preview.metrics,
        quality: preview.quality,
        files: preview.files,
        ...(summary ? { summary } : {}),
      },
      status: "checked",
      model: String(input.model || "kicad").slice(0, 100),
      usage: input.usage ?? null,
      componentCount: preview.metrics.parts,
      designKind: "kicad",
      kicadPreviewId: preview.id,
      kicadYaml: yaml,
      kicadFiles: preview.files,
      expectedDesignId: input.job ? input.job.baseDesignId : project.current_design_id,
      beforeCommit: async (conn, design) => {
        for (const file of files) {
          await createHardwareArtifact({
            ...file, designId: design.id,
            filename: `${project.name}-v${design.revision}-${file.suffix}`,
          }, conn);
        }
        if (input.job) {
          const [result] = await conn.execute<import("mysql2/promise").ResultSetHeader>(
            `UPDATE hardware_generation_jobs j JOIN hardware_run_slots s ON s.job_id=j.id
             SET j.status='succeeded', j.phase='done', j.design_id=?, j.result_json=?
             WHERE j.id=? AND j.project_id=? AND j.status='running' AND s.expires_at>NOW(3)`,
            [design.id, input.job.resultJson, input.job.id, input.projectId]);
          if (!result.affectedRows) throw new Error("任务已取消或执行租约过期");
          await logHardwareGeneration(input.job.log, conn);
        }
        // If COMMIT loses its reply, files may already be referenced.
        committing = true;
      },
    });
  } catch (err) {
    if (!committing) await Promise.allSettled(files.map(f => deleteArtifactFile(f.storageKey)));
    throw err;
  }
}
