// 设计域：同一条生成链路要同时服务「低压数字板」和「市电/安规电源板」。
//
// 两类板子的板级常识完全不同：
//   - 低压板：主控按需求选（ESP32-S3 / CI-03T / SU-03T…），电源输入端子可按需求用 2P 排针或 USB-C，
//     电源网只有 +5V/VCC/+3V3；
//   - 市电板：L/N/PE 端子 + 保险丝/压敏/X-Y 电容 + 隔离变压器 + 光耦反馈 + 24V 输出，
//     不允许出现 USB-C/电池，板框按需求上限（常见 50x50），初-次级之间靠变压器/光耦隔离。
//
// 这里只放「域相关的常识」和两类板共用的画板规则，不碰具体器件库；器件是否存在仍由 KiCad 库校验。
//
// 提示词对齐的规则来源（只保留 design.yaml 能表达、服务端能校验的部分）：
//   - 原理图/网表：ERC 的通行约束——引脚全覆盖、电源被驱动、同一网络单一驱动源、
//     去耦/上拉/控制脚固定电平、二极管与电解极性、电平匹配；
//   - PCB：IPC-2221B 导体间距（250V 外部无涂覆 ≥1.25mm）、IPC 线宽经验（1oz 铜 0.5mm≈1A）、
//     JLCPCB 常规工艺（2 层 1.6mm、0.25mm 线宽/间距），以及本仓库实测的板框阶梯（kicadAuto）；
//   - 安规：IEC 62368-1（250V/PD2/材料组 IIIa）加强绝缘爬电 ≥5mm、电气间隙 ≥3mm，
//     初-次级只允许变压器/光耦跨越（与 kicadElecLint 的 ISOLATION_BRIDGED 同口径）。

import type { BoardKind } from "./requirement/inventory";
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
  // 仅消去明确排除的回路和归属外板的安规说明，保留同句中本板的市电证据。
  const raw = String(text ?? "")
    .replace(/(?:不(?:需要?|涉及|包含|接入|设计|设置|使用|做)|无)(?:在本板上?)?(?:市电(?:高压)?|交流输入)(?:回路|电路|输入)?(?=$|[，。；、,;\s])/g, "")
    .replace(/(?:市电(?:高压)?(?:回路|输入)?|安规(?:要求|设计)?)(?:均|都)?(?:在|由)(?:整机|外部|独立)?(?:功率板|电源板)(?:侧|上)?(?:负责|处理|实现|完成)/g, "");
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

/**
 * 两类板共用的「原理图 + PCB」规则。
 *
 * 这些条目只写「能被 design.yaml 表达、能被服务端校验」的内容：
 * 网络/引脚（buildDesignYaml + kicadElecLint 会逐条检查）、板框与 net_classes（Traceforge 编译）、
 * 极性/封装（决定 DRC 与实物是否装得下）。不写位置、走线路径这类 schema 不支持的字段。
 */
