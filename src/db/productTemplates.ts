import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";
import { withFirmwareLink } from "./firmwareTemplates";
import { deskDogWiringText, dogAssignments, dogTemplate } from "../software/productjson/pinPlan";
import { linkedTemplateId } from "../software/firmwareTemplates/reference";
import { resolvePublishedRef } from "../software/firmwareTemplates/registry";

export interface ProductTemplateRow {
  id: number;
  name: string;
  icon: string;
  tag: string | null;
  category: string | null;
  scope: "software" | "hardware" | "both";
  product_family: string | null;
  capabilities_json: unknown;
  constraints_json: unknown;
  brief_json: unknown;
  hardware_spec_json: unknown;
  deliverables_json: unknown;
  questions_json: unknown;
  difficulty: "beginner" | "intermediate" | "advanced";
  estimated_minutes: number | null;
  version: number;
  status: "draft" | "published" | "deprecated";
  reference_mode: "ai" | "kicad_project";
  usage_count: number;
  product_count: number;
  success_count: number;
  success_by_source_json: unknown;
  description: string | null;
  category_label: string | null;
  cover_url: string | null;
  highlights_json: unknown;
  gallery_json: unknown;
  acceptance_json: unknown;
  faq_json: unknown;
  tags_json: unknown;
  author: string | null;
  published_at: string | null;
  demo_product_id: number | null;
  source_product_id: number | null;
  source_user_id: number | null;
  derived_at: string | null;
  prompt: string;
  sort_order: number;
  enabled: number;
  featured: number;
  created_at: string;
  updated_at: string;
}

export interface ProductTemplateInput {
  name?: string;
  icon?: string;
  tag?: string | null;
  category?: string | null;
  scope?: "software" | "hardware" | "both";
  productFamily?: string | null;
  capabilities?: string[];
  constraints?: Record<string, unknown>;
  brief?: Record<string, unknown>;
  hardwareSpec?: Record<string, unknown>;
  deliverables?: Array<string | Record<string, unknown>>;
  questions?: Array<string | Record<string, unknown>>;
  difficulty?: "beginner" | "intermediate" | "advanced";
  estimatedMinutes?: number | null;
  version?: number;
  status?: "draft" | "published" | "deprecated";
  referenceMode?: "ai" | "kicad_project";
  description?: string | null;
  categoryLabel?: string | null;
  coverUrl?: string | null;
  highlights?: string[];
  gallery?: Array<{ url: string; caption?: string }>;
  acceptance?: string[];
  faq?: Array<{ q: string; a: string }>;
  tags?: string[];
  author?: string | null;
  demoProductId?: number | null;
  sourceProductId?: number | null;
  sourceUserId?: number | null;
  prompt?: string;
  sortOrder?: number;
  enabled?: boolean;
  featured?: boolean;
}

const lightPorts = dogAssignments({ lighting: true, touchKey: false })
  .filter((p) => p.id.startsWith("light"))
  .map((p) => p.port)
  .join("、");

export const AI_DESK_DOG_TEMPLATE = {
  name: "AI 玩具桌宠狗",
  icon: "🐶",
  tag: "AI 玩具 + 桌宠",
  hardwareSpec: {},
  description: `JL-17T 桌宠狗支持语音对话、动态表情、四脚摆动和摇尾巴。${lightPorts} 两路 PWM 同步调节灯光亮度。`,
  prompt: "做一个小巧的 JL-17T AI 玩具桌宠狗，适合桌面摆放。使用 2.0 寸 ST7789 320×240 屏幕显示开心、睡觉、眨眼等动态表情，关闭流式语音对话界面。" +
    "支持麦克风语音识别、喇叭放音和云端大模型对话。" + deskDogWiringText +
    "上电关灯，支持语音开灯、关灯、调亮一点和调暗一点。开灯亮度为 60%，每次调节 20 个百分点。使用 3.7V 小型聚合物锂电池供电。请给出硬件设计、锂电池充放电管理电路、外壳结构设计建议及固件。",
};

