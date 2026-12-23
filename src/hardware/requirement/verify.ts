import { isBoardConnector, isTestPoint } from "../connectors";
import type { BuiltDesign, BuiltDesignPart, DesignJson } from "../kicadDesignBuild";
import { dcRails, parseResistance } from "../electricalGraph";
import { isGroundNet } from "../designDomain";
import { matchesController, isImportedMic } from "../interfaceRequirements";
import { resolveModuleProfile } from "../moduleProfiles";
import type { RequirementIR } from "./ir";

const canonical = (id: string) => id.toUpperCase().replace(/[-_ ]/g, "");
function controller(ir: RequirementIR, built: BuiltDesign) {
  const id = ir.interfaces.controller;
  if (!id) return;
  const matches = built.parts.filter(p => !isBoardConnector(p) && matchesController(p, id, ir.interfaces.controllerMatch));
  if (matches.length === 1) return matches[0];
}

function channelNets(part: BuiltDesignPart, channel: string) {
  const net = (name: string) => part.pins.find(p => p.name.toUpperCase() === name)?.net;
  return { plus: net(channel + "+"), minus: net(channel + "-"), bias: net("B" + channel.slice(1)) };
}

function biasConnected(parts: BuiltDesignPart[], bias: string, plus: string, ohms: number) {
  return bias !== plus && parts.some(p => p.libId === "Device:R" &&
    parseResistance(p.value) === ohms && p.pins.length === 2 &&
    p.pins.some(pin => pin.net === bias) && p.pins.some(pin => pin.net === plus));
}

// Only restore a missing landing on a known, already wired pair. Never infer pin numbers,
// rewire another connector, or change a BOM when the channel or bias path is ambiguous.
export function restoreMicConnector(ir: RequirementIR, built: BuiltDesign, design: DesignJson): DesignJson {
  const { channel, microphone } = ir.interfaces;
  const part = controller(ir, built);
  if (ir.domain !== "low-voltage" || microphone !== "external2P" || !channel || !part ||
      !Array.isArray(design.parts) || built.errors.length || built.substitutions.length ||
      canonical(ir.interfaces.controller!) !== "CI03T") return design;
  const { plus, minus, bias } = channelNets(part, channel);
  if (!plus || !minus || !bias || plus === minus || isGroundNet(plus) || built.powerNets.includes(plus) ||
      !biasConnected(built.parts, bias, plus, ir.facts.microphone?.biasOhm ?? 2200)) return design;
  if (built.parts.some(p => isImportedMic(p) || /^(Sensor_Audio:|Device:Microphone|Microphone:)/i.test(p.libId) ||
    (isBoardConnector(p) && (p.pins.some(pin => pin.net === plus || (!isGroundNet(minus) && pin.net === minus))
      || /mic|咪头|麦克风/i.test(p.value))))) return design;
  let i = 1;
  const refs = new Set(built.parts.map(p => p.ref));
  while (refs.has("J" + i)) i++;
  return { ...design, parts: [...design.parts, {
    ref: "J" + i, libId: "Connector_Generic:Conn_01x02", value: "MIC_2P", pins: { "1": plus, "2": minus },
  }] };
}

