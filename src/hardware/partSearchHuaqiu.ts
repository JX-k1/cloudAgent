// P0：Huaqiu 公共器件库（kiapi.eda.cn）的只读检索。
//
// 本地 KiCad 库搜不到料时，用这里按关键词找「网络候选」：只返回厂商/料号/封装/
// 是否有 EDA 模型，**不会下载任何文件**；模型要用它，必须再调 import_part（P1）。
//
// 设计约束：
//   - 网络不可用时只返回空结果 + error，绝不让生成失败；
//   - 结果做进程内短缓存（同一轮生成里同一个词不会反复打网络）；
//   - 开关：环境变量 HUAQIU_SEARCH=0/off 或管理后台「网络器件库」开关。

import { createPartSearchService } from "@huaqiu/part-search";

export interface HuaqiuCandidate {
  /** import_part 的入参：huaqiu:<manufacturerId>:<mpn> */
  candidateId: string;
  manufacturerId: string;
  manufacturer: string;
  mpn: string;
  name: string;
  package: string | null;
  description: string | null;
  category: string | null;
  datasheetUrl: string | null;
  imageUrl: string | null;
  hasSymbol: boolean;
  hasFootprint: boolean;
}

export interface HuaqiuModels {
  symbol: { url: string; format: string } | null;
  footprint: { url: string; format: string } | null;
  model3d: { url: string; format: string } | null;
  datasheetUrl: string | null;
}

const CANDIDATE_PREFIX = "huaqiu:";

export function buildCandidateId(manufacturerId: unknown, mpn: unknown): string {
  return `${CANDIDATE_PREFIX}${String(manufacturerId ?? "").trim()}:${String(mpn ?? "").trim()}`;
}

/** 解析 `huaqiu:<manufacturerId>:<mpn>`；mpn 里允许出现 `:`，只按前两个分隔切 */
export function parseCandidateId(raw: unknown): { manufacturerId: string; mpn: string } | null {
  const text = String(raw ?? "").trim();
  if (!text.startsWith(CANDIDATE_PREFIX)) return null;
  const rest = text.slice(CANDIDATE_PREFIX.length);
  const index = rest.indexOf(":");
  if (index <= 0 || index === rest.length - 1) return null;
  const manufacturerId = rest.slice(0, index).trim();
  const mpn = rest.slice(index + 1).trim();
  if (!manufacturerId || !mpn) return null;
  return { manufacturerId, mpn };
}

/** 环境变量开关（0/false/off 关闭），用于没连外网的部署 */
export function huaqiuEnvEnabled(): boolean {
  const raw = String(process.env.HUAQIU_SEARCH ?? "").trim().toLowerCase();
  return raw !== "0" && raw !== "false" && raw !== "off";
}

let service: ReturnType<typeof createPartSearchService> | null = null;

function getService(): ReturnType<typeof createPartSearchService> {
  if (!service) service = createPartSearchService({ timeoutMs: 15_000 });
  return service;
}

interface CacheEntry<T> {
  at: number;
  value: T;
}
const SEARCH_TTL_MS = 10 * 60_000;
const SEARCH_CACHE_MAX = 200;
const searchCache = new Map<string, CacheEntry<HuaqiuCandidate[]>>();
/** 失败熔断：网络不可用时短时间不再重试，避免每次检索都等 15s 超时 */
const BREAKER_MS = 5 * 60_000;
let disabledUntil = 0;

/** 测试/重启用 */
export function resetHuaqiuCache(): void {
  searchCache.clear();
  disabledUntil = 0;
}

/** 当前是否可用（环境变量开关 + 熔断） */
export function huaqiuAvailable(): boolean {
  return huaqiuEnvEnabled() && Date.now() >= disabledUntil;
}

function mapCandidate(item: any): HuaqiuCandidate {
  const manufacturerId = String(item?.manufacturer?.id ?? "").trim();
  const mpn = String(item?.mpn ?? "").trim();
  return {
    candidateId: buildCandidateId(manufacturerId, mpn),
    manufacturerId,
    manufacturer: String(item?.manufacturer?.name ?? "").trim(),
    mpn,
    name: mpn,
    package: item?.package ?? null,
    description: item?.description ?? null,
    category: item?.category?.name ?? null,
    datasheetUrl: item?.datasheetUrl ?? null,
    imageUrl: item?.imageUrl ?? null,
    hasSymbol: Boolean(item?.hasSymbol),
    hasFootprint: Boolean(item?.hasFootprint),
  };
}

export interface HuaqiuSearchResult {
  parts: HuaqiuCandidate[];
  total: number;
  error?: string;
  cached?: boolean;
}

/**
 * 关键词检索网络器件库。默认要求「有 EDA 模型」（hasSymbol/hasFootprint），
 * 否则下载回来大概率还是没有符号/封装，白占配额。
 */
export async function searchHuaqiuParts(
  query: string,
  options: { limit?: number; requireEdaModel?: boolean } = {},
): Promise<HuaqiuSearchResult> {
  const text = String(query ?? "").trim();
  if (!text) return { parts: [], total: 0, error: "query 不能为空" };
  if (!huaqiuAvailable()) {
    return { parts: [], total: 0, error: "网络器件库暂时不可用（已熔断，稍后自动恢复）" };
  }
  const limit = Math.min(Math.max(1, Math.round(Number(options.limit) || 6)), 20);
  const requireEdaModel = options.requireEdaModel ?? true;

  const key = `${text.toLowerCase()}|${limit}|${requireEdaModel ? 1 : 0}`;
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) {
    return { parts: hit.value, total: hit.value.length, cached: true };
  }

  try {
    const page = await getService().searchParts({
      query: text.slice(0, 200),
      page: 1,
      pageSize: limit,
      requireEdaModel,
      language: "zh",
    });
    const parts = (page?.items ?? []).map(mapCandidate).filter((part) => part.mpn && part.manufacturerId);
    if (searchCache.size >= SEARCH_CACHE_MAX) {
      const oldest = [...searchCache.entries()].sort((left, right) => left[1].at - right[1].at)[0];
      if (oldest) searchCache.delete(oldest[0]);
    }
    searchCache.set(key, { at: Date.now(), value: parts });
    return { parts, total: Number(page?.total ?? parts.length) };
  } catch (err) {
    disabledUntil = Date.now() + BREAKER_MS;
    return {
      parts: [],
      total: 0,
      error: err instanceof Error ? err.message.slice(0, 200) : "网络器件库检索失败",
    };
  }
}

/** 取某颗料的 EDA 模型下载地址（只取元数据，不下载） */
export async function getHuaqiuModels(input: {
  manufacturerId: string;
  mpn: string;
}): Promise<HuaqiuModels | null> {
  try {
    const models = await getService().getEdaModels({
      manufacturerId: String(input.manufacturerId),
      mpn: String(input.mpn),
    });
    const pick = (model: any) =>
      model?.url
        ? { url: String(model.url), format: String(model.format ?? "").trim() }
        : null;
    return {
      symbol: pick(models?.symbol),
      footprint: pick(models?.footprint),
      model3d: pick(models?.model3d),
      datasheetUrl: null,
    };
  } catch {
    return null;
  }
}