const DEFAULT_TEMPLATES: Array<{
  name: string;
  icon: string;
  tag: string;
  description: string;
  prompt: string;
  hardwareSpec?: ProductTemplateInput["hardwareSpec"];
}> = [
  {
    name: "智能温控器",
    icon: "🌡",
    tag: "固件 + 电路",
    description: "温度采集、OLED 显示与继电器控制，适合第一次做完整产品。",
    prompt:
      "做一个桌面智能温控器：STM32F103 采集 DS18B20 温度，OLED 显示当前温度和设定值，继电器控制加热器，支持按键设定目标温度。请给出固件和配套电路。",
  },
  {
    name: "环境监测节点",
    icon: "📡",
    tag: "联网 + 传感",
    description: "温湿度采集、Wi-Fi 上报与低功耗设计，适合物联网场景。",
    prompt:
      "设计一个 Wi-Fi 环境监测节点：ESP32 采集温湿度和光照，定期上报到 MQTT，支持 OTA 升级，使用锂电池供电。请给出固件、电路和供电方案。",
  },
  {
    name: "电机驱动板",
    icon: "⚙️",
    tag: "驱动 + 保护",
    description: "三相驱动、电流采样与保护逻辑，软硬件协同调试。",
    prompt:
      "设计一块三相电机驱动板：使用 DRV8313 驱动无刷电机，主控 ESP32-S3，支持 PWM 调速、电流采样和过流保护，并生成对应的测试固件。",
  },
  {
    name: "AI 玩具机械狗",
    icon: "🐕",
    tag: "AI 玩具 + 机械",
    description:
      "ESP32-S3 四足机械狗：12 路舵机、IMU 姿态、超声避障和手机遥控，适合做 AI 玩具原型。",
    prompt:
      "做一个 ESP32-S3 的 AI 玩具机械狗：四条腿各 3 个舵机（共 12 路 PWM），MPU6050 做姿态平衡，超声波避障，OLED 表情眼睛，支持 Wi-Fi/蓝牙手机遥控和预设动作（坐下、握手、前进、转向）。使用 2 节 18650 或锂电池供电。请给出固件、舵机驱动与电源电路方案，以及结构件和步态设计建议。",
  },
  {
    name: "USB 电源板",
    icon: "🔌",
    tag: "电源 + PCB",
    description: "USB-C 输入、多路稳压与保护，快速验证硬件设计流程。",
    prompt:
      "设计一块 USB-C 供电的多路电源板：5V 输入，输出 3.3V 和 1.8V，带过流保护和电源指示灯，板框 40x30mm，双层板。",
  },
  AI_DESK_DOG_TEMPLATE,
];

const AI_DOG_TEMPLATE = DEFAULT_TEMPLATES.find(
  (template) => template.name === "AI 玩具机械狗",
)!;

function normalizeName(value: unknown, required = false): string {
  const name = String(value ?? "").trim().slice(0, 120);
  if (required && !name) throw new Error("模板名称不能为空");
  return name;
}

function normalizeIcon(value: unknown): string {
  return String(value ?? "").trim().slice(0, 20) || "📦";
}

function normalizeTag(value: unknown): string | null {
  const tag = String(value ?? "").trim().slice(0, 60);
  return tag || null;
}

function normalizeDescription(value: unknown): string | null {
  const description = String(value ?? "").trim().slice(0, 500);
  return description || null;
}

function normalizeStringList(
  value: unknown,
  max = 20,
  maxLen = 200,
): string[] {
  return normalizeJsonArray(value)
    .map((item) => String(item ?? "").trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, max);
}

function normalizeGallery(
  value: unknown,
): Array<{ url: string; caption: string }> {
  return normalizeJsonArray(value)
    .map((item) => {
      if (typeof item === "string") {
        return { url: item.trim().slice(0, 500), caption: "" };
      }
      const record = (item || {}) as Record<string, unknown>;
      return {
        url: String(record.url ?? "").trim().slice(0, 500),
        caption: String(record.caption ?? "").trim().slice(0, 120),
      };
    })
    .filter((item) => item.url)
    .slice(0, 8);
}

