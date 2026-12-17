// 把 KiCad 库检索暴露成模型可调用的工具（唯一的选型方式）。
//
// 模型自己决定搜什么、搜几次、要不要看完整引脚，再自己收敛。工具返回的一切都来自
// 本机 KiCad 库，模型依然没有机会编造器件。

import { z } from "zod";
import { tool } from "@langchain/core/tools";
import {
  getPartLibrary,
  readCandidate,
  resetPartLibrary,
  searchPartCandidates,
  suggestParts,
  type PartCandidate,
} from "./kicadPartSearch";
import { findExtraLibraryDirs } from "./kicadLibrary";
import { checkEasyeda, fetchLcscPart, lcscOutputDir } from "./lcscFetch";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { getEnabledSpecPartsSync } from "../db/hardwareSpecParts";
import {
  huaqiuAvailable,
  parseCandidateId,
  searchHuaqiuParts,
  type HuaqiuCandidate,
} from "./partSearchHuaqiu";
import { importHuaqiuPart } from "./partImportHuaqiu";

export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** 一行摘要，便于日志与回归对比 */
  summary: string;
}

const MAX_PINS_IN_TOOL_OUTPUT = 40;

/** 安装孔不是器件：四角孔走 board.mounting_holes（Traceforge 自动放 4 个封装） */
export const MOUNTING_HOLE_HINT =
  "安装孔不是器件：四角安装孔写 board.mounting_holes（M2=2.2、M2.5=2.7、M3=3.2，单位 mm，不是孔数量），不要放进 parts；Mechanical:MountingHole 是 0 脚符号，MountingHole:* 是封装不是 symbol。";

function isMountingHoleQuery(query: unknown): boolean {
  return /mounting[\s_-]*hole|mechanical\s+hole|\bm[234](?:\.\d)?\b[^a-z]*hole|hole[^a-z]*\bm[234]\b|安装孔|螺丝孔|定位孔|固定孔|mountinghole/i.test(
    String(query ?? ""),
  );
}

/** 搜索结果的单条体积上限：候选最多 6 个、描述截断，完整引脚表用 get_part 取 */
export const MAX_SEARCH_RESULTS = 6;
const SEARCH_DESCRIPTION_MAX = 120;
const SEARCH_INTEGRATION_MAX = 240;

/**
 * 器件目录里为自建器件维护的参考信息（按 libId 精确匹配）。
 * 自建器件的符号描述通常只有电气参数；后台填的「说明 / 内部已集成」才是
 * 「这颗模组内部到底有什么、不要重复设计什么」的直接依据。
 */
function catalogReference(
  libId: string,
): { description?: string; integration?: string } | null {
  const target = String(libId ?? "").trim().toLowerCase();
  if (!target) return null;
  const row = getEnabledSpecPartsSync().find(
    (item) => String(item.lib_id ?? "").trim().toLowerCase() === target,
  );
  if (!row) return null;
  const description = String(row.description ?? "").trim();
  const integration = String(row.integration ?? "").trim();
  if (!description && !integration) return null;
  return {
    ...(description ? { description } : {}),
    ...(integration ? { integration } : {}),
  };
}

function candidatePayload(candidate: PartCandidate) {
  const pins = candidate.pins.slice(0, MAX_PINS_IN_TOOL_OUTPUT).map((pin) => ({
    number: pin.number,
    name: pin.name,
    // no_connect（NC/预留）脚必须悬空，写进 pins 会 ERC 报错；标出来让模型直接放 nc
    ...(pin.type === "no_connect" ? { type: "no_connect" } : {}),
  }));
  const reference = catalogReference(candidate.libId);
  return {
    libId: candidate.libId,
    name: candidate.name,
    description: candidate.description,
    ...(candidate.datasheet ? { datasheet: candidate.datasheet } : {}),
    ...(reference?.description && reference.description !== candidate.description
      ? { catalogDescription: reference.description }
      : {}),
    ...(reference?.integration
      ? {
          integration: reference.integration,
          duplicateWarning:
            "以上是该器件内部已集成/应用说明：不要为这些功能再设计外围电路（重复设计会造成 BOM 冗余或网络冲突）。",
        }
      : {}),
    pinCount: candidate.pinCount,
    footprint: candidate.footprint,
    pins,
    ...(candidate.pins.length > MAX_PINS_IN_TOOL_OUTPUT
      ? { pinsTruncated: candidate.pins.length - MAX_PINS_IN_TOOL_OUTPUT }
      : {}),
  };
}

