import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";
import { withFirmwareLink } from "./firmwareTemplates";
import { linkedTemplateId } from "../software/firmwareTemplates/reference";
import { resolvePublishedRef } from "../software/firmwareTemplates/registry";
import { logger } from "../logger";
import {
  addProductImage,
  collectProductImageFiles,
  removeProductImageFiles,
  PRODUCT_MEDIA_PATH,
} from "./productImages";
import { assignRandomProductCover } from "./productCoverPresets";
import {
  buildProductTemplateSnapshot,
  getProductTemplateById,
  recordProductTemplateEvent,
  recordProductTemplateSuccess,
  recordProductTemplateUse,
} from "./productTemplates";

export type ProductStatus = "active" | "archived";

export interface ProductListQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: ProductStatus | "all";
  userId?: number;
}

export interface ProductCounts {
  active: number;
  archived: number;
}

export interface ProductPageResult {
  items: ProductSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts: ProductCounts;
}

export interface AdminProductSummary extends ProductSummary {
  username: string;
}

export interface AdminProductPageResult {
  items: AdminProductSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts: ProductCounts;
}

export interface ProductRow {
  id: number;
  user_id: number;
  name: string;
  brief: string | null;
  status: ProductStatus;
  /** 产品页用于指定「主需求」的简报 ID；为空时回退到最早确认的一份 */
  primary_brief_id: string | null;
  template_id: number | null;
  template_version: number | null;
  template_snapshot_json: string | null;
  product_family: string | null;
  product_scope: "software" | "hardware" | "both";
  reference_mode: "ai" | "kicad_project";
  /** 封面图访问地址（相对路径）；为空表示未上传封面 */
  cover_url: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * 产品封面图地址（子查询取封面图 media_key）。
 * 需要 SQL 中产品表别名为 p。
 */
const COVER_URL_FIELD = `(SELECT CONCAT('${PRODUCT_MEDIA_PATH}/', pi.media_key)
            FROM product_images pi
           WHERE pi.product_id = p.id AND pi.role = 'cover'
           ORDER BY pi.id DESC
           LIMIT 1) AS cover_url`;

export interface ProductSummary extends ProductRow {
  conversation_count: number;
  hardware_count: number;
  eda_count: number;
}

export type ProductFirmwareKind = "firmware" | "product_json";

export interface ProductFirmwareArtifact {
  /** firmware=平台构建的固件；product_json=本服务生成的产品版本 JSON */
  kind: ProductFirmwareKind | string;
  task_id: string;
  task_name: string;
  firmware_link: string | null;
  conversation_id: number;
  conversation_title: string;
  created_at: string;
  /** product_json 才有：下载文件名与字节数 */
  filename?: string | null;
  size_bytes?: number | null;
  /** product_json 才有：下载地址（需要 x-auth-token） */
  download_url?: string | null;
  /** SF 计划交付产物：主件标记与来源 */
  primary?: boolean;
  source?: string;
}

export async function listProducts(userId: number): Promise<ProductSummary[]> {
  const [rows] = await getPool().execute(
    `SELECT p.id, p.user_id, p.name, p.brief, p.status, p.created_at, p.updated_at,
            ${COVER_URL_FIELD},
            (SELECT COUNT(*) FROM conversations c WHERE c.product_id = p.id) AS conversation_count,
            (SELECT COUNT(*) FROM hardware_projects h
              WHERE h.product_id = p.id) AS hardware_count,
            (SELECT COUNT(*) FROM eda_projects e
              WHERE e.product_id = p.id) AS eda_count
       FROM products p
      WHERE p.user_id = ? AND p.status = 'active'
      ORDER BY p.updated_at DESC`,
    [userId],
  );
  return rows as ProductSummary[];
}

function normalizePage(value: unknown, fallback: number, max: number): number {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(max, parsed);
}

function productWhere(query: ProductListQuery, admin: boolean) {
  const clauses = ["1 = 1"];
  const params: Array<string | number> = [];

  if (!admin) {
    clauses.push("p.user_id = ?");
    params.push(Number(query.userId) || 0);
  } else if (query.userId) {
    clauses.push("p.user_id = ?");
    params.push(Number(query.userId));
  }

  if (query.status && query.status !== "all") {
    clauses.push("p.status = ?");
    params.push(query.status);
  }

  const keyword = String(query.keyword ?? "").trim().slice(0, 100);
  if (keyword) {
    const like = `%${keyword}%`;
    if (admin) {
      clauses.push("(p.name LIKE ? OR p.brief LIKE ? OR u.username LIKE ?)");
      params.push(like, like, like);
    } else {
      clauses.push("(p.name LIKE ? OR p.brief LIKE ?)");
      params.push(like, like);
    }
  }

  return { where: clauses.join(" AND "), params };
}

async function productCounts(admin: boolean, userId?: number): Promise<ProductCounts> {
  const [rows] = admin
    ? await getPool().query("SELECT status, COUNT(*) AS total FROM products GROUP BY status")
    : await getPool().execute(
        "SELECT status, COUNT(*) AS total FROM products WHERE user_id = ? GROUP BY status",
        [Number(userId) || 0],
      );
  const counts: ProductCounts = { active: 0, archived: 0 };
  for (const row of rows as Array<{ status: string; total: number }>) {
    if (row.status === "active" || row.status === "archived") {
      counts[row.status] = Number(row.total) || 0;
    }
  }
  return counts;
}

async function queryProductPage(
  query: ProductListQuery,
  admin: boolean,
): Promise<AdminProductPageResult> {
  const page = normalizePage(query.page, 1, 1_000_000);
  const pageSize = normalizePage(query.pageSize, 9, 100);
  const offset = (page - 1) * pageSize;
  const { where, params } = productWhere(query, admin);
  const join = admin ? "JOIN users u ON u.id = p.user_id" : "";

  const [[countRow]] = (await getPool().query(
    `SELECT COUNT(*) AS total FROM products p ${join} WHERE ${where}`,
    params,
  )) as any;
  const total = Number(countRow?.total || 0);

  const fields = `p.id, p.user_id, p.name, p.brief, p.status, p.created_at, p.updated_at,
            ${COVER_URL_FIELD},
            (SELECT COUNT(*) FROM conversations c WHERE c.product_id = p.id) AS conversation_count,
            (SELECT COUNT(*) FROM hardware_projects h
              WHERE h.product_id = p.id) AS hardware_count,
            (SELECT COUNT(*) FROM eda_projects e
              WHERE e.product_id = p.id) AS eda_count${admin ? ", u.username" : ""}`;

  const [rows] = (await getPool().query(
    `SELECT ${fields}
       FROM products p ${join}
      WHERE ${where}
      ORDER BY p.updated_at DESC, p.id DESC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  )) as any;

  return {
    items: rows as AdminProductSummary[],
    total,
    page,
    pageSize,
    counts: await productCounts(admin, query.userId),
  };
}

/** 按最后一条用户消息恢复对话，归档操作和后台任务不改变顺序。 */
export async function lastProductChat(userId: number) {
  const [rows] = await getPool().execute(
    "SELECT p.id, p.name, c.id AS conversationId FROM conversations c " +
    "JOIN products p ON p.id = c.product_id AND p.user_id = c.user_id " +
    "JOIN messages m ON m.conversation_id = c.id " +
    "WHERE c.user_id = ? AND p.status = 'active' AND m.role = 'human' " +
    "ORDER BY m.created_at DESC, m.id DESC LIMIT 1",
    [userId],
  );
  return (rows as Array<{ id: number; name: string; conversationId: number }>)[0] ?? null;
}

export async function listProductPage(
  userId: number,
  query: ProductListQuery = {},
): Promise<ProductPageResult> {
  return queryProductPage({ ...query, userId }, false);
}

export async function listAdminProductPage(
  query: ProductListQuery = {},
): Promise<AdminProductPageResult> {
  return queryProductPage(query, true);
}

export async function getProduct(
  userId: number,
  productId: number,
): Promise<ProductRow | null> {
  const [rows] = await getPool().execute(
    `SELECT p.*, ${COVER_URL_FIELD}
       FROM products p
      WHERE p.id = ? AND p.user_id = ?`,
    [productId, userId],
  );
  return (rows as ProductRow[])[0] || null;
}

export async function getProductById(productId: number): Promise<ProductRow | null> {
  const [rows] = await getPool().execute(
    `SELECT p.*, ${COVER_URL_FIELD}
       FROM products p
      WHERE p.id = ?`,
    [productId],
  );
  return (rows as ProductRow[])[0] || null;
}

/**
 * 指定产品的主需求简报（传 null 表示恢复默认：最早确认的一份）。
 * 只允许选择属于该产品、属于该用户且已确认的简报，避免把澄清中的草案钉成主需求。
 */
export async function setPrimaryBrief(
  userId: number,
  productId: number,
  briefId: string | null,
): Promise<boolean> {
  if (briefId) {
    const [rows] = await getPool().execute(
      `SELECT id FROM requirement_briefs
        WHERE id = ? AND product_id = ? AND user_id = ? AND status = 'confirmed'
        LIMIT 1`,
      [briefId, productId, userId],
    );
    if ((rows as Array<{ id: string }>).length === 0) {
      throw new Error("只能把本产品已确认的需求简报设为主需求");
    }
  }
  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE products SET primary_brief_id = ? WHERE id = ? AND user_id = ?",
    [briefId, productId, userId],
  );
  return result.affectedRows > 0;
}

export async function markProductTemplateSuccess(
  userId: number,
  productId: number,
): Promise<void> {
  const [rows] = await getPool().execute(
    `SELECT template_id, template_success_counted
       FROM products WHERE id = ? AND user_id = ?`,
    [productId, userId],
  );
  const row = (rows as any[])[0];
  if (!row?.template_id || Number(row.template_success_counted) === 1) return;
  await getPool().execute(
    "UPDATE products SET template_success_counted = 1 WHERE id = ?",
    [productId],
  );
  await recordProductTemplateSuccess(Number(row.template_id), "hardware", productId);
}

export async function markProductTemplateEventForDesign(
  designId: number,
  source: string,
): Promise<void> {
  const [rows] = await getPool().execute(
    `SELECT h.product_id, p.template_id
       FROM hardware_designs d
       JOIN hardware_projects h ON h.id = d.project_id
       JOIN products p ON p.id = h.product_id
      WHERE d.id = ? LIMIT 1`,
    [designId],
  );
  const row = (rows as any[])[0];
  if (!row?.template_id) return;
  await recordProductTemplateEvent(
    Number(row.template_id),
    row.product_id ? Number(row.product_id) : null,
    source,
  );
}

export async function markProductTemplateSoftwareSuccessForTask(
  taskId: string,
): Promise<void> {
  const [rows] = await getPool().execute(
    `SELECT c.product_id, p.template_id
       FROM tasks t
       JOIN conversations c ON c.id = t.conversation_id
       JOIN products p ON p.id = c.product_id
      WHERE t.task_id = ? LIMIT 1`,
    [taskId],
  );
  const row = (rows as any[])[0];
  if (!row?.template_id) return;
  await recordProductTemplateEvent(
    Number(row.template_id),
    row.product_id ? Number(row.product_id) : null,
    "software",
  );
}

export async function getLatestProductHardwareSpec(
  productId: number,
): Promise<Record<string, unknown> | null> {
  const [rows] = await getPool().execute(
    `SELECT d.spec_json
       FROM hardware_projects h
       JOIN hardware_designs d ON d.project_id = h.id
      WHERE h.product_id = ? AND d.spec_json IS NOT NULL
      ORDER BY d.id DESC
      LIMIT 1`,
    [productId],
  );
  const raw = (rows as any[])[0]?.spec_json;
  if (!raw) return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function getLatestProductCircuitJson(
  productId: number,
): Promise<unknown | null> {
  const [rows] = await getPool().execute(
    `SELECT d.circuit_json
       FROM hardware_projects h
       JOIN hardware_designs d ON d.project_id = h.id
      WHERE h.product_id = ? AND d.circuit_json IS NOT NULL
      ORDER BY d.id DESC
      LIMIT 1`,
    [productId],
  );
  const raw = (rows as any[])[0]?.circuit_json;
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

/** 产品归档后所有内容只读：禁止继续对话、创建/修改硬件设计等 */
export async function isProductArchived(
  userId: number,
  productId: number | null | undefined,
): Promise<boolean> {
  if (!productId) return false;
  const product = await getProduct(userId, Number(productId));
  return product?.status === "archived";
}

export function deriveProductName(brief: string): string {
  const firstLine = String(brief || "")
    .split(/\r?\n/)[0]
    ?.trim() || "";
  const clause = (firstLine.split(/[，。；：,.;:]/)[0] || firstLine).trim();
  const cleaned = clause
    .replace(
      /^(?:(?:请)?\s*(?:帮我|给我)?\s*)?(?:做一个|做一块|设计一个|设计一块|开发一个|开发一块)?\s*/u,
      "",
    )
    .trim();
  const title = cleaned || clause || firstLine || "未命名产品";
  if (title.length <= 200) return title;
  const prefix = title.slice(0, 199).replace(/[\uD800-\uDBFF]$/, "");
  const words = prefix.replace(/\s+\S*$/, "");
  return (words.length >= 160 ? words : prefix).trimEnd() + "…";
}

export async function createProduct(
  userId: number,
  input: {
    name?: string;
    brief?: string;
    templateId?: number | null;
    /** 创建时自带的封面（用户上传）；不传时从内置封面里随机取一张 */
    cover?: { mime: string; buffer: Buffer } | null;
  },
): Promise<ProductRow> {
  let template = null;
  let templateSnapshot: string | null = null;
  let firmwareId: number | null = null;
  let firmwareVersion: number | undefined;
  if (input.templateId) {
    template = await getProductTemplateById(Number(input.templateId));
    if (!template || !template.enabled || template.status !== "published") {
      throw new Error("产品模板不存在或未发布");
    }
    const snapshot = buildProductTemplateSnapshot(template);
    firmwareId = linkedTemplateId(snapshot.firmwareTemplate);
    if (firmwareId) {
      snapshot.firmwareTemplate = await resolvePublishedRef(snapshot.firmwareTemplate);
      firmwareVersion = Number(snapshot.firmwareTemplate.split(":")[2]);
      snapshot.hardwareSpec.firmwareTemplate = snapshot.firmwareTemplate;
    }
    templateSnapshot = JSON.stringify(snapshot);
  }

  const brief = String(
    input.brief ?? template?.prompt ?? "",
  )
    .trim()
    .slice(0, 10000);
  const name =
    String(input.name ?? "").trim().slice(0, 200) ||
    template?.name ||
    deriveProductName(brief);
  const [result] = await withFirmwareLink(firmwareId, conn => conn.execute<ResultSetHeader>(
    `INSERT INTO products
       (user_id, name, brief, status, template_id, template_version,
        template_snapshot_json, product_family, product_scope, reference_mode)
     VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      name,
      brief || null,
      template?.id ?? null,
      template?.version ?? null,
      templateSnapshot,
      template?.product_family ?? null,
      template?.scope ?? "both",
      template?.reference_mode === "kicad_project" ? "kicad_project" : "ai",
    ],
  ), firmwareVersion);
  if (template) {
    try {
      await recordProductTemplateUse(template.id, result.insertId);
    } catch {
      // 模板计数失败不影响产品创建
    }
  }
  const created = await getProductById(result.insertId);
  if (!created) throw new Error("创建产品失败");