const COMMON_BOARD_RULES = [
  "通用画板规则（原理图网表 + PCB，两类板都必须满足）：",
  "- 引脚完整性：每个引脚二选一——写进 pins 接网络，或写进 nc；漏掉的引脚会让整块板编译失败。",
  "- 网络：每条 net 至少 2 个引脚（电源网只有 1 个引脚直接报错）；同名网络就是连接，不要为「占位」造只出现一次的网络。",
  "- 电源必须被驱动：+5V/+3V3/+24V 等电源网要有明确驱动源（连接器、稳压器输出、充电 IC、电池），且同一网络只允许一个电源输出脚；两颗稳压器/两个连接器直接并联会触发 ERC 电源冲突，要并联就经肖特基二极管 ORing。",
  "- 引用真实网络：power_nets 只列板上真实存在、且已被驱动的电源/地网；net_classes 里每个网络名都必须在板上真实存在；board.ground_plane 必须是板上真实的地网络名（低压板 GND；市电板 SEC_GND 或 GND，不能是 PE），写错覆铜就挂不到网络。",
  "- 去耦：每颗 IC/模块的每个电源脚配 100nF 到该侧地，每条电源轨再加 ≥10uF 的 bulk 电容；去耦电容一端接电源网、另一端接这路电源对应的地。",
  "- 控制脚固定电平：EN、RESET、BOOT、CS、ADDR 这类输入不能悬空，用 10k 上拉到电源或下拉到地；RC 复位再加 100nF 到地。",
  "- 电平匹配：5V 器件输出进 3.3V 输入前必须转换（74AHCT1G125、LVC 缓冲或电阻分压），不能直连；3.3V 输出驱动 5V 输入要选真 TTL 输入门限的器件（如 74AHCT1G125 / 74AHCT125，VIH≈2V），**不要用 74VHC/74HC（CMOS 门限）冒充 AHCT**。本机官方符号：74xGxx:74AHCT1G125（SOT-23-5）、74xx:74AHCT125（SOIC-14）；选型时看实际符号名/Value，不是自己填的 value。",
  "- 无源件极性：Device:D / Device:D_Schottky / Device:LED 统一 1=K（阴极）、2=A（阳极）；Device:C_Polarized 1=+、2=-。LED 必须串限流电阻（R=(VCC-Vf)/If，5mA 量级取 1k），不允许直接跨电源。",
  "- 开关器件：三极管/MOSFET 的基极/栅极串 1k-10k，栅极再加 100k 下拉；继电器/电机线圈两端并续流二极管（1=K 接电源正极侧）。",
  "- 电源脚只能接电源网：VCC/VDD/VIN/VBUS 这类引脚接到 SDA/SCL/PWM/DATA 等信号网会被电气 lint 直接判错。",
  "- 需求要求“两路独立供电 / 互不取电”时，每一路都要有自己的输入连接器和独立电源网（例如 SERVO_5V 与 LOGIC_5V），各自只给自己声明的负载；不得让舵机大电流和逻辑负载共用一个稳压前 VCC。",
  "- 稳压器/LDO 的输出必须真正接到其目标芯片、模组或对外端子；只接指示灯、上下拉或滤波电容而不带实际负载的输出视为需求未实现。外部稳压器的电流/电压规格必须覆盖负载，不能把低于模组最低工作电压的电源接到 VCC。",
  "- 需求要求“单点共地 / 星形接地”时，舵机等大电流回流用独立地网（如 GND_SERVO/PGND），逻辑地用 GND，并在电源入口附近用单颗 0Ω/网蒂做唯一汇接；不要把所有回流直接并到同一整片铺地。若无法在拓扑中实现，必须向用户说明，不能把普通铺地声称为单点共地。",
  "- 命名避开电源符号：分压中点、反馈/基准节点不要用 VREF、VDD、VCC、VBUS 这类电源名（Traceforge 会按电源符号生成，ERC 报 power_pin_not_driven）；这类节点用 FB_DIV、VREF_DIV 等明确信号名。",
  "- 封装与线宽：默认 2 层、1.6mm 板厚；net_classes 按电流分档——信号 0.25mm、小电流电源 0.5mm、主电源 0.8-1.0mm（1oz 铜每 1A 至少 0.5mm）；地靠 ground_plane 覆铜，不要给地网配细线。",
  "- 板框与工艺：板框按本域规则（器件越多板框越大；市电板写死需求上限，不按阶梯放大），margin ≥3mm；封装优先 0402/0603/0805/SOT-23/TO-220 常规件，避免 QFN/WSON/BGA（要散热过孔，易触发 annular_width/间距报错）；线性稳压器按功耗选封装，(Vin-Vout)×I > 0.5W 用 TO-220/SOT-223 并留散热铜箔。",
  "- 安装孔是板级特征：四角 M2 孔写 board.mounting_holes: 2.2（M2.5=2.7、M3=3.2，单位是孔径 mm，不是孔数量；固定四角各 1 个）。**不要**把安装孔放进 parts：Mechanical:MountingHole 是 0 脚符号，MountingHole:* 是封装不是 symbol；也不要用 Connector_Generic:Conn_01x01 / MK1..MK4 之类的 1 脚连接器冒充定位孔（会报「没有连接任何引脚」）。",
  "- 位号与数值：位号前缀按类型（R/C/L/D/Q/U/J/SW/F/T/MK），全局唯一；value 写真实值（10k、100nF、2k2、AP2112K-3.3），不要写「电阻」「电容」。",
  "通用件引脚约定（写错极性会反接/短路；记不准就用 get_part 查真实引脚表）：",
  "- Device:R / Device:C / Device:L / Device:Fuse / Device:Varistor / Device:Polyfuse：1、2 不分极性；Switch:SW_Push：1、2；Connector:TestPoint：1。",
  "- Connector_Generic:Conn_01x02 / Conn_01x03 / Conn_01x04、Connector:Screw_Terminal_01x02 / 01x03 与 Connector_Pluggable:Pluggable_Terminal_01xNN（2–9 脚）：引脚号 1..N 顺序排列（1 脚接第一个网络）。",
  "- Motor:Motor_Servo：1=PWM、2=+、3=-；Isolator:PC817：1=A、2=K、3=E、4=C。",
  "- Regulator_Linear:AP2112K-3.3：1=VIN、2=GND、3=EN、4=NC、5=VOUT；Battery_Management:MCP73831-2-OT：1=STAT、2=VSS、3=VBAT、4=VDD、5=PROG。",
  "- Device:Transformer_1P_SS 与 Reference_Voltage:TL431DBZ 是多脚定制件：先 get_part 取真实引脚表再写 pins（变压器 AA/AB 为初级、SA/SB 为次级；TL431 的 REF 接输出分压中点、CATHODE 接光耦 LED 阴极）。",
];