/** 小器件（≤10 脚）直接带引脚表；大器件只给引脚数，让模型用 get_part 单独查 */
export const SEARCH_INLINE_PINS_MAX = 10;

/**
 * 搜索结果只保留「选型需要的最小信息」：libId、名称、封装、引脚数、简短描述。
 * 10 个候选 × 每个最多 40 行引脚是 token 大头；≤10 脚的小器件照常带引脚，
 * 连接器/大芯片这类几十脚的只给引脚数，写 pins 前用 get_part 单独取。
 */
function searchPayload(candidate: PartCandidate) {
  const reference = catalogReference(candidate.libId);
  const payload: Record<string, unknown> = {
    libId: candidate.libId,
    name: candidate.name,
    description: candidate.description
      ? candidate.description.slice(0, SEARCH_DESCRIPTION_MAX)
      : "",
    ...(reference?.description && reference.description !== candidate.description
      ? { catalogDescription: reference.description.slice(0, SEARCH_INTEGRATION_MAX) }
      : {}),
    ...(reference?.integration
      ? {
          integration: reference.integration.slice(0, SEARCH_INTEGRATION_MAX),
          duplicateWarning: "内部已集成：不要为这些功能重复设计外围电路",
        }
      : {}),
    pinCount: candidate.pinCount,
    footprint: candidate.footprint || null,
  };
  if (candidate.pinCount <= SEARCH_INLINE_PINS_MAX) {
    payload.pins = candidate.pins.map((pin) => ({
      number: pin.number,
      name: pin.name,
      ...(pin.type === "no_connect" ? { type: "no_connect" } : {}),
    }));
  }
  return payload;
}

/** search_parts 的实现（纯函数，方便单测） */
export function searchPartsTool(query: string, limit = 5, minPins = 0): string {
  const text = String(query ?? "").trim();
  if (!getPartLibrary()) {
    return JSON.stringify({ error: "服务端未找到 KiCad 库，无法检索" });
  }
  if (!text) return JSON.stringify({ error: "query 不能为空" });
  const candidates = searchPartCandidates(text, {
    limit: Math.max(1, Math.min(MAX_SEARCH_RESULTS, Number(limit) || 5)),
    minPins: Math.max(0, Number(minPins) || 0),
  });
  const mountingHint = isMountingHoleQuery(text) ? MOUNTING_HOLE_HINT : "";
  if (!candidates.length) {
    return JSON.stringify({
      query: text,
      results: [],
      hint:
        mountingHint ||
        "库里没有命中。换更宽的类别词重试（例如具体型号 → MEMS microphone、USB-C → usb receptacle），或直接用通用件。",
      ...(mountingHint ? {} : { maybe: suggestParts(text, 5) }),
    });
  }
  return JSON.stringify({
    query: text,
    results: candidates.map(searchPayload),
    hint: "引脚数 ≤ 10 的器件直接带引脚表；更大的器件（连接器/大芯片）需要先 get_part 查完整引脚表。",
    ...(mountingHint ? { mountingHoleHint: mountingHint } : {}),
  });
}

