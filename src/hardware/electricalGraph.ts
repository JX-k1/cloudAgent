import type { BuiltDesign } from "./kicadDesignBuild";
import type { LintIssue } from "./kicadElecLint";

export function parseResistance(value: string): number | null {
  // RKM 标注使用倍率字母替代小数点，例如 2k2、4R7。
  const rkm = /^(\d+)([RrKkMm])(\d+)(?:Ω|ohms?)?$/.exec(String(value ?? "").trim());
  if (rkm) return parseResistance(rkm[1] + "." + rkm[3] + rkm[2]);
  const m = /^(\d+(?:[.,]\d+)?)\s*([kKmM]?)(?:[RrΩω]|[oO]hm[s]?)?$/.exec(String(value ?? "").trim());
  if (!m) return null;
  const ohms = Number(m[1].replace(",", ".")) * ({ k: 1e3, K: 1e3, M: 1e6, m: 1e-3 }[m[2]] ?? 1);
  return Number.isFinite(ohms) ? ohms : null;
}

export const MIC = "Sensor_Audio:ICS-43434";
export const DW = "Battery_Management:DW01A";
export const MIC_LIMITS = { pin: "5", minV: 1.65, maxV: 3.63,
  source: "https://product.tdk.com/system/files/dam/doc/product/sw_piezo/mic/mems-mic/data_sheet/ds-000069-ics-43434-v1.2.pdf#page=10" };
export const CHARGER = "Battery_Management:MCP73831-2-OT";
export const TP4056 = "Battery_Management:TP4056-42-ESOP8";
export const TPS61022 = "Converter_DCDC:TPS61022";
export function chargerPins(id: string) {
  if (id === CHARGER) return {input:"4", ground:"2", output:"3", prog:"5"};
  if (id === TP4056) return {input:"4", ground:"3", output:"5", prog:"2"};
}
export const TSR_2433 = "Converter_DCDC:TSR_1-2433";
export const TSR_2433_LIMITS = { pin: "1", minV: 4.75, maxV: 36, maxMa: 1000,
  source: "https://www.tracopower.com/products/tsr1.pdf#page=1" };
export const CHARGE_LIMITS = { pin: "5", maxMa: 500,
  source: "https://www.microchip.com/content/dam/mchp/documents/APID/ProductDocuments/DataSheets/MCP73831-Family-Data-Sheet-DS20001984H.pdf#page=1" };
export const DW_INPUT = { pin: "5", minOhm: 100, maxOhm: 470,
  source: "https://www.ic-fortune.com/upload/Download/DW01A-DS-13_EN.pdf#page=5" };

export interface GraphFinding extends LintIssue {
  target: string;
  expected: string;
  observed: string;
  source?: string;
  // Power topology and resistor values are never repaired by a pin-only patch.
  repair: "pin" | "review";
}

type RailPart = {
  libId: string;
  value?: string;
  pins?: Array<{ number?: string; net: string; type?: string; name?: string }>;
};

/** 无方向、可视作直流短接的两端器件。保留原网名供诊断，避免跨过稳压器或二极管。 */
export function dcRails(parts: readonly RailPart[], includeInductors = false) {
  const groups = new Map<string, Set<string>>();
  const group = (net: string) => groups.get(net) ?? new Set([net]);
  for (const part of parts) {
    if (part.pins?.length !== 2) continue;
    const value = part.value ?? "";
    const jumper = part.libId === "Device:R" &&
      (parseResistance(value) === 0 || /^0R0+$/i.test(value.trim()));
    if (!jumper && !/^Device:(?:Polyfuse|Fuse|FerriteBead)$/.test(part.libId) &&
        !(includeInductors && part.libId === "Device:L")) continue;
    const a = part.pins.find(pin => pin.number === "1")?.net;
    const b = part.pins.find(pin => pin.number === "2")?.net;
    if (!a || !b || a === b) continue;
    const left = group(a), right = group(b);
    if (left === right) continue;
    const [large, small] = left.size >= right.size ? [left, right] : [right, left];
    for (const net of small) {
      large.add(net);
      groups.set(net, large);
    }
    groups.set(a, large);
    groups.set(b, large);
  }
  return (net: string): ReadonlySet<string> => group(net);
}

/** 输入、使能、反馈接在某条电源网上，不代表稳压器在驱动该网络。 */
export function regulatorDrives(parts: readonly RailPart[], net: string): boolean {
  const domain = dcRails(parts)(net);
  return parts.some(part => (/^Regulator_/.test(part.libId) || part.libId === TSR_2433 || part.libId === TPS61022) && part.pins?.some(pin =>
    domain.has(pin.net) && (pin.type === "power_out" ||
      /^(?:V?OUT|VREG|VO|OUTPUT)\d*$/i.test(pin.name?.trim() ?? "") ||
      (part.libId === "Regulator_Linear:AP2112K-3.3" && pin.number === "5"))));
}