function normalizeFaq(value: unknown): Array<{ q: string; a: string }> {
  return normalizeJsonArray(value)
    .map((item) => {
      const record = (item || {}) as Record<string, unknown>;
      return {
        q: String(record.q ?? record.question ?? "").trim().slice(0, 200),
        a: String(record.a ?? record.answer ?? "").trim().slice(0, 1000),
      };
    })
    .filter((item) => item.q && item.a)
    .slice(0, 10);
}

function normalizePrompt(value: unknown, required = false): string {
  const prompt = String(value ?? "").trim().slice(0, 10000);
  if (required && !prompt) throw new Error("模板需求描述不能为空");
  return prompt;
}

function normalizeSortOrder(value: unknown): number {
  const order = Number(value);
  return Number.isFinite(order) ? Math.trunc(order) : 0;
}

function normalizeScope(value: unknown): "software" | "hardware" | "both" {
  return value === "software" || value === "hardware" ? value : "both";
}

function normalizeDifficulty(value: unknown): "beginner" | "intermediate" | "advanced" {
  return value === "intermediate" || value === "advanced" ? value : "beginner";
}

function normalizeStatus(value: unknown): "draft" | "published" | "deprecated" {
  return value === "draft" || value === "deprecated" ? value : "published";
}

function normalizeReferenceMode(value: unknown): "ai" | "kicad_project" {
  return value === "kicad_project" ? "kicad_project" : "ai";
}

function normalizeVersion(value: unknown): number {
  const version = Number(value);
  return Number.isFinite(version) && version > 0 ? Math.trunc(version) : 1;
}

function normalizeOptionalInt(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.trunc(number) : null;
}

function normalizeJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return {};
}

/** 固件关联必须由管理员明确选择。空值解除关联，其余硬件字段照原样保存。 */
export function normalizeTemplateHardwareSpec(value: unknown) {
  const spec = { ...normalizeJsonObject(value) };
  const id = spec.firmwareTemplate;
  if (id == null || id === "") delete spec.firmwareTemplate;
  else if (!linkedTemplateId(id) && id !== dogTemplate) {
    throw new Error("不支持该固件模板，请重新选择或取消关联");
  }
  return spec;
}

async function checkedHardwareSpec(value: unknown, existingId?: number) {
  const spec = normalizeTemplateHardwareSpec(value);
  // 旧关联只允许原记录继续保留，不作为新建、导入或重新关联的候选项。
  if (spec.firmwareTemplate === dogTemplate) {
    const existing = existingId && await getProductTemplateById(existingId);
    if (!existing || normalizeJsonObject(existing.hardware_spec_json).firmwareTemplate !== dogTemplate)
      throw new Error("请从已发布的固件模板中选择，或选择不关联");
  }
  if (linkedTemplateId(spec.firmwareTemplate)) await resolvePublishedRef(spec.firmwareTemplate);
  return spec;
}

function normalizeJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // ignore invalid JSON
    }
  }
  return [];
}

function serialize(value: unknown): string {
  try {
    return JSON.stringify(value ?? null);
  } catch {
    return "null";
  }
}

export async function listProductTemplates(): Promise<ProductTemplateRow[]> {
  const [rows] = await getPool().execute(
    `SELECT t.* FROM product_templates t
      WHERE t.enabled = 1 AND t.status = 'published'
      ORDER BY t.sort_order ASC, t.id ASC`,
  );
  return rows as ProductTemplateRow[];
}

export async function listAllProductTemplates(): Promise<ProductTemplateRow[]> {
  const [rows] = await getPool().execute(
    `SELECT t.* FROM product_templates t
      ORDER BY t.sort_order ASC, t.id ASC`,
  );
  return rows as ProductTemplateRow[];
}

export async function getProductTemplateById(
  id: number,
): Promise<ProductTemplateRow | null> {
  const [rows] = await getPool().execute(
    `SELECT t.* FROM product_templates t WHERE t.id = ?`,
    [id],
  );
  return (rows as ProductTemplateRow[])[0] || null;
}

