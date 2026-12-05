/** 包的公开入口（barrel）。
 *
 * 供「装成依赖后按包名 import」的用法：
 *
 * ```ts
 * import { build, validate } from "@aimachip/productjson";
 * ```
 *
 * 细分入口也能单独引（见 package.json 的 exports）：
 * `@aimachip/productjson/normalize`、`/validate`、`/live`、`/data`、`/wrap`。
 */

export { build, Builder, dumps, STRING_BLOCKS } from "./normalize.ts";
export { validate, Report, decodeBlocks, checkStructure, checkSemantics, checkCompileContract } from "./validate.ts";
export { LiveClient, PlatformError, encodeCfg, decodeCfg, DEFAULT_BASE, STATUS_WAIT, STATUS_RUNNING, STATUS_DONE, STATUS_FAIL, STATUS_TEXT } from "./live.ts";
export { wrapModelJson, realSamples, sampleRoots } from "./wrap.ts";
export { SpecError, DataError } from "./errors.ts";
export * as data from "./data.ts";
export type {
  ProductJson,
  VersionJson,
  ModuleCapability,
  PinCapability,
  Speaker,
  AcousticModel,
  ReportItem,
  Severity,
  BlockKind,
} from "./types.ts";
