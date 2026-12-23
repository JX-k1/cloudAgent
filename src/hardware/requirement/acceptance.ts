import { topologyChecks, type Binding } from "./topology";
import { createHash } from "node:crypto";
import { isBoardConnector } from "../connectors";
import { isGroundNet } from "../designDomain";
import { CHARGER, dcRails } from "../electricalGraph";
import { inferVoltageFromNetName } from "../hardwareDesignRules";
import { checkInterfaceRequirements } from "../interfaceRequirements";
import type { BuiltDesign, DesignJson, DesignPartJson } from "../kicadDesignBuild";
import { checkDesignCoverage, checkRequirementCoverage } from "../kicadSpecPlan";
import type { RequirementIR } from "./ir";
import type { Inventory } from "./inventory";
import { verifyPorts } from "./ports";
import type { RequirementCheck as Check, AcceptanceReport } from "../qualityTypes";
export type { AcceptanceReport } from "../qualityTypes";
import { inspectRequirement } from "./verify";

export function blockers(report: AcceptanceReport): string[] {
  return report.checks.filter(c => c.status === "FAIL" || c.status === "UNKNOWN")
    .map(c => [c.status, c.id, ...c.refs, c.detail].join(" "));
}

export function snapshotId(ir: RequirementIR) {
  return createHash("sha256").update(JSON.stringify(ir)).digest("hex");
}

export function accepted(report?: AcceptanceReport) {
  return !!report && report.version === 2 && !!report.snapshot && Array.isArray(report.checks) &&
    report.checks.some(c => c.id === "review" && c.status === "PASS") &&
    report.checks.some(c => c.id === "power.0" && c.status === "PASS") &&
    report.checks.every(c => c.status === "PASS" || c.status === "NOT_APPLICABLE");
}

// Only generated BOMs can acquire an input specification. A two-pin battery port
// must be uniquely traceable to the charger's cell pin, never inferred from its ref.
export function labelBatteryPort(ir: RequirementIR, design: DesignJson, built: BuiltDesign): DesignJson {
  const cells = ir.inventory?.powerDomains.filter(p => p.role === "battery");
  if (cells?.length !== 1 || cells[0].voltage === null || !Array.isArray(design.parts) ||
      built.errors.length || built.substitutions.length) return design;
  const chargers = built.parts.filter(c => c.libId === CHARGER);
  const cell = chargers[0]?.pins.find(x => x.number === "3")?.net;
  if (chargers.length !== 1 || !cell || isGroundNet(cell)) return design;
  const nets = dcRails(built.parts, true)(cell);
  if ([...nets].some(n => isGroundNet(n) || inferVoltageFromNetName(n) !== null)) return design;
  const ports = built.parts.filter(c => isBoardConnector(c) && c.pins.some(x => nets.has(x.net)));
  const port = ports[0];
  if (ports.length !== 1 || port.pins.length !== 2 || port.nc.length || !port.pins.some(x => isGroundNet(x.net)) ||
      port.libId.startsWith("Connector:USB") || inferVoltageFromNetName(port.value) !== null ||
      /\d\s*(?:V|伏|S\b)/i.test(port.value)) return design;
  const parts = design.parts as DesignPartJson[];
  if (!parts.some(p => p.ref === port.ref)) return design;
  return {...design, parts: parts.map(p => p.ref === port.ref ?
    {...p, value: port.value + " BAT " + cells[0].voltage + "V"} : p)};
}

