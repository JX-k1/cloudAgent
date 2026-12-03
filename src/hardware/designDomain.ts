// 设计域：同一条生成链路要同时服务「低压数字板」和「市电/安规电源板」。
//
// 两类板子的板级常识完全不同：
//   - 低压板：主控按需求选（ESP32-S3 / CI-03T / SU-03T…），电源输入端子可按需求用 2P 排针或 USB-C，
//     电源网只有 +5V/VCC/+3V3；
//   - 市电板：L/N/PE 端子 + 保险丝/压敏/X-Y 电容 + 隔离变压器 + 光耦反馈 + 24V 输出，
//     不允许出现 USB-C/电池，板框按需求上限（常见 50x50），初-次级之间靠变压器/光耦隔离。
//
// 这里只放「域相关的常识」，不碰具体器件库；器件是否存在仍由 KiCad 库校验。

export type DesignDomain = "low-voltage" | "mains";

/** 强特征：出现任意一个就基本可以确定是市电/隔离电源板 */
const MAINS_STRONG_HINTS: RegExp[] = [
  /220\s*v/i,
  /230\s*v/i,
  /110\s*v\s*ac/i,
  /市电/,
  /交流输入/,
  /ac\s*(input|mains)/i,
  /反激/,
  /flyback/i,
  /安规/,
  /爬电/,
  /加强绝缘/,
];

/** 弱特征：单独出现不够（"带变压器的小板"也可能只是音频隔离） */
const MAINS_WEAK_HINTS: RegExp[] = [
  /开关电源/,
  /ac[-\s]?dc/i,
  /3c\b/i,
  /cqc/i,
  /压敏/,
  /共模电感/,
  /[xy]\s*电容/i,
  /(^|[^a-z])pe([^a-z]|$)/i,
  /变压器/,
  /transformer/i,
];

export function detectDesignDomain(text: unknown): DesignDomain {
  const raw = String(text ?? "");
  if (!raw.trim()) return "low-voltage";
  // 强特征命中一个就够：这类词只会出现在市电/隔离电源需求里
  if (MAINS_STRONG_HINTS.some((pattern) => pattern.test(raw))) return "mains";
  let hits = 0;
  for (const pattern of MAINS_WEAK_HINTS) {
    if (pattern.test(raw)) hits += 1;
  }
  return hits >= 2 ? "mains" : "low-voltage";
}

/** 保护地：PE / L_PE / N_PE / PE_1 —— 与"初/次级地"不是一类 */
export function isProtectiveEarth(net: string): boolean {
  const raw = String(net ?? "").trim().toLowerCase();
  if (!raw) return false;
  return raw === "pe" || /(^|_)pe(_|$|\d)/.test(raw);
}

/**
 * 地类网络命名：GND / VSS / PGND / SGND / PRI_GND / SEC_GND / L_PE…
 * 市电板有初/次级两个独立地，"地脚一律接 GND" 只适用于单地系统的低压板。
 */
export function isGroundNet(net: string): boolean {
  const raw = String(net ?? "").trim().toLowerCase();
  if (!raw) return false;
  const key = raw.replace(/[^a-z0-9]/g, "");
  if (key === "0" || key === "vss" || key === "pe") return true;
  if (key.includes("gnd")) return true;
  // L_PE / N_PE / PE_1 这类保护地分支
  return /(^|_)pe(_|$|\d)/.test(raw);
}

/** 电源网：市电板会出现 +24V/+12V/PE 与初/次级分开的地，低压板只有 +5V/+3V3 */
export const POWER_NET_NAMES = [
  "+5V",
  "+3V3",
  "+12V",
  "+24V",
  "-12V",
  "VBUS",
  "VCC",
  "GND",
  "PE",
  // 隔离电源的初级地/次级地必须分开成两个网络
  "PRI_GND",
  "SEC_GND",
] as const;

