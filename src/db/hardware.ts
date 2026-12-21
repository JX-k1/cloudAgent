import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

export type HardwareProjectStatus = "draft" | "ready" | "archived";
export type HardwareDesignStatus = "draft" | "compiled" | "checked" | "failed";

export interface HardwareProjectRow {
  id: number;
  user_id: number;
  product_id: number | null;
  source_brief_id: string | null;
  source_prompt: string | null;
  source_conversation_id: number | null;
  name: string;
  description: string | null;
  status: HardwareProjectStatus;
  current_design_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface HardwareDesignRow {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  spec_json: unknown;
  usage_json: unknown;
  model: string | null;
  component_count: number | null;
  design_kind: "kicad" | string;
  kicad_preview_id: string | null;
  kicad_yaml: string | null;
  kicad_files_json: unknown;
  status: HardwareDesignStatus;
  created_at: string;
}

export interface HardwareProjectSummary extends HardwareProjectRow {
  current_revision: number | null;
  design_status: HardwareDesignStatus | null;
}

export async function listHardwareProjects(
  userId: number,
  scope: "active" | "archived" = "active",
  productId?: number | null
): Promise<HardwareProjectSummary[]> {
  const statusClause = scope === "archived" ? "p.status = 'archived'" : "p.status <> 'archived'";
  const params: number[] = [userId];
  let productClause = "";
  if (productId) {
    productClause = " AND p.product_id = ?";
    params.push(productId);
  }
  const [rows] = await getPool().execute(
    `SELECT p.*, d.revision AS current_revision, d.status AS design_status
       FROM hardware_projects p
       LEFT JOIN hardware_designs d ON d.id = p.current_design_id
      WHERE p.user_id = ? AND ${statusClause}${productClause}
      ORDER BY p.updated_at DESC`,
    params
  );
  return rows as HardwareProjectSummary[];
}

export async function getHardwareProject(
  userId: number,
  projectId: number,
  includeArchived = false
): Promise<HardwareProjectRow | null> {
  const archivedClause = includeArchived ? "" : " AND status <> 'archived'";
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_projects WHERE id = ? AND user_id = ?${archivedClause}`,
    [projectId, userId]
  );
  return (rows as HardwareProjectRow[])[0] || null;
}

export async function createHardwareProject(
  userId: number,
  name: string,
  description?: string,
  productId?: number | null,
  source?: {
    briefId?: string | null;
    prompt?: string | null;
    conversationId?: number | null;
  },
): Promise<HardwareProjectRow> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO hardware_projects
       (user_id, product_id, source_conversation_id, source_brief_id, source_prompt, name, description, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'draft')`,
    [
      userId,
      productId || null,
      source?.conversationId || null,
      source?.briefId || null,
      source?.prompt || null,
      name,
      description || null,
    ],
  );
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_projects WHERE id = ?`,
    [result.insertId],
  );
  return (rows as HardwareProjectRow[])[0];
}

export async function findLatestHardwareProjectByConversation(
  userId: number,
  conversationId: number,
): Promise<HardwareProjectRow | null> {
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_projects
      WHERE user_id = ? AND source_conversation_id = ? AND status <> 'archived'
      ORDER BY id DESC LIMIT 1`,
    [userId, conversationId],
  );
  return (rows as HardwareProjectRow[])[0] || null;
}

/** 老项目（工作台创建）首次从对话继续时，补上会话归属 */
export async function bindHardwareProjectConversation(
  projectId: number,
  conversationId: number,
): Promise<void> {
  await getPool().execute(
    `UPDATE hardware_projects
        SET source_conversation_id = ?
      WHERE id = ? AND (source_conversation_id IS NULL OR source_conversation_id <> ?)`,
    [conversationId, projectId, conversationId],
  );
}

export async function findHardwareProjectByBrief(
  userId: number,
  briefId: string,
): Promise<HardwareProjectRow | null> {
  const [rows] = await getPool().execute(
    "SELECT * FROM hardware_projects WHERE user_id = ? AND source_brief_id = ? LIMIT 1",
    [userId, briefId],
  );
  return (rows as HardwareProjectRow[])[0] || null;
}

