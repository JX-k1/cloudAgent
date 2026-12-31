import { controllerCapability, type Route } from "./capabilities";
import { isBoardConnector } from "../connectors";
import { isGroundNet } from "../designDomain";
import { inferVoltageFromNetName } from "../hardwareDesignRules";
import { dcRails, parseResistance } from "../electricalGraph";
import { inspectInterfaces, matchesController } from "../interfaceRequirements";
import { pinHasPort } from "../portNames";
import type { BuiltDesign, BuiltDesignPart, BuiltDesignPin } from "../kicadDesignBuild";
import { resolveModuleProfile } from "../moduleProfiles";
import type { RequirementCheck as Check } from "../qualityTypes";
import type { HardwareFacts } from "./ir";
import { modelKey, type Inventory } from "./inventory";
import { signalPaths } from "./verify";

type Port = Inventory["interfaces"][number];
type Group = ReadonlySet<string>;

const roles: Partial<Record<Port["type"], RegExp[]>> = {
  UART: [/TX/, /RX/], CAN: [/TX/, /RX/], SPI: [/SCK|SCLK/, /MOSI/, /MISO/], I2C: [/SDA/, /SCL/],
};

function roleOf(type: Port["type"], part: BuiltDesignPart, pin: BuiltDesignPin, pwm?: string[]) {
  const name = pin.name.toUpperCase();
  if (type === "PWM" || type === "PWM_OR_GPIO") {
    if (pwm ? pwm.includes(pin.number) : /PWM|TIM\d+_CH\d+/.test(name)) return 0;
    if (type === "PWM") return -1;
  }
  if (type === "GPIO" || type === "PWM_OR_GPIO") return /^(?:P[A-Z]\d|GPIO|IO\d)/.test(name) ? 0 : -1;
  if (type === "ADC" || type === "DAC") return name.includes(type) ? 0 : -1;
  if (type === "UART" && modelKey(part.libId.split(":").pop()!) === "CI03T") {
    if (pin.number === "14") return 0;
    if (pin.number === "15") return 1;
  }
  if (type === "CAN" && !name.includes("CAN")) return -1;
  if (type === "UART" && name.includes("CAN")) return -1;
  return roles[type]?.findIndex(re => re.test(name)) ?? -1;
}

// Recognize only the documented CI-03T UART1 level-shifter topology. Do not
// model arbitrary FETs or logic ICs as wires.
function convertedUart(part: BuiltDesignPart, header: BuiltDesignPart, built: BuiltDesign) {
  const net = (p: BuiltDesignPart, n: string) => p.pins.find(pin => pin.number === n)?.net;
  const tx = net(part,"14"), rx = net(part,"15"), gate = net(part,"3");
  if (!tx || !rx || !gate || new Set([tx, rx, gate]).size !== 3) return false;
  const rails = dcRails(built.parts);
  const resistor = (from: string, ohms: number, other: (net:string) => boolean) =>
    built.parts.some(p => p.libId === "Device:R" && parseResistance(p.value) === ohms && p.pins.length === 2 &&
      p.pins.some((pin,i) => pin.net === from && other(p.pins[1-i].net)));
  return built.parts.some(q => {
    if (q.libId !== "Transistor_FET:2N7002" || net(q,"1") !== gate || net(q,"2") !== tx) return false;
    const high = net(q,"3");
    if (!high || !header.pins.some(pin => pin.net === high)) return false;
    return resistor(high, 10000, n => [...rails(n)].some(r => inferVoltageFromNetName(r) === 5)) &&
      resistor(rx, 1000, n => n !== high && header.pins.some(pin => pin.net === n)) &&
      resistor(rx, 2000, isGroundNet);
  });
}


type Option = {
  groups: Group[];
  channel:string;
  pwmChannels?:number;
  refs:string[];
  translated:boolean;
  source:string;
  level?:number;
  half?: "2H" | "2L";
};

// Older symbols sometimes publish alternate functions directly. Keep that
// evidence separate from the documented package tables. Never infer from net labels.
function symbolRoutes(part:BuiltDesignPart, type:Port["type"]): Route[] {
  const width = roles[type]?.length ?? 1;
  const buses = new Map<string,string[][]>();
  const result:Route[] = [];
  const pwm = resolveModuleProfile(part.libId.split(":").pop()!)?.pwmPins;
  for (const pin of part.pins) {
    const role = roleOf(type,part,pin,pwm);
    if (role < 0 || pin.type === "no_connect") continue;
    if (width === 1) {
      const kind = type === "PWM_OR_GPIO" ? (roleOf("GPIO",part,pin) >= 0 ? "GPIO" : "PWM") : type;
      const hardware = kind === "PWM" ? /TIM\d+_CH\d+|PWM\d+/i.exec(pin.name)?.[0] : undefined;
      result.push({type:kind,channel:hardware?.toUpperCase() ?? pin.number,pins:[pin.number]});
      continue;
    }
    const bus = /(?:USART|UART|I2C|SPI|CAN)(\d+)/i.exec(pin.name)?.[1]
      ?? /(?:TXD?|RXD?|SCL|SDA)(\d+)/i.exec(pin.name)?.[1] ?? "";
    const pool = buses.get(bus) ?? Array.from({length:width},()=>[] as string[]);
    pool[role].push(pin.number);
    buses.set(bus,pool);
  }
  for (const [channel, pool] of buses) {
    if (pool.every(pins=>pins.length === 1) && type !== "PWM_OR_GPIO")
      result.push({type,channel,pins:pool.flat()});
  }
  return result;
}