function powerChecks(inv: Inventory, built: BuiltDesign, bindings:Binding[]): Check[] {
  const rails = dcRails(built.parts, true);
  const endpoints = built.parts.filter(isBoardConnector);
  const claimed = new Set<string>();
  const batteryPins = built.parts.filter(c => c.libId.startsWith("Battery_Management:"))
    .flatMap(c => c.pins.filter(pin => (c.libId === CHARGER && pin.number === "3") ||
      ["BAT","VBAT","BAT+"].includes(pin.name.toUpperCase())));
  const usbSupply = (libId:string, number:string, name:string) =>
    libId.startsWith("Connector:USB") && (name.toUpperCase() === "VBUS" ||
      (libId.startsWith("Connector:USB_C_") && ["A4","A9","B4","B9"].includes(number)));
  return inv.powerDomains.map((p, i): Check => {
    const id = "power." + i;
    const source = p.role === "battery" ? "battery" : p.role === "input" ? p.source ?? inv.input : undefined;
    const label = (source ?? p.role) + " " + (p.voltage === null ? "电源" : p.voltage + "V");
    const ac = source === "ac_mains";
    if (p.role === "regulated") {
      const sources = built.parts.filter(c => /^(?:Regulator_|Power_Management:|Converter_DCDC:)/.test(c.libId));
      const candidates = sources.flatMap(c => c.pins.flatMap(pin => {
        if (claimed.has(pin.net) || (pin.type !== "power_out" && !/^(?:V?OUT|VO|VREG)\d*$/i.test(pin.name))) return [];
        const group = rails(pin.net);
        const loads = built.parts.filter(load => load !== c && !isBoardConnector(load) &&
          load.pins.some(x => group.has(x.net) && (x.type === "power_in" || /^(?:VDD|VCC|VIN|VDDA)\d*$/i.test(x.name))));
        if (!loads.length || c.pins.some(x => group.has(x.net) && /^(VIN|IN)$/i.test(x.name))) return [];
        const values = [...group].map(inferVoltageFromNetName).filter(v => v !== null);
        return [{group,c,loads,values,net:pin.net}];
      }));
      const found = candidates.find(r => p.voltage === null || (r.values.length && r.values.every(n => n === p.voltage)));
      if (!found) return {id, refs:sources.map(c=>c.ref), status: candidates.some(r=>!r.values.length) ? "UNKNOWN" : "FAIL",
        detail:label + " 缺少与负载供电脚连通且电压匹配的独立稳压输出"};
      found.group.forEach(n=>claimed.add(n));
      bindings.push({part:found.c,net:found.net,voltage:p.voltage,source:"regulated"});
      return {id, refs:[found.c.ref, ...found.loads.map(c=>c.ref)], status:p.minCurrentMa ? "UNKNOWN" : "PASS",
        detail:label + " " + found.net + (p.minCurrentMa ? " 额定输出电流待核实" : " 已连接到负载供电脚")};
    }
    const candidates = endpoints.flatMap(c => c.pins.flatMap(pin => {
      const net = pin.net;
      if (isGroundNet(net) || claimed.has(net)) return [];
      const group = rails(net);
      const names = [...group];
      const usb = usbSupply(c.libId, pin.number, pin.name);
      const cell = batteryPins.some(x => group.has(x.net));
      if (source === "usb" && (!usb || cell)) return [];
      if (source === "dc" && (c.libId.startsWith("Connector:USB") || c.libId.startsWith("Motor:") || cell)) return [];
      if (source === "battery" && (c.libId.startsWith("Connector:USB") ||
          !c.pins.some(x => isGroundNet(x.net)) ||
          !(batteryPins.length ? cell : names.some(n => ["BAT","VBAT","BAT+"].includes(n.toUpperCase()))))) return [];
      const voltages = names.map(inferVoltageFromNetName).filter(v => v !== null);
      const line = /^(?:AC[_-]?)?L(?:[_-]IN)?$|^(?:110|220|230)VAC$/i.test(net);
      if (ac ? !line : !usb && !cell && !voltages.length && !names.some(n => /^(?:VCC|VDD|VIN|VOUT|VBAT|BAT\+?)$/i.test(n))) return [];
      const nodes = built.parts.filter(other => !isBoardConnector(other) && other.pins.some(pin => group.has(pin.net)));
      const driven = nodes.some(other => other.pins.some(pin => group.has(pin.net) &&
        (pin.type === "power_out" || (/^Regulator/.test(other.libId) && /OUT/i.test(pin.name)))));
      if ((p.role === "input" && driven) || !nodes.length) return [];
      const acVolts = /(?:^|[^0-9])(110|220|230)\s*V(?:AC)?/i.exec(net + " " + c.value);
      if (ac && acVolts) voltages.push(Number(acVolts[1]));
      const marked = voltages;
      const value = inferVoltageFromNetName(c.value);
      if (value !== null && (!marked.length || source === "battery")) marked.push(value);
      return [{group, c, net, marked, driven}];
    }));
    const hit = candidates.find(v => p.voltage === null || (ac && !v.marked.length) ||
      (v.marked.length && v.marked.every(n => n === p.voltage)));
    if (!hit) return {id, refs: [...new Set(candidates.map(x => x.c.ref))], status: candidates.some(x => !x.marked.length) ? "UNKNOWN" : "FAIL",
      detail: label + " 未找到独立且匹配的外部电源网络" +
        (source === "battery" ? "，请核对电池端子、充电芯片电池脚和端子标称电压" :
          source === "usb" ? "，请核对 USB 连接器 VBUS" : "")};
    hit.group.forEach(net => claimed.add(net));
    bindings.push({part:hit.c,net:hit.net,voltage:p.voltage,source:source ?? "output"});
    const missing = ac && p.voltage !== null && !hit.marked.length ? "缺少市电输入标称电压证据"
      : p.minCurrentMa !== undefined ? "输出电流能力 " + p.minCurrentMa + "mA 无额定参数证据"
      : p.role === "output" && !hit.driven ? "缺少输出驱动证据" : "";
    return {id, refs:[hit.c.ref], status: missing ? "UNKNOWN" : "PASS",
      detail: [label, hit.net, missing].filter(Boolean).join(" ")};
  });
}

