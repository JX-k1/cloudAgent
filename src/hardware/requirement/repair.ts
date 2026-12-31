import { CHARGER, chargerPins, DW, DW_INPUT, parseResistance } from "../electricalGraph";
import { module3V3IsWired, resolveModuleProfile } from "../moduleProfiles";
import { isGroundNet } from "../designDomain";
import { matchesController } from "../interfaceRequirements";
import { buildDesignYaml, MAX_BUILT_PARTS, type BuiltDesign, type DesignJson, type DesignPartJson } from "../kicadDesignBuild";
import { inferVoltageFromNetName } from "../hardwareDesignRules";
import { lintDesign, parseCapacitance } from "../kicadElecLint";
import { readCandidate } from "../kicadPartSearch";
import { isBoardConnector } from "../connectors";
import { controllerCapability } from "./capabilities";
import { blockers, evaluateAcceptance, labelBatteryPort } from "./acceptance";
import type { RequirementIR } from "./ir";
import { modelKey } from "./inventory";
import { DUAL_FET, isProtectionFet, protectedCell } from "./protectedCell";
import { restoreMicConnector } from "./verify";

type Proposal = {purpose:string; nets:string[]; test?:boolean};

// Inspect the original model pin map before KiCad normalization removes one-ended
// nets. Only terminate signals already assigned to an unambiguous hardware role.
// Never choose an unused MCU pad, rewrite a connector or infer a power connection.
function terminations(ir:RequirementIR,design:DesignJson,parts:DesignPartJson[]):Proposal[] {
  const inv=ir.inventory;
  const target=ir.interfaces.controller;
  if (!inv || !target || inv.controllers.length!==1 || inv.controllers[0].quantity!==1) return [];
  const owners=parts.filter(p=>matchesController(p,target,ir.interfaces.controllerMatch));
  if (owners.length!==1) return [];
  const owner=owners[0];
  const id=String(owner.libId ?? owner.symbol);
  const cap=controllerCapability(id,owner.value);
  const symbol=readCandidate(id);
  if (!cap || !symbol || !owner.pins) return [];
  const pins=owner.pins as Record<string,string>;
  const used=new Map<string,number>();
  for (const p of parts) for (const n of Object.values(p.pins ?? {}) as string[]) used.set(n,(used.get(n)??0)+1);
  const rails=new Set(Array.isArray(design.power_nets) ? design.power_nets : []);
  for (const n of [...cap.supply,...cap.ground,...(cap.output?[cap.output]:[])]) rails.add(pins[n]);
  const nc=new Set(Array.isArray(owner.nc)?owner.nc.map(String):[]);
  const free=(n:string)=>{
    const net=pins[n];
    return typeof net==="string" && !!net && used.get(net)===1 && !nc.has(n) && !rails.has(net) &&
      !isGroundNet(net) && inferVoltageFromNetName(net)===null && !cap.forbidden?.includes(n);
  };
  const proposals:Proposal[]=[];
  const claimed=new Set<string>();
  const pair=(purpose:string,prefixes:string[])=>{
    const options=prefixes.map(prefix=>["+","-"].map(s=>symbol.pins.find(p=>p.name===prefix+s)?.number))
      .filter((ids):ids is string[]=>ids.every(n=>!!n && free(n)));
    if (options.length===1) proposals.push({purpose,nets:options[0].map(n=>pins[n])});
  };
  if (ir.interfaces.speaker2P || ir.interfaces.speakerOutput) pair("SPK",["SPK"]);
  if (ir.interfaces.microphone==="external2P" && !ir.facts.microphone?.biasOhm && id!=="ci03t:CI-03T")
    pair("MIC",ir.interfaces.channel?[ir.interfaces.channel]:["MIC","M1","M2"]);
  const program=ir.facts.programming;
  if (program) {
    const pair=[program.tx,program.rx];
    pair.forEach(n=>claimed.add(n));
    if (pair.every(free) && cap.routes.some(r=>r.type==="UART" && r.pins.every((n,i)=>n===pair[i])))
      proposals.push({purpose:"UART_PROG",nets:pair.map(n=>pins[n]),test:true});
  }
  const display=Object.values(ir.interfaces.display?.ports ?? {});
  for (const pin of symbol.pins) if (display.includes(pin.name)) claimed.add(pin.number);
  const grounds=new Set(cap.ground.map(n=>pins[n]).filter(n=>n && isGroundNet(n)));
  for (const port of inv.interfaces) {
    if (port.type==="PWM_OR_GPIO" || port.type==="GPIO" ||
        (port.owner && modelKey(port.owner)!==modelKey(inv.controllers[0].model)) ||
        (port.ground && grounds.size!==1)) continue;
    const eligible=cap.routes.filter(r=>r.type===port.type && r.pins.every(n=>!claimed.has(n) && free(n)));
    if (eligible.length!==1) continue;
    const nets=eligible[0].pins.map(n=>pins[n]);
    if (port.ground) nets.push([...grounds][0]);
    proposals.push({purpose:port.type,nets});
  }
  return proposals.filter(item=>!item.nets.some(n=>!isGroundNet(n) &&
    proposals.some(other=>other!==item && other.nets.includes(n))));
}

