// 从厂商平台前端源码里抽取「软件固件（产品版本 JSON）分支」的模组能力字典，
// 生成 src/software/productjson/modules/productjson-modules.json。
//
// 为什么要脚本：引脚表只存在于平台前端（PinConfig*.vue 的 actionOptions + defaultConfig），
// module_id / p_system 只存在于平台数据库（/product/getModule），两边都不在生成器仓库里。
// 手工抄 8 个模组 × 十几条引脚既慢又容易错，所以这里做成可重跑的抽取脚本。
//
// 用法（开发机，需要本地有平台源码）：
//   $env:PLATFORM_FRONT_DIR="G:\ruanjianshipengfei\zngy\front\newhome\src\view\product\component"
//   npx tsx scripts/productjson-modules.ts
//
// 数据来源：
//   * module_id / p_system / chip：平台 GET /product/getModule（demoapi.aimachip.com），
//     2026-12-08 实测；同型号多条目取「产品名与模组名一致」的那条（如 SU-03T=6、SU-23T=24、SU-63T=20）；
//   * 引脚：PinConfig*.vue 的 actionOptions（功能候选）+ defaultConfig（默认引脚/参数），按数组下标一一对应；
//   * 发音人：GET /SdkYzs/getInformant（yzs 族 7 个）与 GET /SdkQytl/getInformant（qytl 族 24 个）；
//   * signal 默认值：SignalYzsM/B/L.vue 的 data().signal，qytl 族取线上产品导出值（CI-95C1 用 V00591 level 1）。

import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const FRONT_DIR =
  process.env.PLATFORM_FRONT_DIR ||
  String.raw`G:\ruanjianshipengfei\zngy\front\newhome\src\view\product\component`;
const OUT = path.resolve("src/software/productjson/modules/productjson-modules.json");

// ---------------------------------------------------------------- 平台侧元数据
interface ModuleSpec {
  name: string;
  aliases: string[];
  moduleId: number;
  pSystem: string;
  family: "yzs" | "qytl";
  chip: string;
  languages: string[];
  flashKb: number;
  /** 引脚来源：文件名 + 两个数组名 */
  pins: { file: string; options: string; config: string };
  signal: Record<string, unknown>;
  signalEnums: Record<string, unknown[]>;
  supports: Record<string, boolean>;
  /** 生成器侧默认值（如 SU-63T 默认开小程序 iot.enable） */
  defaults?: Record<string, unknown>;
  voice: { speaker: string; volume: number; speed: number; brightness: number };
  uartPriority: string[];
}

const QYTL_SUPPORTS = {
  iot: false,
  mcp: false,
  study: true,
  help: true,
  comm_config: false,
  audio_config: true,
  optimize: true,
  timers: true,
  ir: true,
};

const YZS_SUPPORTS = {
  iot: false,
  mcp: false,
  study: true,
  help: true,
  comm_config: false,
  audio_config: true,
  optimize: true,
  timers: true,
  ir: false,
};

const SIGNAL_ENUMS_YZS = {
  number: ["1", "2"],
  field: ["far", "near"],
  denoise: ["0", "1"],
  ace: [""],
  bt_music: ["0", "1"],
};

const SIGNAL_ENUMS_QYTL = {
  number: ["1", "2"],
  field: ["far", "near"],
  denoise: ["0", "1"],
  aec: ["disable", "enable"],
  dnn_level: [1, 2],
  zi_ran_shuo: ["0", "1", "2"],
  alg_use: [
    "asr",
    "asr+bf",
    "asr+aec",
    "asr+aec+denoise_nn",
    "asr+doa",
    "asr+cwsl",
    "asr+cwsl+aec",
    "asr+cwsl+doa",
    "asr+cwsl+aec+denoise_nn",
    "asr+vpr",
    "asr+wman_vpr",
    "asr+dereverb",
  ],
};

/** JL-17T（杰理 AC791N）的 signal 选项：SignalJlAc791n.vue 的固定字段（双 MIC 不可选、无 AEC 开关） */
const JL_SIGNAL_ENUMS = {
  number: ["1", "2"],
  field: ["near", "far"],
  denoise: ["0", "1"],
  ace: [""],
};

