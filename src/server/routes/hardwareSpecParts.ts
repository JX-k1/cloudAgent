import { Router } from "express";
import { requireAdmin, requireAuth } from "../middleware";
import {
  createSpecPart,
  deleteSpecPart,
  deleteSpecParts,
  getSpecPart,
  getSpecPartStats,
  getSpecPartsByIds,
  importSpecParts,
  listSpecPartsPage,
  markSpecPartVerified,
  MAX_BATCH_DELETE,
  updateSpecPart,
} from "../../db/hardwareSpecParts";
import { removeCuratedSymbols } from "../../hardware/curatedCleanup";
import { resetPartLibrary } from "../../hardware/kicadPartSearch";
import { verifySpecPartRow } from "../../hardware/specPartVerify";
import { KicadLibrary, findKicadLibraries, findExtraLibraryDirs } from "../../hardware/kicadLibrary";
import {
  checkEasyeda,
  fetchLcscPart,
  lcscOutputDir,
  parseLcscIds,
} from "../../hardware/lcscFetch";

const router = Router();

// 服务端 KiCad 库：懒加载单例。检索会扫全库（首次约 6 秒），
// KicadLibrary 内部缓存了 symbol 元数据与 block，后续查询很快。
let serverLibrary: KicadLibrary | null | undefined;

function getServerLibrary(): KicadLibrary | null {
  if (serverLibrary !== undefined) return serverLibrary;
  const paths = findKicadLibraries();
  serverLibrary = paths ? new KicadLibrary(paths) : null;
  return serverLibrary;
}

function readPins(body: any): Array<{ number: string; name?: string; type?: string }> | undefined {
  if (body?.pins === undefined) return undefined;
  if (!Array.isArray(body.pins)) return [];
  return body.pins
    .map((pin: any) => ({
      number: String(pin?.number ?? "").trim(),
      name: String(pin?.name ?? "").trim(),
      type: String(pin?.type ?? "").trim(),
    }))
    .filter((pin: { number: string }) => Boolean(pin.number));
}

function readEnabled(body: any): boolean | undefined {
  if (body?.enabled === undefined) return undefined;
  return body.enabled === true || body.enabled === 1 || body.enabled === "1";
}

/** 后台列表：分页 + 关键词（名称/symbol/footprint）+ ?enabled=1 + ?status= 状态筛选 */
router.get("/", requireAuth, async (req, res) => {
  try {
    const page = await listSpecPartsPage({
      page: req.query.page,
      pageSize: req.query.pageSize,
      keyword: req.query.keyword,
      enabledOnly: req.query.enabled === "1" || req.query.enabled === "true",
      status: req.query.status,
    });
    res.json(page);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "读取器件目录失败" });
  }
});

/** 目录总览（全量统计，供页面顶部指标卡） */
router.get("/stats", requireAuth, async (_req, res) => {
  try {
    res.json(await getSpecPartStats());
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "读取器件统计失败" });
  }
});

/** 批量删除：{ ids: number[] }（单次最多 200 条），同时清理 curated 库文件 */
router.post("/batch-delete", requireAuth, async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length) {
    return res.status(400).json({ error: "缺少要删除的器件 id 列表" });
  }
  if (ids.length > MAX_BATCH_DELETE) {
    return res.status(400).json({ error: `一次最多删除 ${MAX_BATCH_DELETE} 个器件` });
  }
  try {
    // 先取 lib_id：删完行就拿不到要清理哪些库文件了
    const rows = await getSpecPartsByIds(ids);
    const deleted = await deleteSpecParts(ids);
    const cleanup = removeCuratedSymbols(rows.map((row) => row.lib_id));
    // 只要动过库文件（哪怕只是从多 symbol 的库里删掉一个）就要重建索引
    if (cleanup.symbolsRemoved > 0) resetPartLibrary();
    res.json({ deleted, cleanup });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "批量删除失败" });
  }
});

router.get("/:id", requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "无效的 ID" });
  try {
    const row = await getSpecPart(id);
    if (!row) return res.status(404).json({ error: "器件不存在" });
    res.json(row);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "读取器件失败" });
  }
});

// ---------------------------------------------------------------- KiCad 官方库

/** 服务端是否装了 KiCad 库（后台据此决定是否显示「从 KiCad 库导入」） */
router.get("/library/status", requireAdmin, async (_req, res) => {
  const lib = getServerLibrary();
  res.json({
    available: Boolean(lib),
    libs: lib ? lib.libNames().length : 0,
  });
});

