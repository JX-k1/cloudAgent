import { regulatorDrives, analyzeElectricalGraph, parseResistance, CHARGE_LIMITS } from "./electricalGraph";
// P3：确定性电气 lint。
// 这些规则不靠模型自觉，也不依赖 KiCad 跑完 ERC：在生成阶段就用结构化网表检查
// 「电源有没有被驱动、压差够不够、上拉/去耦/舵机储能有没有、充电电流设得对不对」。
//
// severity=error 表示这块板在电气上站不住（会进修复轮）；
// warning 表示能过但建议人工确认（只记录，不阻塞）。

import type { BuiltDesign, BuiltDesignPart, DesignJson } from "./kicadDesignBuild";
import { isBoardConnector } from "./connectors";
import { isGroundNet, isProtectiveEarth, type DesignDomain } from "./designDomain";

export interface LintIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  target?: string;
}

export interface LintOptions {
  /** 设计域：市电板的初/次级地是分开的，不能套低压板"地脚一律接 GND"的规则 */
  domain?: DesignDomain;
  /**
   * 目标模组自带 3V3 输出脚（SU-03T 的脚 3 等）：它本身就是 +3V3 的驱动源，
   * 不能再要求补一颗 LDO（否则两个电源输出并到同一网络）。
   */
  module3V3?: boolean;
}

const ESP32_LIB = /^RF_Module:ESP32/;
/** ESP32-S3 模组的 UART0 与 strapping 引脚，不能当普通 GPIO 用 */
const FORBIDDEN_ESP32_PINS = new Map([
  ["36", "UART0 RX"],
  ["37", "UART0 TX"],
  ["15", "IO3 strapping"],
  ["16", "IO46 strapping"],
  ["26", "IO45 strapping"],
]);

// The programming UART is reserved for its own header. Verify both paths
// (direct or through one series resistor) and the return, not just net names.
function hasUart0Header(built: BuiltDesign, part: BuiltDesignPart): boolean {
  if (part.libId !== "RF_Module:ESP32-S3-WROOM-1") return false;
  const endpoint = (number: string, name: string) => {
    const pin = part.pins.find(p => p.number === number && p.name === name);
    if (!pin) return;
    const peer = (net: string, from: string) => {
      if (isGroundNet(net) || built.powerNets.includes(net) || built.nets[net]?.length !== 2) return;
      const other = built.nets[net].find(p => p.ref !== from);
      return built.parts.find(p => p.ref === other?.ref);
    };
    const first = peer(pin.net, part.ref);
    if (first?.libId !== "Device:R") return first;
    const output = first.pins.find(p => p.net !== pin.net);
    if (output && parseResistance(first.value) !== null) return peer(output.net, first.ref);
  };
  const rx = endpoint("36", "RXD0");
  return !!rx && isBoardConnector(rx) && !rx.libId.startsWith("Connector:USB") &&
    rx === endpoint("37", "TXD0") && rx.pins.some(p => isGroundNet(p.net) &&
      part.pins.some(g => isGroundNet(g.name) && g.net === p.net));
}

export { parseResistance } from "./electricalGraph";

/** 解析电容值（100uF / 100nF / 4.7uF / 10u）→ 微法 */
export function parseCapacitance(value: string): number | null {
  const text = String(value ?? "").trim().toLowerCase().replace(/,/g, ".");
  const match = /^(\d+(?:\.\d+)?)\s*(u|µ|n|p|f)?/.exec(text);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return null;
  const unit = match[2] ?? "u";
  if (unit === "u" || unit === "µ" || unit === "f") return number;
  if (unit === "n") return number / 1000;
  if (unit === "p") return number / 1_000_000;
  return number;
}

function isCapacitor(libId: string): boolean {
  return /^Device:C($|_)/.test(libId);
}

function isResistor(libId: string): boolean {
  return /^Device:R($|_)/.test(libId);
}

function hasCapOnNet(
  built: BuiltDesign,
  net: string,
  minMicroFarads: number,
): boolean {
  const entries = built.nets[net] ?? [];
  for (const entry of entries) {
    if (!isCapacitor(entry.libId)) continue;
    const part = built.parts.find((item) => item.ref === entry.ref);
    const uf = parseCapacitance(part?.value ?? "");
    if (uf === null) continue;
    if (uf >= minMicroFarads) return true;
  }
  return false;
}