export function analyzeElectricalGraph(design: Pick<BuiltDesign, "parts">): GraphFinding[] {
  const nodes = design.parts.map(p => ({ ...p, net: new Map(p.pins.map(pin => [pin.number, pin.net])) }));
  const dc = dcRails(design.parts, true);
  const shorts = dcRails(design.parts);
  const usb = new Set<string>(), cells = new Set<string>(), inputs = new Set<string>();
  const supplies = new Set<string>(), sense = new Set<string>();
  const diodes: typeof nodes = [];
  const issues: GraphFinding[] = [];
  function report(code: string, target: string, expected: string, observed: string,
    repair: GraphFinding["repair"], source?: string, severity: LintIssue["severity"] = "error") {
    issues.push({ code, target, expected, observed, repair, severity, source,
      message: target + " [" + code + "] " + observed + "，" + expected });
  }
  for (const p of nodes) {
    const a = p.net.get("1"), b = p.net.get("2"), v = p.net.get("5");
    if (p.libId.startsWith("Connector:USB_C_Receptacle")) {
      for (const pin of p.pins) if (/^[AB][49]$/.test(pin.number)) usb.add(pin.net);
    }
    const charger = chargerPins(p.libId);
    if (charger && p.net.has(charger.output)) cells.add(p.net.get(charger.output)!);
    if (p.libId === DW && v) sense.add(v);
    if (p.libId === "Regulator_Linear:AP2112K-3.3") {
      if (a) inputs.add(a);
      if (v) supplies.add(v);
    }
    if (a && b && /^Device:D(_Schottky)?$/.test(p.libId)) diodes.push(p);
  }
  const drivers = new Map<string, Map<string, string>>();
  for (const part of nodes) for (const pin of part.pins) {
    // Bidirectional, tri-state and open-drain outputs may share a net.
    if (pin.type !== "output" && pin.type !== "power_out") continue;
    const [rail] = shorts(pin.net);
    if (!drivers.has(rail)) drivers.set(rail, new Map());
    drivers.get(rail)!.set(part.ref, part.ref + "." + pin.number);
  }
  for (const [net, endpoints] of drivers) {
    if (endpoints.size > 1) report("DRIVER_CONFLICT", [...endpoints.values()][0],
      "检查并联输出与驱动方向", net + " 包含多个主动输出 " + [...endpoints.values()].join("、"), "review");
  }
  // Only traverse DC series elements. Never collapse a diode, MOSFET or regulator into a wire.
  function expand(nets: Set<string>) {
    for (const net of [...nets]) for (const peer of dc(net)) nets.add(peer);
  }
  [usb, cells, supplies, inputs].forEach(expand);
  for (const port of nodes.filter(p => p.libId.startsWith("Connector:USB_C_Receptacle"))) {
    const ground = port.net.get("A1");
    const cc = [port.net.get("A5"), port.net.get("B5")];
    if (!ground || !cc[0] || !cc[1] || cc[0] === cc[1] || cc.includes(ground)) continue;
    const sink = cc.every(net => nodes.some(r => r.libId === "Device:R" && parseResistance(r.value) === 5100 &&
      r.pins.some(pin => pin.net === net) && r.pins.some(pin => pin.net === ground)));
    if (!sink) continue;
    const vbus = new Set(port.pins.filter(pin => /^[AB][49]$/.test(pin.number)).map(pin => pin.net));
    expand(vbus);
    const short = [...vbus].find(net => cells.has(net));
    if (short) report("USB_BACKFEED", port.ref + ".A4", "复核受电端反向隔离",
      "电池与 " + port.ref + " VBUS 经 " + short + " 直接连通", "review");
    for (const d of diodes) {
      if (cells.has(d.net.get("2")!) && vbus.has(d.net.get("1")!))
        report("USB_BACKFEED", d.ref + ".1", "复核受电端反向隔离",
          "电池经 " + d.ref + " 到 " + port.ref + " VBUS 存在直流通路", "review");
    }
  }
  const source = (n: string) => usb.has(n) || cells.has(n);
  const fed = new Set(diodes.filter(d => source(d.net.get("2")!)).map(d => d.net.get("1")!));
  expand(fed);
  for (const d of diodes) {
    const k = d.net.get("1")!, a = d.net.get("2")!;
    if (cells.size && usb.size && inputs.has(a) && fed.has(a) && !source(a) && source(k)) {
      report("POWER_DIRECTION", d.ref + ".1", "复核双路供电的隔离方向", a + " 可向输入端 " + k + " 反向供电", "review");
    }
  }
  for (const p of nodes) {
    if (p.libId === MIC) {
      const net = p.net.get(MIC_LIMITS.pin);
      const v = net && /^\+?(\d+)(?:V(\d+)|(?:\.(\d+))?V)$/i.exec(net);
      const nominal = usb.has(net ?? "") ? 5 : supplies.has(net ?? "") ? 3.3 :
        v ? Number(v[1] + "." + (v[2] ?? v[3] ?? 0)) : null;
      if (nominal === null || nominal < MIC_LIMITS.minV || nominal > MIC_LIMITS.maxV) {
        report("VOLTAGE_RANGE", p.ref + ".5", "要求 1.65–3.63 V", (net ?? "NC") +
          (nominal === null ? " 电压未核实" : " 标称 " + nominal + " V"), "pin", MIC_LIMITS.source,
          nominal === null && net ? "warning" : "error");
      }
    }
    if (p.libId === "Device:R" && p.pins.some(pin => sense.has(pin.net)) && p.pins.some(pin => cells.has(pin.net))) {
      const ohms = parseResistance(p.value);
      if (ohms === null || ohms < DW_INPUT.minOhm || ohms > DW_INPUT.maxOhm)
        report("SENSE_RESISTANCE", p.ref, "DW01A 电芯正极到 VCC 建议 100–470 Ω", p.value, "review", DW_INPUT.source);
    }
  }
  return issues;
}