/** 重新扫描库目录（LCSC 转换出新库后不用重启服务） */
router.post("/library/reload", requireAdmin, async (_req, res) => {
  serverLibrary = undefined;
  const lib = getServerLibrary();
  res.json({ available: Boolean(lib), libs: lib ? lib.libNames().length : 0 });
});

/** 按关键词离线检索 KiCad 官方库（首次调用会扫全库，约 6 秒，之后走缓存） */
router.get("/library/search", requireAdmin, async (req, res) => {
  const query = String(req.query.q ?? "").trim();
  const limit = Math.min(30, Math.max(1, Number(req.query.limit ?? 10) || 10));
  if (!query) return res.status(400).json({ error: "缺少检索关键词 q" });

  const lib = getServerLibrary();
  if (!lib) return res.status(503).json({ error: "服务端未找到 KiCad 库，无法检索" });

  try {
    const metas = lib.search(query, limit);
    const results = metas.map((meta) => {
      const detail = lib.read(meta.libId);
      const footprintHint = detail?.footprintHint ?? "";
      const footprint = footprintHint ? lib.resolveFootprint(footprintHint) : null;
      return {
        libId: meta.libId,
        name: meta.name,
        description: meta.description,
        keywords: meta.keywords,
        lcsc: meta.lcsc,
        pinCount: detail?.pinCount ?? 0,
        footprint,
        footprintHint,
        footprintExists: footprint ? lib.hasFootprint(footprint) : false,
      };
    });
    res.json({ available: true, query, results });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "检索 KiCad 库失败" });
  }
});

/** 从服务端 KiCad 库直接导入选中的 symbol（不需要在本地跑 ingest 再粘贴） */
router.post("/library/import", requireAdmin, async (req, res) => {
  const rawIds: unknown = req.body?.ids;
  const ids: string[] = Array.isArray(rawIds) ? rawIds.map((id) => String(id)) : [];
  if (!ids.length) return res.status(400).json({ error: "缺少要导入的 symbol（ids）" });

  const lib = getServerLibrary();
  if (!lib) return res.status(503).json({ error: "服务端未找到 KiCad 库，无法导入" });

  const entries: Array<{
    name: string;
    libId: string;
    footprint: string;
    description: string;
    keywords: string;
    pins: Array<{ number: string; name: string; type: string }>;
    source: string;
    sourceRef: string;
  }> = [];
  const skippedEntries: Array<{ libId: string; reason: string }> = [];

  for (const libId of [...new Set(ids)]) {
    const detail = lib.read(libId);
    if (!detail) {
      skippedEntries.push({ libId, reason: "symbol 不存在" });
      continue;
    }
    const footprint = detail.footprintHint ? lib.resolveFootprint(detail.footprintHint) : null;
    if (!footprint) {
      skippedEntries.push({ libId, reason: "symbol 没有默认 footprint，需要手工指定" });
      continue;
    }
    if (!detail.pins.length) {
      skippedEntries.push({ libId, reason: "解析不到引脚" });
      continue;
    }
    entries.push({
      name: detail.name,
      libId,
      footprint,
      description: detail.description,
      keywords: detail.keywords,
      pins: detail.pins,
      // easyeda2kicad 转换出来的库带 LCSC 料号 → 记为 lcsc 来源，便于追溯
      source: detail.lcsc ? "lcsc" : "kicad",
      sourceRef: detail.lcsc || libId,
    });
  }

  // 导入一律是候选：启用必须走 PUT + 试跑门禁，避免绕过校验
  try {
    const result = entries.length
      ? await importSpecParts(entries, { enabled: false, source: "kicad", catalogVersion: null })
      : { inserted: 0, updated: 0, skipped: 0 };
    res.json({ ...result, skippedEntries, enabled: false });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "导入失败" });
  }
});

// ---------------------------------------------------------------- LCSC 拉取

/** easyeda2kicad 可用性 + 输出目录 */
router.get("/lcsc/status", requireAdmin, async (_req, res) => {
  const status = await checkEasyeda();
  const lib = getServerLibrary();
  const outputDir = lcscOutputDir(findExtraLibraryDirs());
  res.json({
    available: status.available && Boolean(lib),
    easyeda: status.available,
    easyedaBin: status.bin,
    kicadLibs: Boolean(lib),
    outputDir,
    error: status.error ?? null,
  });
});

