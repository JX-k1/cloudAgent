import { http } from "./client";

export interface HardwareSpecPart {
  id: number;
  kind: string;
  name: string;
  lib_id: string;
  footprint: string;
  description: string | null;
  keywords: string | null;
  /** 内部已集成/应用说明：硬件生成时注入，避免对模组内部已有功能重复设计 */
  integration: string | null;
  pins_json: unknown;
  source: string;
  source_ref: string | null;
  source_version: string | null;
  license: string | null;
  catalog_version: string | null;
  enabled: number;
  priority: number;
  sort_order: number;
  verified_at: string | null;
  verify_status: string;
  verify_error: string | null;
  verify_metrics_json: unknown;
  created_at: string;
  updated_at: string;
}

export interface HardwareSpecImportResult {
  inserted: number;
  updated: number;
  skipped: number;
  enabled: boolean;
  catalogVersion: string | null;
}

export interface HardwareSpecPartStatus {
  enabled?: "enabled" | "disabled";
  verified?: "verified" | "failed" | "unverified";
}

export async function listHardwareSpecParts(params: {
  page?: number;
  pageSize?: number;
  keyword?: string;
  enabled?: boolean;
  status?: "enabled" | "disabled" | "verified" | "failed" | "unverified";
} = {}): Promise<{
  items: HardwareSpecPartSummary[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const { data } = await http.get<{
    items: HardwareSpecPartSummary[];
    total: number;
    page: number;
    pageSize: number;
  }>("/admin/hardware-spec-parts", { params });
  return data;
}

export interface HardwareSpecPartStats {
  total: number;
  enabled: number;
  verified: number;
  failed: number;
}

/** 目录总览（全量，不受分页/筛选影响） */
export async function getHardwareSpecPartStats(): Promise<HardwareSpecPartStats> {
  const { data } = await http.get<HardwareSpecPartStats>(
    "/admin/hardware-spec-parts/stats",
  );
  return data;
}

/** 列表行不带 pins_json，编辑前按 id 拉详情 */
export interface HardwareSpecPartSummary
  extends Omit<HardwareSpecPart, "pins_json"> {
  pin_count: number | null;
}

export async function getHardwareSpecPart(id: number): Promise<HardwareSpecPart> {
  const { data } = await http.get<HardwareSpecPart>(`/admin/hardware-spec-parts/${id}`);
  return data;
}

export async function setHardwareSpecPartEnabled(
  id: number,
  enabled: boolean,
): Promise<HardwareSpecPart> {
  const { data } = await http.put<HardwareSpecPart>(`/admin/hardware-spec-parts/${id}`, {
    enabled,
  });
  return data;
}

/** 删除时对 curated 库文件的清理结果 */
export interface HardwareSpecCleanup {
  symbolsRemoved: number;
  filesRemoved: number;
  librariesRemoved: string[];
  skipped: Array<{ libId: string; reason: string }>;
}

export async function deleteHardwareSpecPart(
  id: number,
): Promise<{ deleted: boolean; cleanup?: HardwareSpecCleanup }> {
  const { data } = await http.delete<{ deleted: boolean; cleanup?: HardwareSpecCleanup }>(
    `/admin/hardware-spec-parts/${id}`,
  );
  return data;
}

/** 批量删除（一次最多 200 条），同时清理 curated 库文件，返回实际删除条数与清理结果 */
export async function deleteHardwareSpecParts(
  ids: number[],
): Promise<{ deleted: number; cleanup: HardwareSpecCleanup }> {
  const { data } = await http.post<{ deleted: number; cleanup: HardwareSpecCleanup }>(
    "/admin/hardware-spec-parts/batch-delete",
    { ids },
    { timeout: 60_000 },
  );
  return data;
}

export interface HardwareSpecVerifyResult {
  ok: boolean;
  error: string | null;
  metrics: Record<string, unknown> | null;
  part: HardwareSpecPart;
}

/** 试跑门禁：单器件编译 + DRC 校验，约 20–60 秒 */
export async function verifyHardwareSpecPart(id: number): Promise<HardwareSpecVerifyResult> {
  const { data } = await http.post<HardwareSpecVerifyResult>(
    `/admin/hardware-spec-parts/${id}/verify`,
    {},
    { timeout: 180_000 },
  );
  return data;
}

/** 导入 `npm run kicad:catalog-ingest` 生成的快照 JSON（导入为候选，启用需走试跑门禁） */
export async function importHardwareSpecSnapshot(
  snapshot: unknown,
): Promise<HardwareSpecImportResult> {
  const { data } = await http.post<HardwareSpecImportResult>("/admin/hardware-spec-parts/import", {
    snapshot,
  });
  return data;
}

/** 从 pins_json 里读引脚数（兼容对象/字符串两种存储形态） */
export function specPartPinCount(part: HardwareSpecPart): number {
  const raw = part.pins_json;
  if (Array.isArray(raw)) return raw.length;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

export interface HardwareSpecPartInput {
  name?: string;
  libId?: string;
  footprint?: string | null;
  kind?: string;
  description?: string | null;
  keywords?: string | null;
  integration?: string | null;
  pins?: Array<{ number: string; name?: string }>;
  priority?: number;
}

export async function createHardwareSpecPart(
  input: HardwareSpecPartInput,
): Promise<HardwareSpecPart> {
  const { data } = await http.post<HardwareSpecPart>("/admin/hardware-spec-parts", input);
  return data;
}

export async function updateHardwareSpecPart(
  id: number,
  input: HardwareSpecPartInput,
): Promise<HardwareSpecPart> {
  const { data } = await http.put<HardwareSpecPart>(
    `/admin/hardware-spec-parts/${id}`,
    input,
  );
  return data;
}

// ---------------------------------------------------------------- KiCad 官方库

export interface KicadLibraryStatus {
  available: boolean;
  libs: number;
}

export interface KicadSearchResult {
  libId: string;
  name: string;
  description: string;
  keywords: string;
  lcsc: string;
  pinCount: number;
  footprint: string | null;
  footprintHint: string;
  footprintExists: boolean;
}

export async function getKicadLibraryStatus(): Promise<KicadLibraryStatus> {
  const { data } = await http.get<KicadLibraryStatus>("/admin/hardware-spec-parts/library/status");
  return data;
}

/** 重新扫描库目录（LCSC 转换出新库后不用重启服务） */
export async function reloadKicadLibrary(): Promise<KicadLibraryStatus> {
  const { data } = await http.post<KicadLibraryStatus>(
    "/admin/hardware-spec-parts/library/reload",
    {},
    { timeout: 60_000 },
  );
  return data;
}

/** 服务端检索 KiCad 官方库；首次调用会扫全库（约 6 秒），之后走缓存 */
export async function searchKicadLibrary(
  query: string,
  limit = 10,
): Promise<KicadSearchResult[]> {
  const { data } = await http.get<{ results: KicadSearchResult[] }>(
    "/admin/hardware-spec-parts/library/search",
    { params: { q: query, limit }, timeout: 60_000 },
  );
  return data.results;
}

export interface KicadImportResult {
  inserted: number;
  updated: number;
  skipped: number;
  enabled: boolean;
  skippedEntries: Array<{ libId: string; reason: string }>;
}

export async function importKicadLibrary(ids: string[]): Promise<KicadImportResult> {
  const { data } = await http.post<KicadImportResult>(
    "/admin/hardware-spec-parts/library/import",
    { ids },
    { timeout: 120_000 },
  );
  return data;
}

// ---------------------------------------------------------------- LCSC 拉取

export interface LcscStatus {
  available: boolean;
  easyeda: boolean;
  easyedaBin: string;
  kicadLibs: boolean;
  outputDir: string;
  error: string | null;
}

export interface LcscFetchItem {
  lcscId: string;
  ok: boolean;
  libId?: string;
  imported?: boolean;
  error?: string;
}

export async function getLcscStatus(): Promise<LcscStatus> {
  const { data } = await http.get<LcscStatus>("/admin/hardware-spec-parts/lcsc/status");
  return data;
}

/** 按料号拉取：服务端调 easyeda2kicad 转换后导入（候选），最多 10 个/次 */
export async function fetchLcscParts(
  input: string | string[],
): Promise<{ outputDir: string; results: LcscFetchItem[] }> {
  const lcscIds = Array.isArray(input) ? input : input;
  const { data } = await http.post<{ outputDir: string; results: LcscFetchItem[] }>(
    "/admin/hardware-spec-parts/lcsc/fetch",
    { lcscIds },
    { timeout: 900_000 },
  );
  return data;
}