  // 封面只是展示层：用户没配就随机取一张内置封面，失败不能影响产品创建
  await attachInitialProductCover(userId, created.id, input.cover);

  return (await getProductById(created.id)) ?? created;
}

/**
 * 新产品的初始封面：
 * - 创建时自带封面（用户上传）→ 直接用用户的；
 * - 否则从启用中的内置封面里随机取一张「复制」成产品封面，
 *   之后用户在产品页上传自己的封面会按原有逻辑覆盖它。
 */
async function attachInitialProductCover(
  userId: number,
  productId: number,
  cover?: { mime: string; buffer: Buffer } | null,
): Promise<void> {
  try {
    if (cover?.buffer?.length) {
      await addProductImage(userId, productId, {
        role: "cover",
        mime: cover.mime,
        buffer: cover.buffer,
      });
      return;
    }
    await assignRandomProductCover(userId, productId);
  } catch (err) {
    logger.warn({ err, productId }, "新产品的初始封面设置失败（不影响创建）");
  }
}

export async function updateProduct(
  userId: number,
  productId: number,
  patch: { name?: string; brief?: string | null; status?: ProductStatus },
): Promise<ProductRow | null> {
  const sets: string[] = [];
  const params: Array<string | number | null> = [];

  if (patch.name !== undefined) {
    const name = String(patch.name).trim().slice(0, 200);
    if (!name) throw new Error("产品名称不能为空");
    sets.push("name = ?");
    params.push(name);
  }
  if (patch.brief !== undefined) {
    const brief = String(patch.brief ?? "").trim().slice(0, 10000);
    sets.push("brief = ?");
    params.push(brief || null);
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status === "archived" ? "archived" : "active");
  }

  if (sets.length === 0) return getProduct(userId, productId);

  params.push(productId, userId);
  await getPool().execute(
    `UPDATE products SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`,
    params,
  );
  return getProduct(userId, productId);
}