const LOW_VOLTAGE_BOARD_RULES = [
  "板级约束：",
  "- 主控优先用需求指定的模组/芯片（例如 CI-03T / SU-03T / CI-95C）；需求没指定时才用 ESP32-S3：PCB 天线用 RF_Module:ESP32-S3-WROOM-1（80x60 起），外部天线用 RF_Module:ESP32-S3-WROOM-1U（60x40 起）；两者 symbol 都是 ESP32-S3-WROOM-1。",
  "- ESP32 固定引脚（仅在使用 ESP32-S3 时适用）：1 GND, 2 3V3, 3 EN, 27 IO0(BOOT), 40 GND, 41 GND；可用 GPIO 与模块引脚号对应：4:IO4, 5:IO5, 6:IO6, 7:IO7, 12:IO8, 17:IO9, 18:IO10, 19:IO11, 20:IO12, 21:IO13, 22:IO14, 8:IO15, 9:IO16, 10:IO17, 11:IO18, 13:IO19, 14:IO20, 23:IO21, 35:IO42, 34:IO41, 33:IO40, 32:IO39, 31:IO38, 25:IO48, 24:IO47, 38:IO2, 39:IO1；UART0 调试座用 37 TXD0、36 RXD0 和 GND 同座引出，禁止用 36/37 做其他 GPIO，未用时 nc。15/16/26 是 strapping，禁止使用。八线 PSRAM 版本（如 N8R8）的 28/29/30 接内部存储器，必须放进 nc。",
  "- ESP32-S3 最小系统：EN 用 10k 上拉到 +3V3、并 100nF 到 GND，BOOT(IO0) 用 10k 上拉，两个脚各配一个按键到 GND；未用 GPIO 全部 nc。",
  "- 常用电源网络名为 +5V、VCC、+3V3、GND：+5V 是输入连接器/保险丝前，VCC 是保险丝后，+3V3 由稳压器输出且不放进 power_nets。若需求要求两路独立供电，必须使用彼此独立的轨名（如 SERVO_5V、LOGIC_5V、LOGIC_3V3）并按需求分别接到各自输入与负载，禁止合并成公共 VCC。",
  "- 电源输入按需求落地：需求写 2P 排针就用 Connector_Generic:Conn_01x02（2.54mm）；写螺钉端子才用 Connector:Screw_Terminal_01x02 / 01x03；**需求写可插拔/插拔式接线端子时必须用 Connector_Pluggable:Pluggable_Terminal_01x02 / 01x03（Phoenix MCV 1.5 系列 3.5mm 板端针座，官方封装），不能用螺钉端子或排针冒充**。需求没提 USB 就不要加 USB-C 座；只有需求明确要 USB 时，libId 必须写完整：Connector:USB_C_Receptacle_USB2.0_16P（不存在省略后缀的 Connector:USB_C_Receptacle_USB2.0）。",
  "- 输入保护要串联：+5V →(F1 保险丝)→ VCC_F →(L1 磁珠/电感)→ VCC，π 型滤波的电容各自到 GND；**不要把电感/磁珠与保险丝并联**（否则保险丝被旁路，短路/过流时完全失去保护）。",
  "- 板框：器件 ≤20 用 60x40；21-27 个用 80x60；28-35 个用 100x80；36 个以上用 130x110（实测 41 器件在 100x80 会大量 clearance 报错、白烧一轮编译）；最多 48 个器件。",
  "- 稳压器优先 Regulator_Linear:AP2112K-3.3（SOT-23-5）；除非需求明确要求宽压输入，不要选带散热焊盘/过孔的 QFN/WSON 器件（会触发 annular_width 与布线碰撞）。",
  "- AP2112K 外围：VIN 加 1uF、VOUT 加 1uF 陶瓷到 GND，EN 接 VIN（或经 10k 上拉到 VIN）；LDO 输出不要与电池/USB 直并，需要双电源就各自经肖特基 ORing 到 VCC。",
  "- 单节锂电充电 IC 的 VDD 直接接 +5V（USB 侧），不要接保险丝后的中间网络，否则 ERC 会报 power_pin_not_driven。",
  "- 充电电流：MCP73831 的 PROG 用 2k 到 GND ≈500mA；PROG 电阻不要小于 1k（>1A 会过热）；有充电 IC 就必须有电池座（Connector_Generic:Conn_01x02，1=BAT+、2=电芯负极，板载低侧保护时电芯负极必须与系统地分开）。仅明确要求充电灯才接 STAT 指示支路，否则 STAT 悬空。",
  "- 仅明确要求 USB 与电池共同供电时采用 ORing，单纯 USB 充电不添加该支路。ORing 必须双向阻断：电池正极经 D2（SS14，2=A 接 BAT+、1=K 接 VCC）送系统 VCC；USB 5V 经 F1 后若保留 L1 磁珠仅作滤波，必须在 L1 去 VCC 的支路再串 D3（SS14，2=A 接 USB 侧、1=K 接 VCC）。只有 F1/磁珠直通 VCC、没有 USB 侧串联肖特基时，电池会沿被动路径倒灌 VBUS，不能被接受。D2、D3 的阴极都接 VCC，阳极分别接电池与 USB；U2 充电输入仍直接接 +5V。",
  "- 需求明确 I2S 数字功放时，选本机真实 Audio:MAX98357A，不要用模拟输入的 PAM8301/PAM8403。MAX98357A：1 DIN→ESP32 的 I2S 播放数据、16 BCLK→I2S_BCLK、14 LRCLK→I2S_LRCLK；2 GAIN_SLOT→GND、4 SD_MODE→VCC、7/8 VDD→VCC、3/11/15/17 GND→GND、9 OUTP→SPK_P、10 OUTN→SPK_N；5/6/12/13 为 nc。麦克风与功放可共享 BCLK/LRCLK，但麦克风 SD 输出与功放 DIN 输入必须使用两条独立数据网，不能把 MIC_SD 接到 DIN 当播放数据。",
  "- USB-C（只有需求明确要 USB 时才加）：CC1、CC2 各用 5.1k 下拉到 GND（sink 身份，缺了主机不供电）；VBUS 加 10uF + 100nF 去耦；只供电时 D+/D-/SBU 全部 nc。",
  "- 每个电源输入/输出都要有去耦电容；每条 net 至少 2 个引脚；每条 I2C 总线要 4.7k 上拉到 +3V3。",
  "- 舵机：每个舵机一个 Motor:Motor_Servo 3pin 接口（1 经 100–330Ω 接模组资料明确标注支持硬件 PWM 的引脚，不得任选普通 GPIO；2 接需求指定的舵机供电轨，3 接对应功率地）。舵机电源必须按需求与逻辑电源分开；若只有一路电源，要明确该轨是否为舵机专用及与逻辑的分支关系。储能电容用 Device:C_Polarized（470–1000uF 按需求/峰值电流）+100nF，必须为可采购的极性电解封装并靠近接口，禁止给 470uF/1000uF 配 0402 封装。",
  "- 电容封装：普通陶瓷去耦才用 Device:C（0402/0603/0805）；100uF 以上的储能/滤波电容须用 Device:C_Polarized 并选择 Capacitor_SMD:CP_Elec_* 或电解直插库中真实封装，同时核对耐压与纹波；不要给极性符号配非极性小尺寸 MLCC 封装。",
  "- 需求提到的功能块必须各自落到具体器件上（外接屏幕按原文放对应连接器，板载屏幕才放屏幕器件；麦克风/咪头→按需求：目标模组 MIC± 直连的 2P 咪头端子（Connector_Generic:Conn_01x02）或 2 脚 ECM；只有需求明确写 I2S/MEMS/数字麦克风时才用 Sensor_Audio:*，libId 必须经 search_parts 确认；写「预留…连接通路/接口/引出」时就是 2P 端子，不要放麦克风器件；每个舵机→1 个 Motor:Motor_Servo 接口；锂电→充电 IC + 电池座，按需添加保护和隔离；主控触摸输入保留触摸电极连接，不得替换为机械按键），不能只留外部接口或以「首版简化」为由省略。",
];

