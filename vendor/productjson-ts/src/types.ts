/** TypeScript 移植版 —— 与 Python 版（tools/productjson）行为逐字节对齐。
 *
 * L1 结构 / L2 语义 / L3 编译契约 三层校验的公共常量与报告类型。
 */

export type Severity = "error" | "warn";

/** 校验报告条目。字段名与 Python 版一致，便于两边 diff。 */
export interface ReportItem {
  severity: Severity;
  layer: string;
  code: string;
  path: string;
  message: string;
  suggestion: string;
}

/** 配置块的期望类型：对象 或 数组。 */
export type BlockKind = "object" | "array";

export const BLOCK_KIND: Record<string, BlockKind> = {
  signal: "object",
  wakeup: "object",
  cmd: "object",
  custom_voice: "object",
  other_config: "object",
  study_config: "object",
  help_config: "object",
  ext_config: "object",
  comm_config: "object",
  action_config: "array",
  pin_config: "array",
  var_config: "array",
  optimize_config: "array",
  audio_config: "array",
};

/** 解析后允许是空串（平台老数据格式 `""`）的块。 */
export const ALLOW_EMPTY_STRING = new Set([
  "help_config",
  "ext_config",
  "comm_config",
  "study_config",
]);

/** 产品版本 JSON（导入格式）——只列出会被代码读到的结构，其余保持宽松。 */
export interface ProductJson {
  goods_id?: number;
  scene_id?: number;
  module_id?: number;
  p_name?: string;
  p_language?: string;
  goods_name?: string;
  label?: string | null;
  create_time?: number;
  updata_time?: number | null;
  from_tag?: number;
  id?: number;
  _module_name_?: string;
  _p_system_?: string;
  _export_product_?: boolean;
  _protocol_ids?: number[];
  _protocol_?: unknown[];
  _ver_list?: VersionJson[];
  [k: string]: unknown;
}

/** 版本元素（md_product_sdk 一行）。配置块在导入格式里都是字符串。 */
export interface VersionJson {
  mode?: number;
  version?: string;
  version_describe?: string;
  status?: number;
  plan_id?: number;
  create_time?: number;
  signal?: string;
  wakeup?: string;
  cmd?: string;
  action_config?: string;
  pin_config?: string;
  custom_voice?: string;
  other_config?: string;
  var_config?: string;
  study_config?: string;
  help_config?: string;
  ext_config?: string;
  optimize_config?: string;
  audio_config?: string;
  comm_config?: string | null;
  pin_config_ext?: string | null;
  [k: string]: unknown;
}

/** 一条引脚能力。 */
export interface PinCapability {
  pin: string;
  default_function: string;
  functions: string[];
  params: Record<string, unknown>;
}

/** 一个发音人（来自平台 md_informant）。 */
export interface Speaker {
  id: number;
  name: string;
  name_pinyin: string;
  i_img?: string;
  i_type?: string;
  origin?: number;
  lang?: number;
}

/** 模组能力字典。 */
export interface ModuleCapability {
  module_id: number;
  p_system: string;
  family: string;
  chip_type?: string;
  language_default: string;
  languages: string[];
  supports: Record<string, boolean>;
  flash_limit_kb: number;
  default_env: Record<string, number>;
  signal_default: Record<string, unknown>;
  signal_enums: Record<string, unknown[]>;
  speakers: Record<string, Speaker[]>;
  default_voice?: {
    speaker?: string;
    volume?: number;
    speed?: number;
    brightness?: number;
  };
  uart_priority?: string[];
  uart_defaults: Record<string, unknown>;
  baud_rates?: number[];
  pins: PinCapability[];
  [k: string]: unknown;
}

/** 声学模型条目。 */
export interface AcousticModel {
  value: string;
  label: string;
  remark?: string | null;
  level?: number | null;
  lang?: string | null;
  size?: number | null;
}
