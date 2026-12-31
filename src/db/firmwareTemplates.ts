import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import {
  editableFirmwareFields,
  withWakeupSummary,
  type FirmwareTemplateRow,
  type FirmwareVersionData,
  type FirmwareVersionRow,
  type StoredFirmwareVersion,
} from "../software/firmwareTemplates/types";

// 名称与简介属于版本。上线后的新草稿不得提前改变关联选择器中展示的内容。
const templateSelect = `SELECT t.id,t.status,t.latest_version,t.published_version,t.updated_at,
    v.name,v.description,v.module_name
  FROM firmware_templates t JOIN firmware_template_versions v
    ON v.template_id=t.id AND v.version=COALESCE(t.published_version,t.latest_version)
    AND t.deleted_at IS NULL`;

// 管理列表及历史只读摘要，取绑定名称时不把大图和源配置加载到进程中。
const versionFields = `v.template_id,v.version,v.name,v.description,v.summary_json,v.editable_json,
  JSON_EXTRACT(v.doc_json,'$._ver_list[0].wakeup') AS wakeup_json,
  v.valid,v.errors_json,v.warnings_json,JSON_KEYS(v.images_json) AS bound_images,
  v.build_status,v.build_message,v.created_at,
  (v.build_status='running' AND v.build_deadline<=CURRENT_TIMESTAMP) AS build_expired`;

function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

function checkIds(...ids: number[]) {
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0 && id <= 0xffffffff))
    fail("固件模板编号或版本号无效");
}

function json<T>(raw: unknown): T {
  return typeof raw === "string" ? JSON.parse(raw) : raw as T;
}

function asTemplate(row: RowDataPacket): FirmwareTemplateRow {
  return {
    id: row.id, name: row.name, description: row.description, module: row.module_name,
    latestVersion: row.latest_version, publishedVersion: row.published_version,
    status: row.status, updatedAt: row.updated_at,
  };
}

function asVersion(row: RowDataPacket): FirmwareVersionRow {
  const expired = Number(row.build_expired) === 1;
  return {
    templateId: row.template_id, version: row.version, name: row.name, description: row.description,
    summary: withWakeupSummary(json(row.summary_json), row.wakeup_json),
    editable: json(row.editable_json), valid: Number(row.valid) === 1,
    warnings: json(row.warnings_json), errors: json(row.errors_json), boundImages: json(row.bound_images),
    buildStatus: expired ? "failed" : row.build_status,
    buildMessage: expired ? "构建测试已超时，请核对平台记录后重试" : row.build_message,
    createdAt: row.created_at,
  };
}

async function readTemplate(conn: PoolConnection, id: number) {
  const [rows] = await conn.execute<RowDataPacket[]>(templateSelect + " WHERE t.id=?", [id]);
  if (!rows[0]) fail("固件模板不存在", 404);
  return asTemplate(rows[0]);
}

async function readVersion(conn: PoolConnection, id: number, version: number) {
  const [rows] = await conn.execute<RowDataPacket[]>(
    `SELECT ${versionFields} FROM firmware_template_versions v WHERE v.template_id=? AND v.version=?`,
    [id, version],
  );
  if (!rows[0]) fail("固件模板版本不存在", 404);
  return asVersion(rows[0]);
}

function assertReady(version: FirmwareVersionRow) {
  if (!version.valid || version.errors.length) fail("请先通过本地配置校验", 409);
  const bound = new Set(version.boundImages);
  if (version.summary.images.some(({ title }) => !bound.has(title))) fail("请先绑定本版本缺少的图片资源", 409);
}

function checkVersionData(data: FirmwareVersionData) {
  if (!data.name?.trim() || data.name.length > 80) fail("模板名称须为 1 至 80 个字符");
  if (typeof data.description !== "string" || data.description.length > 500) fail("模板说明最多 500 个字符");
  if (!data.summary?.module || data.summary.module.length > 80 || data.doc?._ver_list?.length !== 1)
    fail("固件模板须包含目标模组和单个版本");
  if (!Array.isArray(data.editable) || !data.editable.every((key) => editableFirmwareFields.includes(key)))
    fail("存在不支持的可修改参数");
  if (!data.images || Array.isArray(data.images) || typeof data.images !== "object" ||
      Object.keys(data.images).some((name) => !data.summary.images.some((image) => image.title === name)))
    fail("上传的图片与本版本不匹配");
}

