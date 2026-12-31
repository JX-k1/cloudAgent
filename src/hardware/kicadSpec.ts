import { repairGeneratedDesign } from "./requirement/repair";
import { controllerDiagnostic, controllerSelectionPrompt, lookupControllers, type ControllerLookup } from "./requirement/controllerLibrary";
import { blockers, evaluateAcceptance, type AcceptanceReport } from "./requirement/acceptance";
import { stringify } from "yaml";
import { invokeRepair } from "./repairTools";
import { wireSelectedParts } from "./designStages";
import { checkInterfaceRequirements, checkTargetModule, interfacePrompt, type InterfaceRequirements } from "./interfaceRequirements";
import { boardKindNames, boardRulesLines } from "./designDomain";
import { bindAudioBus } from "./audioBus";
import { applyConnectorFootprints, applyElectricalPatch, decodeDesign, guardDraftRepair, normalizePowerNetsYaml, validateElectrical } from "./designQuality";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import type { AppConfig } from "../types";
import { invokeHardwareModel, resolveHardwareModelName } from "./model";
import { getEnabledSpecPartsSync } from "../db/hardwareSpecParts";
import { buildSpecSystemPrompt, selectSpecParts, toSpecCatalogParts } from "./specCatalog";
import {
  buildDesignYaml,
  extractMountingHoles,
  normalizePowerNets,
  parseDesignJson,
  parseRepairResponse,
  applyDesignPatch,
  repairPromptDesignJson,
  salvageUnknownParts,
  type DesignJson,
  type DesignPartJson,
} from "./kicadDesignBuild";
import {
  augmentBlocks,
  checkDesignCoverage,
  checkRequirementCoverage,
  planFunctionalBlocks,
  type FunctionalBlock,
} from "./kicadSpecPlan";
import { agentEnabled, runPartSelectionAgent } from "./kicadAgentSpec";
import {
  checkModulePeripheralConflicts,
  dropRedundantAudioParts,
  module3V3IsWired,
  moduleProvides3V3,
  renderModuleGuidance,
  resolveModuleProfile,
  type ModulePeripheralProfile,
} from "./moduleProfiles";
import type { HardwareTokenCall } from "./modelUsage";
import {
  ecmPartCandidates,
  getPartLibrary,
  readCandidate,
  renderUnknownPartCandidates,
  suggestParts,
} from "./kicadPartSearch";
import { HardwareSpecValidationError } from "./failedArtifact";
import { fetchLcscPartTool, importPartTool } from "./kicadPartTools";
import { getHardwareSettingsSync } from "../db/hardwareSettings";
import { decisionPrompt, type RequirementIR } from "./requirement/ir";
import { inspectRequirement } from "./requirement/verify";
import { assertNotCancelled, isHardwareCancelled } from "./cancellation";
import {
  buildDecouplingPart,
  buildRegulatorPart,
  fixPinNetMismatch,
  lintDesign,
  needsRegulatorInjection,
  nextPartRef,
  pickRegulatorInputNet,
  type LintIssue,
} from "./kicadElecLint";
import {
  analyzeDesignRequirementImplementation,
  fixBatteryUsbBackfeed,
  fixI2sAmplifierInterface,
  fixModulePwmAssignments,
} from "./hardwareDesignRules";
import { findRequirementConflicts } from "./requirementFeasibility";

/**
 * 校验失败后的修复轮：最多两次。补丁模式输出很小（只回被点名的器件），
 * 第二次通常能把第一轮没改干净的错误收掉；超过时间预算就不再试。
 */
const MAX_VALIDATION_REPAIRS = 2;
/** 修复轮已经花掉这么久就不再试第二次（避免硬件任务超时） */
const MAX_REPAIR_ELAPSED_MS = 300_000;

/**
 * 模型没有在选型阶段调用 import_part，却把网络候选编号直接写进了 parts.libId
 * （`huaqiu:<manufacturerId>:<mpn>`，或者被截成 `huaqiu:C2337`）。
 * 构建前这里自动补一次导入（等价于模型自己调 import_part / 按 LCSC 料号拉取），
 * 成功就换成真实 libId；失败再交给通用件兜底或模型修复。
 */
