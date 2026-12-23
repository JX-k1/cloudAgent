import { module3V3IsWired, resolveModuleProfile } from "../moduleProfiles";
import { isGroundNet } from "../designDomain";
import { matchesController } from "../interfaceRequirements";
import { buildDesignYaml, type DesignJson, type DesignPartJson } from "../kicadDesignBuild";
import { inferVoltageFromNetName } from "../hardwareDesignRules";
import { lintDesign } from "../kicadElecLint";
import { readCandidate } from "../kicadPartSearch";
import { controllerCapability } from "./capabilities";
import { blockers, evaluateAcceptance, labelBatteryPort } from "./acceptance";
import type { RequirementIR } from "./ir";
import { modelKey } from "./inventory";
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
  const cap=controllerCapability(id);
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
  if (ir.interfaces.speaker2P) pair("SPK",["SPK"]);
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
  if (added.length) messages.push("补齐已分配信号的接口 "+added.map(p=>p.ref+" "+p.value).join("、"));
  const mic=restoreMicConnector(ir,built,design);
  if (mic!==design) {
    design=mic;
    built=buildDesignYaml(design);
    messages.push("已根据通道和偏置回路补齐 2P 咪头座");
  }
  const labeled=labelBatteryPort(ir,design,built);
  if (labeled!==design) {
    design=labeled;
    built=buildDesignYaml(design);
    messages.push("已按需求补充电池端子标称电压，实际电池规格仍需核对");
  }
  if (original===design || !Array.isArray(design.parts) || design.parts.length>48 ||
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
    ...blockers(evaluateAcceptance(ir,b)),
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