export async function updateHardwareProject(
  userId: number,
  projectId: number,
  patch: { name?: string; description?: string | null; status?: HardwareProjectStatus }
): Promise<HardwareProjectRow | null> {
  const sets: string[] = [];
  const params: any[] = [];
  if (patch.name !== undefined) {
    sets.push("name = ?");
    params.push(patch.name);
  }
  if (patch.description !== undefined) {
    sets.push("description = ?");
    params.push(patch.description);
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (!sets.length) return getHardwareProject(userId, projectId);

  params.push(projectId, userId);
  await getPool().execute(
    `UPDATE hardware_projects SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`,
    params
  );
  return getHardwareProject(userId, projectId);
}

export async function archiveHardwareProject(userId: number, projectId: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE hardware_projects SET status = 'archived' WHERE id = ? AND user_id = ?`,
    [projectId, userId]
  );
  return result.affectedRows > 0;
}

export async function restoreHardwareProject(
  userId: number,
  projectId: number
): Promise<HardwareProjectRow | null> {
  await getPool().execute(
    `UPDATE hardware_projects
        SET status = IF(current_design_id IS NULL, 'draft', 'ready')
      WHERE id = ? AND user_id = ? AND status = 'archived'`,
    [projectId, userId]
  );
  return getHardwareProject(userId, projectId, true);
}

export interface HardwareDesignVersionRow {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  status: HardwareDesignStatus;
  spec_json: unknown;
  design_kind: "kicad" | string;
  kicad_preview_id: string | null;
  created_at: string;
}

export async function listHardwareDesignVersions(
  projectId: number
): Promise<HardwareDesignVersionRow[]> {
  const [rows] = await getPool().execute(
    `SELECT id, project_id, revision, description, status, spec_json,
            design_kind, kicad_preview_id, created_at
       FROM hardware_designs
      WHERE project_id = ?
      ORDER BY revision DESC`,
    [projectId]
  );
  return rows as HardwareDesignVersionRow[];
}

export async function listHardwareDesigns(projectId: number): Promise<HardwareDesignRow[]> {
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_designs WHERE project_id = ? ORDER BY revision DESC`,
    [projectId]
  );
  return rows as HardwareDesignRow[];
}

export async function getHardwareDesign(
  projectId: number,
  designId: number
): Promise<HardwareDesignRow | null> {
  const [rows] = await getPool().execute(
    `SELECT * FROM hardware_designs WHERE id = ? AND project_id = ?`,
    [designId, projectId]
  );
  return (rows as HardwareDesignRow[])[0] || null;
}

export async function getHardwareDesignForUser(
  userId: number,
  designId: number
): Promise<HardwareDesignRow | null> {
  const [rows] = await getPool().execute(
    `SELECT d.*
       FROM hardware_designs d
       JOIN hardware_projects p ON p.id = d.project_id
      WHERE d.id = ? AND p.user_id = ? AND p.status <> 'archived'`,
    [designId, userId]
  );
  return (rows as HardwareDesignRow[])[0] || null;
}

export async function getCurrentHardwareDesign(
  projectId: number
): Promise<HardwareDesignRow | null> {
  const [rows] = await getPool().execute(
    `SELECT d.*
       FROM hardware_projects p
       JOIN hardware_designs d ON d.id = p.current_design_id AND d.project_id = p.id
      WHERE p.id = ?`,
    [projectId]
  );
  const current = (rows as HardwareDesignRow[])[0];
  if (current) return current;

  const [fallbackRows] = await getPool().execute(
    `SELECT * FROM hardware_designs WHERE project_id = ? ORDER BY revision DESC LIMIT 1`,
    [projectId]
  );
  return (fallbackRows as HardwareDesignRow[])[0] || null;
}