export function repairGeneratedDesign(ir:RequirementIR, original:DesignJson, notify:(line:string)=>void) {
  const design = repairConnections(ir, original, notify);
  if (!ir.inventory || ir.interfaces.ph2Ports?.length || !Array.isArray(design.parts)) return design;
  const parts = design.parts as DesignPartJson[];
  const mislabeled = (p:DesignPartJson) => p.symbol==="Connector_Generic:Conn_01x02" &&
    p.footprint==="Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical" &&
    /^PH2\.0-2P_(MIC\d*|SPK)$/i.test(String(p.value));
  if (!parts.some(mislabeled)) return design;
  notify("按实际 2.54 mm 排针封装校正音频端子 BOM 标注");
  return {...design, parts:parts.map(p=>mislabeled(p) ?
    {...p,value:String(p.value).replace(/^PH2\.0/i,"Header2.54")} : p)};
}

// The DW01A + DMG9926UDM low-side protector has a fixed reference topology.
// Models often select the ICs but omit the 100R/1k sensing passives or wire the
// DW pins straight to BAT+/GND. Rebuild only the canonical protection subcircuit
// so the rest of the board stays under the caller's existing guard checks.
function repairBatteryProtection(ir: RequirementIR, design: DesignJson, built: BuiltDesign,
  next: (prefix: string) => string): { design: DesignJson; messages: string[] } | undefined {
  if (!ir.batteryProtection && !built.parts.some(p => p.libId === DW)) return;
  if (built.errors.length || protectedCell(built)) return;
  const dws = built.parts.filter(p => p.libId === DW && p.value === "DW01A");
  const fets = built.parts.filter(isProtectionFet);
  const chargers = built.parts.filter(p => chargerPins(p.libId));
  if (dws.length !== 1 || fets.length > 1 || chargers.length !== 1) return;
  const dw = dws[0], charger = chargers[0];
  const dwOd = dw.pins.find(pin => pin.number === "1")?.net;
  const dwOc = dw.pins.find(pin => pin.number === "3")?.net;
  const discrete = built.parts.filter(p => p.libId === "Transistor_FET:AO3400A" && p.value === "AO3400A" &&
    p.pins.some(pin => pin.number === "1" && (pin.net === dwOd || pin.net === dwOc)));
  if (discrete.length >= 2) return;
  let fet = fets[0];
  let replacedFet = false;
  if (!fet) {
    const candidates = built.parts.filter(p => /^Transistor_FET:/.test(p.libId) && p.pins.length >= 4 &&
      ((dwOd && p.pins.some(pin => pin.net === dwOd)) || (dwOc && p.pins.some(pin => pin.net === dwOc))));
    if (candidates.length !== 1) return;
    fet = candidates[0];
    replacedFet = true;
  }
  const net = (p: BuiltDesign["parts"][number], number: string) =>
    p.pins.find(pin => pin.number === number)?.net;
  const pins = chargerPins(charger.libId)!;
  const positive = net(charger, pins.output), ground = net(charger, pins.ground);
  const negative = net(dw, "6");
  if (!positive || !ground || !negative || !isGroundNet(ground) || isGroundNet(negative) ||
      positive === negative) return;
  const port = built.parts.find(p => isBoardConnector(p) && p.pins.length === 2 &&
    p.pins.some(pin => pin.net === positive) && p.pins.some(pin => pin.net === negative));
  if (!port) return;
  const used = new Set(built.parts.flatMap(p => p.pins.map(pin => pin.net)));
  const fresh = (base: string) => {
    let i = 1, name = base;
    while (used.has(name)) name = base + "_" + ++i;
    used.add(name);
    return name;
  };
  // Keep existing private net names when they are already dedicated to the
  // protector so existing 100R/1k/cap parts can be reused. Only create fresh
  // names when the model wired a pin straight to a public rail or ground.
  const reserved = new Set([positive, ground, negative]);
  const pick = (candidate: string | undefined, base: string) => {
    if (candidate && !reserved.has(candidate) && !isGroundNet(candidate)) {
      reserved.add(candidate);
      return candidate;
    }
    const created = fresh(base);
    reserved.add(created);
    return created;
  };
  const od = pick(net(dw, "1"), "DW_OD");
  const oc = pick(net(dw, "3"), "DW_OC");
  const common = pick(net(fet, "2"), "BAT_FET_COM");
  const supply = pick(net(dw, "5"), "DW_VCC");
  const cs = pick(net(dw, "2"), "DW_CS");
  const privateNets = [negative, od, oc, common, supply, cs];
  // Reuse one 100nF decoupling cap that already returns to the cell negative;
  // other caps on that private net are ordinary BAT+ decoupling and stay on GND.
  const between = (part: BuiltDesign["parts"][number], a: string, b: string) =>
    part.pins.some(pin => pin.net === a) && part.pins.some(pin => pin.net === b);
  const caps = built.parts.filter(p => p.libId === "Device:C" && p.pins.length === 2 &&
    parseCapacitance(p.value) === 0.1);
  const bypass = caps.find(p => between(p,supply,negative)) ?? caps.find(p => between(p,positive,negative));
  const resistors = built.parts.filter(p => p.libId === "Device:R" && p.pins.length === 2);
  const inputMatches = resistors.filter(p => between(p, positive, supply));
  const senseMatches = resistors.filter(p => between(p, cs, ground));
  if (inputMatches.length > 1 || senseMatches.length > 1) return;
  const inputR = inputMatches[0], senseR = senseMatches[0];
  const inputOhms = inputR ? parseResistance(inputR.value) : null;
  const inputWrong = !!inputR && (!inputOhms || inputOhms < DW_INPUT.minOhm || inputOhms > DW_INPUT.maxOhm);
  const senseWrong = !!senseR && parseResistance(senseR.value) !== 1000;
  const additions: DesignPartJson[] = [];
  if (!bypass) {
    const ref = next("C");
    additions.push({ ref, libId: "Device:C", value: "100nF", pins: { "1": supply, "2": negative } });
  }
  const inputRef = inputR?.ref ?? next("R"), senseRef = senseR?.ref ?? next("R");
  if (!inputR) additions.push({ ref: inputRef, libId: "Device:R", value: "100R", pins: { "1": positive, "2": supply } });
  if (!senseR) additions.push({ ref: senseRef, libId: "Device:R", value: "1k", pins: { "1": cs, "2": ground } });
  const keep = new Set([dw.ref, fet.ref, port.ref, ...(bypass ? [bypass.ref] : []), inputRef, senseRef]);
  for (const part of built.parts) {
    if (keep.has(part.ref)) continue;
    const touching = part.pins.filter(pin => privateNets.includes(pin.net));
    if (!touching.length) continue;
    if (part.libId === "Device:C" && part.pins.length === 2 && between(part,positive,negative)) continue;
    return;
  }
  const rawParts = Array.isArray(design.parts) ? design.parts as DesignPartJson[] : [];
  const parts = rawParts.map(part => {
    const ref = String(part.ref);
    const pins = { ...(part.pins as Record<string, string> | undefined) };
    if (ref === dw.ref) {
      for (const n of ["1", "2", "3", "5", "6"]) delete pins[n];
      delete pins["4"];
      return { ...part, pins: { ...pins, "1": od, "2": cs, "3": oc, "5": supply, "6": negative },
        nc: [...new Set([...(Array.isArray(part.nc) ? part.nc.map(String) : []), "4"])] };
    }
    if (ref === fet.ref) {
      if (fet.libId !== DUAL_FET && !replacedFet) return part;
      return { ...part, libId: DUAL_FET, symbol: DUAL_FET, value: "DMG9926UDM",
        footprint: "Package_TO_SOT_SMD:SOT-23-6",
        pins: { "1": negative, "2": common, "3": ground, "4": oc, "5": common, "6": od }, nc: [] };
    }
    // The port already spans positive and negative. Preserve its actual polarity.
    if (bypass && ref === bypass.ref) {
      return { ...part, pins: { ...pins, "1": supply, "2": negative } };
    }
    if (ref === inputRef && inputWrong) return { ...part, value: "100R" };
    if (ref === senseRef && senseWrong) return { ...part, value: "1k" };
    if ((part.libId ?? part.symbol) === "Device:C" && Object.keys(pins).length === 2) {
      const keys = Object.keys(pins);
      if (keys.some(key => pins[key] === negative)) {
        const moved = keys.filter(key => pins[key] === negative);
        for (const key of moved) pins[key] = ground;
        return { ...part, pins };
      }
    }
    return part;
  });
  const powerNets = Array.isArray(design.power_nets)
    ? [...new Set([...(design.power_nets as string[]), supply])] : design.power_nets;
  const candidate: DesignJson = { ...design, power_nets: powerNets, parts: [...parts, ...additions] };
  if ((candidate.parts as unknown[]).length > MAX_BUILT_PARTS) return;
  const rebuilt = buildDesignYaml(candidate);
  if (rebuilt.errors.length || rebuilt.substitutions.length || !protectedCell(rebuilt)) return;
  return { design: candidate, messages: [
    "按标准低侧保护拓扑修正 " + dw.ref + "/" + fet.ref + " 与 " + port.ref +
      "，核对 100Ω/1k 采样电阻和 100nF 去耦（" + [inputRef, senseRef, bypass?.ref].filter(Boolean).join("、") + "）" +
      (replacedFet ? "，保护 MOSFET " + fet.ref + " 统一为 DMG9926UDM" : ""),
  ] };
}

