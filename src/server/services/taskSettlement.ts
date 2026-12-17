// 任务在“没有活跃 SSE”的路径上被判终态时的收尾。
//
// 正常终态由 SSE 流里的 completeTaskStream / failTaskStream 落库，之后确认接口会把
// 需求简报的 executionStatus 一并回写。但服务重启、任务流丢失等兜底路径只改 tasks 行，
// 简报就会永远停在 running：产品页和对话里的简报一直显示“软件执行中…”，
// 对话输入框也因为等待一个永远不会有结果的“运行中”任务而锁死。
//
// 这里把“任务终态 → 简报执行状态”的回写成单独一步，供各兜底路径复用。

import { getRequirementBriefByTaskId, setRequirementBriefExecution } from "../../db/requirementBriefs";
import { createChildLogger } from "../../logger";

const log = createChildLogger("task-settlement");

export type ForcedTaskStatus = "failed" | "timeout";

/**
 * 把任务终态回写到它关联的需求简报。
 * 找不到简报（例如任务不是由需求简报发起）时静默跳过。
 */
export async function syncBriefExecutionForTask(
  taskId: string,
  status: ForcedTaskStatus,
): Promise<void> {
  if (!taskId) return;
  const brief = await getRequirementBriefByTaskId(taskId).catch(() => null);
  if (!brief) return;
  if (brief.executionStatus === status) return;
  try {
    await setRequirementBriefExecution(brief.id, taskId, status);
    log.info({ taskId, briefId: brief.id, status }, "已回写需求简报执行状态");
  } catch (err) {
    log.warn(
      { taskId, briefId: brief.id, status, err: err instanceof Error ? err.message : err },
      "回写需求简报执行状态失败",
    );
  }
}
