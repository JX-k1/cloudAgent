import { protectedCell, type ProtectedCell } from "./protectedCell";
import { pumpCheck } from "./pump";
import { DW } from "../electricalGraph";
import { topologyChecks, type Binding } from "./topology";
import { createHash } from "node:crypto";
import { isBoardConnector } from "../connectors";
import { isGroundNet } from "../designDomain";
import { chargerPins, dcRails, TSR_2433, TSR_2433_LIMITS } from "../electricalGraph";
import { inferVoltageFromNetName } from "../hardwareDesignRules";
import { checkInterfaceRequirements } from "../interfaceRequirements";
import type { BuiltDesign, BuiltDesignPart, DesignJson, DesignPartJson } from "../kicadDesignBuild";
import { checkDesignCoverage, checkRequirementCoverage } from "../kicadSpecPlan";
import type { RequirementIR } from "./ir";
import type { Inventory } from "./inventory";
import { verifyPorts } from "./ports";
import type { RequirementCheck as Check, AcceptanceReport } from "../qualityTypes";
import { boostStage } from "./capabilities";
export type { AcceptanceReport } from "../qualityTypes";
import { inspectRequirement } from "./verify";

// Only measurements left open by a known circuit can wait for a draft review.
// Unknown paths, missing wiring and unsupported verdicts always block.
function blockingChecks(report: AcceptanceReport, draft?: RequirementIR) {
  const diagnostic = draft?.version === 2 && draft.domain === "low-voltage" &&
    draft.reviewPolicy?.diagnosticOnly && ["standard","relaxed"].includes(draft.reviewPolicy.mode) &&
    report.snapshot === snapshotId(draft);
  return report.checks.filter(c => {
    if (c.status === "PASS" || c.status === "NOT_APPLICABLE") return false;
    if (!diagnostic || c.status !== "UNKNOWN") return true;
    if (c.pendingVerification === "pwmTiming") return !/^interface\.\d+$/.test(c.id);
    if (c.pendingVerification === "current") return !/^(?:power|topology\.charge)\.\d+$/.test(c.id);
    return true;
  });
}

export function blockers(report: AcceptanceReport, draft?: RequirementIR): string[] {
  return blockingChecks(report, draft)
    .map(c => [c.status, c.id, ...c.refs, c.detail].join(" "));
}

export function snapshotId(ir: RequirementIR) {
  return createHash("sha256").update(JSON.stringify(ir)).digest("hex");
}

function hasRequiredChecks(report?: AcceptanceReport): report is AcceptanceReport {
  return !!report && report.version === 2 && !!report.snapshot && Array.isArray(report.checks) &&
    report.checks.some(c => c.id === "review" && c.status === "PASS") &&
    report.checks.some(c => c.id === "power.0" && c.status === "PASS");
}

export function accepted(report?: AcceptanceReport) {
  return hasRequiredChecks(report) && blockingChecks(report).length === 0;
}

export function readyForReview(report: AcceptanceReport | undefined, ir: RequirementIR) {
  return hasRequiredChecks(report) && report.snapshot === snapshotId(ir) &&
    blockingChecks(report, ir).length === 0;
}

// Only generated BOMs can acquire an input specification. A two-pin battery port
// must be uniquely traceable to the charger's cell pin, never inferred from its ref.
export function labelBatteryPort(ir: RequirementIR, design: DesignJson, built: BuiltDesign): DesignJson {
  const cells = ir.inventory?.powerDomains.filter(p => p.role === "battery");
  if (cells?.length !== 1 || cells[0].voltage === null || !Array.isArray(design.parts) ||
      built.errors.length || built.substitutions.length) return design;
  const chargers = built.parts.filter(c => chargerPins(c.libId));
  if (chargers.length !== 1) return design;
  const output = chargerPins(chargers[0].libId)!.output;
  const cell = chargers[0].pins.find(x => x.number === output)?.net;
  if (!cell || isGroundNet(cell)) return design;
  const nets = dcRails(built.parts, true)(cell);
  if ([...nets].some(n => isGroundNet(n) || inferVoltageFromNetName(n) !== null)) return design;
  const protection = protectedCell(built);
  const ports = built.parts.filter(c => isBoardConnector(c) && c.pins.some(x => nets.has(x.net)));
  const port = ports[0];
  if (ports.length !== 1 || port.pins.length !== 2 || port.nc.length || (!port.pins.some(x => isGroundNet(x.net)) && protection?.port !== port) ||
      port.libId.startsWith("Connector:USB") || inferVoltageFromNetName(port.value) !== null ||
      /\d\s*(?:V|伏|S\b)/i.test(port.value)) return design;
  const parts = design.parts as DesignPartJson[];
  if (!parts.some(p => p.ref === port.ref)) return design;
  return {...design, parts: parts.map(p => p.ref === port.ref ?
    {...p, value: port.value + " BAT " + cells[0].voltage + "V"} : p)};
}

