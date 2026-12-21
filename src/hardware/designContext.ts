import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "../db/connection";
import { getCurrentHardwareDesign, type HardwareProjectRow } from "../db/hardware";
import { addMessage, getConversation } from "../db/conversations";
import { invalidateMessages } from "../redis";
import { logger } from "../logger";
import { assembleDesignContext, assertDesignBase } from "./designMemory";

export async function readDesignContext(project: HardwareProjectRow, expectedId: number | null) {
  const design = await getCurrentHardwareDesign(project.id);
  assertDesignBase(project.current_design_id, design?.id ?? null, expectedId);
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT prompt FROM hardware_generation_jobs
     WHERE project_id=? AND status='succeeded' AND
       (design_id=? OR (kind='preview' AND
         JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(result_json), result_json, '{}'),'$.previewId'))=?))
     ORDER BY id DESC LIMIT 1`, [project.id, expectedId, design?.kicad_preview_id ?? null]);
  const [questions] = await getPool().execute<RowDataPacket[]>(
    "SELECT question,answer FROM hardware_design_questions WHERE project_id=? AND design_id=? ORDER BY id DESC LIMIT 6",
    [project.id, expectedId]);
  return assembleDesignContext(project, design, rows[0]?.prompt,
    questions.map(q => ({ question: q.question, answer: q.answer })));
}

export async function publishDesignUpdate(project: HardwareProjectRow, text: string) {
  const id = project.source_conversation_id;
  if (!id) return;
  try {
    if (!await getConversation(project.user_id, id)) return;
    await addMessage(id, "ai", `「${project.name}」硬件工作台 · ${text}`);
    invalidateMessages(project.user_id, id);
  } catch (err) {
    logger.warn({ err, projectId: project.id }, "工作台记录同步失败");
  }
}