function repairConnections(ir:RequirementIR, original:DesignJson, notify:(line:string)=>void) {
  if (!ir.inventory || ir.domain!=="low-voltage" || !Array.isArray(original.parts)) return original;
  let design=original;
  const parts=original.parts as DesignPartJson[];
  const refs=new Set(parts.map(p=>String(p.ref)));
  const added:DesignPartJson[]=[];
  const next=(prefix:string)=>{
    let i=1;
    while (refs.has(prefix+i)) i++;
    refs.add(prefix+i);
    return prefix+i;
  };
  for (const p of terminations(ir,original,parts)) {
    if (p.test) {
      for (const [i,net] of p.nets.entries()) added.push({ref:next("TP"),libId:"Connector:TestPoint",
        value:p.purpose+(i===0?"_TX":"_RX"),pins:{"1":net}});
    } else {
      added.push({ref:next("J"),libId:"Connector_Generic:Conn_01x"+String(p.nets.length).padStart(2,"0"),
        value:p.purpose+"_PORT",pins:Object.fromEntries(p.nets.map((n,i)=>[String(i+1),n]))});
    }
  }
  if (parts.length+added.length>48) return original;
  if (added.length) design={...design,parts:[...parts,...added]};
  let built=buildDesignYaml(design);
  if (built.errors.length || built.substitutions.length) return original;
  const messages:string[]=[];
  const protection = repairBatteryProtection(ir, design, built, next);
  if (protection) {
    design = protection.design;
    built = buildDesignYaml(design);
    messages.push(...protection.messages);
    if (built.errors.length || built.substitutions.length) return original;
  }
  if (added.length) messages.push("补齐已分配信号的接口 "+added.map(p=>p.ref+" "+p.value).join("、"));
  // The user explicitly allowed a socket instead of the speaker. An imported
  // part with unknown ratings is not evidence of a compliant on-board speaker.
  const spec = ir.interfaces;
  if (spec.speakerOutput && spec.controller && ir.inventory.controllers.length === 1 &&
      ir.inventory.controllers[0].quantity === 1 && Array.isArray(design.parts)) {
    const owners = built.parts.filter(p => matchesController(p, spec.controller!, spec.controllerMatch));
    const output = (name: string) => owners[0]?.pins.find(pin => pin.name === name)?.net;
    const plus = output("SPK+"), minus = output("SPK-");
    if (owners.length === 1 && plus && minus && plus !== minus &&
        [plus, minus].every(n => !isGroundNet(n) && !built.powerNets.includes(n) && built.nets[n]?.length === 2)) {
      const speaker = built.parts.find(p => /^LS\d+$/.test(p.ref) && /^huaqiu_/.test(p.libId) &&
        p.pins.length === 2 && !p.nc.length && p.pins.some(x => x.name === "+" && x.net === plus) &&
        p.pins.some(x => x.name === "-" && x.net === minus));
      if (speaker) {
        const ref = next("J");
        const socket = {ref, libId:"Connector_Generic:Conn_01x02", value:"SPK_2P", pins:{"1":plus,"2":minus}};
        design = {...design, parts:design.parts.map(p => p.ref === speaker.ref ? socket : p)};
        built = buildDesignYaml(design);
        messages.push(speaker.ref + " 喇叭额定参数未核实，按需求改用独立 2P 喇叭座 " + ref + "，保留 SPK± 接线");
      }
    }
  }
  const mic=restoreMicConnector(ir,built,design);
  if (mic!==design) {
    design=mic;
    built=buildDesignYaml(design);
    messages.push("已根据通道和偏置回路补齐 2P 咪头座");
  }
  if (ir.noIndicators && Array.isArray(design.parts)) {
    // Remove only an isolated VDD -> R -> LED -> STAT branch on generated designs.
    const chargers = built.parts.filter(p=>p.libId===CHARGER);
    const charger = chargers[0];
    const stat = charger?.pins.find(p=>p.number==="1")?.net;
    const input = charger?.pins.find(p=>p.number==="4")?.net;
    const endpoints = (n:string) => built.parts.flatMap(p=>p.pins.filter(x=>x.net===n).map(()=>p));
    if (chargers.length===1 && stat && input && stat!==input && endpoints(stat).length===2) {
      const led = endpoints(stat).find(p=>p.libId==="Device:LED" && p.pins.length===2 &&
        p.pins.some(x=>x.number==="1" && x.net===stat));
      const anode = led?.pins.find(p=>p.number==="2")?.net;
      const resistor = anode && endpoints(anode).find(p=>p.libId==="Device:R" &&
        p.pins.length===2 && p.pins.some(x=>x.net===input));
      if (led && anode && anode!==input && endpoints(anode).length===2 && resistor) {
        const kept = (design.parts as DesignPartJson[]).filter(p=>p.ref!==led.ref && p.ref!==resistor.ref);
        const withoutBranch = (nets: unknown) => Array.isArray(nets)
          ? nets.filter(n=>n!==stat && n!==anode) : nets;
        const classes = structuredClone(design.net_classes ?? {}) as Record<string,{nets?:unknown}>;
        for (const [key,group] of Object.entries(classes)) {
          if (!Array.isArray(group?.nets)) continue;
          group.nets = withoutBranch(group.nets);
          if (Array.isArray(group.nets) && !group.nets.length) delete classes[key];
        }
        design = {...design,net_classes:classes,power_nets:withoutBranch(design.power_nets),parts:kept.map(p=>{
          if (p.ref!==charger.ref) return p;
          const pins={...p.pins as Record<string,string>};
          delete pins["1"];
          return {...p,pins,nc:[...new Set([...(Array.isArray(p.nc)?p.nc:[]),"1"])]};
        })};
        built=buildDesignYaml(design);
        messages.push("按无指示灯要求移除专用充电灯支路 "+led.ref+"、"+resistor.ref+"，STAT 悬空");
      }
    }
  }
  const labeled=labelBatteryPort(ir,design,built);
  if (labeled!==design) {
    design=labeled;
    built=buildDesignYaml(design);
    messages.push("已按需求补充电池端子标称电压，实际电池规格仍需核对");
  }
  if (original===design || !Array.isArray(design.parts) || design.parts.length>MAX_BUILT_PARTS ||
      built.errors.length || built.substitutions.length) return original;
  const before=buildDesignYaml(original);
  if (!before.errors.length && added.length) {
    // A spare orphan net is not permission to add a second, unrequested port.
    for (const extra of added) {
      const value=String(extra.value);
      const index=ir.inventory.interfaces.findIndex(p=>p.type+"_PORT"===value);
      if (index<0) continue;
      const check="interface."+index;
      if (evaluateAcceptance(ir,before).checks.some(c=>c.id===check && c.status==="PASS")) return original;
    }
  }
  const profile=resolveModuleProfile(ir.interfaces.controller ?? "");
  const failures=(b:typeof built)=>[
    ...blockers(evaluateAcceptance(ir,b),ir),
    ...lintDesign(b,{domain:ir.domain,module3V3:module3V3IsWired(b,profile)}).filter(i=>i.severity==="error").map(i=>i.code+" "+i.message),
  ];
  const after=failures(built);
  if (before.errors.length) {
    if (after.length) return original;
  } else {
    const previous=new Set(failures(before));
    if (after.length>=previous.size || after.some(x=>!previous.has(x))) return original;
  }
  messages.forEach(notify);
  return design;
}