// Trace passive series links across signal boundaries. A pull-up, pull-down or power
// rail cannot serve as a path to an external signal pin. This is connectivity
// verification only, not a guarantee of signal quality at the requested baud rate.
export function signalPaths(built: BuiltDesign) {
  const dc = dcRails(built.parts,true);
  const rails = new Set(built.powerNets);
  for (const part of built.parts) for (const pin of part.pins) {
    if (isGroundNet(pin.net) || pin.type==="power_in" || pin.type==="power_out" || pin.name==="VBUS")
      rails.add(pin.net);
  }
  for (const rail of [...rails]) for (const net of dc(rail)) rails.add(net);
  const signal = (net: string) => !isGroundNet(net) && !rails.has(net) &&
    !/^(?:VCC|VDD|VBUS|VIN|VBAT|BAT[+]?|[+]?\d+(?:\.\d+)?V\d*)$/i.test(net);
  const links = new Map<string, Set<string>>();
  for (const p of built.parts) {
    if (p.libId !== "Device:R" || p.pins.length !== 2 || parseResistance(p.value) === null) continue;
    const [a, b] = p.pins.map(pin => pin.net);
    if (!signal(a) || !signal(b)) continue;
    for (const [from, to] of [[a, b], [b, a]]) {
      const adjacent = links.get(from) ?? new Set<string>();
      adjacent.add(to);
      links.set(from, adjacent);
    }
  }
  const groups = new Map<string, Set<string>>();
  return (net: string): ReadonlySet<string> => {
    if (!signal(net)) return new Set();
    const known = groups.get(net);
    if (known) return known;
    const group = new Set([net]);
    for (const current of group) {
      groups.set(current, group);
      for (const next of links.get(current) ?? []) group.add(next);
    }
    return group;
  };
}

