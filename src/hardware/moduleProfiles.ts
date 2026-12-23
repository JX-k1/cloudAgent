import { dcRails } from "./electricalGraph";
import type { InterfaceRequirements } from "./interfaceRequirements";
import { defaultMicSocket, requestedAudioPhrases, requiresI2sAudioAmplifier, wantsDigitalMic } from "./audioRequirements";
export { wantsDigitalMic } from "./audioRequirements";
// 目标模组的「内部已集成外设」知识：硬件生成时用它避免重复设计。
//
// 背景：语音模组（CI-03T / SU-03T / SU-23T…）内部已经带音频 Codec、麦克风偏置/放大和功放，
// 外围只需要一颗 2 脚驻极体 ECM（或直接由模组母座接咪头）。但生成链路里「需求提到麦克风 ->
// 必须放 I2S MEMS 麦克风」是硬规则，模型照做就会给模组再加一套外围咪头/功放电路：
// BOM 冗余、与模组 MIC/SPK 脚冲突，而且板上多出来的 Codec 会让 ERC 更难收敛。
//
// 这里提供两类知识，统一转成 ModulePeripheralProfile：
//   1. 内置资料：按 docs/*-module.md 维护的已知模组（开箱即用）；
//   2. 器件目录：后台「硬件 → 器件目录」里给自建器件填的「内部已集成/应用说明」
//      （integration 字段），按器件名/型号在需求里匹配。
//
// 产物只做三件事：给提示词加约束、修正功能块清单、做一次确定性的冲突检查。

import type { FunctionalBlock } from "./kicadSpecPlan";

/** 麦克风与模组的连接方式 */
export type ModuleMicMode =
  /** 模组内部已含麦克风（或母座），载板不需要任何麦克风器件 */
  | "integrated"
  /** 模组内部只有偏置/放大/Codec，外部需要一颗 2 脚驻极体 ECM 直连 MIC± */
  | "external-element"
  /** 咪头插在模组自己的母座上，载板不设计麦克风电路 */
  | "socket"
  /** 模组没有音频能力（如 ESP32-S3），需要麦克风时用 I2S MEMS */
  | "none"
  | "unknown";

/** 模组电源输入的实测工作范围。用于需求简报与生成前的电压可行性核对。 */
export interface ModulePowerInput {
  pin: string;
  name: string;
  minV: number;
  maxV: number;
  note?: string;
}

export interface ModulePeripheralProfile {
  /** 展示名 */
  name: string;
  /** 用于在需求文本里匹配的型号别名（大写字母/数字比较） */
  aliases?: string[];
  /** 内部已集成的功能（禁止再画外围电路） */
  integrated: string[];
  /** 外部仍然需要的器件/连接（例如 ECM 咪头直连） */
  external: string[];
  mic: ModuleMicMode;
  /** 额外硬性约束（会原样进提示词） */
  rules: string[];
  /** 模组供电脚的允许电压范围；未核实电压范围的模组不要填写 */
  powerInputs?: ModulePowerInput[];
  /** 只记录资料明确给出引脚和电流上限的输出，不能从同系列型号推断。 */
  output3V3?: { pin: string; maxMa: number; exclusive?: boolean; source: string };
  /** 可用硬件 PWM 的模组引脚号，按推荐优先级排列 */
  pwmPins?: string[];
  /** 知识来源：内置资料 / 器件目录 / 两者合并 */
  source: "builtin" | "catalog" | "builtin+catalog";
}

/** 器件目录行里参与匹配的最小字段（避免 hardware 层依赖 db 模块） */
export interface ModuleSpecPartLike {
  name: string;
  lib_id: string;
  description?: string | null;
  keywords?: string | null;
  /** 后台填写的「内部已集成/应用说明」 */
  integration?: string | null;
  enabled?: number;
}

function normalizeToken(value: unknown): string {
  return String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "");
}

/** 咪头/喇叭的落地方式：走端子/排针外接，还是板上放器件本体 */
export type MicInterface = "connector" | "component" | "unknown";

/** 语音模组共用约束：外部只接 ECM，内部带音频 Codec/放大/功放 */
const VOICE_MODULE_RULES = [
  "默认用外接咪头加板上 2P 咪头座，仅明确指定板载 ECM 时用 2 脚驻极体，按规格书接到模组 MIC±/M±：音频 Codec 与放大在模组内部，不要设计 MEMS/I2S 麦克风、独立麦克风放大或功放芯片；偏置/滤波按模组规格书的最小外围即可，不要复刻一整条音频链路。",
  "喇叭直接接模组 SPK±（或 2P 喇叭插座）：功放已集成，不要再加 Audio/Amplifier 功放器件。",
  "咪头/喇叭如果由需求指定走端子外接（PH2.0/2P、PH2.54/2P 等），载板只放对应的 2P 端子（Connector_Generic:Conn_01x02），不要放麦克风/喇叭器件，偏置与放大都在模组内部。",
];

const SPEAKER_AMP_RULE =
  "功放已集成：不要再放 Amplifier_Audio 等功放芯片；Audio 类器件只在需求明确要求独立音频链路时才用。";