/** get_part 的实现（纯函数）：返回完整引脚表，供模型确认引脚号 */
export function getPartTool(libId: string): string {
  const id = String(libId ?? "").trim();
  if (!id) return JSON.stringify({ error: "libId 不能为空" });
  const candidate = readCandidate(id);
  if (!candidate) {
    return JSON.stringify({
      error: `库里没有 ${id}`,
      suggestions: suggestParts(id, 5),
    });
  }
  // 机械符号（0 脚或 1 脚 MountingHole_Pad/Fiducial）不能当器件
  if (candidate.pinCount <= 0 || /^Mechanical:/i.test(id)) {
    return JSON.stringify({
      error: `${id} 是机械符号，不能放进 parts。${MOUNTING_HOLE_HINT}`,
      libId: id,
      pinCount: candidate.pinCount,
    });
  }
  return JSON.stringify(candidatePayload(candidate));
}

/** 网络候选在 search_parts 结果里的载荷（不含引脚/封装，需 import_part 才可用） */
function networkPayload(candidate: HuaqiuCandidate) {
  return {
    candidateId: candidate.candidateId,
    source: "huaqiu",
    name: candidate.mpn,
    manufacturer: candidate.manufacturer,
    package: candidate.package,
    description: candidate.description ? candidate.description.slice(0, SEARCH_DESCRIPTION_MAX) : "",
    category: candidate.category,
    hasSymbol: candidate.hasSymbol,
    hasFootprint: candidate.hasFootprint,
    datasheetUrl: candidate.datasheetUrl,
    note: "本机 KiCad 库里没有这颗料；确定要用时调用 import_part(candidateId) 下载并入库，返回真实 libId 后再写 parts。",
  };
}

/**
 * P0：本地库 + 网络库（Huaqiu）合并检索。
 * 本地命中优先；本地结果不足 limit 且后台开启了网络库时，补上网络候选。
 * 网络失败只记录 networkError，不影响本地结果与生成。
 */
export async function searchPartsMergedTool(
  query: string,
  limit = 5,
  minPins = 0,
): Promise<string> {
  const text = String(query ?? "").trim();
  if (!getPartLibrary()) {
    return JSON.stringify({ error: "服务端未找到 KiCad 库，无法检索" });
  }
  if (!text) return JSON.stringify({ error: "query 不能为空" });
  const max = Math.max(1, Math.min(MAX_SEARCH_RESULTS, Number(limit) || 5));
  const candidates = searchPartCandidates(text, {
    limit: max,
    minPins: Math.max(0, Number(minPins) || 0),
  });

  const settings = getHardwareSettingsSync();
  const wantNetwork =
    settings.huaqiuSearchEnabled && settings.partDownloadQuota > 0 && huaqiuAvailable();
  const payload: Record<string, unknown> = {
    query: text,
    results: candidates.map(searchPayload),
  };
  if (wantNetwork && candidates.length < max && !isMountingHoleQuery(text)) {
    const network = await searchHuaqiuParts(text, {
      limit: Math.max(2, max - candidates.length),
      requireEdaModel: true,
    });
    payload.networkResults = network.parts.map(networkPayload);
    payload.networkHint =
      network.parts.length > 0
        ? "networkResults 来自网络器件库（本机库里没有）；要用其中一颗就调 import_part(candidateId)，每次生成有下载配额。"
        : "网络器件库也没有命中，换更宽的类别词（例如 flyback controller → regulator）。";
    if (network.error) payload.networkError = network.error;
  } else if (!settings.huaqiuSearchEnabled) {
    payload.networkHint = "网络器件库已在管理后台关闭，只能使用本机 KiCad 库与通用件。";
  } else if (settings.partDownloadQuota <= 0) {
    payload.networkHint = "网络器件库已开启，但「每次生成下载配额」为 0，只能使用本机 KiCad 库。";
  }

  const mountingHint = isMountingHoleQuery(text) ? MOUNTING_HOLE_HINT : "";
  if (!candidates.length && !(payload.networkResults as unknown[] | undefined)?.length) {
    payload.hint =
      mountingHint ||
      "库里没有命中。换更宽的类别词重试（例如具体型号 → MEMS microphone、USB-C → usb receptacle），或直接用通用件。";
    if (!mountingHint) payload.maybe = suggestParts(text, 5);
    return JSON.stringify(payload);
  }
  payload.hint =
    "引脚数 ≤ 10 的本地器件直接带引脚表；更大的器件（连接器/大芯片）需要先 get_part 查完整引脚表。";
  if (mountingHint) payload.mountingHoleHint = mountingHint;
  return JSON.stringify(payload);
}

