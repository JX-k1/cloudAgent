import {
  getModuleChipById,
  getModuleChipByName,
  listEnabledModuleChips,
  type ModuleChipRow,
} from "../../db/moduleChips";
import type { BriefRecommendation, RequirementBrief } from "./requirementBrief";

export interface ResolvedTargetChip {
  id: number;
  name: string;
  type: "chip" | "module";
  environmentId: string | null;
  /** selected=会话/产品里已指定；model=模型在需求简报里自主选定 */
  source: "selected" | "model";
}

type ChipKind = "chip" | "module";

function toResolvedChip(
  chip: ModuleChipRow,
  source: ResolvedTargetChip["source"],
): ResolvedTargetChip {
  const environmentId = String(chip.environment_id || "").trim();
  return {
    id: chip.id,
    name: chip.name,
    type: chip.type === "module" ? "module" : "chip",
    environmentId: environmentId || null,
    source,
  };
}

/** 解析能力目录 id（chip:3 / module:5），也容忍模型只返回裸数字 id */
function parseCatalogId(
  value: string | null | undefined,
): { type: ChipKind | null; id: number } | null {
  const text = String(value || "").trim();
  if (!text) return null;
  const matched = /^(chip|module):(\d+)$/i.exec(text);
  if (matched) {
    return {
      type: matched[1].toLowerCase() as ChipKind,
      id: Number(matched[2]),
    };
  }
  if (/^\d+$/.test(text)) return { type: null, id: Number(text) };
  return null;
}

function normalizeChipName(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[\s\-—_/\\|,，、.。:：()（）[\]{}"'“”]+/g, "");
}

/**
 * 名称兜底匹配：只接受“忽略大小写和符号后完全一致”的名称。
 * 不做包含/前缀匹配，避免把“ESP32-S3”错配到“ESP32”而接错执行环境。
 */
async function findChipByName(name: string): Promise<ModuleChipRow | null> {
  const text = String(name || "").trim();
  if (!text) return null;
  try {
    const exact = await getModuleChipByName(text);
    if (exact) return exact;

    const target = normalizeChipName(text);
    if (!target) return null;
    const normalized = (await listEnabledModuleChips()).find(
      (chip) => normalizeChipName(chip.name) === target,
    );
    return normalized ?? null;
  } catch {
    // 名称匹配只是增强，数据库异常时交给调用方走默认执行环境
    return null;
  }
}

async function findChipByRecommendation(
  item: BriefRecommendation,
): Promise<ModuleChipRow | null> {
  const parsed = parseCatalogId(item.catalogId);
  if (parsed) {
    try {
      const chip = await getModuleChipById(parsed.id);
      if (chip && (!parsed.type || chip.type === parsed.type)) return chip;
    } catch {
      // 目录 id 失效时继续按名称匹配
    }
  }
  return findChipByName(item.name);
}

/**
 * 目标芯片由模型自主判断，不向用户发起“选择芯片”的交互：
 * 优先采用模型在需求简报 recommendations 里选定的 chip/module
 * （它会结合用户最新一句里“换成 XX”之类的要求），
 * 模型没有给出芯片时沿用会话里已指定的芯片，最后才回落到平台默认执行环境。
 */
export async function resolveTargetChipFromBrief(
  brief: RequirementBrief,
  options: { selectedModuleChipId?: number | null } = {},
): Promise<ResolvedTargetChip | null> {
  const recommendations = (brief.recommendations || [])
    .filter((item) => item.kind === "chip" || item.kind === "module")
    .sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required)));

  for (const item of recommendations) {
    const chip = await findChipByRecommendation(item);
    if (chip) return toResolvedChip(chip, "model");
  }

  const selectedId = options.selectedModuleChipId ?? null;
  if (selectedId) {
    try {
      const selected = await getModuleChipById(selectedId);
      if (selected) return toResolvedChip(selected, "selected");
    } catch {
      // 已指定的芯片读取失败时交给调用方走默认执行环境
    }
  }
  return null;
}