const LOW_VOLTAGE_BOARD_RULES = [
  "板级约束：",
  "- 主控优先用需求指定的模组/芯片（例如 CI-03T / SU-03T / CI-95C）；需求没指定时才用 ESP32-S3：PCB 天线用 RF_Module:ESP32-S3-WROOM-1（80x60 起），外部天线用 RF_Module:ESP32-S3-WROOM-1U（60x40 起）；两者 symbol 都是 ESP32-S3-WROOM-1。",
  "- ESP32 固定引脚（仅在使用 ESP32-S3 时适用）：1 GND, 2 3V3, 3 EN, 27 IO0(BOOT), 40 GND, 41 GND；可用 GPIO 与模块引脚号对应：4:IO4, 5:IO5, 6:IO6, 7:IO7, 12:IO8, 17:IO9, 18:IO10, 19:IO11, 20:IO12, 21:IO13, 22:IO14, 8:IO15, 9:IO16, 10:IO17, 11:IO18, 13:IO19, 14:IO20, 23:IO21, 35:IO42, 34:IO41, 33:IO40, 32:IO39, 31:IO38, 30:IO37, 29:IO36, 28:IO35, 25:IO48, 24:IO47, 38:IO2, 39:IO1；36/37 是 UART0，15/16/26 是 strapping，禁止使用。",
  "- 电源网络只用 +5V、VCC、+3V3、GND：+5V 是输入连接器/保险丝前，VCC 是保险丝后（也是电池经二极管并入的节点），+3V3 由稳压器（LDO 或升降压模块）输出且不放进 power_nets。",
  "- 电源输入按需求落地：需求写 2P 端子/排针就用 Connector_Generic:Conn_01x02（2.54mm），写端子台就用 Connector:Screw_Terminal_01x02；**需求没提 USB 就不要加 USB-C 座**。只有需求明确要 USB 时，libId 必须写完整：Connector:USB_C_Receptacle_USB2.0_16P（不存在省略后缀的 Connector:USB_C_Receptacle_USB2.0）。",
  "- 板框：器件 ≤20 用 60x40；21-27 个用 80x60；28 个以上用 100x80（器件多时布线空间不足会产生 clearance/short 报错）；最多 48 个器件。",
  "- 稳压器优先 Regulator_Linear:AP2112K-3.3（SOT-23-5）；除非需求明确要求宽压输入，不要选带散热焊盘/过孔的 QFN/WSON 器件（会触发 annular_width 与布线碰撞）。",
  "- 单节锂电充电 IC 的 VDD 直接接 +5V（USB 侧），不要接保险丝后的中间网络，否则 ERC 会报 power_pin_not_driven。",
  "- 每个电源输入/输出都要有去耦电容；每条 net 至少 2 个引脚；每条 I2C 总线要 4.7k 上拉到 +3V3。",
  "- 需求提到的功能块必须各自落到具体器件上（屏幕→I2C OLED；麦克风→I2S MEMS；每个舵机→1 个 Motor:Motor_Servo 接口；锂电→充电 IC + 电池座 + ORing 肖特基；触摸→按键），不能只留外部接口或以「首版简化」为由省略。",
];

const MAINS_BOARD_RULES = [
  "板级约束（市电/安规电源板，本需求域）：",
  "- 板框严格按需求给的上限（例如 50x50），不要自动放大；放不下时精简外围元件，不改板框。",
  "- 输入链路顺序：L/N/PE 端子 → 保险丝（Device:Fuse）→ 压敏电阻（Device:Varistor）→ X 电容（Device:C）→ 共模电感（Device:L）→ 整流桥（用 4 只 Device:D 组桥；官方库 Device:D_Bridge_* 没有封装，不要用）→ 高压电解（Device:C_Polarized）→ 变压器初级。",
  "- Y 电容用 Device:C，L-PE 与 N-PE 各一只、对称接法；PE 网络必须同时连到输入端子 PE 与两只 Y 电容（power_nets 里写出 PE）。",
  "- 隔离：初级网络与次级网络之间只允许经变压器（Device:Transformer_1P_SS）和光耦（Isolator:PC817）跨越；GND 与 PE 之间只允许经 Y 电容相连，禁止任何电阻/二极管把两者直连。",
  "- 反馈用 Isolator:PC817 + Reference_Voltage:TL431DBZ（SOT-23，有封装）；输出整流用 Device:D_Schottky；输出滤波用 Device:C_Polarized。",
  "- 电源网络用 +24V / +12V / GND / PE 这类真实轨名并写进 power_nets，不要硬套 +5V/+3V3。",
  "- 初级地与次级地必须分开：初级侧用 PRI_GND，次级侧用 SEC_GND（输出地）；两者禁止直连，只能经变压器/光耦隔离；PE 只经 Y 电容与两侧相连。",
  "- 端子：输入 Connector:Screw_Terminal_01x03（L/N/PE），输出 Connector:Screw_Terminal_01x02（24V/GND）；服务端回填 5.08mm 端子封装。",
  "- 不要出现 USB-C、锂电、ESP32 之类与本需求无关的器件；也不要用「首版简化」省略变压器/光耦/保险丝。",
];

export function boardRulesLines(domain: DesignDomain): string[] {
  return domain === "mains" ? MAINS_BOARD_RULES : LOW_VOLTAGE_BOARD_RULES;
}

const LOW_VOLTAGE_GENERIC_IDS = [
  "Device:R",
  "Device:C",
  "Device:C_Polarized",
  "Device:LED",
  "Device:D_Schottky",
  "Device:Polyfuse",
  "Switch:SW_Push",
  "Connector_Generic:Conn_01x02",
  "Connector_Generic:Conn_01x03",
  "Connector:Screw_Terminal_01x02",
  "Connector:TestPoint",
  // 3.3V 稳压与单节锂电充电：板级固定件，避免「候选里没有 LDO」导致模型拒绝出图
  "Regulator_Linear:AP2112K-3.3",
  "Battery_Management:MCP73831-2-OT",
  // 舵机 3 线接口
  "Motor:Motor_Servo",
];

const MAINS_GENERIC_IDS = [
  "Device:R",
  "Device:C",
  "Device:C_Polarized",
  "Device:D",
  "Device:D_Schottky",
  "Device:L",
  "Device:LED",
  "Device:Fuse",
  "Device:Varistor",
  "Device:Transformer_1P_SS",
  "Isolator:PC817",
  "Reference_Voltage:TL431DBZ",
  "Regulator_Linear:LM7812_TO220",
  "Connector:Screw_Terminal_01x03",
  "Connector:Screw_Terminal_01x02",
  "Connector:TestPoint",
];

/** 无需检索、由服务端回填封装/引脚的通用件（按域区分） */
export function genericPartLibIds(domain: DesignDomain): string[] {
  return domain === "mains" ? MAINS_GENERIC_IDS : LOW_VOLTAGE_GENERIC_IDS;
}
