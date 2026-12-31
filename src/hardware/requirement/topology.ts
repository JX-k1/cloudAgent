import { chargerPins, dcRails, CHARGE_LIMITS, parseResistance, TP4056, TPS61022 } from "../electricalGraph";
import { isGroundNet } from "../designDomain";
import { isBoardConnector } from "../connectors";
import { matchesController } from "../interfaceRequirements";
import type { BuiltDesign, BuiltDesignPart } from "../kicadDesignBuild";
import type { RequirementCheck as Check } from "../qualityTypes";
import type { Inventory } from "./inventory";
import type { RequirementIR } from "./ir";
import { boostStage, controllerCapability, powerDevice } from "./capabilities";

export type Binding = {
  source: Inventory["input"] | "regulated" | "output";
  part: BuiltDesignPart;
  net: string;
  voltage: number | null;
  protectedReturn?: string;
};
type Edge = { to:string; ref:string; voltage?:number; ground?:string };
const at = (p:BuiltDesignPart,n:string) => p.pins.find(x=>x.number===n)?.net;

// SLVSDX7D §6.5 and §8.2.2. The FB reference is 600 mV in PWM mode.
// Recognize only the 5 V application with a passive two-resistor divider.
function verified5VBoost(part: BuiltDesignPart, parts: BuiltDesignPart[]) {
  const fb = at(part,"4"), out = at(part,"3"), gnd = at(part,"1"), vin = at(part,"7");
  if (part.value !== "TPS61022" || !fb || !out || !gnd || !vin ||
      ![vin,gnd].includes(at(part,"6") ?? "") || new Set([fb,out,gnd,vin,at(part,"2")]).size !== 5) return false;
  const divider = parts.filter(p => p !== part && p.pins.some(x => x.net === fb));
  if (divider.length !== 2 || !divider.every(p => p.libId === "Device:R" && p.pins.length === 2)) return false;
  const ohms = (net:string) => parseResistance(divider.find(p => p.pins.some(x => x.net === net))?.value ?? "");
  const upper = ohms(out), lower = ohms(gnd);
  return !!upper && !!lower && Math.abs(0.6 * (1 + upper / lower) - 5) <= 0.05;
}

// Fuse/bead/0R nets share a node. Diodes and supported regulators are directed
// edges. A charging path can terminate at the cell but must never be traversed as
// a direct supply or reverse-isolation path. No path is inferred through a FET.
export function powerGraph(built:BuiltDesign) {
  const rails = dcRails(built.parts,true);
  const wires = dcRails(built.parts);
  const key = (net:string)=>[...rails(net)][0];
  const edges = new Map<string,Edge[]>();
  const reasons = new Map<string,string>();
  const chargers: {part:BuiltDesignPart; input:string; cell:string; ground:string}[] = [];
  const ground = (net:string)=>[...rails(net)].some(isGroundNet);
  for (const part of built.parts) {
    const device = powerDevice(part);
    const boost = device ? undefined : boostStage(part, built.parts);
    if (!device && !boost) continue;
    if (boost) {
      const input = at(part, boost.inputPin), output = boost.railNet, gnd = at(part, boost.groundPin);
      if (!input || ground(input) || ground(output) || key(input) === key(output) || !gnd || !ground(gnd)) {
        reasons.set(part.ref, "升压开关、外部二极管、输入或参考地接线未核实");
        continue;
      }
      const list = edges.get(key(input)) ?? [];
      list.push({ to: key(output), ref: part.ref, ground: gnd });
      edges.set(key(input), list);
      continue;
    }
    if (!device) continue;
    const input=at(part,device.input), output=at(part,device.output);
    const gnd=device.ground && at(part,device.ground);
    const enable=device.enable && at(part,device.enable);
    if (device.synchronousBoost) {
      // SW and VIN must be linked through an inductor, not shorted together.
      const sw = at(part,device.synchronousBoost.switchPin);
      const second = device.synchronousBoost.secondGround;
      const otherGround = second ? at(part,second) : gnd;
      if (!input || !sw || !gnd || !otherGround || !wires(gnd).has(otherGround) ||
          wires(input).has(sw) || !built.parts.some(l => l.libId === "Device:L" && l.pins.length === 2 &&
            l.pins.some(p => wires(input).has(p.net)) && l.pins.some(p => wires(sw).has(p.net)))) {
        reasons.set(part.ref,"同步升压器输入与 SW 间的电感或接地引脚未核实");
        continue;
      }
      if (part.libId === TPS61022 && !verified5VBoost(part, built.parts)) {
        reasons.set(part.ref,"TPS61022 的 MODE 接线或 5V 反馈分压未核实");
        continue;
      }
    }
    if (!input || !output || ground(input) || ground(output) || key(input)===key(output) ||
        (device.ground && (!gnd || !ground(gnd))) ||
        (device.enable && (!enable || key(enable)!==key(input)))) {
      if (device.kind!=="diode") reasons.set(part.ref,"输入、输出、参考地或使能接线未证实");
      continue;
    }
    if (device.kind==="charger") {
      if (part.libId === TP4056 && (part.value !== "TP4056-42-ESOP8" || at(part,"9") !== gnd || at(part,"1") !== gnd)) {
        reasons.set(part.ref,"TP4056 型号、散热焊盘或 TEMP 接线未核实");
        continue;
      }
      chargers.push({part,input,cell:output,ground:gnd!});
      continue;
    }
    const list = edges.get(key(input)) ?? [];
    list.push({to:key(output),ref:part.ref,voltage:part.libId === TPS61022 ? 5 : device.voltage,ground:gnd});
    edges.set(key(input),list);
  }
  function trace(start:string,end:string) {
    if (ground(start) || ground(end)) return;
    const queue = new Map<string,Edge[]>([[key(start),[]]]);
    for (const [node,trail] of queue) {
      if (node===key(end)) return trail;
      for (const step of edges.get(node) ?? []) {
        if (!queue.has(step.to)) queue.set(step.to,[...trail,step]);
      }
    }
  }
  return {trace, key, chargers, reasons, ground};
}