/**
 * P1：把网络候选下载进本机库（symbol + footprint + 重建索引 + 试跑门禁）。
 * 配额与门禁策略由调用方控制；这里只做单颗料的导入。
 */
export async function importPartTool(
  candidateId: string,
  options: { gateMode?: "strict" | "warn" | "off" } = {},
): Promise<string> {
  const parsed = parseCandidateId(candidateId);
  if (!parsed) {
    return JSON.stringify({
      error: "candidateId 形如 huaqiu:<manufacturerId>:<mpn>（从 search_parts 的 networkResults 里取）",
    });
  }
  const settings = getHardwareSettingsSync();
  if (!settings.huaqiuSearchEnabled || !huaqiuAvailable()) {
    return JSON.stringify({ error: "网络器件库未启用或暂时不可用" });
  }
  const result = await importHuaqiuPart({
    manufacturerId: parsed.manufacturerId,
    mpn: parsed.mpn,
    gateMode: options.gateMode ?? settings.partGateMode,
  });
  if (!result.ok) return JSON.stringify({ ok: false, error: result.error });
  return JSON.stringify({
    ok: true,
    libId: result.libId,
    footprint: result.footprint,
    pins: result.pins,
    fromCache: Boolean(result.fromCache),
    gate: result.gate,
    ...(result.warning ? { warning: result.warning } : {}),
    hint: "导入完成：现在可以把 libId 写进 parts，pins 用上面返回的引脚号。",
  });
}

/**
 * P3：库里没有的器件，按 LCSC 料号现场转换并入库（easyeda2kicad），
 * 然后重建索引，让后续 search_parts 能直接搜到。
 */
