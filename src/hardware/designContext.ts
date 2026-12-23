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

export async function readDesignRecords(project: HardwareProjectRow) {
  const [records, context] = await Promise.all([
    getPool().execute<RowDataPacket[]>(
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
          ORDER BY createdAt DESC, revision DESC LIMIT 100`, [project.id, project.id]),
    readDesignContext(project, project.current_design_id),
  ]);
  return { records: records[0], requirement: context.requirement };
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