export function topologyChecks(ir:RequirementIR,built:BuiltDesign,bindings:Binding[]):Check[] {
  const inv=ir.inventory;
  if (!inv || ir.domain==="mains") return [];
  const graph=powerGraph(built);
  const checks:Check[]=[];
  const inputs=bindings.filter(b=>b.source!=="regulated" && b.source!=="output");
  const sharedGround=(source:Binding,n:string)=>
    source.protectedReturn ? graph.key(source.protectedReturn)===graph.key(n) :
    source.part.pins.some(p=>graph.ground(p.net) && graph.key(n)===graph.key(p.net));
  const supplyPath=(input:Binding,to:string)=>{
    const trail=graph.trace(input.net,to);
    return trail?.every(e=>!e.ground || sharedGround(input,e.ground)) ? trail : undefined;
  };
  const reasons=[...graph.reasons].map(([ref,reason])=>ref+" "+reason).join("、");
  const check=(id:string,status:Check["status"],refs:string[],detail:string)=>
    checks.push({id:"topology."+id,status,refs:[...new Set(refs)],detail});
  const pathRefs=(trail:Edge[])=>trail.map(e=>e.ref);
  for (const [i,a] of inputs.entries()) {
    if (graph.ground(a.net)) check("short."+i,"FAIL",[a.part.ref],a.net+" 与地短接");
    for (const [j,b] of inputs.entries()) {
      if (i===j || (a.source!=="battery" && b.source!=="battery")) continue;
      const trail=graph.trace(a.net,b.net);
      if (trail) check("backfeed."+i+"."+j,"FAIL",[a.part.ref,...pathRefs(trail),b.part.ref],
        a.net+" 到 "+b.net+" 存在绕过充电管理的直流路径");
    }
  }
  for (const b of bindings.filter(b=>b.source==="regulated" || b.source==="output")) {
    const trails=inputs.flatMap(input=>{
      const trail=supplyPath(input,b.net);
      return trail ? [{input,trail}] : [];
    });
    const matched=trails.find(({trail})=>trail.length && (b.source==="output" || trail.at(-1)?.ref===b.part.ref));
    const voltage=matched?.trail.at(-1)?.voltage;
    const bad=voltage!==undefined && b.voltage!==null && voltage!==b.voltage;
    check("rail."+b.part.ref+"."+b.net,bad?"FAIL":matched?"PASS":"UNKNOWN",
      matched?[matched.input.part.ref,...pathRefs(matched.trail),b.part.ref]:[b.part.ref],
      bad?b.net+" 与器件固定输出 "+voltage+"V 冲突":matched?matched.input.net+" → "+b.net:
        b.net+" 未追溯到独立输入 "+reasons);
  }

  const main = ir.interfaces.controller;
  const supplyRequests=(inv.powerPaths ?? []).filter(p=>p.to==="controller");
  const controllers=built.parts.filter(p=>!isBoardConnector(p) &&
    inv.controllers.some(c=>matchesController(p,c.model,c.match)));
  if (supplyRequests.length && (!main || controllers.filter(c=>matchesController(c,main,ir.interfaces.controllerMatch)).length!==1))
    check("owner","UNKNOWN",[],"多路供电无法定位唯一目标主控");
  for (const part of controllers) {
    const cap=controllerCapability(part.libId,part.value);
    const primary=main && matchesController(part,main,ir.interfaces.controllerMatch);
    const supply=cap?.supply ?? part.pins.filter(p=>p.type!=="power_out" &&
      ["VIN","VDD","VCC","VDDA","3V3"].includes(p.name.toUpperCase())).map(p=>p.number);
    const grounds=cap?.ground ?? part.pins.filter(p=>isGroundNet(p.name)).map(p=>p.number);
    const badPins=cap?.forbidden?.filter(n=>at(part,n)) ?? [];
    if (badPins.length) check("nc."+part.ref,"FAIL",[part.ref],"必须悬空的引脚已接线 "+badPins.join("、"));
    if (!supply.length) {
      check("supply."+part.ref,"UNKNOWN",[part.ref],"缺少主控供电脚证据");
      continue;
    }
    if (!grounds.length || grounds.some(n=>!at(part,n) || !graph.ground(at(part,n)!)))
      check("ground."+part.ref,grounds.length?"FAIL":"UNKNOWN",[part.ref],"主控接地引脚未全部接入参考地 "+grounds.join("、"));
    const requests=primary && supplyRequests.length ? supplyRequests.map(p=>p.source) : [undefined];
    for (const n of supply) {
      const net=at(part,n);
      const id="supply."+part.ref+"."+n;
      if (!net || graph.ground(net)) {
        check(id,"FAIL",[part.ref],"主控供电脚 "+n+" 悬空或接地");
        continue;
      }
      if (primary && ir.directBattery) {
        const cells = inputs.filter(b => b.source === "battery");
        const direct = cells.length === 1 && cells[0].net === net &&
          grounds.some(pin => sharedGround(cells[0], at(part,pin) ?? ""));
        check(id+".direct", direct ? "PASS" : cells.length ? "FAIL" : "UNKNOWN",
          [part.ref, ...cells.map(c=>c.part.ref)], direct ? "电池正极直连主控" :
          "电池正极必须直连 " + part.ref + "." + n + " 并共地，不能串联二极管或稳压器");
      }
      for (const source of requests) {
        const available=inputs.filter(b=>!source || b.source===source);
        const found=available.flatMap(input=>{
          const trail=supplyPath(input,net);
          return trail && grounds.some(pin=>sharedGround(input,at(part,pin) ?? "")) ? [{input,trail}] : [];
        })[0];
        check(id+"."+(source??"any"),found?"PASS":"UNKNOWN",
          found?[found.input.part.ref,...pathRefs(found.trail),part.ref]:[part.ref,...available.map(b=>b.part.ref)],
          found?found.input.net+" → "+part.ref+"."+n+" "+net+"，供电与参考地已连通":
            (source??"输入")+" 到 "+part.ref+"."+n+" 缺少已知供电路径或共地证据 "+reasons);
      }
    }
  }

  for (const [i,r] of (inv.powerPaths ?? []).entries()) {
    if (r.to!=="battery") continue;
    const id="charge."+i;
    const cells=inputs.filter(b=>b.source==="battery");
    const sources=inputs.filter(b=>b.source===r.source);
    const found=graph.chargers.flatMap(c=>sources.flatMap(s=>{
      const trail=supplyPath(s,c.input);
      const cell=cells.find(b=>graph.key(b.net)===graph.key(c.cell) && sharedGround(b,c.ground));
      return trail && cell && sharedGround(s,c.ground) ? [{c,s,cell,trail}] : [];
    }));
    if (found.length!==1) {
      check(id,"UNKNOWN",graph.chargers.map(c=>c.part.ref),r.source+" → 充电管理 → 电池路径缺失或不唯一 "+reasons);
      continue;
    }
    const {c,s,cell,trail}=found[0];
    const refs=[s.part.ref,...pathRefs(trail),c.part.ref,cell.part.ref];
    const pins = chargerPins(c.part.libId);
    const prog = pins && at(c.part,pins.prog);
    const connected=prog && built.parts.filter(p=>p!==c.part && p.pins.some(x=>graph.key(x.net)===graph.key(prog)));
    const resistor=connected && connected.length===1 && connected[0];
    const ohms=resistor && resistor.libId==="Device:R" && resistor.pins.length===2 &&
      resistor.pins.some(x=>graph.key(x.net)===graph.key(c.ground)) && parseResistance(resistor.value);
    if (!ohms || !resistor || !prog || graph.ground(prog) || [s.net,c.input,cell.net].some(n=>graph.key(n)===graph.key(prog))) {
      check(id,"UNKNOWN",refs,"无法核对充电电流设定电阻及回路");
      continue;
    }
    if (c.part.libId === TP4056) {
      // Do not apply MCP73831's programming law to the TP4056.
      check(id,"UNKNOWN",[...refs,resistor.ref],"TP4056 充电路径已连接，PROG 电阻 " + ohms + "Ω，须核实充电电流、温度保护和散热");
      if (r.chargeMa === undefined && ohms >= 1200 && ohms <= 10000)
        checks[checks.length-1].pendingVerification = "current";
      continue;
    }
    const ma=1000000/ohms;
    const ok=ma<=CHARGE_LIMITS.maxMa && (r.chargeMa===undefined || Math.abs(ma-r.chargeMa)<0.5);
    check(id,ok?"PASS":"FAIL",[...refs,resistor.ref],r.source+" → "+c.part.ref+" → "+cell.net+
      "，标称设定 "+Math.round(ma)+"mA"+(r.chargeMa?"，要求 "+r.chargeMa+"mA":"")+"，未验证实测电流");
  }
  return checks;
}