export async function touchProduct(productId: number): Promise<void> {
  await getPool().execute(
    "UPDATE products SET updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [productId],
  );
}

export async function archiveProduct(
  userId: number,
  productId: number,
): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE products SET status = 'archived' WHERE id = ? AND user_id = ?",
    [productId, userId],
  );
  return result.affectedRows > 0;
}

export async function restoreProduct(
  userId: number,
  productId: number,
): Promise<boolean> {  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE products SET status = 'active' WHERE id = ? AND user_id = ?",
    [productId, userId],
  );
  return result.affectedRows > 0;
}

/** 永久删除产品：对话/硬件项目/需求简报会因外键 SET NULL 而保留并解除归属；图片文件一并清理 */
export async function deleteProductPermanently(
  userId: number,
  productId: number,
): Promise<boolean> {
  const files = await collectProductImageFiles(productId);
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM products WHERE id = ? AND user_id = ?",
    [productId, userId],
  );
  if (result.affectedRows > 0 && files.length) {
    await removeProductImageFiles(files).catch(() => {
      // 图片文件清理失败不阻塞产品删除，仅留下无引用的文件
    });
  }
  return result.affectedRows > 0;
}

export async function adminSetProductStatus(
  productId: number,
  status: ProductStatus,
): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE products SET status = ? WHERE id = ?",
    [status, productId],
  );
  return result.affectedRows > 0;
}