export function verifyPorts(inv: Inventory, built: BuiltDesign, programming: HardwareFacts["programming"] = null,
    display?:HardwareFacts["display"], primary?: string): Check[] {
  const checks: Check[] = [];
  const targets = inv.controllers.map(c => ({ ...c, parts: built.parts.filter(p =>
    !isBoardConnector(p) && matchesController(p, c.model, c.match)) }));
  const assigned = new Set<string>();
  for (const [i, target] of targets.entries()) {
    const refs = target.parts.map(p => p.ref);
    const overlap = refs.some(r => assigned.has(r));
    refs.forEach(r => assigned.add(r));
    checks.push({ id: "controller." + i, refs, status: overlap ? "UNKNOWN" :
      refs.length === target.quantity ? "PASS" : "FAIL",
      detail: target.model + " 要求 " + target.quantity + "，匹配 " + refs.length + (overlap ? "，型号范围重叠" : "") });
  }
  const paths = signalPaths(built);
  const rails = dcRails(built.parts);
  const headers = built.parts.filter(isBoardConnector);
  const reserved = new Set<Group>();
  const occupied = new Set<string>();
  const main = primary ? targets.find(t=>modelKey(t.model)===modelKey(primary)) : targets[0];
  // Even without a user-assigned pin number, the display's signals are
  // occupied. A multiplexed SDA pad cannot also prove an external ADC input.
  if (display) {
    const { header } = inspectInterfaces({
      version:1, controller:primary, controllerMatch:main?.match, display,
      microphone:"unspecified", speaker2P:false, uart4P:false,
    }, built.parts);
    for (const pin of header?.pins ?? []) reserved.add(paths(pin.net));
  }
  for (const part of main?.parts ?? []) {
    for (const pin of part.pins) {
      if (pin.number===programming?.tx || pin.number===programming?.rx ||
          (display && Object.values(display.ports).some(port => port && pinHasPort(pin.name, port))))
        reserved.add(paths(pin.net));
    }
  }
  const demands = inv.interfaces.map((port,index) => {
    const owners = targets.filter(t => !port.owner || modelKey(t.model) === modelKey(port.owner)).flatMap(t=>t.parts);
    const ambiguous = !owners.length || (owners.length > 1 && !port.owner);
    const options:Option[] = [];
    let knownRole = false;
    let uncertain = ambiguous;
    for (const part of ambiguous ? [] : owners) {
      const capability = controllerCapability(part.libId);
      const routes = capability?.routes.filter(r=>r.type === port.type ||
        (port.type==="PWM_OR_GPIO" && (r.type==="GPIO" || r.type==="PWM"))) ?? symbolRoutes(part,port.type);
      knownRole ||= routes.length > 0 || (!capability && part.pins.some(p=>roleOf(port.type,part,p)>=0));
      const pin = (number:string)=>part.pins.find(p=>p.number===number);
      const grounds = part.pins.filter(p=>isGroundNet(p.name) && isGroundNet(p.net));
      for (const route of routes) {
        const pins = route.pins.map(pin).filter((p):p is BuiltDesignPin=>!!p);
        if (pins.length !== route.pins.length || pins.some(p=>p.type==="no_connect")) continue;
        if (pins.length===1 && ((port.direction==="out" && (pins[0].type==="input" || route.type==="ADC")) ||
            (port.direction==="in" && (pins[0].type==="output" || ["PWM","DAC"].includes(route.type))) ||
            (port.direction==="bidirectional" && (route.type!=="GPIO" || ["input","output"].includes(pins[0].type??""))))) continue;
        const groups = pins.map(p=>paths(p.net));
        if (groups.some(g=>!g.size || reserved.has(g)) || new Set(groups).size!==groups.length) continue;
        for (const header of headers) {
          if (port.ground && !header.pins.some(h=>grounds.some(g=>rails(g.net).has(h.net)))) continue;
          const direct = groups.every(g=>header.pins.some(p=>g.has(p.net)));
          const translated = !direct && part.libId==="ci03t:CI-03T" && route.type==="UART" && route.channel==="1" &&
            convertedUart(part,header,built);
          if (!direct && !translated) continue;
          const level = capability?.logic;
          if (port.voltage !== undefined && level !== port.voltage) {
            uncertain ||= level===undefined;
            continue;
          }
          options.push({groups, channel:part.ref+"."+route.type+"."+route.channel,refs:[part.ref,header.ref],
            ...(part.libId === "jl17t:JL-17T1" && route.type === "PWM" && route.channel === "2" &&
                ["6","7"].includes(route.pins[0]) && header.pins.length === 3 && /舵机|servo/i.test(port.evidence)
              ? {half:route.pins[0] === "6" ? "2L" as const : "2H" as const} : {}),
            pwmChannels:route.type==="PWM" ? capability?.pwmChannels : undefined,
            translated,source:capability?.source ?? part.libId,level});
          break;
        }
      }
    }
    return {port,index,options,knownRole,uncertain,ambiguous};
  });
  // Sparse domains first, then backtrack across all roles. Increasing option
  // indices avoid enumerating permutations of the same set of PWM channels.
  const ordered = [...demands].sort((a,b)=>
    (a.options.length-a.port.quantity)-(b.options.length-b.port.quantity));
  const chosen = demands.map(()=>[] as Option[]);
  let best = demands.map(()=>[] as Option[]);
  let score = 0, budget = 12000;
  const fits = (o:Option)=> !occupied.has(o.channel) && o.groups.every(g=>!reserved.has(g)) &&
    (!o.pwmChannels || [...occupied].filter(key=>key.startsWith(o.refs[0]+".PWM.")).length < o.pwmChannels);
  function search(i:number,start:number,used:number):boolean {
    if (--budget<0) return false;
    if (used>score) {
      score=used;
      best=chosen.map(list=>list.slice());
    }
    if (i===ordered.length) return true;
    const {options,port,index} = ordered[i];
    if (chosen[index].length===port.quantity) return search(i+1,0,used);
    for (let j=start;j<options.length && budget>0;j++) {
      const o=options[j];
      if (!fits(o)) continue;
      chosen[index].push(o);
      occupied.add(o.channel);
      o.groups.forEach(g=>reserved.add(g));
      if (search(i,j+1,used+1)) return true;
      o.groups.forEach(g=>reserved.delete(g));
      occupied.delete(o.channel);
      chosen[index].pop();
    }
    return false;
  }
  const complete=search(0,0,0);
  if (!complete) {
    // An impossible first demand must not make unrelated interfaces look absent.
    const reserve=(o:Option)=>{
      occupied.add(o.channel);
      o.groups.forEach(g=>reserved.add(g));
    };
    best.flat().forEach(reserve);
    for (const {port,index,options} of ordered) {
      for (const o of options) {
        if (best[index].length===port.quantity) break;
        if (fits(o)) {
          best[index].push(o);
          reserve(o);
        }
      }
    }
  }
  for (const {port,index,knownRole,uncertain,ambiguous,options} of demands) {
    const selection=best[index];
    const count=selection.length;
    // JL-17T1 has PWMCH2L and PWMCH2H on separate pads with a shared clock.
    // Two physical signal paths do not prove independent servo timing.
    if (count + 1 === port.quantity && port.type === "PWM" && !ambiguous && budget > 0) {
      const sibling = options.find(o => o.half && o.groups.every(g => !reserved.has(g)) &&
        selection.some(s => s.channel === o.channel && s.half && s.half !== o.half) &&
        selection.every(s => s.refs[1] !== o.refs[1]));
      if (sibling) {
        sibling.groups.forEach(g => reserved.add(g));
        checks.push({id:"interface."+index,refs:[...new Set([...selection,sibling].flatMap(o=>o.refs))],
          status:"UNKNOWN", pendingVerification:"pwmTiming",
          detail:`已核对 ${port.quantity} 路舵机接线，JL-17T1 焊盘 6/7 使用 PWM2L/2H，共用时基，须实测独立脉宽控制`});
        continue;
      }
    }
    const conflict=!complete && count<port.quantity;
    const unknown=conflict && (uncertain || !knownRole || budget<=0);
    const evidence=[...new Set(selection.map(o=>o.source))].join("、");
    checks.push({id:"interface."+index,refs:[...new Set(selection.flatMap(o=>o.refs))],
      status:unknown?"UNKNOWN":conflict?"FAIL":"PASS",
      detail:port.type+" 要求 "+port.quantity+" 路，核实 "+count+" 路"+
        (ambiguous?"，无法定位唯一主控":!knownRole?"，缺少引脚功能证据":"")+
        (conflict && budget<=0?"，分配搜索达到上限":conflict && options.length>=port.quantity?"，无法同时分配独立引脚或通道":"")+
        (port.voltage!==undefined?"，主控侧要求 "+port.voltage+"V":"")+
        (selection.some(o=>o.translated)?"，已识别 UART1 电平转换路径":"")+
        (count?"，"+selection.map(o=>o.channel+"→"+o.refs[1]).join("、")+"，依据 "+evidence:"")});
  }
  return checks;
}