async function importNetworkCandidates(
  design: DesignJson,
  note: (line: string) => void,
): Promise<DesignJson> {
  const parts = Array.isArray(design.parts)
    ? [...(design.parts as Array<Record<string, unknown>>)]
    : [];
  if (!parts.length) return design;
  const settings = getHardwareSettingsSync();
  // 尊重后台上限：最多自动导入 2 颗，且不超过「每次生成下载配额」
  let budget = Math.max(0, Math.min(2, settings.partDownloadQuota));
  if (!budget) return design;
  let changed = false;
  for (let index = 0; index < parts.length && budget > 0; index += 1) {
    const raw = parts[index] ?? {};
    const libId = String(raw.libId ?? raw.symbol ?? "").trim();
    if (!/^huaqiu:/i.test(libId)) continue;
    if (readCandidate(libId)) continue;
    const body = libId.slice("huaqiu:".length).trim();
    let importedId: string | null = null;
    try {
      const payload = JSON.parse(
        /^C\d+$/i.test(body)
          ? await fetchLcscPartTool(body.toUpperCase())
          : await importPartTool(libId),
      ) as { ok?: boolean; libId?: string };
      if (payload?.ok && payload.libId) importedId = payload.libId;
    } catch {
      importedId = null;
    }
    budget -= 1;
    if (!importedId) continue;
    parts[index] = { ...raw, libId: importedId };
    changed = true;
    try {
      note(`${String(raw.ref ?? `#${index + 1}`)}: 网络候选 ${libId} 已自动导入为 ${importedId}`);
    } catch {
      // 日志失败不影响生成
    }
  }
  return changed ? { ...design, parts } : design;
}

/**
 * 覆盖率报「缺麦克风落地点」时给修复轮的候选清单。
 *
 * 为避免重复检索，提前附上本地候选。错误信息里若只写
 * 「去检索 electret microphone 再 import_part」，模型只能凭空再编一颗（MIC1 加了又删）。
 * 这里把本机真实的 2 脚 ECM 候选（带引脚号）和 2P 咪头座接法直接列出来。
 */
function renderMicLandingHint(problems: string[], interfaces: InterfaceRequirements): string {
  if (interfaces.microphone === "external2P")
    return !problems.some(p => /咪头|麦克风/.test(p)) ? "" : "只补 Connector_Generic:Conn_01x02 咪头座，两脚分别接目标通道正负端现有网络，不可用板载 ECM 代替。";
  // 只处理 ECM 报错：MEMS（I2S 数字麦）缺件时给 ECM 候选是帮倒忙
  if (!problems.some((problem) => /驻极体|ECM/.test(problem))) return "";
  const allowConnector = interfaces.microphone !== "onboardECM";
  const lines: string[] = [];
  for (const candidate of ecmPartCandidates(2)) {
    const pins = candidate.pins
      .slice(0, 4)
      .map((pin) =>
        pin.name && pin.name !== pin.number ? `${pin.number}=${pin.name}` : pin.number,
      )
      .join("/");
    lines.push(
      `- 板载 2 脚 ECM 候选：${candidate.libId}（引脚 ${pins}）：偏置脚经 2.2kΩ 接模组 B1/MIC_BIAS（或复用设计里已有的偏置网络），信号脚接模组 M1+/MIC+，另一脚接 GND。`,
    );
  }
  if (allowConnector) {
    lines.push(
      "- 不板载咪头：用 Connector_Generic:Conn_01x02 当 2P 咪头座，一脚接模组 MIC±/M±（信号网）、另一脚接 GND；板上不要再放麦克风器件。",
    );
  } else {
    lines.push("- 需求点名板载咪头：必须放带封装的 2 脚 ECM，不能用连接器代替。");
  }
  return ["缺少麦克风落地点时，按下面方式补（libId 可直接照抄）：", ...lines].join("\n");
}

export const KICAD_SPEC_SYSTEM_PROMPT = [  "你是资深硬件工程师，负责把用户需求整理成 Traceforge/KiCad 的 design.yaml。",
  "只输出一个 YAML 文档，不要 Markdown 代码块、解释或任何其他文字。",
  "",
  "YAML 结构：",
  "name: 项目名",
  "fab: jlcpcb",
  "board:",
  "  width: 60",
  "  height: 40",
  "  layers: 2",
  "  thickness: 1.6",
  "  corner_radius: 2.0",
  "  ground_plane: GND",
  "  margin: 3",
  "  mounting_holes: 2.2",
  "power_nets: [+5V, VCC, GND]",
  "net_classes:",
  "  Power:",
  "    nets: [+5V, VCC, +3V3, GND]",
  "    track_width: 0.5",
  "  Data:",
  "    nets: [LED_DATA_3V3, LED_DATA_5V, LED_DATA_OUT]",
  "    track_width: 0.25",
  "parts:",
  "  - ref: U1",
  "    symbol: RF_Module:ESP32-S3-WROOM-1U",
  "    footprint: RF_Module:ESP32-S3-WROOM-1U",
  "    value: ESP32-S3-WROOM-1U-N16R2",
  "    pins: {1: GND, 2: +3V3, 3: EN, 4: LED_DATA_3V3, 27: BOOT, 40: GND, 41: GND}",
  "    nc: [\"5\", \"6\", ...]",
  "",
  "可用器件目录（symbol / footprint / pin 定义必须原样使用）：",
  "",
  "1) ESP32-S3-WROOM-1（PCB 天线，板框只能 80x60 或更大）",
  "   symbol: RF_Module:ESP32-S3-WROOM-1",
  "   footprint: RF_Module:ESP32-S3-WROOM-1",
  "   固定引脚: 1 GND, 2 3V3, 3 EN, 27 IO0(BOOT), 40 GND, 41 GND",
  "   可用 GPIO（模块引脚号: 引脚名）: 4:IO4, 5:IO5, 6:IO6, 7:IO7, 12:IO8, 17:IO9, 18:IO10, 19:IO11, 20:IO12, 21:IO13, 22:IO14, 8:IO15, 9:IO16, 10:IO17, 11:IO18, 13:IO19, 14:IO20, 23:IO21, 35:IO42, 34:IO41, 33:IO40, 32:IO39, 31:IO38, 25:IO48, 24:IO47, 38:IO2, 39:IO1",
  "   外设多时按上面顺序取用（I2C 占用 SCL/SDA 两个，I2S 占用 WS/BCLK/DATA 三个，每个舵机 1 个 PWM，按键 1 个）；UART0 调试座用 37 TXD0、36 RXD0 和 GND 同座引出，禁止用 36/37 做其他 GPIO，未用时 nc。15/16/26 是 strapping，禁止使用。八线 PSRAM 版本（如 N8R8）的 28/29/30 接内部存储器，必须放进 nc。",
  "   未使用的引脚必须全部放进 nc（5-26、28-39 里没列出来的也算未使用）。",
  "2) ESP32-S3-WROOM-1U（外部天线，板框可以 60x40）",
  "   symbol: RF_Module:ESP32-S3-WROOM-1（1U 没有独立 symbol，复用 WROOM-1 symbol）",
  "   footprint: RF_Module:ESP32-S3-WROOM-1U",
  "   pin 定义同 WROOM-1。",
  "3) USB-C 16P",
  "   symbol: Connector:USB_C_Receptacle_USB2.0_16P",
  "   footprint: Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
  "   pins: A1/A12/B1/B12 GND, A4/A9/B4/B9 +5V, A5 CC1, B5 CC2, SH GND",
  "   nc: [A6, A7, A8, B6, B7, B8]",
  "4) 3.3V LDO",
  "   symbol: Regulator_Linear:AP2112K-3.3",
  "   footprint: Package_TO_SOT_SMD:SOT-23-5",
  "   pins: 1 VIN, 2 GND, 3 EN, 4 NC, 5 VOUT",
  "5) 74AHCT1G125 电平转换",
  "   symbol: 74xGxx:74AHCT1G125",
  "   footprint: Package_TO_SOT_SMD:SOT-23-5",
  "   pins: 1 OE, 2 A, 3 GND, 4 Y, 5 VCC",
  "6) 电阻 / 电容 / LED / 保险丝 / TVS",
  "   R: Device:R, footprint 0402 用 Resistor_SMD:R_0402_1005Metric",
  "   C: Device:C, 0402 用 Capacitor_SMD:C_0402_1005Metric，0805 用 Capacitor_SMD:C_0805_2012Metric",
  "   LED: Device:LED（1=K, 2=A）, footprint LED_SMD:LED_0603_1608Metric",
  "   Polyfuse: Device:Polyfuse（1/2）, footprint Fuse:Fuse_1206_3216Metric",
  "   TVS: Device:D_TVS（1/2 双向）, footprint Diode_SMD:D_SMA",
  "7) 按键与连接器",
  "   SW: Switch:SW_Push（1/2）, footprint Button_Switch_SMD:SW_SPST_B3U-1000P",
  "   2-pin: Connector_Generic:Conn_01x02, footprint Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical",
  "   3-pin: Connector_Generic:Conn_01x03, footprint Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical",
  "   TestPoint: Connector:TestPoint（pin 1）, footprint TestPoint:TestPoint_Pad_D1.5mm",
  "8) 显示 / 音频 / 执行器 / 电池（仅当需求提到屏幕、麦克风、舵机、锂电时才使用）",
  "   OLED: Display_Graphic:ER_OLEDM0.91_1x-I2C, footprint Display:ER_OLEDM0.91_1x-I2C",
  "     pins: 1 GND, 2 VCC, 3 SCL, 4 SDA（SSD1306 0.91 寸 128x32，I2C）",
  "   麦克风（只在需求明确要数字 I2S 麦克风时用；咪头走 2P 端子或模组自带音频链路时不要放）: Sensor_Audio:SPH0645LM4H, footprint Sensor_Audio:Knowles_SPH0645LM4H-6_3.5x2.65mm",
  "     pins: 1 WS, 2 SEL, 3 GND, 4 BCLK, 5 VDD, 6 DATA（I2S 数字 MEMS）",
  "   舵机接口: Motor:Motor_Servo, footprint Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical",
  "     pins: 1 PWM, 2 +, 3 -（每个舵机一个 3pin 接口）",
  "   锂电充电: Battery_Management:MCP73831-2-OT, footprint Package_TO_SOT_SMD:SOT-23-5",
  "     pins: 1 STAT, 2 VSS, 3 VBAT, 4 VDD, 5 PROG",
  "   电池座: Connector_Generic:Conn_01x02, footprint Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical",
  "     pins: 1 BAT+, 2 GND",
  "   防倒灌二极管: Device:D_Schottky, footprint Diode_SMD:D_SOD-123",
  "     pins: 1 K, 2 A（2 A 接 BAT+，1 K 接 VCC）",
  "",
  "硬性规则：",
  "- 只能用上面的 symbol/footprint，禁止写 ESP32-S3-WROOM-1 当 footprint 以外的新封装或模组型号。",
  "- 每个器件必须列出 pins 或 nc；不能遗漏任何引脚。未使用引脚放 nc。",
  "- 明确标识电源输入、滤波、稳压及电芯域，不得合并隔离前后的网络。",
  "- 需求写明两路独立供电/互不取电时，每路要各有独立输入连接器和独立电源网，各路负载不得共用一个稳压前 VCC；稳压器输出必须给目标芯片/模组或对外端子，不能只接指示灯。",
  "- 只声明已核实的被动输入电源网络。稳压器输出不加入 power_nets。",
  "- USB-C 仅供电时 D+/D-/SBU 全部 nc；需要数据时把 A6/B6 接 USB_DP、A7/B7 接 USB_DM，并接 ESP32-S3 的 USB_D+/USB_D-。",
  "- 每条 net 至少两个 pin；每个电源输入/输出都要有去耦电容。",
  "- LED 数据链：U1.GPIO -> 74AHCT1G125.A；74AHCT1G125.Y -> R6 -> J3 数据脚；OE 接 GND。",
  "- 屏幕走 I2C：SCL 接 I2C_SCL、SDA 接 I2C_SDA，两条各用 4.7k 上拉到 +3V3；OLED 的 VCC 接 +3V3、GND 接 GND。",
  "- 麦克风走 I2S（仅数字 MEMS 方案）：WS -> I2S_WS、BCLK -> I2S_BCLK、DATA -> I2S_DATA（各接 ESP32 GPIO），SEL 接 GND，VDD 接 +3V3 并配 100nF+1uF 去耦；模组自带音频链路或走 2P 咪头端子时不要放麦克风器件。",
  "- 舵机：每个舵机一条 SERVOn_PWM，接目标模组资料明确标注支持硬件 PWM 的引脚（不是任意 GPIO）；2 接需求指定的舵机电源轨、3 接对应功率地，不要默认与逻辑共用 VCC。接口处并需求要求容量的电解电容 + 100nF：用 Device:C_Polarized 配真实极性电解封装（470uF 不可用 0402），并靠近接口。需求说 1-2 个舵机就放对应数量（每个一个 3pin 接口）。",
  "- 单点共地要求：需拆出功率地/逻辑地网并用单颗 0Ω/网蒂汇接；仅用同一个 GND 整片铺地不满足，应改写拓扑或向用户澄清。",
  "- 锂电：MCP73831 的 VDD 接 +5V（USB 侧）、VBAT 接 BAT+、PROG 用 2k 到 GND（约 500mA）、STAT 仅明确要求时接充电指示灯，否则悬空；电池座 1 接 BAT+、2 接电芯负极，低侧保护时电芯负极与系统地分开；仅明确双源供电时才使用以下方案：BAT+ 经 D_Schottky（2 接 BAT+、1 接 VCC）并入 VCC，+5V 也经另一只 D_Schottky（2 接 +5V、1 接 VCC）并入 VCC，两只二极管构成 ORing，保证 USB 与电池互不倒灌。",
  "- I2S 数字功放：本机用真实 Audio:MAX98357A（不能用模拟输入 PAM8301）。1 DIN 接 ESP32 的 I2S 播放数据、16 BCLK 接 I2S_BCLK、14 LRCLK 接 I2S_LRCLK；2 GAIN_SLOT 接 GND、4 SD_MODE 接 VCC、7/8 VDD 接 VCC、3/11/15/17 接 GND、9 OUTP 接 SPK_P、10 OUTN 接 SPK_N、5/6/12/13 为 nc。麦克风 SD 与功放 DIN 是两条独立数据线，不可接在同一网络；麦克风与功放可共享 BCLK/LRCLK。",
  "- 触摸交互：使用主控触摸引脚时保留触摸电极连接，若无法实现须注明待核实。禁止擅自改用机械开关。",
  "- 板框：WROOM-1 用 80x60；WROOM-1U 用 60x40。若器件数超过 20 个、或有大电流 5V 输入/多路输出，优先用 80x60，避免布线拥塞。",
  "- 最多 48 个器件；不要生成未在目录中的器件。",
  "- 安装孔不要放进 parts：四角孔写 board.mounting_holes（M2=2.2、M2.5=2.7、M3=3.2，单位是孔径 mm，固定四角各 1 个）；Mechanical:MountingHole 是 0 脚符号，MountingHole:* 是封装不是 symbol，也不要用 Connector_Generic:Conn_01x01 / MK1..MK4 冒充定位孔。",
  "- 需求里提到的功能块必须各自落到具体器件上，不能只留外部接口、也不能以「首版简化」为由省略：外接屏幕按原文接口和针序放连接器，板载屏幕才放屏幕器件；每 1 个舵机 -> 1 个 Motor_Servo 3pin 接口（需求说 2 个就放 2 个）；锂电 -> MCP73831 + 电池座，按需添加保护和隔离；仅明确要求机械按键时使用 SW_Push；麦克风/咪头 -> 见下一条。",
  "- 麦克风/语音：需求写「咪头接口用 PH2.0/2P 端子」「预留麦克风/喇叭连接通路」或目标模组自带 MIC 偏置/Codec（CI-03T、SU-03T 等）时，只用 2P 端子（Connector_Generic:Conn_01x02）把模组 MIC\\xB1 引出，不要放麦克风/喇叭器件；只有需求明确要 I2S/MEMS 数字麦克风时才用 Sensor_Audio:SPH0645LM4H（本机库真实存在），且 libId 必须是 search_parts 返回过的真实符号。",
  "- 所有 YAML 值使用普通字符串/数字；不要输出注释。",
  "- design.yaml 只允许这 6 个顶层键：name、fab、board、power_nets、net_classes、parts。固件代码、外壳结构、设计说明都不属于本文件，不要写 firmware / enclosure / design_notes 等额外键。",
  "",
  "示例（只示意格式，不要照抄器件数量）：",
  "name: demo",
  "board: {width: 60, height: 40, layers: 2, ground_plane: GND, margin: 3, mounting_holes: 2.2}",
  "power_nets: [+5V, GND]",
  "parts:",
  "  - ref: J1",
  "    symbol: Connector:USB_C_Receptacle_USB2.0_16P",
  "    footprint: Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
  "    value: USB-C-16P",
  "    pins: {A1: GND, A4: +5V, A5: CC1, A9: +5V, A12: GND, B1: GND, B4: +5V, B5: CC2, B9: +5V, B12: GND, SH: GND}",
  "    nc: [A6, A7, A8, B6, B7, B8]",
  "",
  "用户需求：",
].join("\n");

function stripFence(content: string): string {
  return content
    .trim()
    .replace(/^```(?:ya?ml|json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim();
}

/**
 * design.yaml 只允许这 6 个顶层键：Traceforge 的 spec 解析器对多余键是 hard error
 * （"Extra inputs are not permitted"），而模型经常顺手把 firmware / enclosure /
 * design_notes 之类的建议也写进来，导致整个编译直接失败。这里按顶层键裁剪。
 */
const DESIGN_TOP_LEVEL_KEYS = new Set([
  "name",
  "fab",
  "board",
  "power_nets",
  "net_classes",
  "parts",
]);

/** parts 里只允许这 6 个键；模型（尤其修复轮）会顺手加布局字段，Traceforge 直接报错 */
const DESIGN_PART_KEYS = new Set(["ref", "symbol", "footprint", "value", "pins", "nc"]);

export function sanitizeDesignYaml(text: string): string {
  const lines = String(text ?? "").split(/\r?\n/);
  const kept: string[] = [];
  let keep = true;
  let inParts = false;
  // 正在丢弃的多行子块：缩进大于该值的行都属于被丢弃的键
  let skipIndent = -1;
  for (const line of lines) {
    if (skipIndent >= 0) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() && indent > skipIndent) continue;
      skipIndent = -1;
    }

    const top = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:/.exec(line);
    if (top) {
      keep = DESIGN_TOP_LEVEL_KEYS.has(top[1]);
      inParts = top[1] === "parts";
    } else if (inParts) {
      const nested = /^(\s+)([A-Za-z_][A-Za-z0-9_-]*)\s*:/.exec(line);
      if (nested && !DESIGN_PART_KEYS.has(nested[2])) {
        skipIndent = nested[1].length;
        continue;
      }
    }
    if (!keep) continue;

    // Traceforge 只接受字母/数字/_.- 组成的工程名，模型常写成中文或带空格
    const nameLine = /^name\s*:\s*(.*)$/.exec(line);
    if (nameLine) {
      const value = nameLine[1]
        .trim()
        .replace(/^["']|["']$/g, "")
        .replace(/[^A-Za-z0-9_.-]+/g, "-")
        .replace(/^[-.]+|[-.]+$/g, "")
        .slice(0, 60);
      kept.push(`name: ${value || "design"}`);
      continue;
    }
    kept.push(line);
  }
  while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
  return kept.join("\n").trim();
}

/**
 * 系统提示词 = 内置目录 + 后台启用的器件（按需求预筛）。
 * 后台没有启用任何器件时，与原来的常量逐字一致。
 * 目标模组有「内部已集成」资料时，把约束放在「用户需求：」之前（覆盖上面的麦克风/功放硬规则）。
 */
function specSystemPrompt(
  requirement: string,
  moduleProfile?: ModulePeripheralProfile | null,
): string {
  const parts = selectSpecParts(
    toSpecCatalogParts(getEnabledSpecPartsSync()),
    requirement,
  );
  const prompt = buildSpecSystemPrompt(KICAD_SPEC_SYSTEM_PROMPT, parts);
  const guidance = renderModuleGuidance(moduleProfile).filter(Boolean);
  if (!guidance.length) return prompt;
  const marker = "\n用户需求：";
  const at = prompt.lastIndexOf(marker);
  const block = ["", ...guidance, ""].join("\n");
  return at >= 0
    ? `${prompt.slice(0, at)}${block}${prompt.slice(at)}`
    : `${prompt}\n${block}`;
}

export interface KicadSpecResult {
  requirementIR?: RequirementIR;
  documents?: import("./qualityTypes").PartDocument[];
  yaml: string;
  model: string;
  usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } | null;
  /** P3 电气 lint 结果（error 会进修复轮，warning 仅记录） */
  lint?: LintIssue[];
}

/**
 * 生成模式：
 *   auto（默认）：先走「库检索 + JSON 选型」，只有在找不到 KiCad 库/检索不到任何器件时才回退到写死目录
 *   autonomous  ：强制走库检索，失败直接报错（不静默降级）
 *   catalog     ：旧的写死目录 + 后台器件（回滚开关）
 */
export type KicadSpecMode = "auto" | "autonomous" | "catalog";

export function kicadSpecMode(): KicadSpecMode {
  const raw = String(process.env.KICAD_SPEC_MODE ?? "").trim().toLowerCase();
  if (raw === "catalog" || raw === "autonomous") return raw;
  return "auto";
}

function addUsage(
  left: KicadSpecResult["usage"],
  right: KicadSpecResult["usage"],
): NonNullable<KicadSpecResult["usage"]> {
  return {
    inputTokens: (left?.inputTokens ?? 0) + (right?.inputTokens ?? 0),
    outputTokens: (left?.outputTokens ?? 0) + (right?.outputTokens ?? 0),
    totalTokens: (left?.totalTokens ?? 0) + (right?.totalTokens ?? 0),
  };
}

/**
 * 直接走工作台或旧项目时，需求文本可能是绕过对话简报的历史内容。
 * 对话阶段负责澄清；这里只负责阻止已确认与器件规格直接冲突的需求进入布线。
 */
export function assertRequirementFeasible(
  requirement: string,
  profile?: ModulePeripheralProfile | null,
): void {
  const conflicts = findRequirementConflicts(requirement, profile);
  if (!conflicts.length) return;
  throw new Error(
    "硬件需求与器件规格冲突，不能直接生成：\n" +
    conflicts.map((item) => `- ${item.message} ${item.recommendation}`).join("\n"),
  );
}

/**
 * 模型给出设计 JSON 之后的统一收尾：JSON 语法修复 → 服务端回填/校验 → 校验失败再修一次。
 * 工具循环（唯一选型路径）收敛后都走这一段。
 */
async function materializeDesign(
  config: AppConfig,
  modelName: string,
  rawContent: string,
  startUsage: NonNullable<KicadSpecResult["usage"]>,
  ir: RequirementIR,
  onAcceptance: KicadSpecLogHooks["onAcceptance"],
  blocks: FunctionalBlock[] = [],
  signal?: AbortSignal,
  onNote?: (line: string) => void,
  onUsage?: (call: HardwareTokenCall) => void,
  moduleProfile?: ModulePeripheralProfile | null,
  requirement = "",
): Promise<KicadSpecResult> {
  const { interfaces, domain } = ir;
  assertNotCancelled(signal);
  let usage = startUsage;
  // 模组自带 3V3 输出（SU-03T 脚 3）时 +3V3 由模组驱动，不能再自动补 LDO；
  // 但只有那个脚真的接在 +3V3 上才算（否则 +3V3 仍然没有驱动源）
  const module3V3Of = (candidate: typeof built): boolean =>
    moduleProvides3V3(moduleProfile) && module3V3IsWired(candidate, moduleProfile);
  /** 安装孔是板级特征：模型写进 parts 的 MountingHole 合并成 board.mounting_holes */
  const foldMountingHoles = (design: DesignJson): DesignJson => {
    const folded = extractMountingHoles(design);
    for (const note of folded.notes) {
      console.warn(`[kicad-spec] ${note}`);
      try {
        onNote?.(note);
      } catch {
        // 日志失败不影响生成
      }
    }
    return folded.design;
  };
  /** 模组已内置/需求走端子外接时，多出来的麦克风/功放器件直接删掉，不必再消耗一轮修复 */
  const stripRedundantAudio = (design: DesignJson): DesignJson => {
    const dropped = dropRedundantAudioParts(design, moduleProfile, requirement, interfaces);
    for (const note of dropped.notes) {
      console.warn(`[kicad-spec] ${note}`);
      try {
        onNote?.(note);
      } catch {
        // 日志失败不影响生成
      }
    }
    return dropped.design;
  };
  /** power_nets 决定 PWR_FLAG：补上没有驱动源、看起来像电源的中间节点，去掉已有 power_out 的轨 */
  const normalizePower = (design: DesignJson): DesignJson => {
    const fixed = normalizePowerNets(design, { read: readCandidate });
    for (const note of fixed.notes) {
      console.warn(`[kicad-spec] ${note}`);
      try {
        onNote?.(note);
      } catch {
        // 日志失败不影响生成
      }
    }
    return fixed.design;
  };
  const normalizeDesign = (design: DesignJson): DesignJson =>
    normalizePower(bindAudioBus(stripRedundantAudio(foldMountingHoles(design)), onNote));
  const parsed = parseDesignJson(rawContent);
  let designJson = parsed.design;

  if (!designJson) {
    // JSON 语法坏了再给模型一次机会（只修格式，不改内容），比整轮重来便宜
    const fixed = await invokeHardwareModel(
      config,
      [
        new SystemMessage(
          "把用户给的 JSON 修正为合法 JSON，只输出修正后的 JSON，不要解释、不要改字段名与数值。注意引号、逗号、转义。",
        ),
        new HumanMessage(String(rawContent ?? "").slice(0, 20_000)),
      ],
      {
        temperature: 0,
        maxTokens: 8000,
        modelCandidates: [modelName],
        modelLabel: "kicad_spec_json_repair",
        signal,
        onUsage,
      },
    );
    usage = addUsage(usage, {
      inputTokens: fixed.usage.inputTokens,
      outputTokens: fixed.usage.outputTokens,
      totalTokens: fixed.usage.totalTokens,
    });
    const retried = parseDesignJson(fixed.content);
    if (!retried.design) {
      throw new Error(
        `器件选型结果不是有效 JSON（${retried.error ?? parsed.error ?? "未知原因"}）：\n${retried.preview}`,
      );
    }
    designJson = retried.design;
  }
  designJson = stripRedundantAudio(foldMountingHoles(designJson));
  /** 给用户看的提示（日志失败不影响生成） */
  const notify = (line: string): void => {
    try {
      onNote?.(line);
    } catch {
      // 日志失败不影响生成
    }
  };
  // 模型没在选型阶段调 import_part、却把网络候选编号写进 parts：构建前自动补导入
  designJson = await importNetworkCandidates(designJson, notify);
  const wired = await wireSelectedParts(config, designJson, {
    requirement, interfaces, model: modelName, onUsage, signal, log: notify,
    rules: [decisionPrompt(ir), ...boardRulesLines(domain, ir.inventory?.kind), ...renderModuleGuidance(moduleProfile)].join("\n"),
  });
  usage = addUsage(usage, wired.usage);
  designJson = normalizeDesign(wired.design);

  designJson = repairGeneratedDesign(ir, designJson, notify);
  let built = buildDesignYaml(designJson);
  const notedSubstitutions = new Set<string>();
  /** 覆盖率检查的提示只给用户看一次（collect 会跑多轮） */
  const notedCoverageNotes = new Set<string>();
  const noteSubstitutions = (current: typeof built): void => {
    for (const line of current.substitutions) {
      if (notedSubstitutions.has(line)) continue;
      notedSubstitutions.add(line);
      try {
        onNote?.(line);
      } catch {
        // 日志失败不影响生成
      }
    }
  };
  noteSubstitutions(built);
  /** 确定性纠正好一份 JSON（地脚回地、引脚名与网络名对齐）；构建有错时不动 */
  const normalizePins = (design: DesignJson): { design: DesignJson; changed: boolean } => {
    const probe = buildDesignYaml(design);
    if (probe.errors.length) return { design, changed: false };
    const fixed = fixPinNetMismatch(design, probe, { domain });
    if (!fixed.changes.length) return { design, changed: false };
    for (const change of fixed.changes.slice(0, 8)) {
      console.warn(
        `[kicad-spec] 引脚纠正 ${change.ref}.${change.pin}(${change.pinName}): ${change.from} -> ${change.to}`,
      );
    }
    return { design: fixed.design, changed: true };
  };
  // 引脚名/网络名对不上（例如 GND 脚接到 MIC_BCLK）时先做确定性纠正，避免 ERC 报 power_pin_not_driven
  if (!built.errors.length && designJson) {
    const normalized = normalizePins(designJson);
    if (normalized.changed) {
      designJson = normalized.design;
      built = buildDesignYaml(designJson);
      noteSubstitutions(built);
    }
  }
  // 模组资料已核实 PWM 可用引脚时，纠正只按“任意 GPIO”接上的舵机信号。
  // 例如 CI-03T 的 PA1 不是已核实 PWM 脚，应迁到空闲的 PA5/PWM3 等脚。
  if (!built.errors.length && moduleProfile?.pwmPins?.length) {
    const pwmFixed = fixModulePwmAssignments(designJson, built, moduleProfile);
    if (pwmFixed.changes.length) {
      designJson = pwmFixed.design;
      built = buildDesignYaml(designJson);
      noteSubstitutions(built);
      for (const change of pwmFixed.changes) {
        console.warn(`[kicad-spec] 功能引脚纠正 ${change}`);
        try {
          onNote?.(`提示：${change}`);
        } catch {
          // 日志失败不影响生成
        }
      }
    }
  }
  // 用了 +3V3 却漏了稳压器：直接补一颗通用 LDO，不用再消耗一轮模型修复
  if (!built.errors.length && needsRegulatorInjection(built, { module3V3: module3V3Of(built) })) {
    const inputNet = pickRegulatorInputNet(built);
    if (inputNet) {
      const parts = Array.isArray(designJson.parts) ? (designJson.parts as unknown[]) : [];
      const ref = nextPartRef(parts as Array<{ ref?: unknown }>, "U");
      designJson = { ...designJson, parts: [...parts, buildRegulatorPart(inputNet, ref)] };
      built = buildDesignYaml(designJson);
      noteSubstitutions(built);
      console.warn(`[kicad-spec] 自动补了一颗 AP2112K 稳压器（输入 ${inputNet}）`);
    }
  }
  // 电源网络漏了去耦电容：直接补一颗 10uF（最多两颗），比让模型再修一轮便宜
  if (!built.errors.length) {
    const decouplingLint = lintDesign(built, { domain, module3V3: module3V3Of(built) });
    const missingNets = new Set<string>();
    for (const issue of decouplingLint) {
      if (issue.code !== "NO_DECOUPLING") continue;
      const match = /电源网络 (\S+) 上没有去耦电容/.exec(issue.message);
      if (match) missingNets.add(match[1]);
    }
    const targets = [...missingNets].slice(0, 2);
    if (targets.length) {
      let parts = Array.isArray(designJson.parts) ? (designJson.parts as unknown[]) : [];
      for (const net of targets) {
        const ref = nextPartRef(parts as Array<{ ref?: unknown }>, "C");
        parts = [...parts, buildDecouplingPart(net, ref)];
        console.warn(`[kicad-spec] 自动补了一颗 10uF 去耦（${net}）`);
      }
      designJson = { ...designJson, parts };
      built = buildDesignYaml(designJson);
      noteSubstitutions(built);
    }
  }
  /**
   * 已知且可核实的参考设计迁移（仅在证据齐全时执行，不做笼统猜测）：
   *   - 需求明确 I2S 功放却选了 PAM8301：迁移到真实 MAX98357A，保留扬声器/供电网络；
   *   - 锂电经 D2 到 VCC 而 USB 仅经 F1/磁珠直通：把靠近 VCC 的磁珠/电感换为串联肖特基。
   * 跳过的情形仍由 collect 中的确定性 lint 阻断，不会“放过”错误。
   */
  const applyReferenceFixes = (
    candidate: DesignJson,
    current: typeof built,
  ): { design: DesignJson; built: typeof built } => {
    let next = candidate;
    if (current.errors.length) return { design: next, built: current };
    const ampFixed = fixI2sAmplifierInterface(next, current, requirement);
    if (ampFixed.changes.length) {
      next = ampFixed.design;
      current = buildDesignYaml(next);
      for (const change of ampFixed.changes) {
        console.warn(`[kicad-spec] ${change}`);
        notify(`提示：${change}`);
      }
      noteSubstitutions(current);
    }
    if (current.errors.length) return { design: next, built: current };
    const usbFixed = fixBatteryUsbBackfeed(next, current);
    if (usbFixed.changes.length) {
      next = usbFixed.design;
      current = buildDesignYaml(next);
      for (const change of usbFixed.changes) {
        console.warn(`[kicad-spec] ${change}`);
        notify(`提示：${change}`);
      }
      noteSubstitutions(current);
    }
    return { design: next, built: current };
  };
  if (!built.errors.length) {
    const referenceFixed = applyReferenceFixes(designJson, built);
    designJson = referenceFixed.design;
    built = referenceFixed.built;
  }
  // 收集所有确定性校验问题：结构/引脚 → 功能块覆盖 → 电气 lint
  const collect = (candidate: typeof built): { problems: string[]; lint: LintIssue[] } => {
    const lint = lintDesign(candidate, { domain, module3V3: module3V3Of(candidate) });
    const problems_ = [...candidate.errors];
    if (ir.version === 2) {
      const report = evaluateAcceptance(ir, candidate);
      onAcceptance?.(report);
      problems_.push(...blockers(report, ir));
    } else if (!candidate.errors.length) {
      problems_.push(...checkInterfaceRequirements(interfaces, candidate.parts), ...inspectRequirement(ir, candidate));
    }
    if (!candidate.errors.length && blocks.length) {
      problems_.push(
        ...checkDesignCoverage(
          candidate.parts,
          candidate.yaml,
          blocks,
          domain,
          module3V3Of(candidate),
          {
            // 需求点名「板载咪头」→ 必须真的放 ECM 器件；否则 2P 咪头座（MIC±/GND）也算落地
            kind: ir.inventory?.kind,
            externalMicChecked: interfaces.microphone === "external2P",
            allowMicConnector: interfaces.microphone !== "onboardECM",
          },
        ),
      );
    }
    // 需求里点名但规划器容易漏的通用件（按键等）
    const keyCoverage = checkRequirementCoverage(candidate.parts, requirement, {
      keyOnExternalMcu: Boolean(moduleProfile), button: ir.facts.button,
    });
    problems_.push(...keyCoverage.errors);
    for (const note of keyCoverage.notes) {
      if (notedCoverageNotes.has(note)) continue;
      notedCoverageNotes.add(note);
      try {
        onNote?.(`提示：${note}`);
      } catch {
        // 日志失败不影响生成
      }
    }
    // 模组已集成麦克风/音频时，出现 MEMS 麦克风或独立功放属于重复设计（提示词之外的确定性兜底）
    problems_.push(...checkModulePeripheralConflicts(candidate.parts, moduleProfile));
    // 需求声明的电源域/单点接地/功能引脚必须在真实网表中成立，不能只在文字上满足。
    const implementation = analyzeDesignRequirementImplementation(candidate, requirement, moduleProfile);
    // 电源脚的诊断需要保留位号和脚号，避免修复时只凭消息文本放宽修改范围。
    lint.push(...implementation.filter(issue => issue.severity === "warning" ||
      /^MODULE_(SUPPLY|OUTPUT)_/.test(issue.code)));
    problems_.push(...lint.filter(issue => issue.severity === "error").map(issue => issue.message));
    problems_.push(...implementation.filter(issue => issue.severity === "error" &&
      !/^MODULE_(SUPPLY|OUTPUT)_/.test(issue.code)).map(issue => issue.message));
    return { problems: [...new Set(problems_)], lint };
  };
  let { problems, lint } = collect(built);

  if (problems.length) {
    // 引脚号/网络/缺功能块/电气错误：带清单让模型改，比整轮重来便宜。
    // 修复轮要的是「补丁」而不是整份设计：输出小、便宜（上次整份重写烧了 29k token / 5.5 分钟），
    // 也不会顺手删掉没被点名的器件（上次把按键删了）。整份设计仍然接受。
    const repairStart = Date.now();
    const repairStates = new Set<string>();
    for (let attempt = 1; attempt <= MAX_VALIDATION_REPAIRS && problems.length; attempt += 1) {
      // 缺少规格或用途证据时禁止靠改写网表消除不确定性。
      if (problems.every(message => message.startsWith("UNKNOWN "))) break;
      const designJsonText = repairPromptDesignJson(designJson);
      const fingerprint = JSON.stringify([designJsonText, problems]);
      if (repairStates.has(fingerprint)) break;
      repairStates.add(fingerprint);
      // 修复轮只读检索，不自动导入。把库里真实候选（含 2P 咪头座接法）直接写进提示词，
      // 否则模型只能反复「新增一颗麦 → 还是不合格 → 删掉」原地打转。
      const candidateHints = [
        renderUnknownPartCandidates(problems),
        renderMicLandingHint(problems, interfaces),
      ]
        .filter((text) => Boolean(text && text.trim()))
        .join("\n\n");
      const fixedDesign = await invokeRepair(
        config, designJson.parts as DesignPartJson[],
        [
          new SystemMessage(
            [
              "你之前输出的设计 JSON 没通过服务端校验。只改被指出的地方，不要重写整份设计。",
              '输出「器件补丁」JSON：{"parts":{"U4":{"ref":"U4","libId":"真实libId","value":"型号","pins":{"1":"网络"}}}}',
              "parts 是以 ref 为键的对象，每个值是这个器件的完整定义（libId / value / pins / nc 都要写全）。不得删除已有器件或修改板框、网类和电源标志。",
              "只允许更新诊断列出的位号。缺功能块时可以新增器件。",
              "引脚号必须严格来自该器件真实的引脚表；未连接的引脚放进 nc，不要自己发明引脚。",
              "与错误无关的器件、引脚和连接必须原样保留：不要顺手删掉按键、去耦电容、接口这类没被点名的东西。",
              "如果提示缺功能块，补上对应类别的器件（libId 必须真实存在，优先用通用件）。",
              "如果错误里列了候选 libId（带引脚号），直接照抄其中一个的 libId 与引脚号，不要凭记忆再写一个新型号。",
              "如果提示「模组已集成」相关功能，删掉重复的外围器件（例如模组已带音频链路时不要再放 MEMS 麦克风/功放），只保留模组与直连的 ECM/插座。",
              ...renderModuleGuidance(moduleProfile),
            ].join("\n"),
          ),
          new HumanMessage(
            [
              interfacePrompt(interfaces), decisionPrompt(ir),
              "原始需求（仅用于核对约束，不改变修复范围）：",
              requirement,
              "设计 JSON：",
              designJsonText,
              "",
              "校验错误：",
              problems.slice(0, 12).map((error) => `- ${error}`).join("\n"),
              "",
              candidateHints,
            ].join("\n"),
          ),
        ],
        {
          temperature: 0,
          maxTokens: 8000,
          modelCandidates: [modelName],
          modelLabel: "kicad_spec_validation_repair",
          signal,
          onUsage,
        },
      );
      usage = addUsage(usage, {
        inputTokens: fixedDesign.usage.inputTokens,
        outputTokens: fixedDesign.usage.outputTokens,
        totalTokens: fixedDesign.usage.totalTokens,
      });
      const response = parseRepairResponse(fixedDesign.content);
      let nextDesign: DesignJson | null = null;
      if (response?.design) {
        nextDesign = response.design;
      } else if (response?.patch) {
        const applied = applyDesignPatch(designJson, response.patch);
        // 补丁一个器件都没动 = 模型没修，再试一轮只会拿到同样的错误
        if (applied.changes.length) {
          for (const line of applied.changes) {
            console.warn(`[kicad-spec] ${line}`);
            notify(line);
          }
          nextDesign = applied.design;
        }
      }
      if (nextDesign) nextDesign = guardDraftRepair(designJson, nextDesign, problems, lint.filter(i => i.severity === "error"));
      if (!nextDesign) {
        // 首轮就给出无法使用的内容：按原行为失败（第二轮则保留上一轮结果）
        if (attempt === 1) {
          throw new HardwareSpecValidationError(
            `器件/网络校验失败：\n- ${problems.slice(0, 12).join("\n- ")}`,
            {
              designYaml: built.yaml,
              designJson: JSON.stringify(designJson),
              problems,
            },
          );
        }
        break;
      }
      designJson = normalizeDesign(nextDesign);
      // 修复轮模型也可能再次写网络候选编号：同样补一次导入
      designJson = await importNetworkCandidates(designJson, notify);
      // 修复轮也要跑一遍确定性纠正：否则第一轮能自动纠好的问题（地脚接错网），
      // 在修复轮重建后会被直接判失败——两轮口径必须一致。
      designJson = repairGeneratedDesign(ir, designJson, notify);
      const normalizedAfterRepair = normalizePins(designJson);
      if (normalizedAfterRepair.changed) designJson = normalizedAfterRepair.design;
      built = buildDesignYaml(designJson);
      if (!built.errors.length && moduleProfile?.pwmPins?.length) {
        const pwmFixed = fixModulePwmAssignments(designJson, built, moduleProfile);
        if (pwmFixed.changes.length) {
          designJson = pwmFixed.design;
          built = buildDesignYaml(designJson);
          for (const change of pwmFixed.changes) {
            console.warn(`[kicad-spec] 功能引脚纠正 ${change}`);
            notify(`提示：${change}`);
          }
        }
      }
      if (!built.errors.length) {
        const referenceFixed = applyReferenceFixes(designJson, built);
        designJson = referenceFixed.design;
        built = referenceFixed.built;
      }
      noteSubstitutions(built);
      ({ problems, lint } = collect(built));
      if (!problems.length) break;
      // 修复轮本身很慢：已经花掉的时间超过预算就不再试第二轮
      if (Date.now() - repairStart > MAX_REPAIR_ELAPSED_MS) break;
    }
    if (problems.length) {
      // 局部降级：只把「库里没有」的小器件换成引脚兼容的真实器件，
      // 而不是让一个编造的料号作废整轮选型的成果。
      const salvaged = salvageUnknownParts(designJson, {
        read: readCandidate,
        suggest: suggestParts,
      });
      if (salvaged.changes.length) {
        designJson = salvaged.design;
        built = buildDesignYaml(designJson);
        noteSubstitutions(built);
        ({ problems, lint } = collect(built));
        for (const line of salvaged.changes) {
          console.warn(`[kicad-spec] ${line}`);
          try {
            onNote?.(line);
          } catch {
            // 日志失败不影响生成
          }
        }
      }
    }
    if (problems.length) {
      // 失败也要把草稿留下：任务卡片可以下载 design.yaml 与未解决清单（不产出可下单版本）
      throw new HardwareSpecValidationError(
        `器件/网络校验失败：\n- ${problems.slice(0, 12).join("\n- ")}`,
        {
          designYaml: built.yaml,
          designJson: JSON.stringify(designJson),
          problems,
        },
      );
    }
  }
  if (built.warnings.length) {
    for (const warning of built.warnings.slice(0, 8)) {
      console.warn(`[kicad-spec] ${warning}`);
      // 构建阶段的自动改动（单脚网络改成 nc、自动补 nc…）也让用户看到，
      // 否则板子"生成成功"但网表已被静默调整，肉眼看不出来。
      try {
        onNote?.(`提示：${warning}`);
      } catch {
        // 日志失败不影响生成
      }
    }
  }
  for (const issue of lint) {
    if (issue.severity === "warning") {
      console.warn(`[kicad-lint] ${issue.code}: ${issue.message}`);
      try {
        onNote?.(`提示：${issue.message}`);
      } catch {
        // 日志失败不影响生成
      }
    }
  }
  return { yaml: applyConnectorFootprints(built.yaml, interfaces, notify), model: modelName, usage, lint, documents: wired.documents };
}

/** 生成过程日志：同时给服务端控制台与硬件任务日志（用户可见） */
export interface KicadSpecLogHooks {
  onAcceptance?: (report: AcceptanceReport) => void;
  onRequirement?: (ir: RequirementIR) => void;
  onLog?: (line: string) => void;
  /**
   * 每笔模型调用结束的用量回调。生成链路上任何环节失败（选型超时、校验不过、
   * 模型报错）都不会返回 usage，靠这个回调才能把已消耗的 token 记入用量表。
   */
  onTokenUsage?: (call: HardwareTokenCall) => void;
  /** 用户停止任务时中断模型调用 / 器件检索循环 */
  signal?: AbortSignal;
}

function specLog(hooks: KicadSpecLogHooks | undefined, line: string): void {
  try {
    hooks?.onLog?.(line);
  } catch {
    // 日志失败不影响生成
  }
}

function reportSpecUsage(
  hooks: KicadSpecLogHooks | undefined,
  call: HardwareTokenCall,
): void {
  try {
    hooks?.onTokenUsage?.(call);
  } catch {
    // 记账是旁路，失败静默
  }
}

/**
 * 自主选型：模型自己调 search_parts / get_part 检索器件（唯一路径）。
 *
 * 一次性检索（服务端按块搜 top-5 候选、一次生成整份 JSON）已下线：它没有 get_part、
 * 引脚表还会被截断，语义校验失败时重来一遍只会更差、还多花十几分钟。
 * 现在只有两种结局：成功返回设计，或抛错（保留失败原因），不再换一条更弱的路径重试。
 *
 * 返回 null 仅表示「库/工具不可用」，调用方回退写死目录（catalog）。
 */
async function generateAutonomousSpec(
  config: AppConfig,
  text: string,
  plan: Awaited<ReturnType<typeof planFunctionalBlocks>>,
  controllers: ControllerLookup[],
  moduleProfile: ModulePeripheralProfile | null,
  hooks?: KicadSpecLogHooks,
  preferredModel?: string,
): Promise<KicadSpecResult | null> {
  assertNotCancelled(hooks?.signal);
  const { domain, interfaces } = plan.ir;

  // 库或工具不可用：交给调用方回退写死目录，不在这里硬失败
  if (!getPartLibrary()) {
    specLog(hooks, "KiCad 库不可用，回退内置通用器件目录");
    return null;
  }
  if (!agentEnabled()) {
    specLog(hooks, "器件选型工具循环已关闭（KICAD_SPEC_AGENT=0），回退内置通用器件目录");
    return null;
  }

  // 目标模组的内部集成信息（内置资料 + 器件目录里的「内部已集成/应用说明」）：
  // 语音模组自带音频 Codec/偏置/功放，不能再按「麦克风→I2S MEMS」的默认规则画外围电路。
  if (moduleProfile) {
    specLog(
      hooks,
      `目标模组：${moduleProfile.name}（${moduleProfile.source}）内部已集成${
        moduleProfile.integrated.length ? `：${moduleProfile.integrated.join("、")}` : "相关功能"
      }；已收敛功能块，禁止外围重复设计`,
    );
  }

  const blocks = augmentBlocks(plan.blocks, text, moduleProfile, (line) => {
    specLog(hooks, `功能块收敛：${line}`);
  }, interfaces, plan.ir);
  const primary = controllers.find(row=>row.model===interfaces.controller && row.status==="found");
  const target = blocks.find(block=>block.block==="controller");
  if (primary?.symbol && target) {
    target.query = primary.symbol.split(":")[1];
    target.minPins = primary.pins ?? 1;
  }
  specLog(
    hooks,
    `器件选型：需求拆解为 ${blocks.length} 个功能块：${blocks
      .map((block) => block.block)
      .join("、")}`,
  );

  try {
    specLog(hooks, "开始器件选型：模型可调用检索工具（search_parts / get_part）");
    const run = await runPartSelectionAgent(config, text, {
      interfaces, blocks, kind: plan.ir.inventory?.kind,
      decisions: decisionPrompt(plan.ir) + "\n" + controllerSelectionPrompt(controllers),
      domain,
      moduleProfile,
      modelName: preferredModel,
      onTool: (record) => {
        console.log(
          `[kicad-agent] ${record.name}(${JSON.stringify(record.args)}) -> ${record.summary}`,
        );
        specLog(
          hooks,
          `器件选型：检索 ${record.name}(${JSON.stringify(record.args).slice(0, 120)}) → ${record.summary}`,
        );
      },
      onLog: (line) => specLog(hooks, line),
      onUsage: (call) => reportSpecUsage(hooks, call),
      signal: hooks?.signal,
    });
    if (!run.toolCalls || !run.content.trim()) {
      throw new Error("模型没有实际检索器件（工具循环未产生 search_parts 调用）");
    }
    console.log(
      `[kicad-agent] 收敛：${run.steps} 步 / ${run.toolCalls} 次工具调用 / tokens=${run.usage.totalTokens}`,
    );
    specLog(
      hooks,
      `器件选型完成：${run.steps} 步 / ${run.toolCalls} 次工具调用 / tokens=${run.usage.totalTokens}`,
    );
    return await materializeDesign(
      config,
      run.model,
      run.content,
      addUsage(plan.usage, {
        inputTokens: run.usage.inputTokens,
        outputTokens: run.usage.outputTokens,
        totalTokens: run.usage.totalTokens,
      }),
      plan.ir, hooks?.onAcceptance, blocks,
      hooks?.signal,
      (line) => specLog(hooks, line),
      (call) => reportSpecUsage(hooks, call),
      moduleProfile,
      text,
    );
  } catch (err) {
    // 用户主动停止：原样抛出，不写成"选型失败"
    if (isHardwareCancelled(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith("详细电路设计接线校验失败")) {
      specLog(hooks, message);
      throw err;
    }
    // 区分「工具循环本身坏了」和「选出来的器件没通过校验」：日志写清楚才能定位问题
    const validationFailure = /校验失败|不是有效 JSON|缺少 name|没有连接任何引脚/.test(message);
    const reason = validationFailure
      ? `器件选型结果未通过校验：${message}`
      : `器件选型失败：${message}`;
    console.warn(`[kicad-spec] ${reason}`);
    specLog(hooks, reason);
    throw err;
  }
}

export async function generateKicadSpec(
  config: AppConfig,
  prompt: string,
  hooks?: KicadSpecLogHooks,
  /** 用户为这次生成选择的模型标识；不传/已停用时用硬件场景默认模型 */
  preferredModel?: string,
): Promise<KicadSpecResult> {
  const text = String(prompt ?? "").trim();
  if (!text) throw new Error("需求不能为空");
  if (text.length > 20_000) throw new Error("需求过长（上限 20k 字符）");

  const defaultModel = resolveHardwareModelName(preferredModel);
  if (!defaultModel) throw new Error("没有可用的硬件模型，请先在管理后台启用模型");

  assertNotCancelled(hooks?.signal);
  const hint = resolveModuleProfile(text, getEnabledSpecPartsSync());
  specLog(hooks, "规划功能块并独立复核主控、端口数量和供电边界");
  const plan = await planFunctionalBlocks(config, text, hooks?.signal,
    call => reportSpecUsage(hooks, call), hint, defaultModel, undefined, line => specLog(hooks,line));
  const ir = plan.ir;
  for (const note of ir.reviewPolicy?.notes ?? []) specLog(hooks, note);
  hooks?.onRequirement?.(ir);
  const { interfaces } = ir;
  const profile = interfaces.controller ? resolveModuleProfile(interfaces.controller, getEnabledSpecPartsSync()) ?? hint : hint;
  assertRequirementFeasible(text, profile);
  const controllers = lookupControllers(ir.inventory?.controllers ?? []);
  for (const row of controllers) specLog(hooks,"器件选型 · " + controllerDiagnostic(row));
  specLog(hooks, "设计域：" + (ir.inventory ? boardKindNames[ir.inventory.kind] : ir.domain) +
    "，依据：" + ir.facts.power.evidence.join(" / "));
  if (interfacePrompt(interfaces)) specLog(hooks, "已解析接口约束 " + JSON.stringify(interfaces));
  const mode = kicadSpecMode();
  if (mode !== "catalog") {
    const autonomous = await generateAutonomousSpec(config, text, plan, controllers, profile, hooks, defaultModel);
    if (autonomous) return { ...autonomous, requirementIR: ir };
    if (mode === "autonomous") {
      throw new Error(
        "器件选型不可用（KiCad 库未安装或 KICAD_SPEC_AGENT=0），请检查 KiCad 安装 / 打开选型工具，或改用 KICAD_SPEC_MODE=catalog",
      );
    }
    console.warn("[kicad-spec] 器件选型不可用，回退到写死目录");
    specLog(hooks, "器件选型不可用，回退到内置通用器件目录");
  }

  const staged = !!getPartLibrary();
  const catalogPrompt = [specSystemPrompt(text, profile), decisionPrompt(ir), controllerSelectionPrompt(controllers),
    interfacePrompt(interfaces), ...boardRulesLines(ir.domain, ir.inventory?.kind)].join("\n");
  const result = await invokeHardwareModel(
    config,
    [
      new SystemMessage(
        staged ? catalogPrompt + "\n本轮仅从目录选型，返回 YAML 板框、电源计划和完整物料清单。每项写 ref、symbol、footprint、value。暂不输出 pins 和 nc，下一阶段依据器件资料接线。" : catalogPrompt,
      ),
      new HumanMessage(text),
    ],
    {
      temperature: 0,
      maxTokens: 8000,
      modelCandidates: [defaultModel],
      modelLabel: "kicad_spec",
      signal: hooks?.signal,
      onUsage: (call) => reportSpecUsage(hooks, call),
    },
  );
  let yaml = sanitizeDesignYaml(stripFence(result.content));
  if (!/^\s*name\s*:/m.test(yaml) || !/^\s*parts\s*:/m.test(yaml)) {
    throw new Error("模型未返回有效的 design.yaml（缺少 name/parts）");
  }
  if (yaml.length > 200_000) throw new Error("模型返回的 design.yaml 过大");
  if (!staged) {
    const targetErrors = checkTargetModule(interfaces, decodeDesign(yaml).parts);
    if (targetErrors.length) throw new Error(targetErrors.join("\n"));
    specLog(hooks, "缺少本地库，仅保留离线目录草稿，预览仍须通过电气检查");
    return { yaml, requirementIR: ir, model: result.model, usage: addUsage(plan.usage, result.usage) };
  }
  const selected = decodeDesign(yaml);
  const wired = await wireSelectedParts(config, selected, {
    requirement: text, interfaces, model: result.model, signal: hooks?.signal,
    onUsage: call => reportSpecUsage(hooks, call), log: line => specLog(hooks, line),
    rules: [decisionPrompt(ir), ...boardRulesLines(ir.domain, ir.inventory?.kind), ...renderModuleGuidance(profile)].join("\n"),
  });
  const repaired = repairGeneratedDesign(ir, wired.design, line => specLog(hooks, line));
  const wiredParts = repaired.parts as DesignPartJson[];
  const generated = repaired === wired.design ? undefined : buildDesignYaml(repaired);
  yaml = stringify({ ...repaired, parts: wiredParts.map((p, i) => {
    if (i >= selected.parts.length) {
      const added = generated?.parts.find(x => x.ref === p.ref);
      if (!added?.footprint) throw new Error("无法确定新增接口封装 " + p.ref);
      return {ref:p.ref, symbol:added.libId, footprint:added.footprint, value:p.value, pins:p.pins};
    }
    return {...selected.parts[i], value:p.value ?? selected.parts[i].value, pins:p.pins, nc:p.nc};
  }) }, { lineWidth: 0 });
  yaml = applyConnectorFootprints(yaml, interfaces, line => specLog(hooks, line));
  validateElectrical(yaml, text, ir, hooks?.onAcceptance);
  return { yaml, requirementIR: ir, model: result.model, usage: addUsage(plan.usage, addUsage(result.usage, wired.usage)), documents: wired.documents };
}

export async function repairKicadSpec(
  config: AppConfig,
  prompt: string,
  yaml: string,
  drcReport: string,
  hooks?: KicadSpecLogHooks,
  /** 与首次生成保持同一个用户选择的模型 */
  preferredModel?: string,
  endpoints = new Set<string>(),
  ir?: RequirementIR,
): Promise<KicadSpecResult> {
  assertNotCancelled(hooks?.signal);
  const defaultModel = resolveHardwareModelName(preferredModel);
  if (!defaultModel) throw new Error("没有可用的硬件模型，请先在管理后台启用模型");
  const scope = new Set([...endpoints].map(key => key.split(".")[0]));
  if (!scope.size) throw new Error("没有明确的电气故障位号，禁止重写电路");
  const repairSystemLines = [
    ir ? decisionPrompt(ir) : "",
    "按电气诊断只修改有明确依据的引脚。仅返回 JSON 补丁，形如 {\"parts\":{\"U5\":{\"3\":\"GND\"}}}。",
    "值为现有网络名，只有 MAX98357A 的 NC 引脚可用 null。不能改动器件、外形、型号、功能或添加 PWR_FLAG。",
    "布局问题由布线器处理。不能确定时返回空 parts。允许引脚：" + [...endpoints].join(","),
  ];
  const result = await invokeRepair(
    config, decodeDesign(yaml).parts,
    [
      new SystemMessage(repairSystemLines.join("\n")),
      new HumanMessage(
        [
          "原始需求：",
          prompt,
          "",
          "当前 design.yaml：",
          yaml,
          "",
          "KiCad DRC/ERC 报告（截断）：",
          drcReport.slice(0, 12_000),
        ].join("\n"),
      ),
    ],
    {
      temperature: 0,
      maxTokens: 8000,
      modelCandidates: [defaultModel],
      modelLabel: "kicad_spec_repair",
      signal: hooks?.signal,
      onUsage: (call) => reportSpecUsage(hooks, call),
    },
  );
  let repaired = applyElectricalPatch(yaml, stripFence(result.content), scope, endpoints);
  // 修复可能接到了新的电池域/被动供电节点。PWR_FLAG 由服务端按真实引脚类型推导，
  // 不要求模型修改 power_nets，更不能把 power_pin_not_driven 交给只能改引脚号的补丁。
  const powerFlags = normalizePowerNetsYaml(repaired);
  for (const note of powerFlags.notes) specLog(hooks, `提示：${note}`);
  repaired = powerFlags.yaml;
  validateElectrical(repaired, prompt, ir, hooks?.onAcceptance);
  return {
    yaml: repaired,
    model: result.model,
    usage: {
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
    },
  };
}