export async function adminDeleteProduct(productId: number): Promise<boolean> {
  const files = await collectProductImageFiles(productId);
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM products WHERE id = ?",
    [productId],
  );
  if (result.affectedRows > 0 && files.length) {
    await removeProductImageFiles(files).catch(() => {
      // 图片文件清理失败不阻塞产品删除
    });
  }
  return result.affectedRows > 0;
}

/**
 * 产品下所有对话产出的软件固件（用于产品工作台的「软件固件」区）：
 *   * 有 firmware_link 的编程任务（远端执行器交付的固件）；
 *   * software_artifacts 里登记的产品版本 JSON（本地产品版本分支产出）。
 * 老库还没有 software_artifacts 表时回退成只查固件，避免产品详情整页 500。
 */
export async function listProductFirmware(
  userId: number,
  productId: number,
): Promise<ProductFirmwareArtifact[]> {
  const firmwareOnly = `SELECT 'firmware' AS kind, t.task_id, t.task_name, t.firmware_link,
            c.id AS conversation_id, c.title AS conversation_title, t.created_at,
            NULL AS filename, NULL AS size_bytes
       FROM tasks t
       JOIN conversations c ON c.id = t.conversation_id
      WHERE c.product_id = ? AND c.user_id = ?
        AND t.firmware_link IS NOT NULL AND t.firmware_link <> ''
      ORDER BY t.created_at DESC
      LIMIT 50`;
  try {
    const [rows] = await getPool().execute(
      `SELECT 'firmware' AS kind, t.task_id, t.task_name, t.firmware_link,
              c.id AS conversation_id, c.title AS conversation_title, t.created_at,
              NULL AS filename, NULL AS size_bytes
         FROM tasks t
         JOIN conversations c ON c.id = t.conversation_id
        WHERE c.product_id = ? AND c.user_id = ?
          AND t.firmware_link IS NOT NULL AND t.firmware_link <> ''
       UNION ALL
       SELECT s.kind AS kind, s.task_id,
              COALESCE(t.task_name, CASE s.kind
                WHEN 'product_json' THEN '产品版本 JSON'
                WHEN 'doc_manual' THEN '产品说明文档'
                ELSE '协议文档' END) AS task_name,
              NULL AS firmware_link,
              c.id AS conversation_id, c.title AS conversation_title, s.created_at,
              s.filename, s.size_bytes
         FROM software_artifacts s
         JOIN conversations c ON c.id = s.conversation_id
         LEFT JOIN tasks t ON t.task_id = s.task_id
        WHERE c.product_id = ? AND c.user_id = ? AND s.kind IN ('product_json', 'doc', 'doc_csv', 'doc_manual')
       ORDER BY created_at DESC
       LIMIT 50`,
      [productId, userId, productId, userId],
    );
    return (rows as ProductFirmwareArtifact[]).map((row) => ({
      ...row,
      firmware_link: row.firmware_link ?? null,
      size_bytes: row.size_bytes === null || row.size_bytes === undefined ? null : Number(row.size_bytes),
      download_url:
        row.kind === "product_json"
          ? `/api/software/productjson/${encodeURIComponent(row.task_id)}/product.json`
          : row.kind === "doc"
            ? `/api/software/docs/${encodeURIComponent(row.task_id)}/doc`
            : row.kind === "doc_csv"
              ? `/api/software/docs/${encodeURIComponent(row.task_id)}/doc_csv`
              : row.kind === "doc_manual"
                ? `/api/software/docs/${encodeURIComponent(row.task_id)}/doc_manual`
                : null,
    }));
  } catch {
    const [rows] = await getPool().execute(firmwareOnly, [productId, userId]);
    return (rows as ProductFirmwareArtifact[]).map((row) => ({ ...row, download_url: null }));
  }
}