/** 前台可见的模板：启用且已发布 */
export async function getPublishedProductTemplate(
  id: number,
): Promise<ProductTemplateRow | null> {
  const [rows] = await getPool().execute(
    `SELECT t.* FROM product_templates t
      WHERE t.id = ? AND t.enabled = 1 AND t.status = 'published' LIMIT 1`,
    [id],
  );
  return (rows as ProductTemplateRow[])[0] || null;
}

export async function createProductTemplate(
  input: ProductTemplateInput,
): Promise<ProductTemplateRow> {
  const name = normalizeName(input.name, true);
  const prompt = normalizePrompt(input.prompt, true);
  const status = normalizeStatus(input.status);
  const sourceProductId =
    input.sourceProductId == null ? null : Number(input.sourceProductId);
  const sourceUserId =
    input.sourceUserId == null ? null : Number(input.sourceUserId);

  const hardware = await checkedHardwareSpec(input.hardwareSpec);
  const [result] = await withFirmwareLink(linkedTemplateId(hardware.firmwareTemplate), conn => conn.execute<ResultSetHeader>(
    `INSERT INTO product_templates
       (name, icon, tag, category, category_label, scope, product_family,
        capabilities_json, constraints_json, brief_json, hardware_spec_json,
        deliverables_json, questions_json, difficulty, estimated_minutes,
        version, status, reference_mode, description, cover_url, highlights_json,
        gallery_json, acceptance_json, faq_json, tags_json, author, published_at,
        demo_product_id, source_product_id, source_user_id, derived_at,
        prompt, sort_order, enabled, featured)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      name,
      normalizeIcon(input.icon),
      normalizeTag(input.tag),
      String(input.category ?? "").trim().slice(0, 60) || null,
      String(input.categoryLabel ?? "").trim().slice(0, 60) || null,
      normalizeScope(input.scope),
      String(input.productFamily ?? "").trim().slice(0, 80) || null,
      serialize(normalizeJsonArray(input.capabilities)),
      serialize(normalizeJsonObject(input.constraints)),
      serialize(normalizeJsonObject(input.brief)),
      serialize(hardware),
      serialize(normalizeJsonArray(input.deliverables)),
      serialize(normalizeJsonArray(input.questions)),
      normalizeDifficulty(input.difficulty),
      normalizeOptionalInt(input.estimatedMinutes),
      normalizeVersion(input.version),
      status,
      normalizeReferenceMode(input.referenceMode),
      normalizeDescription(input.description),
      String(input.coverUrl ?? "").trim().slice(0, 500) || null,
      serialize(normalizeStringList(input.highlights, 3, 80)),
      serialize(normalizeGallery(input.gallery)),
      serialize(normalizeStringList(input.acceptance, 10, 300)),
      serialize(normalizeFaq(input.faq)),
      serialize(normalizeStringList(input.tags, 10, 40)),
      String(input.author ?? "").trim().slice(0, 60) || null,
      status === "published" ? new Date() : null,
      normalizeOptionalInt(input.demoProductId),
      sourceProductId,
      sourceUserId,
      sourceProductId ? new Date() : null,
      prompt,
      normalizeSortOrder(input.sortOrder),
      input.enabled === false ? 0 : 1,
      input.featured === false ? 0 : 1,
    ],
  ));
  return (await getProductTemplateById(result.insertId))!;
}

export async function updateProductTemplate(
  id: number,
  input: ProductTemplateInput,
): Promise<boolean> {
  const sets: string[] = [];
  const params: Array<string | number | null> = [];
  let firmwareId: number | null = null;

  if (input.name !== undefined) {
    sets.push("name = ?");
    params.push(normalizeName(input.name, true));
  }
  if (input.icon !== undefined) {
    sets.push("icon = ?");
    params.push(normalizeIcon(input.icon));
  }
  if (input.tag !== undefined) {
    sets.push("tag = ?");
    params.push(normalizeTag(input.tag));
  }
  if (input.category !== undefined) {
    sets.push("category = ?");
    params.push(String(input.category ?? "").trim().slice(0, 60) || null);
  }
  if (input.scope !== undefined) {
    sets.push("scope = ?");
    params.push(normalizeScope(input.scope));
  }
  if (input.productFamily !== undefined) {
    sets.push("product_family = ?");
    params.push(String(input.productFamily ?? "").trim().slice(0, 80) || null);
  }
  if (input.capabilities !== undefined) {
    sets.push("capabilities_json = ?");
    params.push(serialize(normalizeJsonArray(input.capabilities)));
  }
  if (input.constraints !== undefined) {
    sets.push("constraints_json = ?");
    params.push(serialize(normalizeJsonObject(input.constraints)));
  }
  if (input.brief !== undefined) {
    sets.push("brief_json = ?");
    params.push(serialize(normalizeJsonObject(input.brief)));
  }
  if (input.hardwareSpec !== undefined) {
    const hardware = await checkedHardwareSpec(input.hardwareSpec, id);
    firmwareId = linkedTemplateId(hardware.firmwareTemplate);
    sets.push("hardware_spec_json = ?");
    params.push(serialize(hardware));
  }
  if (input.deliverables !== undefined) {
    sets.push("deliverables_json = ?");
    params.push(serialize(normalizeJsonArray(input.deliverables)));
  }
  if (input.questions !== undefined) {
    sets.push("questions_json = ?");
    params.push(serialize(normalizeJsonArray(input.questions)));
  }
  if (input.difficulty !== undefined) {
    sets.push("difficulty = ?");
    params.push(normalizeDifficulty(input.difficulty));
  }
  if (input.estimatedMinutes !== undefined) {
    sets.push("estimated_minutes = ?");
    params.push(normalizeOptionalInt(input.estimatedMinutes));
  }
  if (input.version !== undefined) {
    sets.push("version = ?");
    params.push(normalizeVersion(input.version));
  }
  if (input.status !== undefined) {
    const status = normalizeStatus(input.status);
    sets.push("status = ?");
    params.push(status);
    if (status === "published") {
      sets.push("published_at = COALESCE(published_at, CURRENT_TIMESTAMP)");
    }
  }
  if (input.referenceMode !== undefined) {
    sets.push("reference_mode = ?");
    params.push(normalizeReferenceMode(input.referenceMode));
  }
  if (input.description !== undefined) {
    sets.push("description = ?");
    params.push(normalizeDescription(input.description));
  }
  if (input.categoryLabel !== undefined) {
    sets.push("category_label = ?");
    params.push(String(input.categoryLabel ?? "").trim().slice(0, 60) || null);
  }
  if (input.coverUrl !== undefined) {
    sets.push("cover_url = ?");
    params.push(String(input.coverUrl ?? "").trim().slice(0, 500) || null);
  }
  if (input.highlights !== undefined) {
    sets.push("highlights_json = ?");
    params.push(serialize(normalizeStringList(input.highlights, 3, 80)));
  }
  if (input.gallery !== undefined) {
    sets.push("gallery_json = ?");
    params.push(serialize(normalizeGallery(input.gallery)));
  }
  if (input.acceptance !== undefined) {
    sets.push("acceptance_json = ?");
    params.push(serialize(normalizeStringList(input.acceptance, 10, 300)));
  }
  if (input.faq !== undefined) {
    sets.push("faq_json = ?");
    params.push(serialize(normalizeFaq(input.faq)));
  }
  if (input.tags !== undefined) {
    sets.push("tags_json = ?");
    params.push(serialize(normalizeStringList(input.tags, 10, 40)));
  }
  if (input.author !== undefined) {
    sets.push("author = ?");
    params.push(String(input.author ?? "").trim().slice(0, 60) || null);
  }
  if (input.demoProductId !== undefined) {
    sets.push("demo_product_id = ?");
    params.push(normalizeOptionalInt(input.demoProductId));
  }
  if (input.prompt !== undefined) {
    sets.push("prompt = ?");
    params.push(normalizePrompt(input.prompt, true));
  }
  if (input.sortOrder !== undefined) {
    sets.push("sort_order = ?");
    params.push(normalizeSortOrder(input.sortOrder));
  }
  if (input.enabled !== undefined) {
    sets.push("enabled = ?");
    params.push(input.enabled ? 1 : 0);
  }
  if (input.featured !== undefined) {
    sets.push("featured = ?");
    params.push(input.featured ? 1 : 0);
  }

  if (sets.length === 0) return true;
  params.push(id);
  const [result] = await withFirmwareLink(firmwareId, conn => conn.execute<ResultSetHeader>(
    `UPDATE product_templates SET ${sets.join(", ")} WHERE id = ?`,
    params,
  ));
  return result.affectedRows > 0;
}

export async function deleteProductTemplate(id: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM product_templates WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}

export function buildProductTemplateSnapshot(template: ProductTemplateRow) {
  const hardwareSpec = normalizeJsonObject(template.hardware_spec_json);
  // null 表示创建产品时明确没有关联。旧快照没有这个字段。
  const firmwareTemplate = linkedTemplateId(hardwareSpec.firmwareTemplate) ? String(hardwareSpec.firmwareTemplate)
    : hardwareSpec.firmwareTemplate === dogTemplate ? dogTemplate : null;
  return {
    id: template.id,
    name: template.name,
    version: template.version,
    scope: template.scope,
    referenceMode: template.reference_mode,
    category: template.category,
    categoryLabel: template.category_label,
    productFamily: template.product_family,
    capabilities: normalizeJsonArray(template.capabilities_json),
    constraints: normalizeJsonObject(template.constraints_json),
    brief: normalizeJsonObject(template.brief_json),
    hardwareSpec,
    firmwareTemplate,
    deliverables: normalizeJsonArray(template.deliverables_json),
    questions: normalizeJsonArray(template.questions_json),
    prompt: template.prompt,
    description: template.description,
    coverUrl: template.cover_url,
    highlights: normalizeStringList(template.highlights_json, 3, 80),
    acceptance: normalizeStringList(template.acceptance_json, 10, 300),
    tags: normalizeStringList(template.tags_json, 10, 40),
    difficulty: template.difficulty,
    estimatedMinutes: template.estimated_minutes,
    capturedAt: new Date().toISOString(),
  };
}

export async function recordProductTemplateUse(
  templateId: number,
  productId?: number | null,
): Promise<void> {
  await getPool().execute(
    `UPDATE product_templates
        SET usage_count = usage_count + 1,
            product_count = product_count + 1
      WHERE id = ?`,
    [templateId],
  );
  await recordProductTemplateEvent(templateId, productId ?? null, "product");
}

function safeSource(source: string): string {
  return String(source || "event")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 30);
}

export async function recordProductTemplateEvent(
  templateId: number,
  productId: number | null,
  source: string,
): Promise<void> {
  const cleanSource = safeSource(source);
  await getPool().execute(
    `INSERT INTO product_template_events (template_id, product_id, source)
     VALUES (?, ?, ?)`,
    [templateId, productId, cleanSource],
  );
  const path = `$."${cleanSource}"`;
  await getPool().execute(
    `UPDATE product_templates
        SET success_by_source_json = JSON_SET(
          COALESCE(success_by_source_json, JSON_OBJECT()),
          ?,
          COALESCE(JSON_EXTRACT(success_by_source_json, ?), 0) + 1
        )
      WHERE id = ?`,
    [path, path, templateId],
  );
}

export async function recordProductTemplateSuccess(
  templateId: number,
  source = "hardware",
  productId?: number | null,
): Promise<void> {
  if (source === "hardware") {
    await getPool().execute(
      "UPDATE product_templates SET success_count = success_count + 1 WHERE id = ?",
      [templateId],
    );
  }
  await recordProductTemplateEvent(templateId, productId ?? null, source);
}

export async function recordProductTemplateVersion(
  template: ProductTemplateRow,
): Promise<void> {
  await getPool().execute(
    `INSERT INTO product_template_versions (template_id, version, snapshot_json)
     VALUES (?, ?, ?)`,
    [template.id, template.version, JSON.stringify(buildProductTemplateSnapshot(template))],
  );
}

export async function listProductTemplateVersions(templateId: number): Promise<
  Array<{ id: number; template_id: number; version: number; snapshot_json: string; created_at: string }>
> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT id, template_id, version, snapshot_json, created_at
       FROM product_template_versions
      WHERE template_id = ?
      ORDER BY id DESC
      LIMIT 50`,
    [templateId],
  );
  return rows as any;
}

export async function getProductTemplateTrend(
  templateId: number,
  days = 14,
): Promise<Array<{ day: string; source: string; count: number }>> {
  const [rows] = await getPool().execute<RowDataPacket[]>(
    `SELECT DATE(created_at) AS day, source, COUNT(*) AS count
       FROM product_template_events
      WHERE template_id = ? AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
      GROUP BY DATE(created_at), source
      ORDER BY day ASC`,
    [templateId, Math.max(1, Math.min(90, days))],
  );
  return (rows as any[]).map((row) => ({
    day: String(row.day).slice(0, 10),
    source: String(row.source),
    count: Number(row.count || 0),
  }));
}

/**
 * 首次启动时写入默认模板。
 * 使用 meta 标记避免管理员删除全部模板后，下次启动又被重新灌入。
 * id=2 用于后续新增的内置模板（例如 AI 玩具机械狗）只补一次。
 */
export async function ensureProductTemplates(): Promise<void> {
  const [metaRows] = await getPool().execute(
    "SELECT seeded FROM product_templates_meta WHERE id = 1",
  );
  const meta = (metaRows as Array<{ seeded: number }>)[0];
  if (!meta?.seeded) {
    const [countRows] = await getPool().execute(
      "SELECT COUNT(*) AS cnt FROM product_templates",
    );
    const count = Number((countRows as Array<{ cnt: number }>)[0]?.cnt || 0);

    if (count === 0) {
      for (let index = 0; index < DEFAULT_TEMPLATES.length; index++) {
        const template = DEFAULT_TEMPLATES[index];
        await insertTemplate(template, index * 10);
      }
    }

    await getPool().execute(
      `INSERT INTO product_templates_meta (id, seeded)
       VALUES (1, 1)
       ON DUPLICATE KEY UPDATE seeded = 1`,
    );
  }

  await ensureFeaturedTemplates();
}

async function insertTemplate(
  template: (typeof DEFAULT_TEMPLATES)[number],
  sortOrder: number,
): Promise<void> {
  await getPool().execute(
    `INSERT INTO product_templates
       (name, icon, tag, description, prompt, hardware_spec_json, sort_order, enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    [
      template.name,
      template.icon,
      template.tag,
      template.description,
      template.prompt,
      template.hardwareSpec ? serialize(normalizeTemplateHardwareSpec(template.hardwareSpec)) : null,
      sortOrder,
    ],
  );
}

async function ensureFeaturedTemplates(): Promise<void> {
  const [featureRows] = await getPool().execute(
    "SELECT seeded FROM product_templates_meta WHERE id = 2",
  );
  if ((featureRows as Array<{ seeded: number }>)[0]?.seeded) return;

  const [existingRows] = await getPool().execute(
    "SELECT id FROM product_templates WHERE name = ? LIMIT 1",
    [AI_DOG_TEMPLATE.name],
  );
  if ((existingRows as Array<{ id: number }>).length === 0) {
    const [maxRows] = await getPool().execute(
      "SELECT COALESCE(MAX(sort_order), -10) AS max_sort FROM product_templates",
    );
    const maxSort = Number(
      (maxRows as Array<{ max_sort: number }>)[0]?.max_sort ?? -10,
    );
    await insertTemplate(AI_DOG_TEMPLATE, maxSort + 10);
  }

  await getPool().execute(
    `INSERT INTO product_templates_meta (id, seeded)
     VALUES (2, 1)
     ON DUPLICATE KEY UPDATE seeded = 1`,
  );
}