export const BUILTIN_MODULE_PROFILES: ModulePeripheralProfile[] = [
  {
    name: "CI-03T 离线语音模组",
    aliases: ["CI-03T", "CI03T", "CI1302"],
    output3V3: { pin: "3", maxMa: 20, exclusive: true, source: "docs/ci03t-module.md" },
    integrated: [
      "音频 Codec：双路 ADC + 单路 DAC",
      "1W Class-AB 功放（SPK± 直推 4/8Ω 喇叭）",
      "麦克风输入与音频放大（MIC±/M1±，外接咪头 + 2P 咪头座）",
      "3V3 输出（脚 3，只能带 <20mA 小负载）",
    ],
    external: ["外接咪头 + 板上 2P 咪头座（经 B1/B2 硅咪偏置、信号走 M1±/M2±）"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "供电：VCC（脚 1）要求 3.6–5.5V（典型 5V），输入电流 >550mA；模组内部已经有 LDO。不要用外部 3.3V LDO 或 3.3V 电源给 VCC 供电；3V3（脚 3）是内部 LDO 的输出，只能带 <20mA 小负载，不能当输入或回灌。",
      "ECM 接法：B1（脚 10）/B2（脚 11）是硅咪偏置电源输出（power_out），ECM 偏置端经 2.2kΩ 接 B1（双咪第二只用 B2），信号端接 M1±（双咪 M2±）；B1/B2 不能接其他负载或并到电源网。",
      "PG_EN（脚 17，PA4）：上电高电平会进入编程/烧录模式——不要把它接到按键上拉或常高网络；复位/配网按键用 PA0/PA1/PA2/PA3 这类普通 GPIO。",
      "串口：UART0（PB5/TX=脚 18、PB6/RX=脚 19）是烧录口，量产预留测试点/排针；与外部 MCU 通信建议用 UART1（PA2=脚 14 TX、PA3=脚 15 RX），IO 是 3.3V 电平——接 5V MCU 要电平转换（TXD 经 N-MOS 上拉到 5V，MCU_TX 经 1k/2k 分压进 RX）。",
      "1V1（脚 4）是内核/预留低功耗输入，正常设计放 nc，不要外接电源；3V3（脚 3）只给 <20mA 负载（如上拉/电平转换），需要更大 3.3V 电流时另加 LDO 到独立网络，不要把 5V 直接接到 3V3。",
    ],
    powerInputs: [{ pin: "1", name: "VCC", minV: 3.6, maxV: 5.5, note: "模组内部已有 LDO，典型 5V 输入" }],
    // PA5/PWM3、PA3/PWM1、PA2/PWM0、PA0/PWM5、PC4/PWM0、PA4/PWM2；PA4 上电为编程脚，排在最后。
    pwmPins: ["16", "15", "14", "6", "7", "17"],
    source: "builtin",
  },
  {
    name: "SU-03T 离线语音模组",
    aliases: ["SU-03T", "SU03T", "SU-03T1"],
    powerInputs: [{ pin: "1", name: "VCC", minV: 3.6, maxV: 5.5 }],
    output3V3: { pin: "3", maxMa: 150, source: "docs/su03t-module.md" },
    integrated: [
      "音频 Codec：模拟 MIC 输入 + Mono 输出",
      "1.6W@8Ω / 2W@4Ω 功放",
      "MIC 输入与放大（MIC+/MIC− 外部接 ECM 咪头）",
      "全双工 UART（3.3V 电平）：B0（脚 14）=TXD、B1（脚 15）=RXD",
      "3V3 输出（脚 3，≤150mA，由模组内部 5V→3.3V LDO 产生）",
    ],
    external: ["外接咪头 + 板上 2P 咪头座（2.2kΩ 偏置）→ 模组 MIC+/MIC−"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "串口对接外部 5V MCU：SU-03T 的 B0（脚 14）=TXD、B1（脚 15）=RXD，都是 3.3V 电平——TXD 经 N-MOS（BSS138）+ 10k 上拉到 5V 接外部 MCU_RX，外部 MCU_TX 经 1k/2k 分压接 B1，不要直连；B6/B7 是串口烧录口、B2/B3 是升级狗口，运行期通信不要占用。",
      "3V3（脚 3）是模组输出（≤150mA）：可以给电平转换/上拉这类小电流负载用，但不要用它给整板供电，也不要把外部 3.3V 灌进这个脚；整板 5V 经保护/滤波后进 VCC（脚 1）。",
    ],
    source: "builtin",
  },
  {
    name: "SU-23T 超低功耗离线语音模组",
    aliases: ["SU-23T", "SU23T"],
    integrated: [
      "单路模拟 MIC 输入（带偏置）",
      "内置功放（3.3V/8Ω 约 0.31W）",
      "3V3（脚 1）是电源输入 2.2–3.6V，不是输出",
    ],
    external: ["外接咪头 + 板上 2P 咪头座 → 模组 M+/M−"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "供电：脚 1 的 3V3 是 3.3V 输入（2.2–3.6V，>300mA），5V 输入必须先经 LDO 降到 3.3V 再接这个脚；它是输入，不能当 3.3V 输出去给别的器件供电，也不要把 5V 直接接上去。",
      "串口：UART0（IO5=脚 10 TX、IO6=脚 11 RX）或 UART1（TX1=脚 14、RX1=脚 15）都能烧录/通信，3.3V 电平——接 5V MCU 要电平转换。",
      "3.3V 供电时功放输出只有 0.31W@8Ω：喇叭按 4Ω/≥1W 或 8Ω/≥0.5W 选，电源按 ≥300mA 设计。",
    ],
    powerInputs: [{ pin: "1", name: "3V3", minV: 2.2, maxV: 3.6, note: "脚 1 是 3.3V 输入，不是输出" }],
    source: "builtin",
  },
  {
    name: "SU-63T 蓝牙双模语音模组",
    aliases: ["SU-63T", "SU63T"],
    integrated: [
      "音频 Codec：双路 16bit DAC + 单路 ADC（MIC 带偏置）",
      "1.1W@8Ω / 1.6W@4Ω 功放",
      "蓝牙天线（模组内部）",
      "3V3 输出（脚 3，≤150mA，PWR=5V 时稳压）",
    ],
    external: ["外接咪头 + 板上 2P 咪头座 → 模组 M+/M−"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "串口：UART1_TX=脚 14、UART1_RX=脚 15（烧录口，3.3V 电平）；UART0/UART2 复用在 PB1/PA0/PA1/PB9/PB10/PB11 上，任选一组做对外通信；接 5V MCU 要电平转换。",
      "PWR（脚 1）2.5–5.5V，典型 3.7V 锂电，电流 >500mA；3V3（脚 3）是输出（≤150mA，PWR=5V 时稳压），可带小负载，不要外灌 3.3V。",
      "底部 7.5mm 是蓝牙天线区：板上不要铺铜/走线，外壳留净空；7 脚是 NC，放 nc。",
    ],
    source: "builtin",
  },
  {
    name: "CI-73T 离线语音模组",
    aliases: ["CI-73T", "CI73T", "CI1324"],
    integrated: [
      "音频 Codec：单路 ADC + 单路 DAC（ALC）",
      "1.1W@8Ω / 1.6W@4Ω PA 功放",
      "没有 3V3 输出脚（脚 3 是 PB7），板上需要 3.3V 时另加 LDO",
    ],
    external: ["外接咪头 + 板上 2P 咪头座 → 模组 MIC±"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "串口：UART0（PB5/TX=脚 18、PB6/RX=脚 19）是烧录口，量产预留测试点；与外部 MCU 通信建议用 UART1（PA2=脚 14 TX、PA3=脚 15 RX），3.3V 电平，接 5V MCU 要电平转换。",
      "1V1（脚 4）是内核电源口/预留低功耗输入，正常放 nc，不要外部供电；本模组没有 3V3 输出，板上用 +3V3 时必须自己加 LDO（Regulator_*）。",
      "PG_EN（脚 17，PA4）：上电高电平会进入编程/烧录模式——不要把它接到按键上拉或常高网络；复位/配网按键用 PA0/PA1/PA2/PA3 这类普通 GPIO。",
      "10/11 脚是 NC（no_connect），必须悬空，不要接任何网络。",
    ],
    source: "builtin",
  },
  {
    name: "CI-95C 离线语音模组",
    aliases: ["CI-95C", "CI95C", "CI-95C1", "CI-95C2"],
    integrated: [
      "音频 Codec + 1.1W@8Ω 功放",
      "咪头 2P/2.0 母座与喇叭 2P/2.54 母座（都在模组上）",
    ],
    external: ["载板只需 5V 电源 + UART0 四根线；需要时用接线端子引出"],
    mic: "socket",
    rules: [
      "咪头与喇叭直接插在模组母座上：载板不要再放麦克风/喇叭器件，也不要设计音频偏置/放大/功放电路。",
      "模组是接线式小板：载板按 5V + UART0（TX0=脚 3、RX0=脚 4）接线端子设计，不按半孔贴装。",
      "UART0 是 5V 电平：接 5V MCU 可直连（建议串 100Ω 限流），接 3.3V MCU 要分压/电平转换；TX0/RX0 同时是烧录口，量产预留测试点。",
      "MIC±（脚 5/6）/SPK±（脚 7/8）是模组两个母座对应的焊盘：载板默认放 nc；需求要求把咪头/喇叭引到载板时只接 2P 端子，仍不要放麦/喇叭器件或做音频电路。",
      "8 个脚只有 VCC/GND/UART0/MIC±/SPK±，没有引出 GPIO：按键、传感器、指示灯之类的控制件都不能挂在这些脚上（尤其不要把按键接到 TX0/RX0），需要按键时说明由外部 MCU 或模组本体处理。",
      "模组内部 3 个 LDO、没有 3V3 输出脚：板上需要 3.3V 时另加 LDO。",
    ],
    source: "builtin",
  },
  {
    name: "JL-17T1 离线语音 + 大模型模组",
    aliases: ["JL-17T1", "JL-17T", "JL17T1", "JL17T"],
    powerInputs: [{ pin: "2", name: "VCC", minV: 2.5, maxV: 5.5 }],
    output3V3: { pin: "35", maxMa: 200, source: "docs/jl17t-module.md" },
    integrated: [
      "音频 Codec：16bit ADC + 双路 MIC 放大",
      "1.1W@8Ω / 1.6W@4Ω 功放",
      "Wi-Fi / BT5.0 与天线",
      "3V3 输出（脚 35，≤200mA）",
    ],
    external: ["外接咪头 + 板上 2P 咪头座 → 模组 M1±/M2±（双咪按 M1/M2 配对）"],
    mic: "external-element",
    rules: [
      ...VOICE_MODULE_RULES,
      "串口：UART0 的 PA5=脚 30（TX）、PA6=脚 29（RX），3.3V 电平，接 5V MCU 要电平转换；UART1 复用在 USB_DM/DP（脚 21/22）与 PH6（脚 34）；DL_L=脚 20 低电平进下载。",
      "IO_VDD（脚 3）与 17/18/19/31/32/33 是 no_connect（符号里已标），必须悬空；VCC 2.5–5.5V、瞬时 800mA，电源走线按 1A 设计。",
      "天线在模组左上角 17.6×6.8mm：下方 3mm 内不得铺铜/走线，外壳避开；3V3 是输出（≤200mA），可给小负载，不要外灌 3.3V。",
    ],
    source: "builtin",
  },
  {
    name: "ESP32-S3 模组",
    aliases: ["ESP32-S3", "ESP32S3", "ESP32-S3-WROOM"],
    integrated: ["Wi-Fi / BLE（PCB 天线在模组上）"],
    external: [],
    mic: "none",
    rules: [
      "ESP32-S3 没有音频 Codec/功放：需求明确要数字/I2S MEMS 麦克风时才用 Sensor_Audio:*（本机真实符号如 Sensor_Audio:ICS-43434、SPH0645LM4H）；需求只写「预留麦克风连接通路/接口/端子」时用 Connector_Generic:Conn_01x02 把麦克风引出，板上不放麦克风器件；模拟麦用 2 脚 ECM + 外部偏置。喇叭按需求走 2P 端子，需要功放时单独加 I2S Class-D 功放芯片。",
    ],
    source: "builtin",
  },
];

