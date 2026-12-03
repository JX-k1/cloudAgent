import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

export interface ProductDesignMetrics {
  parts: number | null;
  ercErrors: number | null;
  ercWarnings: number | null;
  drcErrors: number | null;
  drcWarnings: number | null;
  unconnected: number | null;
  gerberFiles: number | null;
}

export interface ProductDesignBoard {
  widthMm: number | null;
  heightMm: number | null;
  layers: number | null;
}

export interface ProductDesignFiles {
  schematic: string | null;
  pcb: string | null;
  project: string | null;
  gerber: string | null;
  netlist: string | null;
  erc: string | null;
  drc: string | null;
}

export interface ProductDesignArtifact {
  id: number;
  type: string;
  filename: string;
  size: number;
}

export interface ProductDesign {
  projectId: number;
  projectName: string;
  projectStatus: string;
  designId: number | null;
  revision: number | null;
  designStatus: string | null;
  designKind: string | null;
  description: string | null;
  componentCount: number | null;
  board: ProductDesignBoard | null;
  metrics: ProductDesignMetrics | null;
  files: ProductDesignFiles | null;
  artifacts: ProductDesignArtifact[];
  updatedAt: string;
}

function parseObject(value: unknown): Record<string, any> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, any>;
  }
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, any>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}

function toNumberOrNull(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function pickMetrics(spec: Record<string, any> | null): ProductDesignMetrics | null {
  const metrics = spec?.metrics;
  if (!metrics || typeof metrics !== "object") return null;
  return {
    parts: toNumberOrNull(metrics.parts),
    ercErrors: toNumberOrNull(metrics.ercErrors),
    ercWarnings: toNumberOrNull(metrics.ercWarnings),
    drcErrors: toNumberOrNull(metrics.drcErrors),
    drcWarnings: toNumberOrNull(metrics.drcWarnings),
    unconnected: toNumberOrNull(metrics.unconnected),
    gerberFiles: toNumberOrNull(metrics.gerberFiles),
  };
}

function pickBoard(spec: Record<string, any> | null): ProductDesignBoard | null {
  const summaryBoard = spec?.summary?.board;
  const metricsBoard = spec?.metrics?.board;
  const source =
    summaryBoard && typeof summaryBoard === "object" ? summaryBoard : metricsBoard;
  if (!source || typeof source !== "object") return null;
  return {
    widthMm: toNumberOrNull(source.widthMm ?? source.width),
    heightMm: toNumberOrNull(source.heightMm ?? source.height),
    layers: toNumberOrNull(source.layers),
  };
}

function pickFiles(
  spec: Record<string, any> | null,
  kicadFiles: Record<string, any> | null,
): ProductDesignFiles | null {
  const source = spec?.files || kicadFiles;
  if (!source || typeof source !== "object") return null;
  const pick = (key: string): string | null => {
    const value = source[key];
    return typeof value === "string" && value ? value : null;
  };
  const files: ProductDesignFiles = {
    schematic: pick("schematic"),
    pcb: pick("pcb"),
    project: pick("project"),
    gerber: pick("gerber"),
    netlist: pick("netlist"),
    erc: pick("erc"),
    drc: pick("drc"),
  };
  return Object.values(files).some(Boolean) ? files : null;
}

/**
 * 产品页「成果预览」用：每个硬件项目取当前版本的设计、指标与交付文件。
 * 只读聚合，不包含完整 circuit/spec，避免首屏 payload 过大。
 */
export async function listProductDesigns(
  userId: number,
  productId: number,
): Promise<ProductDesign[]> {
  const [rows] = (await getPool().execute(
    `SELECT p.id AS project_id, p.name AS project_name, p.status AS project_status,
            p.updated_at AS project_updated_at,
            d.id AS design_id, d.revision, d.status AS design_status,
            d.design_kind, d.description, d.component_count,
            d.spec_json, d.kicad_files_json, d.created_at AS design_created_at
       FROM hardware_projects p
       LEFT JOIN hardware_designs d ON d.id = p.current_design_id
      WHERE p.user_id = ? AND p.product_id = ?
      ORDER BY p.updated_at DESC, p.id DESC`,
    [userId, productId],
  )) as any;

  const designIds = (rows as RowDataPacket[])
    .map((row) => Number(row.design_id))
    .filter((id) => Number.isFinite(id) && id > 0);

  const artifactsByDesign = new Map<number, ProductDesignArtifact[]>();
  if (designIds.length) {
    const placeholders = designIds.map(() => "?").join(", ");
    const [artifactRows] = (await getPool().execute(
      `SELECT id, design_id, type, filename, size
         FROM hardware_artifacts
        WHERE design_id IN (${placeholders})
        ORDER BY id ASC`,
      designIds,
    )) as any;
    for (const row of artifactRows as RowDataPacket[]) {
      const designId = Number(row.design_id);
      const list = artifactsByDesign.get(designId) || [];
      list.push({
        id: Number(row.id),
        type: String(row.type || ""),
        filename: String(row.filename || ""),
        size: Number(row.size || 0),
      });
      artifactsByDesign.set(designId, list);
    }
  }

  return (rows as RowDataPacket[]).map((row) => {
    const designId = row.design_id == null ? null : Number(row.design_id);
    const spec = parseObject(row.spec_json);
    const kicadFiles = parseObject(row.kicad_files_json);
    return {
      projectId: Number(row.project_id),
      projectName: String(row.project_name || "硬件设计"),
      projectStatus: String(row.project_status || "draft"),
      designId,
      revision: row.revision == null ? null : Number(row.revision),
      designStatus: row.design_status ? String(row.design_status) : null,
      designKind: row.design_kind ? String(row.design_kind) : null,
      description: row.description ? String(row.description) : null,
      componentCount:
        row.component_count == null ? null : Number(row.component_count),
      board: pickBoard(spec),
      metrics: pickMetrics(spec),
      files: pickFiles(spec, kicadFiles),
      artifacts: designId ? artifactsByDesign.get(designId) || [] : [],
      updatedAt: String(row.design_created_at || row.project_updated_at || ""),
    } satisfies ProductDesign;
  });
}
