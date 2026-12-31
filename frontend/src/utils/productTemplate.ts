export type ProductScope = "software" | "hardware" | "both";

export interface ProductTemplateSnapshot {
  id?: number;
  name?: string;
  version?: number;
  scope?: ProductScope;
  referenceMode?: "ai" | "kicad_project";
  productFamily?: string | null;
  hardwareSpec?: Record<string, unknown>;
  firmwareTemplate?: string | null;
  capabilities?: string[];
  deliverables?: unknown[];
  [key: string]: unknown;
}

/** 选择器和高级 JSON 编辑器使用同一份数据，避免保存时互相覆盖。 */
export function templateHardwareSpec(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === "string") {
    if (!raw.trim()) return {};
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown>
    : null;
}

export function withFirmwareTemplate(spec: Record<string, unknown>, id: string) {
  const next = { ...spec };
  if (id) next.firmwareTemplate = id;
  else delete next.firmwareTemplate;
  return next;
}

export function isManagedFirmwareId(id: unknown): id is string {
  return typeof id === "string" && /^uploaded:[1-9]\d{0,9}$/.test(id);
}

export function copyTemplateHardwareSpec(raw: unknown) {
  const spec = templateHardwareSpec(raw) ?? {};
  return withFirmwareTemplate(spec, isManagedFirmwareId(spec.firmwareTemplate) ? spec.firmwareTemplate : "");
}

export function productTemplateSnapshot(product: {
  template_snapshot_json?: string | null;
} | null | undefined): ProductTemplateSnapshot | null {
  if (!product?.template_snapshot_json) return null;
  try {
    const raw = product.template_snapshot_json;
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function productScope(product: {
  template_snapshot_json?: string | null;
  product_scope?: string | null;
} | null | undefined): ProductScope {
  const direct = product?.product_scope;
  if (direct === "software" || direct === "hardware") return direct;
  const scope = productTemplateSnapshot(product)?.scope;
  return scope === "software" || scope === "hardware" ? scope : "both";
}

export function productReferenceMode(product: {
  template_snapshot_json?: string | null;
  reference_mode?: string | null;
} | null | undefined): "ai" | "kicad_project" {
  if (product?.reference_mode === "kicad_project") return "kicad_project";
  const mode = productTemplateSnapshot(product)?.referenceMode;
  return mode === "kicad_project" ? "kicad_project" : "ai";
}