export function inspectRequirement(ir: RequirementIR, built: BuiltDesign): string[] {
  const errors: string[] = [];
  const { board, programming, microphone } = ir.facts;
  if (board.layers && board.layers !== built.board.layers) errors.push("PCB 层数不符合需求");
  if ((board.maxWidthMm && built.board.width > board.maxWidthMm) ||
      (board.maxHeightMm && built.board.height > board.maxHeightMm)) errors.push("板框超过需求上限");
  const connectors = built.parts.filter(isBoardConnector);
  const nets = new Set(connectors.flatMap(p => p.pins.map(pin => pin.net.toUpperCase())));
  if (ir.domain === "low-voltage" && ((nets.has("L") && nets.has("N")) ||
      [...nets].some(n => /^(?:AC[_-]?[LN]|MAINS(?:[_-].*)?|(?:110|220|230)VAC|VAC[_-][LN])$/.test(n))))
    errors.push("低压设计出现疑似市电端子，请核对本板与外部功率板的边界");
  const part = controller(ir, built);
  const paths = signalPaths(built);
  const dedicated = ir.facts.dedicated;
  if (dedicated?.swd4P) {
    const stm = part?.libId === "MCU_ST_STM32F1:STM32F103C8Tx";
    const data = part?.pins.find(p => /\bSWDIO\b/i.test(p.name) || (stm && /^PA13\b/i.test(p.name)));
    const clock = part?.pins.find(p => /\bSWCLK\b/i.test(p.name) || (stm && /^PA14\b/i.test(p.name)));
    const supply = part?.pins.filter(p => /^VDD\d*$/i.test(p.name) && /^(?:\+?3V3|\+?3\.3V|VCC_3V3)$/i.test(p.net));
    const grounds = part?.pins.filter(p => /^(?:VSS\d*|GND)$/i.test(p.name) && isGroundNet(p.net));
    if (!data || !clock || paths(data.net).has(clock.net) || !connectors.some(c =>
        c.pins.length === 4 && c.pins.some(p => paths(data.net).has(p.net)) &&
        c.pins.some(p => paths(clock.net).has(p.net)) &&
        c.pins.some(p => supply?.some(v => v.net === p.net)) &&
        c.pins.some(p => grounds?.some(g => g.net === p.net))))
      errors.push("4P SWD 座须接主控 SWDIO、SWCLK、3V3 和 GND，请核对主控引脚与网络");
  }
  if (dedicated?.relayComNo) {
    const connected = built.parts.some(r => {
      if (!/relay|继电器/i.test(r.libId + " " + r.footprint)) return false;
      const com = r.pins.find(p => /^(COM|C|11)$/i.test(p.name));
      const no = r.pins.find(p => /^(NO|14)$/i.test(p.name));
      return com && no && com.net !== no.net && connectors.some(c =>
        c.pins.some(p => p.net === com.net) && c.pins.some(p => p.net === no.net));
    });
    if (!connected) errors.push("继电器 COM、NO 必须接到同一负载端子的两个不同引脚，请核对触点定义");
  }
  if (dedicated?.spiDisplay) {
    const wired = connectors.some(c => {
      const signals = c.pins.filter(p => part?.pins.some(q => paths(q.net).has(p.net)));
      return signals.some(a => /SCK|SCLK|SCL/i.test(a.net) &&
        signals.some(b => /MOSI|SDA|SDI/i.test(b.net) && !paths(a.net).has(b.net))) &&
        c.pins.some(p => isGroundNet(p.net));
    });
    if (!wired) errors.push("SPI 屏接口需引出主控的独立 SCK、MOSI 与 GND，请核对屏幕接口");
  }
  const output = ir.facts.controlOutput;
  if (output && !part && !ir.inventory) errors.push("控制输出未能定位唯一主控，无法核实引脚");
  if (output && part && !ir.inventory) {
    const pwmPins = resolveModuleProfile(ir.interfaces.controller!)?.pwmPins;
    const signals = part.pins.filter(p => {
      if (isGroundNet(p.net) || built.powerNets.includes(p.net)) return false;
      return (output.allowed.includes("PWM") && (pwmPins?.includes(p.number) || /PWM/i.test(p.name))) ||
        (output.allowed.includes("GPIO") && /^(?:P[A-Z]\d|GPIO)/i.test(p.name));
    });
    const reachable = new Set(signals.flatMap(s => [...paths(s.net)]));
    const terminals = connectors.filter(c => c.pins.some(p => reachable.has(p.net)));
    if (!terminals.length) {
      errors.push(part.ref + " 未按要求向控制端子引出 " + output.allowed.join("/"));
    } else if (output.ground) {
      const rails = dcRails(built.parts);
      const grounds = part.pins.filter(p => isGroundNet(p.name) && isGroundNet(p.net));
      const reference = (net: string) => grounds.length
        ? grounds.some(pin => rails(pin.net).has(net)) : isGroundNet(net);
      if (!terminals.some(c => c.pins.some(p => reference(p.net))))
        errors.push(terminals.map(c => c.ref).join("、") + " 控制端子缺少与 " + part.ref + " 连通的参考地");
    }
  }
  if (programming) {
    const access = built.parts.filter(p => isBoardConnector(p) || isTestPoint(p));
    const candidates = part ? [part] : built.parts.filter(p => !isBoardConnector(p) &&
      p.pins.some(pin => pin.number === programming.tx && /TX/i.test(pin.name)) &&
      p.pins.some(pin => pin.number === programming.rx && /RX/i.test(pin.name)));
    const exposed = candidates.some(c => {
      const tx = c.pins.find(p => p.number === programming.tx)?.net;
      const rx = c.pins.find(p => p.number === programming.rx)?.net;
      if (!tx || !rx) return false;
      const send = paths(tx), receive = paths(rx);
      if ([...send].some(net => receive.has(net))) return false;
      return [send, receive].every(path => access.some(p => p.pins.some(pin => path.has(pin.net))));
    });
    if (!exposed) errors.push((part?.ref ?? "主控") + " 烧录 TX/RX 必须分别引出到排针或测试点");
  }
  if (part && microphone?.channel && canonical(ir.interfaces.controller!) === "CI03T") {
    const { bias, plus, minus } = channelNets(part, microphone.channel);
    if (microphone.biasOhm && (!bias || !plus || !biasConnected(built.parts, bias, plus, microphone.biasOhm)))
      errors.push(part.ref + " 麦克风偏置网络未按要求连接 " + microphone.biasOhm + "Ω 电阻");
    if (ir.interfaces.microphone === "onboardECM" && (!plus || !minus || plus === minus ||
        !built.parts.some(p => isImportedMic(p) && p.pins.some(pin => pin.net === plus) && p.pins.some(pin => pin.net === minus))))
      errors.push(part.ref + " 板载 ECM 未接指定麦克风通道");
  }
  if (ir.interfaces.microphone === "digital" && !built.parts.some(p => p.libId.startsWith("Sensor_Audio:")))
    errors.push("缺少数字麦克风器件");
  return errors;
}
