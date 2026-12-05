/** 与 Python 版 pj/data.py 对齐的字典加载层。 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DataError } from "./errors.ts";
import type { AcousticModel, ModuleCapability } from "./types.ts";

/** data/ 与 src/ 平级。 */
export const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));

const cache = new Map<string, unknown>();

export function load<T = unknown>(name: string): T {
  const hit = cache.get(name);
  if (hit !== undefined) return hit as T;
  const path = DATA_DIR + name;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new DataError(`数据文件不存在: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new DataError(`数据文件不是合法 JSON: ${path} (${(e as Error).message})`);
  }
  cache.set(name, parsed);
  return parsed as T;
}

export type Enums = Record<string, any>;

export function enums(): Enums {
  return load<Enums>("enums.json");
}

export function columns(): any {
  return load("columns.json");
}

export function modules(): Record<string, ModuleCapability> {
  return load<{ modules: Record<string, ModuleCapability> }>("capability.json").modules;
}

/** 按 模组名 / p_system / module_id 取能力字典。 */
export function capability(key: string | number): ModuleCapability {
  const mods = modules();
  if (typeof key === "number" || /^\d+$/.test(String(key).trim())) {
    for (const cap of Object.values(mods)) {
      if (Number(cap.module_id) === Number(key)) return cap;
    }
    throw new DataError(`未知 module_id: ${key}（已支持：${Object.keys(mods).join(", ")}）`);
  }
  const k = String(key).trim();
  for (const [name, cap] of Object.entries(mods)) {
    if (name.toUpperCase() === k.toUpperCase() || String(cap.p_system).toLowerCase() === k.toLowerCase()) {
      return cap;
    }
  }
  throw new DataError(`未知模组: ${key}（已支持：${Object.keys(mods).join(", ")}）`);
}

/** 校验器用：按 p_system 找能力字典，找不到返回 null（不抛错，降级为告警）。 */
export function findByPSystem(pSystem?: string | null): ModuleCapability | null {
  if (!pSystem) return null;
  for (const cap of Object.values(modules())) {
    if (String(cap.p_system).toLowerCase() === String(pSystem).toLowerCase()) return cap;
  }
  return null;
}

export function limits(): any {
  return enums().limits;
}

/** CI 系列可选声学模型（value/label/level/lang/size）。 */
export function acousticModels(): AcousticModel[] {
  return load<{ models: AcousticModel[] }>("acoustic_models.json").models;
}

/** 按 ACmodel 取值查模型；找不到返回 null。 */
export function acousticModel(value?: string | null): AcousticModel | null {
  if (!value) return null;
  for (const m of acousticModels()) {
    if (String(m.value).toUpperCase() === String(value).toUpperCase()) return m;
  }
  return null;
}

export function moduleNames(): string[] {
  return Object.keys(modules());
}