/**
 * 产品下是否有「已完成且挂在交付计划上」的 SF 任务。
 * 产品页只需要一个阶段标记（是否已产出平台固件），不能为了这个标记去请求平台，
 * 所以用一条本地存在性查询代替。
 */
export async function hasCompletedSfTasks(
  userId: number,
  productId: number,
): Promise<boolean> {
  const [rows] = await getPool().execute(
    `SELECT 1
       FROM tasks t
       JOIN conversations c ON c.id = t.conversation_id
       JOIN sf_task_links l ON l.task_id = t.task_id
      WHERE c.product_id = ? AND c.user_id = ?
        AND t.status = 'completed' AND l.plan_id IS NOT NULL
      LIMIT 1`,
    [productId, userId],
  );
  return (rows as unknown[]).length > 0;
}

/**
 * 历史硬件项目可能没有 product_id。
 * 将这些项目各自归入一个产品，避免移除独立硬件项目入口后数据不可达。
 * 幂等：只会处理 product_id 为 NULL 的记录。
 */
export async function linkOrphanHardwareProjects(): Promise<number> {
  const [rows] = await getPool().query(
    `SELECT id, user_id, name, description
       FROM hardware_projects
      WHERE product_id IS NULL
      ORDER BY id ASC`,
  );
  let linked = 0;
  for (const row of rows as Array<{
    id: number;
    user_id: number;
    name: string;
    description: string | null;
  }>) {
    try {
      const product = await createProduct(row.user_id, {
        name: row.name || "硬件设计",
        brief: row.description || "",
      });
      await getPool().execute(
        "UPDATE hardware_projects SET product_id = ? WHERE id = ?",
        [product.id, row.id],
      );
      linked += 1;
    } catch {
      // 单条失败不阻塞启动，保留原始项目等待下次重试
    }
  }
  return linked;
}
