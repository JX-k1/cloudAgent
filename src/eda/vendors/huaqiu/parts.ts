// Huaqiu public part search (kiapi.eda.cn) via the official client library.
//
// No account is required for search; it is a read-only supplier lookup.

import { createPartSearchService } from "@huaqiu/part-search";

export interface PartCandidate {
  manufacturerId: string;
  manufacturer: string;
  mpn: string;
  package: string | null;
  description: string | null;
  category: string | null;
  huaqiuPn: string | null;
  datasheetUrl: string | null;
  imageUrl: string | null;
  hasSymbol: boolean;
  hasFootprint: boolean;
}

let service: ReturnType<typeof createPartSearchService> | null = null;

function getService() {
  if (!service) {
    service = createPartSearchService({ timeoutMs: 15000 });
  }
  return service;
}

function mapPart(item: any): PartCandidate {
  return {
    manufacturerId: String(item?.manufacturer?.id ?? ""),
    manufacturer: String(item?.manufacturer?.name ?? ""),
    mpn: String(item?.mpn ?? ""),
    package: item?.package ?? null,
    description: item?.description ?? null,
    category: item?.category?.name ?? null,
    huaqiuPn: item?.huaqiuPn ?? null,
    datasheetUrl: item?.datasheetUrl ?? null,
    imageUrl: item?.imageUrl ?? null,
    hasSymbol: Boolean(item?.hasSymbol),
    hasFootprint: Boolean(item?.hasFootprint),
  };
}

export async function searchParts(
  query: string,
  options: { limit?: number; requireEdaModel?: boolean } = {},
): Promise<{ total: number; parts: PartCandidate[] }> {
  const trimmed = String(query ?? "").trim();
  if (!trimmed) return { total: 0, parts: [] };

  const page = await getService().searchParts({
    query: trimmed.slice(0, 200),
    page: 1,
    pageSize: Math.min(Math.max(options.limit ?? 10, 1), 20),
    requireEdaModel: options.requireEdaModel ?? false,
    language: "zh",
  });

  return {
    total: Number(page?.total ?? 0),
    parts: (page?.items ?? []).map(mapPart),
  };
}