export async function createHardwareDesign(
  projectId: number,
  input: {
    description?: string | null;
    specJson?: unknown;
    status?: HardwareDesignStatus;
    usage?: unknown;
    model?: string | null;
    componentCount?: number | null;
    designKind?: "kicad";
    kicadPreviewId?: string | null;
    kicadYaml?: string | null;
    kicadFiles?: unknown;
    expectedDesignId?: number | null;
    beforeCommit?: (conn: import("mysql2/promise").PoolConnection, design: HardwareDesignRow) => Promise<void>;
  }
): Promise<HardwareDesignRow> {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();

    const [projectRows] = await conn.execute(
      `SELECT id, current_design_id FROM hardware_projects WHERE id = ? AND status <> 'archived' FOR UPDATE`,
      [projectId]
    );
    if (!(projectRows as Array<{ id: number }>).length) {
      throw new Error("项目不存在");
    }

    const current = (projectRows as HardwareProjectRow[])[0].current_design_id;
    if (input.expectedDesignId !== undefined && current !== input.expectedDesignId) {
      throw Object.assign(new Error("设计版本已更新，请刷新后重试"), { status: 409 });
    }

    const [maxRows] = await conn.execute(
      `SELECT COALESCE(MAX(revision), 0) AS max_revision FROM hardware_designs WHERE project_id = ?`,
      [projectId]
    );
    const revision =
      Number((maxRows as Array<{ max_revision: number }>)[0]?.max_revision || 0) + 1;

    const [result] = await conn.execute<ResultSetHeader>(
      `INSERT INTO hardware_designs
         (project_id, revision, description, spec_json,
          usage_json, model, component_count, design_kind, kicad_preview_id,
          kicad_yaml, kicad_files_json, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        projectId,
        revision,
        input.description || null,
        input.specJson === undefined ? null : JSON.stringify(input.specJson),
        input.usage === undefined ? null : JSON.stringify(input.usage),
        input.model || null,
        input.componentCount ?? 0,
        input.designKind || "kicad",
        input.kicadPreviewId || null,
        input.kicadYaml || null,
        input.kicadFiles === undefined ? null : JSON.stringify(input.kicadFiles),
        input.status || "draft",
      ]
    );

    await conn.execute(
      `UPDATE hardware_projects SET current_design_id = ?, status = 'ready' WHERE id = ?`,
      [result.insertId, projectId]
    );

    const [rows] = await conn.execute(
      `SELECT * FROM hardware_designs WHERE id = ?`,
      [result.insertId]
    );
    const design = (rows as HardwareDesignRow[])[0];
    await conn.execute(
      "UPDATE products p JOIN hardware_projects h ON h.product_id = p.id SET p.updated_at = CURRENT_TIMESTAMP WHERE h.id = ?",
      [projectId],
    );
    await input.beforeCommit?.(conn, design);
    await conn.commit();
    return design;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

export async function updateHardwareDesignStatus(
  designId: number,
  status: HardwareDesignStatus
): Promise<void> {
  await getPool().execute(
    `UPDATE hardware_designs SET status = ? WHERE id = ?`,
    [status, designId]
  );
}

export async function updateHardwareDesignMeta(
  designId: number,
  input: {
    usage?: unknown;
    model?: string | null;
    componentCount?: number | null;
  }
): Promise<void> {
  const fields: string[] = [];
  const params: Array<string | number | null> = [];
  if (input.usage !== undefined) {
    fields.push("usage_json = ?");
    params.push(input.usage === null ? null : JSON.stringify(input.usage));
  }
  if (input.model !== undefined) {
    fields.push("model = ?");
    params.push(input.model || null);
  }
  if (input.componentCount !== undefined) {
    fields.push("component_count = ?");
    params.push(input.componentCount);
  }
  if (!fields.length) return;
  params.push(designId);
  await getPool().execute(
    `UPDATE hardware_designs SET ${fields.join(", ")} WHERE id = ?`,
    params
  );
}

/** 修改版本备注（description 共用字段：保存时的自动摘要也可以被用户改写）。 */
export async function updateHardwareDesignDescription(
  designId: number,
  description: string | null
): Promise<HardwareDesignRow | null> {
  const pool = getPool();
  await pool.execute(`UPDATE hardware_designs SET description = ? WHERE id = ?`, [
    description,
    designId,
  ]);
  const [rows] = await pool.execute(`SELECT * FROM hardware_designs WHERE id = ?`, [
    designId,
  ]);
  return (rows as HardwareDesignRow[])[0] || null;
}

export interface AdminHardwareProjectRow extends HardwareProjectRow {
  username: string;
  product_name: string | null;
  current_revision: number | null;
  design_status: HardwareDesignStatus | null;
  design_count: number;
}

export interface AdminHardwareDesignSummary {
  id: number;
  project_id: number;
  revision: number;
  description: string | null;
  status: HardwareDesignStatus;
  artifact_count: number;
  created_at: string;
}

export interface AdminHardwareStats {
  project_count: number;
  archived_count: number;
  design_count: number;
  artifact_count: number;
  artifact_bytes: number;
  generations_today: number;
}

export async function listAllHardwareProjects(
  page = 1,
  pageSize = 20,
  keyword = "",
  status = ""
): Promise<{ list: AdminHardwareProjectRow[]; total: number }> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const conditions: string[] = [];
  const params: any[] = [];

  if (keyword) {
    conditions.push("(p.name LIKE ? OR u.username LIKE ? OR pr.name LIKE ?)");
    const like = `%${keyword}%`;
    params.push(like, like, like);
  }
  if (status) {
    conditions.push("p.status = ?");
    params.push(status);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const [countRows] = await pool.query(
    `SELECT COUNT(*) AS total
       FROM hardware_projects p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN products pr ON pr.id = p.product_id
       ${where}`,
    params
  );
  const total = Number((countRows as Array<{ total: number }>)[0]?.total || 0);

  const [rows] = await pool.query(
    `SELECT p.*, u.username, pr.name AS product_name,
            d.revision AS current_revision,
            d.status AS design_status,
            (SELECT COUNT(*) FROM hardware_designs d2 WHERE d2.project_id = p.id) AS design_count
       FROM hardware_projects p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN products pr ON pr.id = p.product_id
       LEFT JOIN hardware_designs d ON d.id = p.current_design_id
       ${where}
      ORDER BY p.updated_at DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  return { list: rows as AdminHardwareProjectRow[], total };
}

export async function getAdminHardwareProject(
  projectId: number
): Promise<AdminHardwareProjectRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT p.*, u.username, pr.name AS product_name,
            d.revision AS current_revision,
            d.status AS design_status,
            (SELECT COUNT(*) FROM hardware_designs d2 WHERE d2.project_id = p.id) AS design_count
       FROM hardware_projects p
       JOIN users u ON u.id = p.user_id
       LEFT JOIN products pr ON pr.id = p.product_id
       LEFT JOIN hardware_designs d ON d.id = p.current_design_id
      WHERE p.id = ?`,
    [projectId]
  );
  return (rows as AdminHardwareProjectRow[])[0] || null;
}

export async function listAdminHardwareDesigns(
  projectId: number
): Promise<AdminHardwareDesignSummary[]> {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.id, d.project_id, d.revision, d.description, d.status,
            (SELECT COUNT(*) FROM hardware_artifacts a
              WHERE a.design_id = d.id) AS artifact_count,
            d.created_at
       FROM hardware_designs d
      WHERE d.project_id = ?
      ORDER BY d.revision DESC`,
    [projectId]
  );
  return rows as AdminHardwareDesignSummary[];
}