function powerChecks(inv: Inventory, built: BuiltDesign, bindings:Binding[], protection?:ProtectedCell): Check[] {
  const rails = dcRails(built.parts, true);
  const claimed = new Set<string>();
  const batteryPins = built.parts.filter(c => c.libId.startsWith("Battery_Management:"))
    .flatMap(c => c.pins.filter(pin => pin.number === chargerPins(c.libId)?.output ||
      ["BAT","VBAT","BAT+"].includes(pin.name.toUpperCase())));
  const usbSupply = (libId:string, number:string, name:string) =>
    libId.startsWith("Connector:USB") && (name.toUpperCase() === "VBUS" ||
      (libId.startsWith("Connector:USB_C_") && ["A4","A9","B4","B9"].includes(number)));
  return inv.powerDomains.map((p, i): Check => {
    const id = "power." + i;
    const source = p.role === "battery" ? "battery" : p.role === "input" ? p.source ?? inv.input : undefined;
    const label = (source ?? p.role) + " " + (p.voltage === null ? "电源" : p.voltage + "V");
    const current = [p.minCurrentMa && `连续 ${p.minCurrentMa}mA`, p.peakCurrentMa && `峰值 ${p.peakCurrentMa}mA`]
      .filter(Boolean).join("、");
    const ac = source === "ac_mains";
    // Servo headers are external power ports too, even though Motor:Motor_Servo
    // is not a Connector_* library symbol. They must count as rail endpoints
    // for output domains and as loads for a generated servo supply rail.
    const servo = (part: BuiltDesignPart) => part.libId === "Motor:Motor_Servo";
    const endpoints = built.parts.filter(part => isBoardConnector(part) || (p.role === "output" && servo(part)));
    if (p.role === "regulated") {
      const sources = built.parts.filter(c => /^(?:Regulator_|Power_Management:|Converter_DCDC:)/.test(c.libId));
      const loadsOf = (c: BuiltDesignPart, group: ReadonlySet<string>) => built.parts.filter(load => load !== c &&
        (!isBoardConnector(load) || load.libId === "Motor:Motor_Servo") &&
        load.pins.some(x => group.has(x.net) && (x.type === "power_in" ||
          /^(?:VDD|VCC|VIN|VDDA)\d*$/i.test(x.name) ||
          (load.libId === "Motor:Motor_Servo" && x.number === "2"))));
      const candidates = sources.flatMap(c => {
        const direct = c.pins.flatMap(pin => {
          if (claimed.has(pin.net) || (pin.type !== "power_out" && !/^(?:V?OUT|VO|VREG)\d*$/i.test(pin.name))) return [];
          const group = rails(pin.net);
          const loads = loadsOf(c, group);
          if (!loads.length || c.pins.some(x => group.has(x.net) && /^(VIN|IN)$/i.test(x.name))) return [];
          const values = [...group].map(inferVoltageFromNetName).filter(v => v !== null);
          return [{group,c,loads,values,net:pin.net}];
        });
        if (direct.length) return direct;
        const boost = boostStage(c, built.parts);
        if (!boost || claimed.has(boost.railNet)) return [];
        const group = rails(boost.railNet);
        const loads = loadsOf(c, group);
        if (!loads.length) return [];
        const values = [...group].map(inferVoltageFromNetName).filter(v => v !== null);
        return [{group,c,loads,values,net:boost.railNet}];
      });
      const found = candidates.find(r => p.voltage === null || (r.values.length && r.values.every(n => n === p.voltage)));
      if (!found) return {id, refs:sources.map(c=>c.ref), status: candidates.some(r=>!r.values.length) ? "UNKNOWN" : "FAIL",
        detail:label + " 缺少与负载供电脚连通且电压匹配的独立稳压输出"};
      found.group.forEach(n=>claimed.add(n));
      bindings.push({part:found.c,net:found.net,voltage:p.voltage,source:"regulated"});
      if (found.c.libId === TSR_2433) {
        const refs = [found.c.ref, ...found.loads.map(c=>c.ref)];
        const input = found.c.pins.find(pin => pin.number === TSR_2433_LIMITS.pin);
        const vin = input && inferVoltageFromNetName(input.net);
        const { minV, maxV, maxMa, source } = TSR_2433_LIMITS;
        if (!/^TSR[ _-]?1-2433$/i.test(found.c.value) ||
            found.c.footprint !== "Converter_DCDC:Converter_DCDC_TRACO_TSR-1_THT" || vin == null)
          return {id, refs, status:"UNKNOWN", detail:label + " 请核实 TSR 1-2433 型号、封装与输入电压"};
        const ok = vin >= minV && vin <= maxV && Math.max(p.minCurrentMa ?? 0, p.peakCurrentMa ?? 0) <= maxMa;
        return {id, refs, status:ok ? "PASS" : "FAIL", detail:
          label + " 输入 " + vin + "V，要求 " + (current || "未指定电流") + "，TSR 1-2433 输入 " +
          minV + "–" + maxV + "V，额定 " + maxMa + "mA。需实测启动压降和温升。" + source};
      }
      return {id, refs:[found.c.ref, ...found.loads.map(c=>c.ref)], status:current ? "UNKNOWN" : "PASS",
        ...(current ? {pendingVerification:"current" as const} : {}),
        detail:label + " " + found.net + (current ? " 额定输出电流待核实，要求" + current : " 已连接到负载供电脚")};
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
          (!c.pins.some(x => isGroundNet(x.net)) && !(protection?.port === c && protection.positive === net)) ||
          !(batteryPins.length ? cell : names.some(n => ["BAT","VBAT","BAT+"].includes(n.toUpperCase()))))) return [];
      const voltages = names.map(inferVoltageFromNetName).filter(v => v !== null);
      const line = /^(?:AC[_-]?)?L(?:[_-]IN)?$|^(?:110|220|230)VAC$/i.test(net);
      if (ac ? !line : !usb && !cell && !voltages.length && !names.some(n => /^(?:VCC|VDD|VIN|VOUT|VBAT|BAT\+?)$/i.test(n))) return [];
      const nodes = built.parts.filter(other => !isBoardConnector(other) && other.pins.some(pin => group.has(pin.net)));
      const driven = nodes.some(other => other.pins.some(pin => group.has(pin.net) &&
        (pin.type === "power_out" || (/^Regulator/.test(other.libId) &&
          /^(?:OUT|VOUT|SW)$/i.test(pin.name.replace(/[_${}\s]/g, "")))))) ||
        // A boost stage may use an external diode/rectifier instead of an IC
        // VOUT pin. Only accept it when its anode is on a Regulator_ switch
        // output; a reverse diode on an input rail is a backfeed defect, not
        // drive evidence.
        nodes.some(other => {
          if (!/^(?:Diode:|Device:D(?:_|$))/.test(other.libId)) return false;
          const cathode = other.pins.find(pin => /^K$/i.test(pin.name) && group.has(pin.net));
          const anode = other.pins.find(pin => /^A$/i.test(pin.name));
          if (!cathode || !anode || group.has(anode.net) || isGroundNet(anode.net)) return false;
          const upstream = rails(anode.net);
          return built.parts.some(reg => /^Regulator_/.test(reg.libId) && reg.pins.some(pin =>
            upstream.has(pin.net) &&
            (/^(?:SW|LX)$/i.test(pin.name.replace(/[_${}\s]/g, "")) || pin.type === "output")));
        });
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
    bindings.push({part:hit.c,net:hit.net,voltage:p.voltage,source:source ?? "output",
      protectedReturn: source === "battery" && protection?.port === hit.c ? protection.systemGround : undefined});
    const missing = ac && p.voltage !== null && !hit.marked.length ? "缺少市电输入标称电压证据"
      : current ? "输出电流能力 " + current + " 无额定参数证据"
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
  const protection = protectedCell(built);
  const checks: Check[] = [{id:"review", status:"PASS", refs:[], detail:"已对照两次独立提取结果 " + inv.kind},
    ...verifyPorts(inv,built,ir.facts.programming,ir.facts.display,ir.facts.controller ?? undefined), ...powerChecks(inv,built,bindings,protection),
    ...topologyChecks(ir,built,bindings), mainsCheck(built,inv)];
  if (ir.pumpSwitch) checks.push(pumpCheck(ir,built,bindings));
  if (ir.batteryProtection || built.parts.some(p=>p.libId===DW)) {
    checks.push({id:"battery.protection",status:protection ? "PASS" : "FAIL",
      refs:protection?.refs ?? built.parts.filter(p=>p.libId===DW).map(p=>p.ref),
      detail:protection ? "已核对低侧保护回路和系统回流路径" :
        "未验证电池保护回路，请检查 DW01A、保护 MOSFET、采样电阻、共漏端及电芯负极隔离"});
  }
  if (ir.noIndicators) {
    const leds=built.parts.filter(p=>/^(?:Device:LED(?:_|$)|LED:|Display_Character:LED)/i.test(p.libId));
    checks.push({id:"indicators",status:leds.length ? "FAIL" : "PASS",refs:leds.map(p=>p.ref),
      detail:leds.length ? "需求禁止指示灯，请移除 LED 及其专用限流支路" : "未安装指示灯"});
  }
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