function resistorBetween(built: BuiltDesign, netA: string, netB: string): boolean {
  for (const part of built.parts) {
    if (!isResistor(part.libId) || part.pins.length < 2) continue;
    const nets = part.pins.map((pin) => pin.net);
    if (nets.includes(netA) && nets.includes(netB)) return true;
  }
  return false;
}

/** 用了 +3V3 但没有任何 Regulator_* 时，返回 true（可自动补一颗通用 LDO） */
export function needsRegulatorInjection(built: BuiltDesign, options: LintOptions = {}): boolean {
  const uses3V3 = (built.nets["+3V3"]?.length ?? 0) > 0;
  if (options.module3V3) return false;
  return uses3V3 && !hasRegulatorOnNet(built, "+3V3");
}

/** 按前缀找下一个可用位号（Traceforge 要求「字母+数字」，U1/U2…） */
export function nextPartRef(parts: Array<{ ref?: unknown }>, prefix = "U"): string {
  let max = 0;
  const pattern = new RegExp(`^${prefix}(\\d+)$`);
  for (const part of parts) {
    const match = pattern.exec(String(part?.ref ?? ""));
    if (!match) continue;
    max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${max + 1}`;
}

/**
 * 给自动补齐的 LDO 挑输入网络：优先 VCC/+5V，其次 5V 类命名（USB_5V/VBUS/FUSED），
 * 再退到充电 IC 的 VDD 脚或 USB-C 的 VBUS 脚——模型经常自定义电源网名。
 */
export function pickRegulatorInputNet(built: BuiltDesign): string | null {
  const nets = built.nets;
  for (const net of ["VCC", "+5V"]) {
    if ((nets[net]?.length ?? 0) > 0) return net;
  }
  const candidates = Object.keys(nets).filter((net) => (nets[net]?.length ?? 0) > 0);
  const usbLike = candidates.find((net) => /USB|VBUS|FUSED|CHG|VIN/i.test(net));
  if (usbLike) return usbLike;
  const fiveLike = candidates.find((net) => /5V/i.test(net));
  if (fiveLike) return fiveLike;

  const charger = built.parts.find((part) =>
    /^(Battery_Management|Power_Management):/.test(part.libId),
  );
  const chargerVdd = charger?.pins.find((pin) => /VDD|V_{DD}|VIN|V_{IN}/i.test(pin.name));
  if (chargerVdd?.net) return chargerVdd.net;

  const usb = built.parts.find((part) => /^Connector:USB_C/.test(part.libId));
  const vbus = usb?.pins.find((pin) => /VBUS|^\+?5V$/i.test(pin.name));
  return vbus?.net ?? null;
}
/** 生成一颗通用 LDO 的器件定义（AP2112K-3.3，输入接 inputNet） */
export function buildRegulatorPart(inputNet: string, ref = "U1"): {
  ref: string;
  libId: string;
  value: string;
  pins: Record<string, string>;
  nc: string[];
} {
  return {
    ref,
    libId: "Regulator_Linear:AP2112K-3.3",
    value: "AP2112K-3.3",
    pins: { "1": inputNet, "2": "GND", "3": inputNet, "5": "+3V3" },
    nc: ["4"],
  };
}

/** 生成一颗去耦电容（C 接 net、另一端 GND），用于给漏了去耦的电源网兜底 */
export function buildDecouplingPart(net: string, ref = "C1", value = "10uF"): {
  ref: string;
  libId: string;
  value: string;
  pins: Record<string, string>;
  nc: string[];
} {
  return {
    ref,
    libId: "Device:C",
    value,
    pins: { "1": net, "2": "GND" },
    nc: [],
  };
}
/** 引脚名像地（GND/VSS/V-/0） */
const GROUND_PIN_RE = /^(GND|VSS|V_?\{?SS\}?|V-|0)$/i;

/** 引脚名 ↔ 网络名 的功能别名（I2S/I2C 常见叫法差异） */
const PIN_NET_ALIASES: Record<string, string[]> = {
  SCK: ["BCLK", "SCLK", "SCK", "BITCLK"],
  BCLK: ["BCLK", "SCLK", "SCK", "BITCLK"],
  SCLK: ["BCLK", "SCLK", "SCK"],
  WS: ["WS", "LRCLK", "LRCK", "WORD"],
  LR: ["LR", "WS", "SEL", "LRCK"],
  SEL: ["SEL", "LR", "WS"],
  SD: ["SD", "DATA", "DOUT", "DIN", "AUDIO"],
  DATA: ["DATA", "SD", "DOUT", "DIN"],
  SDA: ["SDA"],
  SCL: ["SCL"],
};

export function pinNetMatches(pinName: string, netName: string): boolean {
  const pin = String(pinName ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!pin) return false;
  const segments = String(netName ?? "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const candidates = PIN_NET_ALIASES[pin] ?? [pin];
  return segments.some((segment) => candidates.includes(segment));
}

export interface PinFixChange {
  ref: string;
  pin: string;
  pinName: string;
  from: string;
  to: string;
}

/**
 * 引脚名和网络名对不上时做确定性纠正（不依赖模型）：
 *   1) 引脚名是 GND/VSS 的，强制接到 GND；
 *   2) 引脚在 nc、但存在一条「名字对得上该引脚功能」的悬空网络（如 MIC_BCLK ↔ BCLK 脚）时接回去；
 * 这样既能消掉 ERC 的 power_pin_not_driven，又不会把麦克风/屏幕的信号脚留在 nc。
 */
export function fixPinNetMismatch(
  design: DesignJson,
  built: BuiltDesign,
  options: LintOptions = {},
): { design: DesignJson; changes: PinFixChange[] } {
  const mains = (options.domain ?? "low-voltage") === "mains";
  const changes: PinFixChange[] = [];
  const parts = Array.isArray(design.parts) ? (design.parts as Array<Record<string, unknown>>) : [];
  const netPins = built.nets;

  const next = {
    ...design,
    parts: parts.map((part) => {
      const pins = (part.pins ?? {}) as Record<string, unknown>;
      const nc = Array.isArray(part.nc) ? (part.nc as unknown[]).map((item) => String(item)) : [];
      return { ...part, pins: { ...pins }, nc: [...nc] };
    }),
  };
  const nextParts = next.parts as Array<Record<string, unknown>>;
  const forcedByRef = new Map<string, Set<string>>();

  for (const part of built.parts) {
    const target = nextParts.find((item) => String(item.ref) === part.ref);
    if (!target) continue;
    const pins = target.pins as Record<string, string>;
    const nc = target.nc as string[];

    // 1) 地脚强制回 GND —— 仅低压板（单地系统）。
    //    市电板有 PRI_GND / SEC_GND 两个独立地，把地脚统一改成 GND 会短接初-次级，
    //    直接破坏加强绝缘，所以市电域只做「地脚不许接在非地网」的检查（见 lintDesign）。
    if (!mains && part.libId !== "Battery_Management:DW01A") {
      for (const pin of part.pins) {
        if (!GROUND_PIN_RE.test(pin.name) || pin.net === "GND") continue;
        pins[pin.number] = "GND";
        const forced = forcedByRef.get(part.ref) ?? new Set<string>();
        forced.add(pin.number);
        forcedByRef.set(part.ref, forced);
        changes.push({ ref: part.ref, pin: pin.number, pinName: pin.name, from: pin.net, to: "GND" });
      }
    }

    // 2) nc 的功能脚，若存在同名悬空网络就接回去
    //    市电板不做：这一步只按"名字像"连网，不区分初级/次级，
    //    初级控制器的 FB 脚可能被连到次级同名网络上，静默跨过隔离边界。
    if (!mains && part.libId !== "Battery_Management:DW01A") {
      for (const pin of part.pins) {
        if (GROUND_PIN_RE.test(pin.name)) continue;
        const index = nc.indexOf(pin.number);
        if (index < 0) continue; // 已经接了网络
        const forced = forcedByRef.get(part.ref) ?? new Set<string>();
        const candidates = Object.entries(netPins).filter(([net, entries]) => {
          if (net === "GND" || partitions(net, entries)) return false;
          // 本器件刚被强制改走的引脚不再占用旧网络
          const live = entries.filter(
            (entry) => !(entry.ref === part.ref && forced.has(entry.pin)),
          );
          if (!live.length || live.length > 2) return false;
          if (live.some((entry) => entry.ref === part.ref)) return false;
          return pinNetMatches(pin.name, net);
        });
        if (!candidates.length) continue;
        const [net] = candidates[0];
        pins[pin.number] = net;
        nc.splice(index, 1);
        changes.push({ ref: part.ref, pin: pin.number, pinName: pin.name, from: "(nc)", to: net });
      }
    }
  }

  // 清理没被引用的 nc（已被接回网络的脚）
  for (const part of nextParts) {
    const pins = part.pins as Record<string, string>;
    part.nc = (part.nc as string[]).filter((number) => !(number in pins));
  }

  return { design: next, changes };
}

/** 电源/地网络不参与「功能脚回接」的候选 */
function partitions(net: string, entries: BuiltDesign["nets"][string]): boolean {
  if (/^(GND|VCC|\+?\d+V\d*|VDD|VBUS|BAT|CELL)/i.test(net)) return true;
  return false;
}
/** 某网络上是否有稳压器的输出脚（不是「有稳压器」就算，要看它喂的是哪个网） */
export function hasRegulatorOnNet(built: BuiltDesign, net: string): boolean {
  return regulatorDrives(built.parts, net);
}

/**
 * 保险丝被旁路：模型会把 π 型滤波的磁珠/电感写成和保险丝**并联**（+5V→VCC 两条路），
 * 这时保险丝完全失效——短路/过流时电流从电感走，保护形同虚设。
 * 只查「两端刚好跨在保险丝输入/输出上」的电感/磁珠。
 */
export function checkFuseBypass(built: BuiltDesign): LintIssue[] {
  const issues: LintIssue[] = [];
  const bypassLibs = /^Device:(L|FerriteBead|Ferrite_Bead|Ferrite|L_Small)$/;
  const fuses = built.parts.filter((part) => /^Device:(Polyfuse|Fuse)/.test(part.libId));
  if (!fuses.length) return issues;
  for (const fuse of fuses) {
    const netsOfFuse = new Set(fuse.pins.map((pin) => pin.net).filter(Boolean));
    if (netsOfFuse.size !== 2) continue;
    const [inNet, outNet] = [...netsOfFuse];
    for (const part of built.parts) {
      if (part === fuse || part.pins.length !== 2) continue;
      if (!bypassLibs.test(part.libId)) continue;
      const nets = new Set(part.pins.map((pin) => pin.net));
      if (nets.size !== 2 || !nets.has(inNet) || !nets.has(outNet)) continue;
      issues.push({
        severity: "error",
        code: "FUSE_BYPASSED",
        message: `${fuse.ref}（保险丝）的 ${inNet} 与 ${outNet} 被 ${part.ref}（${part.libId}）直接并联，输入保护被旁路；π 滤波的磁珠/电感要串在保险丝之后（+5V→F1→VCC_F→L1→VCC），不能与保险丝并接`,
      });
    }
  }
  return issues;
}

/**
 * 按键/复位件挂到串口数据线：真实生成里出现过「CI-95C 只有 8 个脚、没有 GPIO」时，
 * 模型把按键经 1k 电阻接到 RX0 上——按下按键就把串口接收脚拉低，通信直接出错。
 * 直连或经限流电阻都算。
 */
export function checkKeyOnSerial(built: BuiltDesign): LintIssue[] {
  const issues: LintIssue[] = [];
  const serialPinRe = /(^|[^a-z])(tx|rx)d?([^a-z]|$)/i;
  const serialNetRe = /(^|[^a-z])(tx|rx|txd|rxd)([^a-z]|$)/i;
  const serialNets = new Set<string>();
  for (const [net, entries] of Object.entries(built.nets)) {
    if (serialNetRe.test(net) || entries.some((entry) => serialPinRe.test(String(entry.pinName ?? "")))) {
      serialNets.add(net);
    }
  }
  if (!serialNets.size) return issues;
  const switches = built.parts.filter((part) => /^Switch:/.test(part.libId));
  if (!switches.length) return issues;
  const resistors = built.parts.filter(
    (part) => /^Device:R/.test(part.libId) && part.pins.length === 2,
  );
  for (const sw of switches) {
    for (const pin of sw.pins) {
      if (!pin.net) continue;
      if (serialNets.has(pin.net)) {
        issues.push({
          severity: "error",
          code: "KEY_ON_SERIAL",
          message: `${sw.ref} 的按键网络 ${pin.net} 直接接在串口数据线上：按键会干扰串口通信，应接模组 GPIO；模组没有 GPIO 可接时删掉这颗按键或改由外部 MCU 处理`,
        });
        continue;
      }
      const series = resistors.find((resistor) =>
        resistor.pins.some((item) => item.net === pin.net),
      );
      if (!series) continue;
      const other = series.pins.find((item) => item.net !== pin.net);
      if (!other || !serialNets.has(other.net)) continue;
      issues.push({
        severity: "error",
        code: "KEY_ON_SERIAL",
        message: `${sw.ref} 的按键网络 ${pin.net} 经 ${series.ref}（${series.value || "电阻"}）接到串口数据线 ${other.net}：按键会干扰串口通信，应接模组 GPIO；模组没有 GPIO 可接时删掉这颗按键或改由外部 MCU 处理`,
      });
    }
  }
  return issues;
}

/** 允许跨越隔离边界的器件：变压器与光耦 */
const ISOLATION_BARRIER_RE = /^(Isolator:|Device:Transformer|Transformer:)/;
/** 划分初/次级只从变压器引脚出发（光耦的 A/K 引脚名会被误当成"初级"） */
const TRANSFORMER_LIB_RE = /^(Device:Transformer|Transformer:)/;

/**
 * 加强绝缘检查：除了变压器/光耦，任何器件都不许同时连到初级与次级网络。
 * 这是 3C / GB 4943.1 里最容易被"自动生成"破坏的一条——一个电阻/电容跨接，
 * 板子看起来能编译能过 DRC，但初-次级已经直通。
 *
 * 划分方式：从变压器引脚名（AA/AB、PRI… → 初级；SA/SB、SEC… → 次级）出发，
 * 沿非隔离器件做连通扩散；PE 不参与划分（Y 电容本来就把两侧接到 PE）。
 */
export function checkIsolation(built: BuiltDesign): LintIssue[] {
  const issues: LintIssue[] = [];
  const transformers = built.parts.filter((part) => TRANSFORMER_LIB_RE.test(part.libId));
  if (!transformers.length) return issues;
  const barriers = built.parts.filter((part) => ISOLATION_BARRIER_RE.test(part.libId));

  const primarySeeds = new Set<string>();
  const secondarySeeds = new Set<string>();
  for (const part of transformers) {
    for (const pin of part.pins) {
      const name = String(pin.name ?? "").trim().toLowerCase();
      if (!name || !pin.net) continue;
      if (/^(p|a)/.test(name) || name.includes("pri")) primarySeeds.add(pin.net);
      else if (/^(s|k)/.test(name) || name.includes("sec")) secondarySeeds.add(pin.net);
    }
  }
  if (!primarySeeds.size || !secondarySeeds.size) return issues;

  const partByRef = new Map(built.parts.map((part) => [part.ref, part]));
  const neighbors = (net: string, excluded: Set<string>): string[] => {
    const out: string[] = [];
    for (const entry of built.nets[net] ?? []) {
      if (excluded.has(entry.ref)) continue;
      if (ISOLATION_BARRIER_RE.test(entry.libId)) continue;
      const part = partByRef.get(entry.ref);
      if (!part) continue;
      for (const pin of part.pins) {
        if (!pin.net || pin.net === net) continue;
        if (isProtectiveEarth(pin.net)) continue;
        out.push(pin.net);
      }
    }
    return out;
  };
  const expand = (seeds: Set<string>, excluded: Set<string>): Set<string> => {
    const seen = new Set(seeds);
    const queue = [...seeds];
    while (queue.length) {
      const net = queue.shift() as string;
      for (const next of neighbors(net, excluded)) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    return seen;
  };
  const crosses = (part: (typeof built.parts)[number], primary: Set<string>, secondary: Set<string>): boolean => {
    const nets = part.pins.map((pin) => pin.net).filter(Boolean);
    if (!nets.length) return false;
    return (
      nets.some((net) => primary.has(net)) && nets.some((net) => secondary.has(net))
    );
  };

  // 两阶段判定：先把"疑似跨接"的器件全部摘掉再划分初/次级。
  // 否则一个跨接电阻会让两侧连成一片，旁边无辜的电容/电阻也全被判成跨接。
  const wide = expand(primarySeeds, new Set());
  const wideSecondary = expand(secondarySeeds, new Set());
  const suspects = built.parts.filter((part) => {
    if (ISOLATION_BARRIER_RE.test(part.libId)) return false;
    return crosses(part, wide, wideSecondary);
  });
  const excluded = new Set(suspects.map((part) => part.ref));
  const primary = expand(primarySeeds, excluded);
  const secondary = expand(secondarySeeds, excluded);

  for (const part of suspects) {
    if (!crosses(part, primary, secondary)) continue;
    issues.push({
      severity: "error",
      code: "ISOLATION_BRIDGED",
      message: `${part.ref}（${part.libId}）同时连到初级与次级网络，跨过隔离边界、破坏加强绝缘；只能经变压器或光耦跨越`,
    });
  }
  return issues;
}

export function lintDesign(built: BuiltDesign, options: LintOptions = {}): LintIssue[] {
  const mains = (options.domain ?? "low-voltage") === "mains";
  const issues: LintIssue[] = analyzeElectricalGraph(built);
  const nets = built.nets;
  const parts = built.parts;
  const add = (severity: LintIssue["severity"], code: string, message: string, target?: string) =>
    issues.push({ severity, code, message, ...(target ? { target } : {}) });

  // 1) 3.3V 必须有驱动源：稳压器，或目标模组自带的 3V3 输出脚
  const uses3V3 = (nets["+3V3"]?.length ?? 0) > 0;
  const regulatorOn3V3 = hasRegulatorOnNet(built, "+3V3");
  if (uses3V3 && !regulatorOn3V3 && !options.module3V3) {
    add("error", "REGULATOR_MISSING", "用了 +3V3 但没有稳压器（Regulator_*），ERC 会报 power_pin_not_driven");
  }
  if (uses3V3 && regulatorOn3V3 && options.module3V3) {
    add(
      "error",
      "POWER_OUT_CONFLICT",
      "目标模组自带 3V3 输出，又加了一颗稳压器并到 +3V3：两个电源输出会互相倒灌，模组供电的板子不要再补 LDO",
    );
  }

  // 1.5) 引脚名与网络名对不上：地脚必须接地（市电板允许 PRI_GND/SEC_GND），电源脚不能接信号网
  const SUPPLY_PIN_RE = /^(VDD|VCC|VIN|V_?\{?IN\}?|VBUS|\+?\d+V\d*|VDDA|VDDIO)$/i;
  const SIGNALISH_RE = /SDA|SCL|BCLK|SCK|WS|SD$|DATA|PWM|TX|RX|MOSI|MISO|CLK|D\+|D-/i;
  for (const part of parts) {
    for (const pin of part.pins) {
      const batteryReturn = part.libId === "Battery_Management:DW01A" && pin.number === "6";
      const grounded = batteryReturn ? /^(?:V_?)?(?:BATT?|CELL|B)(?:_?(?:N|NEG|MINUS)|-)$/i.test(pin.net)
        : mains ? isGroundNet(pin.net) : pin.net === "GND";
      if (batteryReturn && !grounded) {
        add("error", "BATTERY_RETURN", part.ref + ".6 保护器地必须参考电芯负极，核对 BAT_N 与系统 GND");
        continue;
      }
      if (GROUND_PIN_RE.test(pin.name) && !grounded) {
        add(
          "error",
          "PIN_NET_MISMATCH",
          mains
            ? `${part.ref} 的引脚 ${pin.number} 名称为 ${pin.name}，却接在 ${pin.net}；地脚必须接某个独立地网（GND / PRI_GND / SEC_GND）`
            : `${part.ref} 的引脚 ${pin.number} 名称为 ${pin.name}，却接在 ${pin.net}；地脚必须接 GND`,
          part.ref + "." + pin.number,
        );
      } else if (SUPPLY_PIN_RE.test(pin.name) && (SIGNALISH_RE.test(pin.net) || /^(GND|BAT_N|BAT-|VSS)$/i.test(pin.net))) {
        add(
          "error",
          "PIN_NET_MISMATCH",
          `${part.ref} 的引脚 ${pin.number} 是电源脚 ${pin.name}，却接在信号网 ${pin.net}`,
          part.ref + "." + pin.number,
        );
      }
    }
  }
  // 1.6) 市电隔离：除变压器/光耦外，任何器件跨接初/次级都是安规错误
  if (mains) {
    issues.push(...checkIsolation(built));
    for (const part of parts) {
      for (const pin of part.pins) {
        if (!GROUND_PIN_RE.test(pin.name) || !isProtectiveEarth(pin.net)) continue;
        add(
          "warning",
          "GROUND_ON_PE",
          `${part.ref} 的 ${pin.name} 脚直接接到 ${pin.net}；隔离电源的初级/次级地只能经 Y 电容与 PE 相连`,
        );
      }
    }
  }

  // 2) ESP32 禁用引脚
  for (const part of parts) {
    if (!ESP32_LIB.test(part.libId)) continue;
    const uart0 = hasUart0Header(built, part);
    for (const pin of part.pins) {
      const reason = FORBIDDEN_ESP32_PINS.get(pin.number);
      if (!reason) continue;
      if (uart0 && (pin.number === "36" || pin.number === "37")) continue;
      add(
        "error",
        "STRAPPING_PIN",
        `${part.ref} 把引脚 ${pin.number}（${reason}）接到了 ${pin.net}，必须放进 nc`,
      );
    }
  }

  // 3) 锂电经肖特基进 LDO 的压差余量
  const ldo = parts.find((part) => /^Regulator_Linear:/.test(part.libId));
  const batteryCharger = parts.find(
    (part) =>
      /^(Battery_Management|Power_Management):/.test(part.libId) &&
      part.pins.some((pin) => /VBAT|V_{BAT}|BAT/i.test(pin.name)),
  );
  if (ldo && batteryCharger) {
    const inputPin = ldo.pins.find((pin) => /(^|[^A-Z])V?IN|V_{IN}|VIN/i.test(pin.name));
    const inputNet = inputPin?.net;
    if (inputNet) {
      const diodeOnInput = parts.some(
        (part) =>
          /^Device:D_Schottky/.test(part.libId) && part.pins.some((pin) => pin.net === inputNet),
      );
      if (diodeOnInput) {
        add(
          "warning",
          "LDO_DROPOUT",
          `3.7V 锂电经肖特基后约 3.4V，再经 ${ldo.ref} 出 3.3V 时压差余量很小，低电量可能掉压`,
        );
      }
    }
  }

  // 4) I2C 上拉
  const i2cNets = new Set<string>();
  for (const part of parts) {
    for (const pin of part.pins) {
      if (/^(SCL|SDA)$/i.test(pin.name) || /^(I2C_)?(SCL|SDA)$/i.test(pin.net)) {
        i2cNets.add(pin.net);
      }
    }
  }
  for (const net of i2cNets) {
    const pulled =
      resistorBetween(built, net, "+3V3") || resistorBetween(built, net, "VCC") || resistorBetween(built, net, "+5V");
    if (!pulled) add("warning", "I2C_NO_PULLUP", `I2C 网络 ${net} 没有上拉电阻到 +3V3`);
  }

  // 5) 充电电流设定（MCP73831 系列：I(mA) = 1000 / R(kΩ)）
  for (const part of parts) {
    if (!/^Battery_Management:MCP7383/.test(part.libId)) continue;
    const progPin = part.pins.find((pin) => /PROG/i.test(pin.name));
    if (!progPin) continue;
    const resistor = parts.find(
      (candidate) =>
        isResistor(candidate.libId) && candidate.pins.some((pin) => pin.net === progPin.net),
    );
    const ohms = resistor ? parseResistance(resistor.value) : null;
    if (!ohms) {
      add("warning", "CHARGE_PROG_MISSING", `${part.ref} 的 PROG 脚没有设定电阻，充电电流未定义`);
      continue;
    }
    const currentMa = 1000 / (ohms / 1000);
    const limit = /^Battery_Management:MCP7383[12](?:-|$)/.test(part.libId) ? CHARGE_LIMITS.maxMa : 1000;
    if (currentMa > limit) {
      add("error", "CHARGE_CURRENT_TOO_HIGH", `充电电流约 ${Math.round(currentMa)}mA，超过 ${part.ref} 的 ${limit}mA 设定上限`);
    } else if (currentMa < 50) {
      add("warning", "CHARGE_CURRENT_TOO_LOW", `充电电流约 ${Math.round(currentMa)}mA，充满时间会很长`);
    }
  }

  // 6) 去耦
  for (const net of ["+5V", "VCC", "+3V3"]) {
    if ((nets[net]?.length ?? 0) < 2) continue;
    if (!hasCapOnNet(built, net, 0.01)) {
      add("warning", "NO_DECOUPLING", `电源网络 ${net} 上没有去耦电容`);
    }
  }

  // 6.5) 保险丝被旁路：π 型滤波的电感/磁珠如果和保险丝并联，保护就失效了
  issues.push(...checkFuseBypass(built));

  // 6.6) 按键挂到串口数据线（直连或经限流电阻）：会干扰通信，且通常不是需求本意
  issues.push(...checkKeyOnSerial(built));

  // 7) 舵机供电与储能
  for (const part of parts) {
    if (!/^Motor:/.test(part.libId)) continue;
    const powerPin = part.pins.find((pin) => pin.name.trim() === "+");
    if (!powerPin) continue;
    // 允许专用升压轨（如 SERVO_5V）：只要该网络上有稳压器/充电 IC/USB 供电源头
    const rail = powerPin.net;
    const railEntries = nets[rail] ?? [];
    const railHasSource = hasRegulatorOnNet(built, rail) || railEntries.some((entry) =>
      /^(Battery_Management:|Power_Management:|Connector:USB_C)/.test(entry.libId),
    );
    if (!["VCC", "+5V"].includes(rail) && !railHasSource) {
      add("warning", "SERVO_POWER_NET", `${part.ref} 的电源脚接到了 ${rail}，该网络没有稳压器/电源来源`);
    }
    if (!hasCapOnNet(built, powerPin.net, 100)) {
      add("warning", "SERVO_NO_BULK_CAP", `舵机供电网络 ${powerPin.net} 上没有 ≥100uF 储能电容`);
    }
  }

  // 8) 电池座
  if (batteryCharger && !parts.some((part) => /^Connector_Generic:Conn_01x02$/.test(part.libId))) {
    add("warning", "NO_BATTERY_CONNECTOR", "有充电 IC 但没有电池座（Connector_Generic:Conn_01x02）");
  }

  // 9) 无源件物理可行性：极性/大容量电容不能被配到普通 0402 MLCC 封装。
  // 这类错误 ERC/DRC 都不会报，但 BOM 根本买不到或无法标极性。
  for (const part of parts) {
    if (!isCapacitor(part.libId) || !part.footprint) continue;
    const uf = parseCapacitance(part.value);
    if (uf === null) continue;
    const polarizedSymbol = /Polarized|^Device:CP(?:_|$)/i.test(part.libId);
    const polarizedFootprint = /(?:^|:)CP_|Electrolytic|Tantalum|聚合物|电解/i.test(part.footprint);
    if (polarizedSymbol && !polarizedFootprint) {
      add(
        "error",
        "CAP_POLARITY_FOOTPRINT",
        `${part.ref}（${part.value}）使用极性/电解电容符号，但封装 ${part.footprint} 不是极性电容封装，无法表示极性且容量通常不可实现`,
      );
    } else if (!polarizedSymbol && uf >= 100 && /(?:^|:)C_(?:0201|0402)_/i.test(part.footprint)) {
      add(
        "error",
        "CAP_VALUE_FOOTPRINT",
        `${part.ref}（${part.value}）容量较大，却被配到 ${part.footprint} 小尺寸普通陶瓷封装；请改用 C_Polarized + 可采购的电解/固态电容封装并核对耐压、纹波`,
      );
    }
  }

  return issues;
}