export interface AdminHardwareArtifactRow {
  id: number;
  design_id: number;
  project_id: number;
  project_name: string;
  username: string;
  revision: number;
  type: string;
  filename: string;
  storage_key: string;
  sha256: string;
  size: number;
  created_at: string;
}

export async function getAdminHardwareArtifact(
  artifactId: number
): Promise<AdminHardwareArtifactRow | null> {
  const [rows] = await getPool().execute(
    `SELECT a.*, d.project_id, d.revision, p.name AS project_name, u.username
       FROM hardware_artifacts a
       JOIN hardware_designs d ON d.id = a.design_id
       JOIN hardware_projects p ON p.id = d.project_id
       JOIN users u ON u.id = p.user_id
      WHERE a.id = ?`,
    [artifactId]
  );
  return (rows as AdminHardwareArtifactRow[])[0] || null;
}

export async function adminDeleteHardwareArtifact(
  artifactId: number
): Promise<AdminHardwareArtifactRow | null> {
  const artifact = await getAdminHardwareArtifact(artifactId);
  if (!artifact) return null;
  await getPool().execute(`DELETE FROM hardware_artifacts WHERE id = ?`, [artifactId]);
  return artifact;
}

export async function getAdminHardwareStats(): Promise<AdminHardwareStats> {
  const [rows] = await getPool().query(
    `SELECT
       (SELECT COUNT(*) FROM hardware_projects WHERE status <> 'archived') AS project_count,
       (SELECT COUNT(*) FROM hardware_projects WHERE status = 'archived') AS archived_count,
       (SELECT COUNT(*) FROM hardware_designs) AS design_count,
       (SELECT COUNT(*) FROM hardware_artifacts) AS artifact_count,
       (SELECT COALESCE(SUM(size), 0) FROM hardware_artifacts) AS artifact_bytes,
       (SELECT COUNT(*) FROM hardware_generation_logs
         WHERE created_at >= CURDATE()) AS generations_today`
  );
  const row = (rows as AdminHardwareStats[])[0];
  return {
    ...row,
    project_count: Number(row.project_count),
    archived_count: Number(row.archived_count),
    design_count: Number(row.design_count),
    artifact_count: Number(row.artifact_count),
    artifact_bytes: Number(row.artifact_bytes),
    generations_today: Number(row.generations_today),
  };
}

export async function getAdminHardwareDesign(
  designId: number
): Promise<HardwareDesignRow | null> {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT * FROM hardware_designs WHERE id = ?`,
    [designId]
  );
  return (rows as HardwareDesignRow[])[0] || null;
}

export async function adminDeleteHardwareProject(projectId: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `DELETE FROM hardware_projects WHERE id = ?`,
    [projectId]
  );
  return result.affectedRows > 0;
}

