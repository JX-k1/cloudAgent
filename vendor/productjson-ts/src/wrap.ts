/** 与 Python 版 `pj/cli.py` 里的 `_wrap_model_json` / `_real_samples` 对齐的工具函数。
 *
 * 单独成文件，方便 cli.ts 与 parity 测试共用。
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as data from "./data.ts";
import type { ProductJson, VersionJson } from "./types.ts";

/** 默认回归样本根目录。
 *
 * 优先用包里自带的 fixture 副本（`tests/fixtures/samples`），这样整个包换个项目也能跑；
 * 再兜底到本机的前端/芯片仓库样本目录（不存在会被跳过）。
 */
const DEFAULT_ROOTS = [
  fileURLToPath(new URL("../tests/fixtures/samples", import.meta.url)),
  String.raw`G:\ruanjianshipengfei\chip`,
];

/** 样本根目录。
 *
 * - 设了 `PRODUCTJSON_SAMPLES`：按它走（多个用 path.delimiter 分隔），全都要
 * - 没设：**只用第一个存在的默认根**（fixture 优先，其次本机芯片仓库），
 *   避免同一批样本被跑两遍
 */
export function sampleRoots(): string[] {
  const env = process.env.PRODUCTJSON_SAMPLES;
  if (env) return env.split(delimiter).filter(Boolean);
  const first = DEFAULT_ROOTS.find(isDir);
  return first ? [first] : [...DEFAULT_ROOTS];
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 递归找出所有 model.json，按路径排序（与 Python 版的 sorted() 一致）。
 *
 * 两种命名都认：`model.json`（芯片仓库里的原始布局）和 `*.model.json`
 * （fixture 里扁平存的副本）。
 */
export function realSamples(roots?: string[]): string[] {
  const out: string[] = [];
  const isSample = (n: string) => n === "model.json" || n.endsWith(".model.json");
  for (const root of roots ?? sampleRoots()) {
    if (!isDir(root)) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop()!;
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const n of names) {
        const p = join(dir, n);
        if (isSample(n)) out.push(p);
        else if (isDir(p)) stack.push(p);
      }
    }
  }
  return out.sort();
}

const OBJECT_BLOCKS = new Set([
  "signal", "wakeup", "cmd", "custom_voice", "other_config", "study_config",
]);

const BLOCKS = [
  "signal", "wakeup", "cmd", "action_config", "pin_config",
  "custom_voice", "other_config", "var_config", "optimize_config",
  "study_config", "help_config", "ext_config", "audio_config",
];

/** 把编译格式 model.json 包成导入格式（配置块转字符串），用于回归校验。
 *
 * 剥离 qytlModel（服务端训练产物，不应出现在待导入文件里）。
 */
export function wrapModelJson(path: string): ProductJson {
  const m = JSON.parse(readFileSync(path, "utf8"));
  const ver: Record<string, unknown> = {};
  for (const b of BLOCKS) {
    const v = m[b];
    if (v === undefined || v === null || v === "") {
      ver[b] = b === "help_config" || b === "ext_config"
        ? ""
        : JSON.stringify(OBJECT_BLOCKS.has(b) ? {} : []);
      continue;
    }
    if (b === "ext_config" && typeof v === "object" && !Array.isArray(v)) {
      const copy: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) if (k !== "qytlModel") copy[k] = val;
      ver[b] = JSON.stringify(copy);
      continue;
    }
    ver[b] = JSON.stringify(v);
  }
  Object.assign(ver, {
    mode: Math.trunc(Number(m.mode ?? 2) || 2),
    version: String(m.version || "20240101001"),
    version_describe: m.version_describe || "",
    status: 1,
    plan_id: 1,
    create_time: Math.trunc(Number(m.sdk_create_time ?? 0) || 0) || 1700000000,
  });
  // model.json 里协议被摊平成 _protocols_，还原成导入格式要回到 comm_config
  const protos: unknown[] = Array.isArray(m._protocols_) ? m._protocols_ : [];
  ver.comm_config = JSON.stringify({
    protocol_ids: protos
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
      .filter((p) => p.id !== undefined && p.id !== null)
      .map((p) => p.id),
  });
  const pSystem = m.p_system || "";
  const cap = data.findByPSystem(pSystem);
  return {
    goods_id: 1,
    scene_id: 1,
    module_id: cap ? Number(cap.module_id) : 1,
    p_name: m.p_name || "sample",
    p_language: m.p_language || "cn",
    _module_name_: m.module_name || "",
    _p_system_: pSystem,
    _export_product_: true,
    _protocol_ids: [],
    _protocol_: [],
    _ver_list: [ver as VersionJson],
  } as ProductJson;
}