export async function fetchLcscPartTool(lcscId: string): Promise<string> {
  const id = String(lcscId ?? "").trim().toUpperCase();
  if (!/^C\d+$/.test(id)) {
    return JSON.stringify({ error: "LCSC 编号形如 C2040（C + 数字）" });
  }
  const check = await checkEasyeda();
  if (!check.available) {
    return JSON.stringify({
      error: check.error ?? "easyeda2kicad 不可用",
    });
  }
  const dir = lcscOutputDir(findExtraLibraryDirs());
  const fetched = await fetchLcscPart(id, dir);
  if (!fetched.ok) {
    return JSON.stringify({ error: `LCSC ${id} 转换失败：${fetched.error ?? "未知原因"}` });
  }
  // 新库需要重新建索引
  resetPartLibrary();
  const lib = getPartLibrary();
  if (!lib) return JSON.stringify({ error: "转换后仍无法加载 KiCad 库目录" });
  const hits = lib.search(id, 10);
  const candidate = hits.length ? readCandidate(hits[0].libId) : null;
  if (!candidate) {
    return JSON.stringify({ ok: true, lcscId: id, message: "已转换入库，但索引里暂时找不到该料号，可再 search_parts" });
  }
  return JSON.stringify({
    ok: true,
    lcscId: id,
    libId: candidate.libId,
    footprint: candidate.footprint,
    pinCount: candidate.pinCount,
    pins: candidate.pins,
  });
}
/** 绑定到模型上的工具集 */
export function createPartTools() {
  // 同一次生成里模型常把同一检索词搜好几遍（MOV / varistor / MOV varistor），
  // 重复返回整页候选非常费 token。这里按「规范化 query + limit + minPins」缓存，
  // 重复时只回一句提示 + libId 列表（完整数据在上一条 tool 返回里）。
  const searchCache = new Map<string, { libIds: string[] }>();
  const detailCache = new Map<string, string>();

  const search = tool(
    async ({ query, limit, minPins }: { query: string; limit?: number; minPins?: number }) => {
      const key = [
        String(query ?? "").trim().toLowerCase().replace(/\\s+/g, " "),
        Math.max(1, Math.min(10, Number(limit) || 5)),
        Math.max(0, Number(minPins) || 0),
      ].join("|");
      const cached = searchCache.get(key);
      if (cached) {
        return JSON.stringify({
          query,
          repeated: true,
          hint: "这个检索词本次生成已经搜过，候选同上一条 search_parts 的结果；不要重复检索，直接选型或换更宽的词。",
          libIds: cached.libIds,
        });
      }
      const text = await searchPartsMergedTool(query ?? "", limit ?? 5, minPins ?? 0);
      try {
        const parsed = JSON.parse(text) as {
          results?: Array<{ libId?: string }>;
          networkResults?: Array<{ candidateId?: string }>;
        };
        searchCache.set(key, {
          libIds: [
            ...(parsed.results ?? []).map((item) => String(item.libId ?? "")),
            ...(parsed.networkResults ?? []).map((item) => String(item.candidateId ?? "")),
          ].filter(Boolean),
        });
      } catch {
        // 解析失败就不缓存
      }
      return text;
    },
    {
      name: "search_parts",
      description:
        "检索器件：先查本机 KiCad 官方库（返回 libId、封装、引脚数）；命中不足且后台开启了网络器件库时，额外返回 networkResults（网络候选，需要先用 import_part 下载入库才能用）。query 用英文类别词或型号（如 OLED、servo、MEMS microphone、lithium charger、usb receptacle）。写 pins 前用 get_part 查引脚表；命中为空时会给出更宽的候选建议。",
      schema: z.object({
        query: z.string().describe("英文检索词，1-2 个词"),
        limit: z.number().optional().describe("返回条数，默认 5，最大 6"),
        minPins: z.number().optional().describe("最少引脚数，过滤明显不合适的器件"),
      }),
    },
  );

  const importPart = tool(
    async ({ candidateId }: { candidateId: string }) => importPartTool(candidateId),
    {
      name: "import_part",
      description:
        "把 search_parts 返回的网络候选（candidateId 形如 huaqiu:<厂商ID>:<料号>）下载并导入本机 KiCad 库，返回可直接写进 parts 的 libId 与引脚表。每次生成有下载配额（管理后台可配），导入的器件第二次生成会自动命中、不再联网。",
      schema: z.object({
        candidateId: z.string().describe("search_parts 的 networkResults[].candidateId"),
      }),
    },
  );

  const fetchPart = tool(
    async ({ lcscId }: { lcscId: string }) => fetchLcscPartTool(lcscId),
    {
      name: "fetch_lcsc_part",
      description:
        "库里确实没有、但你确定型号的器件，用 LCSC 料号（C 开头）现场转换并导入 KiCad 库，然后可以用 search_parts 再搜。每次生成最多用 2 次。",
      schema: z.object({
        lcscId: z.string().describe("LCSC 料号，形如 C2040"),
      }),
    },
  );

  const detail = tool(
    async ({ libId }: { libId: string }) => {
      const key = String(libId ?? "").trim();
      const cached = detailCache.get(key);
      if (cached) {
        return JSON.stringify({
          libId: key,
          repeated: true,
          hint: "这个器件的完整引脚表本次生成已经返回过，内容不变；直接用上面的数据写 pins。",
        });
      }
      const text = getPartTool(libId);
      detailCache.set(key, text);
      return text;
    },
    {
      name: "get_part",
      description: "按 libId 查看某个器件的完整引脚表与封装（配合 search_parts 使用）。",
      schema: z.object({
        libId: z.string().describe("形如 Library:Symbol"),
      }),
    },
  );

  return [search, detail, fetchPart, importPart];
}