/** 归一化别名（只保留大写字母/数字） */
const ALIASES: Array<{ alias: string; profile: ModulePeripheralProfile }> =
  BUILTIN_MODULE_PROFILES.flatMap((profile) =>
    (profile.aliases ?? [])
      .map((alias) => ({ alias: normalizeToken(alias), profile }))
      .filter((item) => item.alias.length >= 4),
  );

/** 需求简报里的显式目标模组行（「目标芯片/模组：CI-03T（模组）」） */
export function extractTargetModule(text: string): string {
  const match = /目标芯片[\/／]模组[：:]\s*([^\n（(]+)/.exec(String(text ?? ""));
  return match?.[1]?.trim() ?? "";
}

/** 从需求文本里识别已知模组（命中越长的别名越优先；显式目标行优先） */
export function findBuiltinModuleProfile(text: string): ModulePeripheralProfile | null {
  const target = normalizeToken(extractTargetModule(text));
  if (target) {
    const exact = ALIASES.filter((item) => target.includes(item.alias)).sort(
      (a, b) => b.alias.length - a.alias.length,
    )[0];
    if (exact) return exact.profile;
  }
  const normalized = normalizeToken(text);
  if (!normalized) return null;
  const hits = ALIASES.filter((item) => normalized.includes(item.alias)).sort(
    (a, b) => b.alias.length - a.alias.length,
  );
  return hits[0]?.profile ?? null;
}

/** 在自由文本里识别麦克风连接方式 */
export function micModeFromText(text: string): ModuleMicMode {
  const value = String(text ?? "");
  if (!value.trim()) return "unknown";
  // 母座/插座上的咪头（CI-95C 这类接线模组）
  if (/(咪头|麦克风|MIC)[^。；;\n]{0,12}(母座|插座|插到|插上)/i.test(value)) return "socket";
  // 内部已含麦克风本体
  if (
    /(内置|集成|内部)[^。；;\n]{0,12}(麦克风|咪头|MIC)/i.test(value) ||
    /(麦克风|咪头|MIC)[^。；;\n]{0,8}(内置|集成|内部)/i.test(value)
  ) {
    return "integrated";
  }
  // 内部只有偏置/放大，外部接 ECM
  if (
    /(ECM|驻极体|电容咪|electret)/i.test(value) ||
    /(MIC|M\+|M-|M±)[^。；;\n]{0,12}(输入|放大|偏置)/i.test(value)
  ) {
    return "external-element";
  }
  return "unknown";
}

/**
 * 需求要的咪头落地点：端子/排针外接（"咪头接口使用 PH2.0/2P 端子"）
 * 还是板上放器件本体（"板载驻极体咪头"）。
 *
 * 走端子时板上只需要一颗 2P 端子：生成链路若还逼着模型找一颗麦克风器件，
 * 模型就会去编 `Sensor_Audio:ICS-40618` 这类本机库里没有的 MEMS 料号，整轮失败。
 *
 * 只认「麦克风名词 + 紧挨着的连接器词」：窗口 16 字、且不许跨逗号/分号/句号。
 * 否则「麦克风，串口用 4P 端子」这种列表句会被误判成咪头走端子（ESP32 板就会丢麦克风）。
 * 「预留…连接通路 / 引出 / 接头」这类写法同样是外接落地（真实需求：
 * 「板上预留语音交互所需的麦克风与扬声器（含功放）连接通路」）。
 * 喇叭单独判断：喇叭走端子不应该连带把咪头也改成端子。
 */
export function micInterfaceFromText(text: string): MicInterface {
  // 「ECM 咪头（或 2P 咪头座）」允许两种实现，不施加单一落地方式。
  if (/(?:ECM|驻极体)[^，,。；;\n]{0,12}或\s*(?:2P\s*)?(?:咪头|麦克风)(?:座|端子|插座)/i.test(text)) return "unknown";
  return audioInterfaceOf(text, MIC_WORD_SOURCE);
}

/** 需求要的喇叭落地点（与咪头分开判断，避免互相污染） */
export function speakerInterfaceFromText(text: string): MicInterface {
  return audioInterfaceOf(text, SPEAKER_WORD_SOURCE);
}

const MIC_WORD_SOURCE = "咪头|麦克风|拾音|microphone|MIC";
const SPEAKER_WORD_SOURCE = "喇叭|扬声器|speaker|SPK";

function audioInterfaceOf(text: string, wordSource: string): MicInterface {
  const value = String(text ?? "");
  if (!value.trim()) return "unknown";
  // 只放「明确是外接落地」的名词：连接/接口 这类泛词会把「麦克风连接到 MIC±」误判成端子
  const connector =
    "端子|排针|排母|插座|接线座|座子|连接器|连接座|连接口|连接通路|引出|接头|插头|插孔|connector|terminal|header";
  const socket = new RegExp(`(?:${wordSource})\\s*(?:母座|座)`, "i");
  if (requestedAudioPhrases(value).some(phrase => socket.test(phrase))) return "connector";
  // 仅在明确限定音频端子的句子中允许跨逗号，避免把电源端子算成咪头座。
  const audioPorts = /音频(?:部分|接口)?[：:]\s*只放\s*2P\s*端子[^。；;\n]*/i.exec(value);
  if (audioPorts && new RegExp(wordSource, "i").test(audioPorts[0])) return "connector";
  const forward = new RegExp(`(?:${wordSource})[^。；;，,\\n]{0,16}(?:${connector})`, "i");
  const backward = new RegExp(`(?:${connector})[^。；;，,\\n]{0,16}(?:${wordSource})`, "i");
  if (forward.test(value) || backward.test(value)) return "connector";
  if (wordSource === MIC_WORD_SOURCE && /(ECM|驻极体|电容咪|condenser|electret)/i.test(value)) return "component";
  return "unknown";
}


/** 器件目录行 -> 模组画像（只关心带音频/集成信息的行） */
export function profileFromSpecPart(row: ModuleSpecPartLike): ModulePeripheralProfile | null {
  const notes = String(row.integration ?? "").trim();
  const description = String(row.description ?? "").trim();
  const keywords = String(row.keywords ?? "").trim();
  const text = [notes, description, keywords].filter(Boolean).join("；");
  if (!text.trim()) return null;

  const mic = micModeFromText(text);
  const hasAudio = /(音频|语音|codec|adc|dac|功放|amplifier|speaker|喇叭)/i.test(text);
  const explicit = Boolean(notes) || /(内置|集成|内部)[^。；;\n]{0,12}(麦克风|咪头|功放|音频)/i.test(text);
  if (!explicit && !hasAudio) return null;
  if (!explicit && mic === "unknown") return null;

  const integrated: string[] = [];
  if (hasAudio && /(codec|adc|dac|音频|语音)/i.test(text)) integrated.push("音频 Codec");
  if (/(功放|amplifier|class-ab|class d)/i.test(text)) integrated.push("音频功放");
  if (mic === "integrated") integrated.push("麦克风");
  if (mic === "socket") integrated.push("咪头/喇叭母座");

  const external: string[] = [];
  if (mic === "external-element") {
    external.push("外接咪头 + 板上 2P 咪头座直接接模组 MIC±");
  }

  const rules: string[] = [];
  if (mic === "integrated") {
    rules.push("模组已内置麦克风：不要添加任何麦克风/咪头器件，也不要设计偏置/放大电路。");
  }
  if (mic === "socket") {
    rules.push("咪头/喇叭插在模组母座上：载板不要放麦克风/喇叭器件，最多预留接线端子。");
  }
  if (mic === "external-element") {
    rules.push(
      "默认用外接咪头加板上 2P 咪头座，仅明确指定板载 ECM 时用 2 脚驻极体，按规格书接到模组 MIC±：音频 Codec/放大在模组内部，不要用 MEMS/I2S 麦克风、独立放大或额外功放；偏置按规格书最小外围。",
    );
  }
  if (/(功放|amplifier|class-ab|class d)/i.test(text)) rules.push(SPEAKER_AMP_RULE);
  if (notes) rules.push(`器件说明：${notes}`);

  return {
    name: String(row.name || row.lib_id || "自建器件").slice(0, 120),
    integrated: integrated.length ? integrated : [],
    external,
    mic,
    rules,
    source: "catalog",
  };
}

function mergeProfiles(
  base: ModulePeripheralProfile,
  extra: ModulePeripheralProfile,
): ModulePeripheralProfile {
  const union = (left: string[], right: string[]): string[] =>
    [...new Set([...left, ...right])].filter(Boolean);
  return {
    name: base.name,
    aliases: base.aliases,
    integrated: union(base.integrated, extra.integrated),
    external: union(base.external, extra.external),
    mic: extra.mic !== "unknown" ? extra.mic : base.mic,
    rules: union(base.rules, extra.rules),
    powerInputs: extra.powerInputs?.length ? extra.powerInputs : base.powerInputs,
    output3V3: base.output3V3,
    pwmPins: extra.pwmPins?.length ? extra.pwmPins : base.pwmPins,
    source: "builtin+catalog",
  };
}

/**
 * 器件目录行里可参与匹配的型号 token。
 * 只认名称与 symbol（keywords 是检索词，含 VOICE/MICROPHONE 这类泛词，用来认型号会误伤），
 * 且必须像型号（含数字或足够长），避免「语音」「模块」这类通用词命中。
 */
function specPartTokens(row: ModuleSpecPartLike): string[] {
  const symbol = row.lib_id.includes(":") ? row.lib_id.split(":").pop() ?? "" : row.lib_id;
  return [row.name, symbol]
    .map(normalizeToken)
    .filter((token) => token.length >= 4 && (/[0-9]/.test(token) || token.length >= 8));
}

function bestSpecPartMatch(
  normalizedText: string,
  rows: ModuleSpecPartLike[],
): { profile: ModulePeripheralProfile; tokenLength: number } | null {
  if (!normalizedText) return null;
  let best: { profile: ModulePeripheralProfile; tokenLength: number } | null = null;
  for (const row of rows) {
    if (row.enabled !== undefined && Number(row.enabled) === 0) continue;
    const hit = specPartTokens(row)
      .filter((token) => normalizedText.includes(token))
      .sort((a, b) => b.length - a.length)[0];
    if (!hit) continue;
    const profile = profileFromSpecPart(row);
    if (!profile) continue;
    if (!best || hit.length > best.tokenLength) {
      best = { profile, tokenLength: hit.length };
    }
  }
  return best;
}

/** 在器件目录里找需求点名的自建模组（显式「目标模组」行优先；只认带集成说明/音频线索的行） */
export function findSpecPartModuleProfile(
  text: string,
  rows: ModuleSpecPartLike[] = [],
): ModulePeripheralProfile | null {
  const target = normalizeToken(extractTargetModule(text));
  const exact = target ? bestSpecPartMatch(target, rows) : null;
  if (exact) return exact.profile;
  return bestSpecPartMatch(normalizeToken(text), rows)?.profile ?? null;
}

/**
 * 解析需求对应的模组画像：
 *   1. 器件目录里带集成说明的自建模组优先（后台显式填写，最可信）；
 *   2. 内置模组资料兜底；
 *   3. 两者都命中时合并（内置给麦克风/功放细节，目录补充自建说明）。
 */
export function resolveModuleProfile(
  text: string,
  rows: ModuleSpecPartLike[] = [],
): ModulePeripheralProfile | null {
  const builtin = findBuiltinModuleProfile(text);
  const catalog = findSpecPartModuleProfile(text, rows);
  if (builtin && catalog) return mergeProfiles(builtin, catalog);
  return catalog ?? builtin;
}

/** 模组自带 3V3 输出脚（SU-03T 的脚 3）：+3V3 由模组驱动，不需要再补 LDO */
export function moduleProvides3V3(profile: ModulePeripheralProfile | null | undefined): boolean {
  if (!profile) return false;
  if (profile.output3V3) return true;
  return profile.integrated.some((item) => {
    if (!/3V3|3\.3\s*V/i.test(item)) return false;
    // 「没有 3V3 输出脚」「3V3 是输入」这类否定/输入语义不算输出
    if (/(没有|无|不是|非)|输入|input/i.test(item)) return false;
    return /输出|output/i.test(item);
  });
}

/**
 * 模组的 3V3 输出脚是否真的接在 +3V3 上（按型号别名匹配 libId + 引脚名）。
 * 只看「模组资料说它有 3V3 输出」不够：设计里可能压根没用那个脚，
 * 这时 +3V3 仍然需要稳压器/别的驱动源，不能把检查关掉。
 */
export function module3V3IsWired(
  built: { parts?: Parameters<typeof dcRails>[0]; nets?: Record<string, Array<{ libId?: string; pinName?: string; pin?: string }>> },
  profile: ModulePeripheralProfile | null | undefined,
): boolean {
  if (!moduleProvides3V3(profile)) return false;
  const aliases = (profile?.aliases ?? [])
    .map(normalizeToken)
    .filter((alias) => alias.length >= 4);
  if (!aliases.length) return false;
  const rails = dcRails(built.parts ?? []);
  const entries = [...rails("+3V3")].flatMap(net => built.nets?.[net] ?? []);
  return entries.some((entry) => {
    const pinName = String(entry.pinName ?? "").trim();
    if (!/^(3V3|3\.3V|VDD3V3|VOUT3V3|DVDD3V3)$/i.test(pinName)) return false;
    if (profile?.output3V3 && entry.pin && entry.pin !== profile.output3V3.pin) return false;
    const symbol = normalizeToken(entry.libId?.split(":").pop());
    return aliases.includes(symbol);
  });
}

/** 提示词片段：插在板级规则之后，明确覆盖「麦克风→I2S MEMS」这类默认规则 */
export function renderModuleGuidance(
  profile: ModulePeripheralProfile | null | undefined,
): string[] {
  if (!profile) return [];
  return [
    "【目标模组参考信息 · 避免重复设计（优先于上面的板级规则）】",
    `- 目标模组：${profile.name}`,
    profile.integrated.length ? `- 内部已集成：${profile.integrated.join("；")}` : "",
    profile.external.length ? `- 外部只需：${profile.external.join("；")}` : "",
    ...renderModuleElectricalFacts(profile),
    "- 硬性约束：不要把内部已集成的功能再设计成外围电路/器件；重复设计会造成 BOM 冗余、与模组同名网络冲突或 ERC 告警。",
    ...profile.rules.map((rule) => `- ${rule}`),
  ].filter(Boolean);
}

/**
 * 模组供电/引脚的确定性事实。需求简报、接线和修复提示词共用同一份数据，
 * 避免对话阶段把已核实的工作范围写错、生成阶段又只靠模型记忆。
 */
export function renderModuleElectricalFacts(
  profile: ModulePeripheralProfile | null | undefined,
): string[] {
  if (!profile) return [];
  const facts: string[] = [];
  for (const supply of profile.powerInputs ?? []) {
    facts.push(
      `- 供电硬约束：脚 ${supply.pin}（${supply.name}）只允许 ${supply.minV}～${supply.maxV} V` +
      `${supply.note ? `，${supply.note}` : ""}。超出该范围的供电方案不可行，需求冲突时必须先向用户澄清。`,
    );
  }
  if (profile.output3V3) {
    const { pin, maxMa, exclusive } = profile.output3V3;
    facts.push("- 脚 " + pin + " 为 3V3 输出，总负载 " + (exclusive ? "<" : "≤") + maxMa + "mA，不得外灌或并接稳压器输出。");
  }
  if (profile.pwmPins?.length) {
    facts.push(`- 硬件 PWM 可用引脚：${profile.pwmPins.join("、")}（按推荐优先级排列）。`);
  }
  return facts;
}

const CONTROLLER_BLOCK_RE = /主控|单片机|\bmcu\b|microcontroller|main controller|voice module|语音模组/i;
const MIC_BLOCK_RE = /语音输入|麦克风|咪头|拾音|microphone|\bmic\b/i;
const SPEAKER_BLOCK_RE = /喇叭|扬声器|speaker|\bspk\b/i;
const AUDIO_FUNCTION_RE = /功放|amplifier|codec|音频|audio/i;

/** 把功能块清单收敛到模组实际需要：已集成的麦克风/功放块直接去掉，外接 ECM 时改写成 ECM 直连，
 *  咪头/喇叭走端子外接时改写成 2P 端子（板上不放麦克风/喇叭器件） */
export function adaptBlocksForModule(
  blocks: FunctionalBlock[],
  profile: ModulePeripheralProfile | null | undefined,
  requirement = "",
  locked?: InterfaceRequirements,
): { blocks: FunctionalBlock[]; changes: string[] } {
  // 需求明确要数字麦克风（I2S/MEMS）时，即使句子里出现端子也不能把麦克风块换成端子
  const digitalMic = locked ? locked.microphone === "digital" : wantsDigitalMic(requirement);
  const micTerminal = locked ? locked.microphone === "external2P" : (micInterfaceFromText(requirement) === "connector" || defaultMicSocket(requirement)) && !digitalMic;
  const spkTerminal = locked ? locked.speaker2P : speakerInterfaceFromText(requirement) === "connector";
  const changes: string[] = [];
  const asTerminal = (block: FunctionalBlock, need: string, label: string): FunctionalBlock => ({
    ...block,
    // 块名也要改：检查表里写着「MEMS microphone」却让人检索 Conn_01x02，模型只会照旧放一颗麦
    block: label,
    need,
    query: "Conn_01x02",
    minPins: 2,
  });
  // 主控的描述常包含喇叭、功放或麦克风，不能按这些外围关键词删改主控。
  const isController = (block: FunctionalBlock) => CONTROLLER_BLOCK_RE.test(block.block.replace(/[_-]+/g, " ")) ||
    profile?.aliases?.some(alias => alias.toUpperCase() === block.block.trim().toUpperCase());
  /** 咪头/喇叭走端子外接：把对应功能块改成 2P 端子，不再要求器件本体 */
  const rewriteTerminals = (block: FunctionalBlock): FunctionalBlock | null => {
    const label = `${block.block} ${block.need} ${block.query}`;
    if (isController(block)) return null;
    if (micTerminal && MIC_BLOCK_RE.test(label)) {
      changes.push(`「${block.block}」改为 2P 端子：需求要求咪头走端子外接，板上不放麦克风器件`);
      return asTerminal(
        block,
        profile?.mic === "external-element"
          ? "咪头外接端子（外接咪头 + 2P 咪头座，偏置按模组规格书连接）"
          : "咪头外接端子（外接咪头 + 2P 咪头座）",
        "microphone connector",
      );
    }
    if (spkTerminal && SPEAKER_BLOCK_RE.test(label)) {
      changes.push(`「${block.block}」改为 2P 端子：需求要求喇叭走端子外接，板上不放喇叭器件`);
      return asTerminal(
        block,
        profile?.integrated.some((item) => /功放/i.test(item))
          ? "喇叭外接端子（PH2.54/2P，功放在模组内部）"
          : "喇叭外接端子（PH2.54/2P，功放单独设计）",
        "speaker connector",
      );
    }
    return null;
  };
  // 没有模组资料时也要处理「咪头/喇叭走端子」：需求写的是端子，就不该再拆出麦克风/喇叭器件块
  if (!profile) {
    if (!micTerminal && !spkTerminal) return { blocks, changes };
    const rewritten = blocks.map((block) => rewriteTerminals(block) ?? block);
    return { blocks: rewritten, changes };
  }
  const integratedAudio = profile.integrated.some((item) => /音频|功放|Codec/i.test(item));

  const kept = blocks.filter((block) => {
    if (isController(block)) return true;
    const label = `${block.block} ${block.need} ${block.query}`;
    const isMic = MIC_BLOCK_RE.test(label);
    const isSpeaker = !isMic && SPEAKER_BLOCK_RE.test(label);
    const isAudioFunction = !isMic && AUDIO_FUNCTION_RE.test(label);
    if ((profile.mic === "integrated" || profile.mic === "socket") && (isMic || isSpeaker)) {
      changes.push(`已移除「${block.block}」：${profile.name} 内部已集成麦克风/咪头与喇叭`);
      return false;
    }
    if (integratedAudio && isAudioFunction) {
      changes.push(`已移除「${block.block}」：${profile.name} 内部已集成音频/功放`);
      return false;
    }
    return true;
  });

  const adapted = kept.map((block) => {
    if (isController(block)) return block;
    // 需求要求咪头/喇叭走端子外接（「咪头接口使用 PH2.0/2P 端子」）：端子就是落地点，不要再放器件本体
    const terminal = rewriteTerminals(block);
    if (terminal) return terminal;
    const label = `${block.block} ${block.need} ${block.query}`;
    if (!MIC_BLOCK_RE.test(label)) return block;
    if (profile.mic !== "external-element") return block;
    return {
      ...block,
      need: "驻极体咪头（ECM）直连模组 MIC±（偏置按模组规格书连接）",
      query: "electret microphone",
      minPins: 2,
    };
  });
  return { blocks: adapted, changes };
}

/**
 * 确定性冲突检查：模组已集成音频链路时，设计里出现 MEMS 麦克风/独立功放就是重复设计。
 * 报错进修复轮，模型可以删掉这些器件；两轮仍不合规则本次生成失败（而不是悄悄出一块冗余板）。
 */
export function checkModulePeripheralConflicts(
  parts: Array<{ ref: string; libId: string }>,
  profile: ModulePeripheralProfile | null | undefined,
): string[] {
  if (!profile) return [];
  const errors: string[] = [];
  const label = (part: { ref: string; libId: string }) => `${part.ref}（${part.libId}）`;

  const micParts = parts.filter((part) => MIC_PART_RE.test(part.libId));
  const ampParts = parts.filter((part) => AMP_PART_RE.test(part.libId));

  if (profile.mic === "integrated" || profile.mic === "socket") {
    for (const part of micParts) {
      errors.push(
        `${label(part)}：${profile.name} 已内置麦克风/咪头，不要添加麦克风器件（只保留模组本身与其对外接口）`,
      );
    }
  } else if (profile.mic === "external-element") {
    for (const part of micParts.filter((item) => /^Sensor_Audio:/i.test(item.libId))) {
      errors.push(
        `${label(part)}：${profile.name} 已内置音频 Codec/偏置，默认使用外接咪头与 2P 咪头座接 MIC±，不要用 I2S MEMS（Sensor_Audio:*）`,
      );
    }
  }

  if (profile.integrated.some((item) => /功放/i.test(item))) {
    for (const part of ampParts) {
      errors.push(`${label(part)}：${profile.name} 已内置功放，不要重复设计功放芯片`);
    }
  }
  return errors;
}

const MIC_PART_RE = /^(Sensor_Audio|Microphone):|^Audio:(?!MAX98357|Speaker)|^Device:Microphone|^huaqiu_.*(?:GMI\d|electret|microphone|ECM\d)/i;
const AMP_PART_RE = /^(?:Amplifier_Audio:|Audio:MAX98357)/i;
const SPK_PART_RE = /^(Device:Speaker|Speaker:|Audio:Speaker)/i;
/** 需求明确要求独立功放（"必须用 8002A"）时不删功放芯片 */
const MANDATORY_AMP_RE = /(必须|务必|一定|强制|指定)[^。；;，,\n]{0,20}(8002|功放|amplifier)/i;

/**
 * 收尾兜底（不重跑整轮）：把「模组已内置 / 需求走端子外接」时不该出现的麦克风、功放器件
 * 直接从设计里删掉，而不是让一个多余的器件作废整轮选型。
 *
 * 日志里的翻车方式：咪头明明是 PH2.0/2P 端子外接，模型仍按「麦克风→I2S MEMS」硬加一颗
 * `Sensor_Audio:ICS-40618`（本机库还没有这颗料），校验失败整轮 10 分钟白跑。
 *
 * 只删「明确多余」的器件：需求点名要数字麦克风（I2S/MEMS）、或要求必须用独立功放时都不删。
 */
export function dropRedundantAudioParts<T extends { parts?: unknown }>(
  design: T,
  profile: ModulePeripheralProfile | null | undefined,
  requirement = "",
  locked?: InterfaceRequirements,
): { design: T; notes: string[] } {
  const rawParts = Array.isArray(design.parts) ? (design.parts as unknown[]) : [];
  if (!rawParts.length) return { design, notes: [] };
  const notes: string[] = [];
  const digitalMic = locked ? locked.microphone === "digital" : wantsDigitalMic(requirement);
  const micViaTerminal = locked ? locked.microphone === "external2P" : (micInterfaceFromText(requirement) === "connector" || defaultMicSocket(requirement)) && !digitalMic;
  const spkViaTerminal = locked ? locked.speaker2P : speakerInterfaceFromText(requirement) === "connector";
  const micIntegrated = profile?.mic === "integrated" || profile?.mic === "socket";
  const micAnalogOnModule = profile?.mic === "external-element";
  const ampIntegrated = Boolean(profile?.integrated.some((item) => /功放/i.test(item)));
  const ampMandatory = requiresI2sAudioAmplifier(requirement) ||
    requestedAudioPhrases(requirement).some(phrase => MANDATORY_AMP_RE.test(phrase));
  // 喇叭本身不可能「内置在载板上」：模组带功放、或需求走端子时，板上的喇叭器件都是多余的
  const spkOnModule = spkViaTerminal || ampIntegrated;
  const dropAmp = ampIntegrated && !ampMandatory;
  if (!micViaTerminal && !micIntegrated && !micAnalogOnModule && !dropAmp && !spkOnModule) {
    return { design, notes: [] };
  }

  const kept: unknown[] = [];
  for (const raw of rawParts) {
    const record = (raw ?? {}) as { ref?: unknown; libId?: unknown; symbol?: unknown };
    const ref = String(record.ref ?? "").trim() || "器件";
    const libId = String(record.libId ?? record.symbol ?? "").trim();
    const isMic = MIC_PART_RE.test(libId);
    const isAmp = AMP_PART_RE.test(libId);
    const isSpeaker = SPK_PART_RE.test(libId);
    if (isMic) {
      const redundant =
        micViaTerminal ||
        micIntegrated ||
        (micAnalogOnModule && /^Sensor_Audio:/i.test(libId) && !digitalMic);
      if (redundant) {
        notes.push(
          `${ref}: 已移除 ${libId}（${
            micViaTerminal
              ? "需求要求咪头走 2P 端子外接，板上不放麦克风器件"
              : micIntegrated
                ? "目标模组已内置麦克风/咪头"
                : "目标模组已内置音频 Codec/偏置，默认使用外接咪头与 2P 咪头座"
          }）`,
        );
        continue;
      }
    }
    if (isSpeaker && spkOnModule) {
      notes.push(
        `${ref}: 已移除 ${libId}（${
          spkViaTerminal ? "需求要求喇叭走 2P 端子外接" : "目标模组已内置功放，喇叭由模组驱动"
        }，板上不放喇叭器件）`,
      );
      continue;
    }
    if (isAmp && dropAmp) {
      notes.push(`${ref}: 已移除 ${libId}（目标模组已内置功放，功放不要再重复设计）`);
      continue;
    }
    kept.push(raw);
  }
  if (kept.length === rawParts.length) return { design, notes: [] };
  return { design: { ...design, parts: kept }, notes };
}