const MAINS_BOARD_RULES = [
  "板级约束（市电/安规电源板，本需求域）：",
  "- 板框严格按需求给的上限（例如 50x50），不要自动放大；放不下时精简外围元件，不改板框。",
  "- 输入链路顺序：L/N/PE 端子 → 保险丝（Device:Fuse，串在 L 线最前端、其他任何器件之前）→ 压敏电阻（Device:Varistor）→ X 电容（Device:C，两端并 470k-1M 泄放电阻）→ 共模电感（Device:L）→ 整流桥（用 4 只 Device:D 组桥；官方库 Device:D_Bridge_* 没有封装，不要用）→ 高压电解（Device:C_Polarized）→ 变压器初级。",
  "- Y 电容用 Device:C，L-PE 与 N-PE 各一只、对称接法；PE 网络必须同时连到输入端子 PE 与两只 Y 电容（power_nets 里写出 PE）。",
  "- 隔离：初级网络与次级网络之间只允许经变压器（Device:Transformer_1P_SS）和光耦（Isolator:PC817）跨越；GND 与 PE 之间只允许经 Y 电容相连，禁止任何电阻/二极管把两者直连。",
  "- 安规间距（250V/PD2/材料组 IIIa）：L-N 爬电 ≥2.5mm、初级-次级加强绝缘爬电 ≥5mm / 电气间隙 ≥3mm；高压初级区不铺地平面、不与次级走线交叉，安全件沿板边排布。",
  "- 反馈用 Isolator:PC817 + Reference_Voltage:TL431DBZ（SOT-23，有封装）；输出整流用 Device:D_Schottky；输出滤波用 Device:C_Polarized。",
  "- 反激开关：24V/1.5A 级（约 36W）优先用一体化离线开关 Regulator_Switching:TOP258YN（TO-220-7，内置 MOSFET，60W 级）；≤20W 用 TOP254EN，更大功率用 TOP267EG；需要外置开关管才用 Regulator_Controller:UC3842_DIP8/SOIC8 + 600V N-MOSFET。选定一个型号后不要再换。",
  "- TOP25x 接线：D（漏极）接变压器初级下端，S（源极）接 PRI_GND，C（控制）接 PC817 集电极，V（电压检测）经 2-4M 电阻接 +HV，X/F 接 S 或按数据手册；引脚号以 get_part 返回的引脚表为准。",
  "- 反馈跨隔离：PC817 的 1/2（A/K）在次级侧接 TL431 与限流电阻，3/4（E/C）在初级侧接控制器 FB 与 PRI_GND；TL431 的 REF 接输出电压分压中点（按 Vout/2.5-1 定上下臂比例）。",
  "- 输出余量：整流二极管反向耐压 ≥2× 输出电压，输出电解耐压 ≥1.5× 输出电压；线性稳压器（如 LM7812_TO220）压差×电流 >0.5W 时必须用 TO-220 并留散热铜箔。",
  "- 电源网络用 +24V / +12V 这类真实轨名并写进 power_nets，不要硬套 +5V/+3V3。",
  "- 初级地与次级地必须分开命名：初级侧用 PRI_GND，次级/输出侧用 SEC_GND 或 GND；两者禁止直连，只能经变压器/光耦隔离。PE 只经 Y 电容与两侧相连。board.ground_plane 填输出侧地（SEC_GND 或 GND），不要填 PE。",
  "- 端子：输入 Connector:Screw_Terminal_01x03（L/N/PE），输出 Connector:Screw_Terminal_01x02（24V/GND）；服务端回填 5.08mm 端子封装。",
  "- 不要出现 USB-C、锂电、ESP32 之类与本需求无关的器件；也不要用「首版简化」省略变压器/光耦/保险丝。",
];

