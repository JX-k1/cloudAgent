export type ProductScope = "software" | "hardware" | "both";

export interface ProductTemplateSnapshot {
  id?: number;
  name?: string;
  version?: number;
  scope?: ProductScope;
  referenceMode?: "ai" | "kicad_project";
  productFamily?: string | null;
  moduleChipId?: number | null;
  capabilities?: string[];
  deliverables?: unknown[];
  [key: string]: unknown;
}

export function productTemplateSnapshot(product: {
  template_snapshot_json?: string | null;
} | null | undefined): ProductTemplateSnapshot | null {
  if (!product?.template_snapshot_json) return null;
  try {
    const parsed = JSON.parse(product.template_snapshot_json);
    return parsed && typeof parsed === "object" ? parsed : null;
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
