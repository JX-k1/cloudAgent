import { http } from "./client";
import { isManagedFirmwareId } from "@/utils/productTemplate";
import type { ProductTemplate } from "@/types";

export interface FirmwareTemplateOption {
  id: string;
  label: string;
  wiring: string;
}

export async function listFirmwareTemplateOptions(): Promise<FirmwareTemplateOption[]> {
  const { data } = await http.get<FirmwareTemplateOption[]>("/product-templates/firmware-options");
  // 兼容尚未重启的旧服务，选择器只接受管理库中可关联的模板 ID。
  return data.filter((item) => isManagedFirmwareId(item.id));
}

export interface ProductTemplateInput {
  name?: string;
  icon?: string;
  tag?: string | null;
  category?: string | null;
  categoryLabel?: string | null;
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
  coverUrl?: string | null;
  highlights?: string[];
  gallery?: Array<{ url: string; caption?: string }>;
  acceptance?: string[];
  faq?: Array<{ q: string; a: string }>;
  tags?: string[];
  author?: string | null;
  demoProductId?: number | null;
  prompt?: string;
  sortOrder?: number;
  enabled?: boolean;
  featured?: boolean;
}

export interface TemplateCheck {
  key: string;
  label: string;
  level: "blocking" | "warning";
  passed: boolean;
  hint?: string;
}

export interface TemplateEligibility {
  eligible: boolean;
  checks: Array<{ key: string; label: string; passed: boolean; detail?: string }>;
}

export interface TemplateSourceInfo {
  id: number;
  name: string;
  version: number;
  status: string;
}

export interface TemplateDemoDesign {
  projectName: string;
  revision: number | null;
  pcb: string | null;
  schematic: string | null;
  parts: number | null;
  drcErrors: number | null;
  board: {
    widthMm: number | null;
    heightMm: number | null;
    layers: number | null;
  } | null;
}

export interface TemplateDemoSoftwareArtifact {
  kind: string;
  label: string;
  filename: string;
  sizeBytes: number | null;
  taskName: string;
  createdAt: string;
  downloadUrl: string;
}

export interface TemplateDemoHardwareArtifact {
  id: number;
  type: string;
  label: string;
  filename: string;
  sizeBytes: number | null;
  projectName: string;
  revision: number | null;
  downloadUrl: string;
}

export interface TemplateDemo {
  productId: number;
  name: string;
  designs: TemplateDemoDesign[];
  firmwareCount: number;
  softwareTotal?: number;
  hardwareTotal?: number;
  software?: TemplateDemoSoftwareArtifact[];
  hardware?: TemplateDemoHardwareArtifact[];
}

export interface TemplateDraftResult {
  draft: ProductTemplateInput;
  checks: TemplateCheck[];
  warnings: string[];
  model?: string;
  eligibility?: TemplateEligibility;
  sourceTemplate?: TemplateSourceInfo | null;
} 

/** 首页展示：仅启用的模板，访客可读 */
export async function listProductTemplates(): Promise<ProductTemplate[]> {
  const { data } = await http.get<ProductTemplate[]>("/product-templates");
  return data;
}

export async function listAllProductTemplates(): Promise<ProductTemplate[]> {
  const { data } = await http.get<ProductTemplate[]>("/product-templates/all");
  return data;
}

export async function createProductTemplate(
  input: ProductTemplateInput,
): Promise<ProductTemplate> {
  const { data } = await http.post<ProductTemplate>("/product-templates", input);
  return data;
}

export async function updateProductTemplate(
  id: number,
  input: ProductTemplateInput,
): Promise<ProductTemplate> {
  const { data } = await http.put<ProductTemplate>(
    `/product-templates/${id}`,
    input,
  );
  return data;
}

export async function deleteProductTemplate(id: number): Promise<void> {
  await http.delete(`/product-templates/${id}`);
}

/** 上传模板封面图 / 样例图（前端压缩后的 data URL），返回可写入 coverUrl / gallery 的地址 */
export async function uploadTemplateImage(dataUrl: string): Promise<string> {
  const { data } = await http.post<{ url: string }>("/product-templates/media", {
    dataUrl,
  });
  return data.url;
}

export async function createTemplateFromProduct(productId: number): Promise<ProductTemplate> {
  const { data } = await http.post<ProductTemplate>(
    `/product-templates/from-product/${productId}`,
  );
  return data;
}

export async function dryRunProductTemplate(templateId: number): Promise<{
  template: ProductTemplate;
  snapshot: Record<string, unknown>;
  productPreview: {
    name: string;
    brief: string;
    productFamily: string | null;
    scope: string;
  };
  warnings: string[];
}> {
  const { data } = await http.post(`/product-templates/${templateId}/dry-run`);
  return data;
}

export async function listProductTemplateVersions(templateId: number): Promise<
  Array<{
    id: number;
    template_id: number;
    version: number;
    snapshot_json: string;
    created_at: string;
  }>
> {
  const { data } = await http.get(`/product-templates/${templateId}/versions`);
  return data;
}

export async function getProductTemplateTrend(
  templateId: number,
  days = 14,
): Promise<Array<{ day: string; source: string; count: number }>> {
  const { data } = await http.get(`/product-templates/${templateId}/trend`, {
    params: { days },
  });
  return data;
}

/** 前台模板详情（仅已发布），附相关模板与示例产物 */
export async function getProductTemplate(
  id: number,
): Promise<{ template: ProductTemplate; related: ProductTemplate[]; demo: TemplateDemo | null }> {
  const { data } = await http.get<{
    template: ProductTemplate;
    related: ProductTemplate[];
    demo: TemplateDemo | null;
  }>(`/product-templates/${id}`);
  return data;
}

/** AI 一句话生成模板草案（管理员） */
export async function generateTemplateDraft(
  idea: string,
): Promise<TemplateDraftResult> {
  const { data } = await http.post<TemplateDraftResult>(
    "/product-templates/generate",
    { idea },
    { timeout: 120000 },
  );
  return data;
}

/** 从产品提炼模板草案与门禁结果（管理员，不落库） */
export async function previewTemplateFromProduct(
  productId: number,
): Promise<TemplateDraftResult> {
  const { data } = await http.post<TemplateDraftResult>(
    `/product-templates/from-product/${productId}/preview`,
    {},
    { timeout: 60000 },
  );
  return data;
}

/** 导出模板 JSON（管理员） */
export async function exportProductTemplate(id: number): Promise<Blob> {
  const { data } = await http.get(`/product-templates/${id}/export`, {
    responseType: "blob",
  });
  return data as Blob;
}

/** 导入模板 JSON（管理员，落库为草稿） */
export async function importProductTemplate(
  template: unknown,
): Promise<ProductTemplate> {
  const { data } = await http.post<{ template: ProductTemplate }>(
    "/product-templates/import",
    { template },
  );
  return data.template;
}

/** 从产品回写原模板（产品必须由模板创建） */
export async function updateTemplateFromProduct(
  productId: number,
): Promise<ProductTemplate> {
  const { data } = await http.post<{ mode: string; template: ProductTemplate }>(
    `/product-templates/from-product/${productId}`,
    { mode: "update" },
    { timeout: 60000 },
  );
  return data.template;
}