/**
 * 板级规则 = 本域硬约束 + 通用画板规则。
 * 通用规则放在后面收口：先给本域必须落地的器件/网络，再用 ERC/DRC 的通行约束防止
 * 「器件都对、但网表接不通」的隐性错误（电源没驱动、控制脚悬空、极性写反、板框太挤）。
 */
export const boardKindNames: Record<BoardKind, string> = {
  digital: "低压数字板", motor: "电机驱动板", battery: "电池供电与充放电板", dc_conversion: "直流电源变换板",
  mains_switch: "市电开关板", mains_measurement: "市电采集板", mains_control: "市电调功板",
  mains_conversion: "市电电源变换板", mains_mixed: "市电多功能板", unknown: "待确认",
};

export function boardRulesLines(domain: DesignDomain, kind?: BoardKind): string[] {
  if (kind && domain === "mains") {
    const specialized: Partial<Record<BoardKind,string>> = {
      mains_switch: "检查开关触点与控制侧的隔离、负载路径及保护。不得自行添加市电变换电源。",
      mains_measurement: "核对测量前端与采集接口的隔离边界、输入范围和保护。不得自行添加电源变换功能。",
      mains_control: "核对功率控制器件、驱动隔离、输入保护和负载端子。",
      mains_conversion: "按实际输入输出、负载及隔离要求选择电源变换拓扑。不得套用预设输出电压。",
      mains_mixed: "逐个核对市电变换、采集、开关或调功回路及各自的保护和隔离。",
    };
    return [boardKindNames[kind], specialized[kind] ?? "",
      "按需求区分本板输入、外部负载和控制电源。市电端子、输入保护及隔离必须有实际电路连接。禁止跨隔离域并网。", ...COMMON_BOARD_RULES];
  }
  if (kind && kind !== "digital") {
    const rule = kind === "motor" ? "逐路核对驱动接口、负载电源及保护，禁止用 GPIO 直接替代驱动级。"
      : kind === "battery" ? "区分电芯、充电输入与系统负载的供电路径和保护要求。"
      : "逐路区分输入、输出和反馈网络，按需求核对输出电压与负载。";
    return [boardKindNames[kind], rule, ...COMMON_BOARD_RULES];
  }
  const domainRules = domain === "mains" ? MAINS_BOARD_RULES : LOW_VOLTAGE_BOARD_RULES;
  return [...domainRules, ...COMMON_BOARD_RULES];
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
  "Connector_Pluggable:Pluggable_Terminal_01x02",
  "Connector_Pluggable:Pluggable_Terminal_01x03",
  "74xGxx:74AHCT1G125",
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

/**
 * 无需检索、可直接使用的通用件（按域区分）。
 * 注意：服务端只回填 symbol/footprint，「引脚号」仍由模型写、由真实引脚表校验，
 * 所以提示词里附了通用件引脚约定；变压器/TL431 这类多脚件要先 get_part。
 */
export function genericPartLibIds(domain: DesignDomain): string[] {
  return domain === "mains" ? MAINS_GENERIC_IDS : LOW_VOLTAGE_GENERIC_IDS;
}
