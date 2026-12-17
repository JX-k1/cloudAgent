import type { BuiltDesign } from "./kicadDesignBuild";
import type { LintIssue } from "./kicadElecLint";

export function parseResistance(value: string): number | null {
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

export function analyzeElectricalGraph(design: Pick<BuiltDesign, "parts">): GraphFinding[] {
  const nodes = design.parts.map(p => ({ ...p, net: new Map(p.pins.map(pin => [pin.number, pin.net])) }));
  const edges = new Map<string, Set<string>>();
  const usb = new Set<string>(), cells = new Set<string>(), inputs = new Set<string>();
  const supplies = new Set<string>(), sense = new Set<string>();
  const diodes: typeof nodes = [];
  const issues: GraphFinding[] = [];
  function report(code: string, target: string, expected: string, observed: string,
    repair: GraphFinding["repair"], source?: string, severity: LintIssue["severity"] = "error") {
    issues.push({ code, target, expected, observed, repair, severity, source,
      message: target + " [" + code + "] " + observed + "，" + expected });
  }
  function link(a: string, b: string) {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  }
  for (const p of nodes) {
    const a = p.net.get("1"), b = p.net.get("2"), v = p.net.get("5");
    if (a && b && /^Device:(Polyfuse|Fuse|FerriteBead|L)$/.test(p.libId)) {
      link(a, b);
      link(b, a);
    }
    if (p.libId.startsWith("Connector:USB_C_Receptacle")) {
      for (const pin of p.pins) if (/^[AB][49]$/.test(pin.number)) usb.add(pin.net);
    }
    if (p.libId === CHARGER && p.net.has("3")) cells.add(p.net.get("3")!);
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
    if (!drivers.has(pin.net)) drivers.set(pin.net, new Map());
    drivers.get(pin.net)!.set(part.ref, part.ref + "." + pin.number);
  }
  for (const [net, endpoints] of drivers) {
    if (endpoints.size > 1) report("DRIVER_CONFLICT", [...endpoints.values()][0],
      "检查并联输出与驱动方向", net + " 包含多个主动输出 " + [...endpoints.values()].join("、"), "review");
  }
  // Only traverse DC series elements. Never collapse a diode, MOSFET or regulator into a wire.
  function expand(nets: Set<string>) {
    for (const net of nets) for (const peer of edges.get(net) ?? []) nets.add(peer);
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