const MODULES: ModuleSpec[] = [
  {
    // SU-03T：蜂鸟M US516P6；平台 module_id=6。芯片名与平台条目「SU-10A」同族，
    // 但硬件/器件目录里的 SU-03T 就是 module 6。
    name: "SU-03T",
    aliases: ["SU03T", "SU-03T1", "US516P6"],
    moduleId: 6,
    pSystem: "yzs1",
    family: "yzs",
    chip: "US516P6",
    languages: ["cn", "en"],
    flashKb: 2048,
    pins: { file: "PinConfig.vue", options: "actionOptions", config: "defaultConfig" },
    signal: { number: "1", field: "far", denoise: "0", ace: "" },
    signalEnums: SIGNAL_ENUMS_YZS,
    supports: { ...YZS_SUPPORTS, ir: true },
    // 平台 JL 版本页 CustomVoice.vue 的默认音色/音量（真实产品多为 kiyo + volume 50）
    voice: { speaker: "kiyo", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART1", "UART0"],
  },
  {
    // SU-23T：蜂鸟LPro US513U61；平台 module_id=24（「中文语音模块」用的就是它）。
    name: "SU-23T",
    aliases: ["SU23T", "US513U61"],
    moduleId: 24,
    pSystem: "yzs_hb_lpro2",
    family: "yzs",
    chip: "US513U61",
    languages: ["cn", "en"],
    flashKb: 1024,
    pins: { file: "PinConfigYzsL.vue", options: "actionOptions", config: "defaultConfig" },
    signal: { number: "1", field: "far", ace: "" },
    signalEnums: SIGNAL_ENUMS_YZS,
    supports: { ...YZS_SUPPORTS, study: false, ir: false },
    voice: { speaker: "xiaofeng", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART0", "UART1"],
  },
  {
    // SU-63T：蜂鸟B US665P31（正式服 getModule 的 chip 字段，旧称 US665P3）；
    // 平台 module_id=20。蓝牙双模，只有中文。
    name: "SU-63T",
    aliases: ["SU63T", "US665P31", "US665P3"],
    moduleId: 20,
    pSystem: "yzs_hb_b_bt",
    family: "yzs",
    chip: "US665P31",
    languages: ["cn"],
    flashKb: 1024,
    pins: { file: "PinConfigYzsB.vue", options: "actionOptions", config: "defaultConfig" },
    signal: { number: "1", field: "far", ace: "", bt_music: "0" },
    signalEnums: SIGNAL_ENUMS_YZS,
    // SU-63T 是蓝牙双模，平台默认要开小程序（不开 SDK 走无蓝牙的 HB_B）
    supports: { ...YZS_SUPPORTS, iot: true, study: false, ir: false },
    defaults: { iot: { enable: true } },
    voice: { speaker: "kiyo", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART2", "UART1", "UART0"],
  },
  {
    // CI-95C1：CI1311，1MB Flash；正式服 module_id=39（测试服 28）。与 CI-95C2 共用 1312/1311 引脚表。
    // 1MB 只能用 level 1 声学模型，默认 V00591（安静环境 0.6M）。
    name: "CI-95C1",
    aliases: ["CI95C1", "CI1311"],
    moduleId: 39,
    pSystem: "qytl_ci1311",
    family: "qytl",
    chip: "CI1311",
    languages: ["cn", "en", "jp", "kr"],
    flashKb: 1024,
    pins: { file: "PinConfigQytl.vue", options: "actionOptions_1312", config: "defaultConfig_1312" },
    signal: { number: "1", field: "far", denoise: "0", aec: "disable", ACmodel: "V00591", alg_use: "asr" },
    signalEnums: SIGNAL_ENUMS_QYTL,
    supports: QYTL_SUPPORTS,
    voice: { speaker: "xiaoying_gaoxing", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART1", "UART0"],
  },
  {
    // CI-95C2：CI1312，2MB Flash；正式服 module_id=38（测试服 27）。别名带「CI-95C」通用写法，
    // 需求只写 CI-95C 时按 2MB 版本生成（与 CI-73T 的处理一致，见下方说明）。
    name: "CI-95C2",
    aliases: ["CI95C2", "CI-95C"],
    moduleId: 38,
    pSystem: "qytl_ci1312",
    family: "qytl",
    chip: "CI1312",
    languages: ["cn", "en", "jp", "kr"],
    flashKb: 2048,
    pins: { file: "PinConfigQytl.vue", options: "actionOptions_1312", config: "defaultConfig_1312" },
    signal: {
      number: "1",
      field: "far",
      denoise: "0",
      aec: "disable",
      ACmodel: "V00864",
      dnn_level: 2,
      zi_ran_shuo: "0",
      alg_use: "asr",
    },
    signalEnums: SIGNAL_ENUMS_QYTL,
    supports: QYTL_SUPPORTS,
    voice: { speaker: "xiaoying_gaoxing", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART1", "UART0"],
  },
  {
    // CI-73T1：CI13241（1MB）；平台 module_id=42。CI-LC 工具链（jx_ci13lc_dev），
    // dnn_level 固定 2，所以默认声学模型用 0.6M 的 V00923。
    name: "CI-73T1",
    aliases: ["CI73T1", "CI-13241", "CI1324"],
    moduleId: 42,
    pSystem: "qytl_ci13241",
    family: "qytl",
    chip: "CI13241",
    languages: ["cn", "en", "jp", "kr"],
    flashKb: 1024,
    pins: { file: "PinConfigQytl.vue", options: "actionOptions_1324x", config: "defaultConfig_1324x" },
    signal: {
      number: "1",
      field: "far",
      denoise: "0",
      aec: "disable",
      ACmodel: "V00923",
      dnn_level: 2,
      zi_ran_shuo: "0",
      alg_use: "asr",
    },
    signalEnums: SIGNAL_ENUMS_QYTL,
    supports: QYTL_SUPPORTS,
    voice: { speaker: "xiaoying_gaoxing", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART1", "UART0"],
  },
  {
    // CI-73T2：CI13242（2MB）；平台 module_id=43。别名带「CI-73T」与「CI1324」，
    // 需求只写 CI-73T / CI1324 时按 2MB 版本生成（1MB 需要明确写 CI-73T1）。
    name: "CI-73T2",
    aliases: ["CI73T2", "CI-73T", "CI-13242", "CI1324"],
    moduleId: 43,
    pSystem: "qytl_ci13242",
    family: "qytl",
    chip: "CI13242",
    languages: ["cn", "en", "jp", "kr"],
    flashKb: 2048,
    pins: { file: "PinConfigQytl.vue", options: "actionOptions_1324x", config: "defaultConfig_1324x" },
    signal: {
      number: "1",
      field: "far",
      denoise: "0",
      aec: "disable",
      ACmodel: "V00864",
      dnn_level: 2,
      zi_ran_shuo: "0",
      alg_use: "asr",
    },
    signalEnums: SIGNAL_ENUMS_QYTL,
    supports: QYTL_SUPPORTS,
    voice: { speaker: "xiaoying_gaoxing", volume: 100, speed: 50, brightness: 50 },
    uartPriority: ["UART1", "UART0"],
  },
  {
    // JL-17T：杰理 AC791N 离线语音 + 大模型模组。
    // 模组名称 JL-17T，小程序机型 ID 为 JL_17T。
    // 平台侧（SdkH::generateSdkCommon）把 jl_ac791n 交给 SdkYzs（云知声算法）生成，
    // 版本页却是独立的 JlAc791n.vue：signal 用 SignalJlAc791n，引脚表用 PinConfigJlAc791n，
    // comm_config 是 JL 专用的 wifi/ble 结构（生成器 normalize.ts 里补全量默认值）。
    name: "JL-17T",
    aliases: [],
    moduleId: 52,
    pSystem: "jl_ac791n",
    family: "yzs", // 云知声算法族：自学习/信号块与 yzs 同模板
    chip: "JL-AC7911",
    languages: ["cn"], // 平台 SelectLanguage：jl_ac791n 不在 en/jp/kr 白名单里
    flashKb: 8192, // FirmwareH::getFileMaxSize 对 jl_ac791n 返回 8MB
    pins: { file: "PinConfigJlAc791n.vue", options: "actionOptions", config: "defaultConfig" },
    // aec_gain 平台真实导出是数字 70（SignalJlAc791n.vue 初值是字符串，保存时转 number）
    signal: { number: "1", field: "far", denoise: "0", ace: "", aec_gain: 70 },
    signalEnums: JL_SIGNAL_ENUMS,
    // 平台 JL 支持小程序（WiFi+BLE+大模型），且平台真实产品默认开启（iotserver=enable）；
    // 生成器默认也开启，用户明确说不要小程序时 spec.iot.enable=false 关闭。
    supports: { ...YZS_SUPPORTS, iot: true, mcp: true, agent: true, ota: true, lvgl: true, lte: true, touch: true, translate: true, comm_config: true },
    // MCP / 智能体 / 翻译 / 屏(LVGL) / 4G(LTE) 默认关闭；小程序默认开启
    defaults: {
      iot: { enable: true, profileId: "JL_17T" },
      comm: { wifiName: "JL-17T", bleName: "JL-17T" },
    },
    // 平台 JL 版本页 CustomVoice.vue 默认音色/音量（真实产品多为 kiyo + volume 50）
    voice: { speaker: "kiyo", volume: 50, speed: 50, brightness: 50 },
    // 默认引脚表里 PA6/PA5（脚 6/7）就是 UART0_RX/TX；UART1 复用 USB_DM/DP，
    // 选它会把 USB 脚改写成串口，偏离平台默认配置。UART0 优先（LTE 开启时平台会占用 UART0）。
    uartPriority: ["UART0", "UART1", "UART2"],
  },
];

// ---------------------------------------------------------------- 抽取工具
function extractArray(src: string, name: string): any[] {
  const marker = `const ${name} = [`;
  const start = src.indexOf(marker);
  if (start < 0) throw new Error(`在平台前端源码里找不到 ${name}`);
  let depth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let j = start + marker.length - 1; j < src.length; j += 1) {
    const ch = src[j];
    const next = src[j + 1];
    // 注释/字符串里的括号不参与配对：PinConfigJlAc791n.vue 的行尾注释里就有 `]`
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        j += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\") j += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      j += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      j += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) {
        // 平台源码里只有对象/数组字面量与注释，直接当表达式求值（本地可信源码）
        return new Function(`return ${src.slice(start + marker.length - 1, j + 1)}`)();
      }
    }
  }
  throw new Error(`${name} 括号不配对`);
}

function buildPins(spec: ModuleSpec): any[] {
  const file = path.join(FRONT_DIR, spec.pins.file);
  const src = readFileSync(file, "utf8");
  const options = extractArray(src, spec.pins.options);
  const config = extractArray(src, spec.pins.config);
  if (options.length !== config.length) {
    throw new Error(
      `${spec.name}: actionOptions(${options.length}) 与 defaultConfig(${config.length}) 数量不一致`,
    );
  }
  return config.map((row: any, i: number) => ({
    pin: String(row.pin),
    default_function: row.function,
    functions: options[i],
    params: row.params,
  }));
}

function uartDefaults(pins: any[]): Record<string, unknown> {
  const fallback = {
    baud_rate: 9600,
    data_bits: 8,
    stop_bits: 1,
    parity_bits: "none",
    rx_mode: "0",
    rx_head: "AA 55",
    rx_foot: "55 AA",
  };
  const rx = pins.find((p) => String(p.default_function).endsWith("_RX"));
  const tx = pins.find((p) => String(p.default_function).endsWith("_TX"));
  const out: Record<string, unknown> = { ...fallback };
  if (tx) {
    for (const k of ["baud_rate", "data_bits", "stop_bits", "parity_bits"]) {
      if (tx.params?.[k] !== undefined) out[k] = tx.params[k];
    }
  }
  if (rx) {
    for (const k of ["rx_mode", "rx_head", "rx_foot"]) {
      if (rx.params?.[k] !== undefined) out[k] = rx.params[k];
    }
  }
  return out;
}

/** 平台 yzs 族发音人（/SdkYzs/getInformant，2026-12-08 实测 7 个，origin=1/lang=0） */
const YZS_SPEAKERS = [
  { id: 1, name: "萱萱", name_pinyin: "xuanxuan", i_type: "甜美女生", origin: 1, lang: 0 },
  { id: 2, name: "玲玲", name_pinyin: "lingling", i_type: "台湾女生", origin: 1, lang: 0 },
  { id: 3, name: "糖糖", name_pinyin: "tangtang", i_type: "活泼女生", origin: 1, lang: 0 },
  { id: 4, name: "KiYo", name_pinyin: "kiyo", i_type: "可爱女生", origin: 1, lang: 0 },
  { id: 5, name: "小雯", name_pinyin: "xiaowen", i_type: "女播音员", origin: 1, lang: 0 },
  { id: 6, name: "小峰", name_pinyin: "xiaofeng", i_type: "男播音员", origin: 1, lang: 0 },
  { id: 7, name: "天天", name_pinyin: "tiantian", i_type: "天真男生", origin: 1, lang: 0 },
];

function speakersFor(spec: ModuleSpec, qytlSpeakers: Record<string, any[]>): Record<string, any[]> {
  if (spec.family === "qytl") return qytlSpeakers;
  const out: Record<string, any[]> = { cn: YZS_SPEAKERS };
  if (spec.languages.includes("en")) out.en = YZS_SPEAKERS;
  return out;
}

// ---------------------------------------------------------------- 组装
const basePath = path.resolve("vendor/productjson-ts/data/capability.json");
const base = JSON.parse(readFileSync(basePath, "utf8")) as any;
const qytlSpeakers = base.modules["CI-03T"].speakers as Record<string, any[]>;

const modules: Record<string, any> = {};
for (const spec of MODULES) {
  const pins = buildPins(spec);
  if (spec.pSystem === "jl_ac791n") {
    for (const [pin, fn] of [["5","IIC_SCL"], ["4","IIC_SDA"], ["34","LCD_TOUCH_INT"]]) {
      const row = pins.find(p => String(p.pin) === pin);
      if (!row.functions.includes(fn)) row.functions.push(fn);
    }
  }
  const langKey = spec.languages[0];
  const speakers = speakersFor(spec, qytlSpeakers);
  const speaker = speakers[langKey]?.find((s) => s.name_pinyin === spec.voice.speaker);
  if (!speaker && spec.family === "qytl") {
    // qytl 的默认发音人不在第一个语言里时，退回列表第一个
    console.warn(`${spec.name}: 默认发音人 ${spec.voice.speaker} 不在列表，改用第一个`);
  }
  modules[spec.name] = {
    module_id: spec.moduleId,
    p_system: spec.pSystem,
    family: spec.family,
    chip_type: spec.chip,
    language_default: langKey,
    languages: spec.languages,
    supports: spec.supports,
    ...(spec.defaults ? { defaults: spec.defaults } : {}),
    flash_limit_kb: spec.flashKb,
    signal_default: spec.signal,
    signal_enums: spec.signalEnums,
    pins,
    speakers,
    default_env: { goods_id: 1, scene_id: 1, module_id: spec.moduleId },
    default_voice: spec.voice,
    uart_priority: spec.uartPriority,
    uart_defaults: uartDefaults(pins),
    baud_rates: [4800, 9600, 19200, 38400, 57600, 115200, ...(spec.pSystem === "jl_ac791n" ? [921600] : [])],
    aliases: spec.aliases,
  };
  console.log(
    `${spec.name}: pin=${pins.length} speakers=${Object.entries(speakers)
      .map(([k, v]) => `${k}:${v.length}`)
      .join("/")} uart=${JSON.stringify(uartDefaults(pins))}`,
  );
}

const doc = {
  _comment:
    "软件固件（产品版本 JSON）分支的本地扩展模组字典。由 scripts/productjson-modules.ts 从厂商平台前端" +
    "（PinConfig*.vue）、/product/getModule、/SdkYzs/getInformant、/SdkQytl/getInformant 抽取生成；" +
    "运行时由 src/software/productjson/lib.ts 合并进 vendor 能力字典（data.registerModules）。" +
    "defaults 是生成器侧默认值（如 SU-63T 默认开小程序）。改这里之前先确认平台侧 module_id / p_system / 引脚表仍然一致。",
  modules,
};
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(doc, null, 2) + "\n", "utf8");
console.log(`\n写入 ${OUT}（${Object.keys(modules).length} 个模组）`);