/**
 * 按 LCSC 料号拉取：调 easyeda2kicad 转成 KiCad 库 → 重新扫描 → 按料号找 symbol → 落库（候选）。
 * 一次最多 10 个料号，串行执行（转换是 CPU/网络密集型）。
 */
router.post("/lcsc/fetch", requireAdmin, async (req, res) => {
  const ids = parseLcscIds(req.body?.lcscIds ?? req.body?.ids ?? req.body?.lcscId ?? req.body?.term);
  if (!ids.length) {
    return res.status(400).json({ error: "请提供 LCSC 编号（形如 C2040），多个用逗号分隔" });
  }

  const status = await checkEasyeda();
  if (!status.available) {
    return res.status(503).json({ error: status.error ?? "easyeda2kicad 不可用" });
  }

  const outputDir = lcscOutputDir(findExtraLibraryDirs());
  const results: Array<{
    lcscId: string;
    ok: boolean;
    libId?: string;
    imported?: boolean;
    error?: string;
  }> = [];

  for (const id of ids) {
    const fetched = await fetchLcscPart(id, outputDir);
    if (!fetched.ok) {
      results.push({ lcscId: id, ok: false, error: fetched.error ?? "转换失败" });
      continue;
    }

    // 新库刚写进磁盘：重置单例后重新扫描
    serverLibrary = undefined;
    const lib = getServerLibrary();
    if (!lib) {
      results.push({ lcscId: id, ok: false, error: "服务端未找到 KiCad 库目录" });
      continue;
    }

    const match = lib
      .search(id, 20)
      .find((meta) => meta.lcsc.toUpperCase() === id);
    if (!match) {
      results.push({
        lcscId: id,
        ok: false,
        error: "转换成功但没有找到带该料号的 symbol（检查输出目录与 KICAD_EXTRA_LIB_DIRS）",
      });
      continue;
    }

    const detail = lib.read(match.libId);
    if (!detail || !detail.pins.length) {
      results.push({ lcscId: id, ok: false, libId: match.libId, error: "解析不到引脚" });
      continue;
    }
    const footprint = detail.footprintHint ? lib.resolveFootprint(detail.footprintHint) : null;
    if (!footprint) {
      results.push({
        lcscId: id,
        ok: false,
        libId: match.libId,
        error: "symbol 没有可用的 footprint，需要手工补",
      });
      continue;
    }

    try {
      await importSpecParts(
        [
          {
            name: detail.name,
            libId: detail.libId,
            footprint,
            description: detail.description,
            keywords: detail.keywords,
            pins: detail.pins,
            source: "lcsc",
            sourceRef: id,
          },
        ],
        { enabled: false, source: "lcsc" },
      );
      results.push({ lcscId: id, ok: true, libId: detail.libId, imported: true });
    } catch (err) {
      results.push({
        lcscId: id,
        ok: false,
        libId: detail.libId,
        error: err instanceof Error ? err.message : "写入器件目录失败",
      });
    }
  }

  res.json({ outputDir, results });
});

// ---------------------------------------------------------------- CRUD

router.post("/", requireAdmin, async (req, res) => {
  const name = String(req.body?.name ?? "").trim();
  const libId = String(req.body?.libId ?? req.body?.symbol ?? "").trim();
  if (!name || !libId) return res.status(400).json({ error: "name 与 libId 不能为空" });
  try {
    const row = await createSpecPart({
      name,
      libId,
      kind: String(req.body?.kind ?? "other"),
      footprint: req.body?.footprint ? String(req.body.footprint) : null,
      description: req.body?.description ? String(req.body.description) : null,
      keywords: req.body?.keywords ? String(req.body.keywords) : null,
      integration: req.body?.integration ? String(req.body.integration) : null,
      pins: readPins(req.body),
      // 新建一律为候选：必须先试跑通过再启用
      enabled: false,
      priority: req.body?.priority,
      sortOrder: req.body?.sortOrder,
      source: String(req.body?.source ?? "manual"),
      license: req.body?.license ? String(req.body.license) : null,
    });
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "同一 symbol + footprint 已存在" });
    }
    res.status(500).json({ error: err?.message ?? "创建器件失败" });
  }
});