function mainsCheck(built: BuiltDesign, inv: Inventory): Check {
  const id = "mains";
  if (!inv.onboardMains) return {id, status:"NOT_APPLICABLE", refs:[], detail:"本板不接市电"};
  const errors = checkDesignCoverage(built.parts, built.yaml, [], "mains", false, {kind:inv.kind});
  const terminals = built.parts.filter(isBoardConnector);
  const fuses = built.parts.filter(p => /^Device:(?:Fuse|Polyfuse)$/.test(p.libId));
  const boundaries = built.parts.filter(p => /^(?:Isolator:|Device:Transformer|Transformer|Relay:)/.test(p.libId));
  const refs = [...fuses, ...boundaries].map(p => p.ref);
  if (errors.length) return {id, refs, status:"FAIL", detail:errors.join("；")};
  const fed = fuses.some(f => f.pins.length === 2 && f.pins[0].net !== f.pins[1].net &&
    f.pins.some((pin, i) => /^(?:AC[_-]?)?L(?:[_-]IN)?$|^(?:110|220|230)VAC$/i.test(pin.net) &&
      terminals.some(t => t.pins.some(x => x.net === pin.net)) &&
      built.parts.some(p => p !== f && !isBoardConnector(p) && p.pins.some(x => x.net === f.pins[1-i].net))));
  const connected = boundaries.some(p => p.pins.length >= 4 &&
    (inv.kind === "mains_switch" || !p.libId.startsWith("Relay:")) &&
    new Set(p.pins.map(pin => pin.net)).size >= 4 && p.pins.every(pin =>
    built.parts.some(other => other !== p && other.pins.some(x => x.net === pin.net))));
  if (!fed || !connected) return {id,refs,status:"UNKNOWN",detail:"缺少市电输入保护路径或隔离器件两侧连接证据"};
  return {id, refs, status:"PASS", detail:"已核对输入保护与隔离器件接线，未验证安规额定参数"};
}

export function evaluateAcceptance(ir: RequirementIR, built: BuiltDesign): AcceptanceReport {
  if (!ir.inventory) throw new Error("旧版需求缺少独立复核清单");
  const inv = ir.inventory;
  const bindings:Binding[]=[];
  const checks: Check[] = [{id:"review", status:"PASS", refs:[], detail:"已对照两次独立提取结果 " + inv.kind},
    ...verifyPorts(inv,built,ir.facts.programming,ir.facts.display,ir.facts.controller ?? undefined), ...powerChecks(inv,built,bindings),
    ...topologyChecks(ir,built,bindings), mainsCheck(built,inv)];
  const add = (id:string, applies:boolean, failures:string[], detail:string) =>
    checks.push({id,refs:[],status: failures.length ? "FAIL" : applies ? "PASS" : "NOT_APPLICABLE",
      detail: failures.join("；") || (applies ? detail : "无此项要求")});
  add("netlist", true, [...built.errors, ...built.substitutions], "器件和引脚已解析");
  const f = ir.facts;
  const spec = ir.interfaces;
  const bare = {version:1 as const, controller:spec.controller, controllerMatch:spec.controllerMatch,
    speaker2P:false, uart4P:false, microphone:"unspecified" as const};
  const interfaces = [
    ["microphone", !!f.microphone, {microphone:spec.microphone, channel:spec.channel}],
    ["speaker", spec.speaker2P || !!spec.speakerOutput, {speaker2P:spec.speaker2P, speakerOutput:spec.speakerOutput}],
    ["uart4P", spec.uart4P, {uart4P:spec.uart4P}],
    ["display", !!spec.display, {display:spec.display}],
  ] as const;
  for (const [id, applies, fields] of interfaces)
    add(id, applies, applies ? checkInterfaceRequirements({...bare,...fields}, built.parts) : [], "实际引脚与接口匹配");
  add("button", f.button !== "unspecified",checkRequirementCoverage(built.parts,"",{button:f.button}).errors,"按键符合要求");
  add("board", !!Object.keys(f.board).length, (f.board.layers && built.board.layers !== f.board.layers) ||
    (f.board.maxHeightMm && built.board.height > f.board.maxHeightMm) ||
    (f.board.maxWidthMm && built.board.width > f.board.maxWidthMm) ? ["板框或层数不符合要求"] : [],
    [built.board.width,built.board.height,built.board.layers].join(" × "));
  add("connections", true, inspectRequirement(ir,built), "已核对供电边界及指定接线");
  return {version:2,snapshot:snapshotId(ir),checks};
}