// 模板行是该模板下所有写操作的串行化点，避免版本号、发布指针和构建锁竞态。
export function createFirmwareTemplateStore(pool: () => Pool) {
  async function transaction<T>(run: (conn: PoolConnection) => Promise<T>) {
    const conn = await pool().getConnection();
    try {
      await conn.beginTransaction();
      const result = await run(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async function lock(conn: PoolConnection, id: number) {
    const [rows] = await conn.execute<RowDataPacket[]>(
      "SELECT latest_version,published_version,status FROM firmware_templates WHERE id=? AND deleted_at IS NULL FOR UPDATE", [id],
    );
    if (!rows.length) fail("固件模板不存在", 404);
    return rows[0];
  }

  // 和删除共用同一把行锁，防止在“关联已校验”和“实际写入”之间删除了目标模板。
  async function withFirmwareLink<T>(id: number | null, write: (conn: Pool | PoolConnection) => Promise<T>, expectedVersion?: number) {
    if (id === null) return write(pool());
    checkIds(id);
    return transaction(async (conn) => {
      const current = await lock(conn, id);
      if (current.status !== "published" || !current.published_version ||
          (expectedVersion !== undefined && current.published_version !== expectedVersion))
        fail("关联的固件模板已经变更或停用，请刷新后重试", 409);
      return write(conn);
    });
  }

  async function listFirmwareTemplates() {
    const [rows] = await pool().execute<RowDataPacket[]>(templateSelect + " ORDER BY t.updated_at DESC,t.id DESC");
    return rows.map(asTemplate);
  }

  async function getFirmwareTemplate(id: number) {
    checkIds(id);
    return transaction(async (conn) => {
      const [rows] = await conn.execute<RowDataPacket[]>(templateSelect + " WHERE t.id=?", [id]);
      if (!rows[0]) return null;
      const [versions] = await conn.execute<RowDataPacket[]>(
        `SELECT ${versionFields} FROM firmware_template_versions v WHERE v.template_id=? ORDER BY v.version DESC`, [id],
      );
      return { template: asTemplate(rows[0]), versions: versions.map(asVersion) };
    });
  }

  async function listPublishedFirmwareVersions() {
    const [rows] = await pool().execute<RowDataPacket[]>(
      `SELECT ${versionFields} FROM firmware_templates t JOIN firmware_template_versions v
         ON v.template_id=t.id AND v.version=t.published_version
        WHERE t.deleted_at IS NULL AND t.status='published' AND v.valid=1 AND v.ever_published=1 ORDER BY v.name,t.id`,
    );
    return rows.map(asVersion);
  }

  // 内部生成需要单版配置、素材和历史发布标志，禁止将这个返回值直接发给客户端。
  async function getFirmwareVersion(id: number, version: number): Promise<StoredFirmwareVersion | null> {
    checkIds(id, version);
    const [rows] = await pool().execute<RowDataPacket[]>(
      `SELECT ${versionFields},v.ever_published,v.doc_json,v.images_json
        FROM firmware_template_versions v WHERE v.template_id=? AND v.version=?`, [id, version],
    );
    const row = rows[0];
    return row ? {
      ...asVersion(row), hasPublished: Number(row.ever_published) === 1,
      doc: json(row.doc_json), images: json(row.images_json),
    } : null;
  }

  async function saveFirmwareVersion(id: number | null, data: FirmwareVersionData) {
    if (id !== null) checkIds(id);
    checkVersionData(data);
    return transaction(async (conn) => {
      let templateId: number;
      let version: number;
      if (id === null) {
        const [header] = await conn.execute<ResultSetHeader>("INSERT INTO firmware_templates (latest_version) VALUES (0)");
        templateId = header.insertId;
        version = 1;
      } else {
        templateId = id;
        version = Number((await lock(conn, templateId)).latest_version) + 1;
      }
      await conn.execute(
        `INSERT INTO firmware_template_versions
          (template_id,version,name,description,module_name,summary_json,editable_json,doc_json,images_json,
           valid,warnings_json,errors_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [templateId, version, data.name.trim(), data.description.trim(), data.summary.module,
          JSON.stringify(data.summary), JSON.stringify([...new Set(data.editable)]), JSON.stringify(data.doc),
          JSON.stringify(data.images), data.valid && !data.errors.length ? 1 : 0,
          JSON.stringify(data.warnings), JSON.stringify(data.errors)],
      );
      await conn.execute("UPDATE firmware_templates SET latest_version=? WHERE id=?", [version, templateId]);
      return readTemplate(conn, templateId);
    });
  }

  async function publishFirmwareVersion(id: number, version: number) {
    checkIds(id, version);
    return transaction(async (conn) => {
      await lock(conn, id);
      assertReady(await readVersion(conn, id, version));
      await conn.execute("UPDATE firmware_template_versions SET ever_published=1 WHERE template_id=? AND version=?", [id, version]);
      await conn.execute("UPDATE firmware_templates SET status='published',published_version=? WHERE id=?", [version, id]);
      return readTemplate(conn, id);
    });
  }

  async function disableFirmwareTemplate(id: number) {
    checkIds(id);
    return transaction(async (conn) => {
      const current = await lock(conn, id);
      if (current.status !== "published") fail("只能停用已发布的固件模板", 409);
      await conn.execute("UPDATE firmware_templates SET status='disabled' WHERE id=?", [id]);
      return readTemplate(conn, id);
    });
  }

  async function hasActiveBuild(conn: PoolConnection, id: number) {
    const [rows] = await conn.execute<RowDataPacket[]>(
      `SELECT version FROM firmware_template_versions WHERE template_id=?
        AND build_status='running' AND build_deadline>CURRENT_TIMESTAMP LIMIT 1`, [id],
    );
    return rows.length > 0;
  }

  async function deleteFirmwareTemplate(id: number, expectedLatestVersion?: number) {
    checkIds(id);
    if (expectedLatestVersion !== undefined) checkIds(expectedLatestVersion);
    return transaction(async (conn) => {
      const current = await lock(conn, id);
      if (expectedLatestVersion !== undefined && current.latest_version !== expectedLatestVersion)
        fail("模板已有新版本，请刷新列表并重新确认删除", 409);
      if (await hasActiveBuild(conn, id)) fail("此模板正在进行构建测试，请等构建结束后再删除", 409);

      const key = `uploaded:${id}`;
      const [links] = await conn.execute<RowDataPacket[]>(
        `SELECT name FROM product_templates
          WHERE JSON_UNQUOTE(JSON_EXTRACT(hardware_spec_json,'$.firmwareTemplate'))=? ORDER BY id LIMIT 3`, [key],
      );
      if (links.length) fail(`请先在产品模板「${links.map(r => r.name).join("」「")}」中解除或更换固件关联，再删除。`, 409);

      // 历史快照和简报只存版本标识，生成或重试时仍需读取该版本的配置和图片。
      const prefix = key + ":";
      const [refs] = await conn.execute<RowDataPacket[]>(
        `SELECT DISTINCT ref FROM (
           SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(template_snapshot_json,'$.firmwareTemplate')),
                           JSON_UNQUOTE(JSON_EXTRACT(template_snapshot_json,'$.hardwareSpec.firmwareTemplate'))) AS ref
             FROM products WHERE JSON_VALID(template_snapshot_json)
           UNION ALL
           SELECT JSON_UNQUOTE(JSON_EXTRACT(pin_plan_json,'$.template')) AS ref FROM requirement_briefs
         ) AS snapshots WHERE ref LIKE ?`, [prefix + "%"],
      );
      const keep = refs.map(r => Number(r.ref.slice(prefix.length))).filter(n => Number.isSafeInteger(n) && n > 0);
      const exclude = keep.length ? ` AND version NOT IN (${keep.map(() => "?").join(",")})` : "";
      await conn.execute(`DELETE FROM firmware_template_versions WHERE template_id=?${exclude}`, [id, ...keep]);
      if (keep.length) {
        await conn.execute("UPDATE firmware_templates SET status='disabled',published_version=NULL,deleted_at=CURRENT_TIMESTAMP WHERE id=?", [id]);
      } else {
        await conn.execute("DELETE FROM firmware_templates WHERE id=?", [id]);
      }
      return { deleted: true, retainedVersions: keep.length };
    });
  }

  async function validateFirmwareVersion(id: number, version: number, valid: boolean, errors: string[], warnings: string[]) {
    checkIds(id, version);
    await transaction(async (conn) => {
      const current = await lock(conn, id);
      const saved = await readVersion(conn, id, version);
      if (saved.buildStatus === "running") fail("本版本正在构建，请稍后再校验", 409);
      const passed = valid && !errors.length;
      await conn.execute(
        "UPDATE firmware_template_versions SET valid=?,errors_json=?,warnings_json=? WHERE template_id=? AND version=?",
        [passed ? 1 : 0, JSON.stringify(errors), JSON.stringify(warnings), id, version],
      );
      if (!passed && current.published_version === version && current.status === "published")
        await conn.execute("UPDATE firmware_templates SET status='disabled' WHERE id=?", [id]);
    });
  }

  async function beginFirmwareBuild(id: number, version: number) {
    checkIds(id, version);
    return transaction(async (conn) => {
      await lock(conn, id);
      assertReady(await readVersion(conn, id, version));
      if (await hasActiveBuild(conn, id)) fail("此模板已有构建测试正在进行", 409);
      const key = randomUUID();
      // 训练和构建各允许最长两小时，另留上传和队列时间。进程异常退出后无需手动解锁。
      await conn.execute(
        `UPDATE firmware_template_versions SET build_status='running',build_message='正在进行平台构建测试',
            build_job_key=?,build_deadline=DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 6 HOUR)
          WHERE template_id=? AND version=?`, [key, id, version],
      );
      return key;
    });
  }

  async function finishFirmwareBuild(id: number, version: number, jobKey: string, ok: boolean, message: string) {
    checkIds(id, version);
    if (typeof jobKey !== "string" || !jobKey.trim()) fail("缺少构建任务标识");
    // 回调只改自己的未过期任务。旧任务即使迟到，也不能覆盖重试结果。
    const [result] = await pool().execute<ResultSetHeader>(
      `UPDATE firmware_template_versions SET build_status=?,build_message=?,build_job_key=NULL,build_deadline=NULL
       WHERE template_id=? AND version=? AND build_job_key=? AND build_status='running' AND build_deadline>CURRENT_TIMESTAMP`,
      [ok ? "success" : "failed", message.trim().slice(0, 500), id, version, jobKey],
    );
    return result.affectedRows === 1;
  }

  return {
    listFirmwareTemplates, getFirmwareTemplate, getFirmwareVersion, listPublishedFirmwareVersions, withFirmwareLink,
    saveFirmwareVersion, publishFirmwareVersion, disableFirmwareTemplate, deleteFirmwareTemplate, validateFirmwareVersion,
    beginFirmwareBuild, finishFirmwareBuild,
  };
}

export const {
  listFirmwareTemplates, getFirmwareTemplate, getFirmwareVersion, listPublishedFirmwareVersions, withFirmwareLink,
  saveFirmwareVersion, publishFirmwareVersion, disableFirmwareTemplate, deleteFirmwareTemplate, validateFirmwareVersion,
  beginFirmwareBuild, finishFirmwareBuild,
} = createFirmwareTemplateStore(getPool);