router.put("/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "无效的 ID" });
  try {
    const existing = await getSpecPart(id);
    if (!existing) return res.status(404).json({ error: "器件不存在" });

    // 启用门禁：必须先试跑通过；force=true 留给运维应急
    const enabling = readEnabled(req.body) === true && existing.enabled !== 1;
    const force = req.body?.force === true;
    if (enabling && existing.verify_status !== "ok" && !force) {
      return res.status(409).json({
        error: "该器件尚未通过试跑，请先点「试跑」；确需强制启用可在请求里加 force=true",
      });
    }

    const pins = readPins(req.body);
    const ok = await updateSpecPart(id, {
      ...(req.body?.kind !== undefined ? { kind: String(req.body.kind) } : {}),
      ...(req.body?.name !== undefined ? { name: String(req.body.name) } : {}),
      ...(req.body?.libId !== undefined ? { libId: String(req.body.libId) } : {}),
      ...(req.body?.footprint !== undefined
        ? { footprint: req.body.footprint ? String(req.body.footprint) : null }
        : {}),
      ...(req.body?.description !== undefined
        ? { description: req.body.description ? String(req.body.description) : null }
        : {}),
      ...(req.body?.keywords !== undefined
        ? { keywords: req.body.keywords ? String(req.body.keywords) : null }
        : {}),
      ...(req.body?.integration !== undefined
        ? { integration: req.body.integration ? String(req.body.integration) : null }
        : {}),
      ...(pins !== undefined ? { pins } : {}),
      ...(req.body?.enabled !== undefined ? { enabled: readEnabled(req.body) } : {}),
      ...(req.body?.priority !== undefined ? { priority: req.body.priority } : {}),
      ...(req.body?.sortOrder !== undefined ? { sortOrder: req.body.sortOrder } : {}),
    });
    if (!ok) return res.status(404).json({ error: "器件不存在" });
    res.json(await getSpecPart(id));
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "同一 symbol + footprint 已存在" });
    }
    res.status(500).json({ error: err?.message ?? "更新器件失败" });
  }
});

/**
 * 试跑门禁：把单器件编译成最小板，验证 symbol/footprint/引脚可用。
 * 通过（verify_status=ok）之后才允许启用；耗时约 20–60 秒。
 */
router.post("/:id/verify", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "无效的 ID" });
  try {
    const row = await getSpecPart(id);
    if (!row) return res.status(404).json({ error: "器件不存在" });
    const outcome = await verifySpecPartRow(row);
    const updated = await markSpecPartVerified(id, {
      ok: outcome.ok,
      error: outcome.error,
      metrics: outcome.metrics
        ? { ...outcome.metrics, toleratedDrc: outcome.toleratedDrc ?? 0 }
        : null,
    });
    res.json({ ok: outcome.ok, error: outcome.error, metrics: outcome.metrics, part: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "试跑失败" });
  }
});

router.delete("/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "无效的 ID" });
  try {
    const [row] = await getSpecPartsByIds([id]);
    if (!row) return res.status(404).json({ error: "器件不存在" });
    const ok = await deleteSpecPart(id);
    if (!ok) return res.status(404).json({ error: "器件不存在" });
    // 目录条目删掉后，curated 里的库文件（符号/封装）也一起清掉；官方库不动
    const cleanup = removeCuratedSymbols([row.lib_id]);
    // 只要动过库文件（哪怕只是从多 symbol 的库里删掉一个）就要重建索引
    if (cleanup.symbolsRemoved > 0) resetPartLibrary();
    res.json({ deleted: true, cleanup });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "删除器件失败" });
  }
});

/**
 * 导入 ingest 快照（服务端没有 KiCad 库时用）：
 *   { snapshot: { entries, catalogVersion } } 或 { entries: [...] }
 * 导入一律为候选（enabled=0）；启用必须走 PUT + 试跑门禁。
 */
router.post("/import", requireAdmin, async (req, res) => {
  const snapshot = req.body?.snapshot ?? req.body;
  const entries = Array.isArray(snapshot?.entries)
    ? snapshot.entries
    : Array.isArray(req.body?.entries)
      ? req.body.entries
      : [];
  if (!entries.length) return res.status(400).json({ error: "没有可导入的器件（entries 为空）" });

  const catalogVersion =
    typeof snapshot?.catalogVersion === "string" ? snapshot.catalogVersion : null;
  try {
    const result = await importSpecParts(entries, {
      enabled: false,
      source: "kicad",
      catalogVersion,
    });
    res.json({ ...result, enabled: false, catalogVersion });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "导入失败" });
  }
});

export default router;
