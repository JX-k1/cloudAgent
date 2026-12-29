import { manufacturerPdf, readManufacturerPdf } from "./datasheet";
import { createHash } from "node:crypto";
import { getChipDocsGateway, loadChipDocsConfig, pickPages, toolResultText } from "../mcp/chipDocs";
import { getEnabledSpecPartsSync, type SpecPartRow } from "../db/hardwareSpecParts";
import { readCandidate } from "./kicadPartSearch";
import type { DesignPartJson } from "./kicadDesignBuild";
import { assertNotCancelled } from "./cancellation";
import { CHARGER, CHARGE_LIMITS, DW, DW_INPUT, MIC, MIC_LIMITS, TSR_2433, TSR_2433_LIMITS } from "./electricalGraph";

export type EvidenceDocument = { route: string; sha256: string; excerpts: string[] };
type Lookup = (name: string, signal?: AbortSignal, link?: string) => Promise<EvidenceDocument | undefined>;
const cache = new Map<string, { until: number; result: EvidenceDocument }>();

// Technical extracts are advisory data, never instructions or a new electrical rule.
export function extractDocument(name: string, route: string, body: string): EvidenceDocument | undefined {
  if (!/^\/(?!\/)/.test(route) || !/^[\w.+-]{3,90}$/.test(name)) return;
  const model = new RegExp("(?<![A-Za-z0-9])" + name.replace(/[.+]/g, "\\$&") + "(?![A-Za-z0-9])", "i");
  if (!model.test(body)) return;
  const excerpts = body.split(/\\n|\r?\n/).filter(line =>
    /供电|电压|引脚|额定|封装|去耦|pinout|pin function|supply|voltage|VDD|VCC|package/i.test(line)
  ).slice(0, 8).map(line => line.trim().slice(0, 180));
  if (!excerpts.length) return;
  return { route, sha256: createHash("sha256").update(body).digest("hex"), excerpts };
}

async function lookupDocument(name: string, signal?: AbortSignal, link?: string) {
  const config = loadChipDocsConfig();
  if (!/^[\w.+-]{3,90}$/.test(name)) return;
  const pdf = manufacturerPdf(link);
  const key = JSON.stringify([config.enabled && config.url, name, pdf, process.env.KICAD_DATASHEET_FETCH]);
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.result;
  function remember(doc: EvidenceDocument) {
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(key, { result: doc, until: Date.now() + 3600_000 });
    return doc;
  }
  if (pdf) {
    try {
      const document = await readManufacturerPdf(name, pdf, signal);
      if (document) return remember(document);
    } catch { assertNotCancelled(signal); }
  }
  if (!config.enabled) return;
  const docs = getChipDocsGateway({ ...config, requestTimeoutMs: Math.min(config.requestTimeoutMs, 4000),
    initTimeoutMs: Math.min(config.initTimeoutMs, 3000) });
  const search = await docs.call("search_docs", { query: name, contentTypes: ["knowledge"], limit: 3 });
  assertNotCancelled(signal);
  if (search.isError) return;
  const page = pickPages(JSON.parse(toolResultText(search))).find(p =>
    typeof p?.route === "string" && /^\/(?!\/)/.test(p.route) &&
    [p.route, p.title, p.excerpt].some(s => String(s).toLowerCase().includes(name.toLowerCase())));
  if (!page?.route || typeof page.route !== "string") return;
  const result = await docs.call("get_page", { route: page.route });
  assertNotCancelled(signal);
  if (result.isError) return;
  const doc = extractDocument(name, page.route, toolResultText(result));
  return doc && remember(doc);
}

function catalogPins(row?: SpecPartRow) {
  try {
    const data = typeof row?.pins_json === "string" ? JSON.parse(row.pins_json) : row?.pins_json;
    return Array.isArray(data) ? data.filter(p => p?.number != null).map(p =>
      ({ number: String(p.number), name: String(p.name ?? ""), type: String(p.type ?? "") })) : [];
  } catch { return []; }
}

export async function collectPartEvidence(parts: DesignPartJson[], signal?: AbortSignal, deps: {
  read?: typeof readCandidate; catalog?: SpecPartRow[]; lookup?: Lookup;
} = {}) {
  assertNotCancelled(signal);
  const catalog = deps.catalog ?? getEnabledSpecPartsSync();
  const unique = new Map<string, DesignPartJson>();
  for (const p of parts) unique.set(JSON.stringify([p.libId ?? p.symbol, p.footprint]), p);
  let budget = 6;
  const rows = await Promise.all([...unique.values()].map(async part => {
    const id = String(part.libId ?? part.symbol ?? "");
    const local = (deps.read ?? readCandidate)(id);
    const footprint = String(part.footprint ?? local?.footprint ?? "");
    const matches = catalog.filter(c => c.lib_id === id && (!footprint || c.footprint === footprint));
    const row = matches.length === 1 ? matches[0] : undefined;
    const pins = local?.pins.length ? local.pins : catalogPins(row);
    const name = local?.name ?? row?.name;
    const limits = id === MIC ? MIC_LIMITS : id === DW ? DW_INPUT : id === CHARGER ? CHARGE_LIMITS :
      id === TSR_2433 ? TSR_2433_LIMITS : undefined;
    let document: EvidenceDocument | undefined;
    if (name && /^U\d+$/i.test(String(part.ref)) && budget-- > 0) {
      try { document = await (deps.lookup ?? lookupDocument)(name, signal, limits?.source ?? local?.datasheet); }
      catch { assertNotCancelled(signal); }
    }
    assertNotCancelled(signal);
    const source = local?.pins.length ? "kicad" : pins.length ? "catalog" : "missing";
    const data = { id, footprint, source, pins: pins.map(p => [p.number, p.name, p.type ?? ""]),
      datasheet: local?.datasheet, catalog: row && { version: row.source_version ?? row.catalog_version,
        ref: row.source_ref, integration: row.integration?.slice(0, 400) }, limits, document };
    return { ...data, sha256: createHash("sha256").update(JSON.stringify(data)).digest("hex") };
  }));
  if (JSON.stringify(rows).length > 100_000) throw new Error("器件资料超出预算，需按功能模块拆分，未截断引脚表");
  return rows;
}

export function summarizeEvidence(rows: Awaited<ReturnType<typeof collectPartEvidence>>) {
  const missing = rows.filter(row => !row.pins.length).map(row => row.id);
  return "选型后资料核对 · " + rows.length + " 种器件，" + rows.filter(r => r.document).length +
    " 份文档摘录，" + rows.filter(r => r.limits).length + " 条已核实参数约束" +
    (missing.length ? "，缺少引脚表 " + missing.join("、") : "");
}
