import { isBoardConnector } from "../connectors";
import { isGroundNet } from "../designDomain";
import { dcRails, parseResistance } from "../electricalGraph";
import { matchesController } from "../interfaceRequirements";
import type { BuiltDesign, BuiltDesignPart } from "../kicadDesignBuild";
import type { RequirementCheck } from "../qualityTypes";
import { controllerCapability } from "./capabilities";
import type { RequirementIR } from "./ir";
import type { Binding } from "./topology";
import { signalPaths } from "./verify";

// An external motor does not create a generic GPIO header requirement.
export function requiresPumpSwitch(source: string) {
  return /外接\s*5\s*V\s*(?:微型)?直流水泵[^。；;\n]*低边/i.test(source) &&
    /MOSFET/i.test(source) && /续流二极管/.test(source) &&
    !/(?:无需|不要|不接|可选|不含)[^。；;\n]{0,16}水泵/.test(source);
}

const net = (p: BuiltDesignPart, name: string) => p.pins.find(x => x.name === name)?.net;

// Trace both sides of the motor and the control path. Net labels and
// component values alone cannot establish flyback polarity or gate bias.
export function pumpCheck(ir: RequirementIR, built: BuiltDesign, bindings: Binding[]): RequirementCheck {
  const id = "pump.switch";
  const dc = dcRails(built.parts, true);
  const signals = signalPaths(built);
  const supply = bindings.filter(b => b.voltage === 5 && b.source !== "output");
  const controllers = built.parts.filter(p => ir.inventory?.controllers.some(c =>
    matchesController(p,c.model,c.match)));
  const switches = built.parts.filter(p => /^(?:Transistor_FET:AO3400A|(?:Device|Transistor_FET):Q_NMOS_.*)$/.test(p.libId));
  for (const fet of switches) {
    const gate = net(fet,"G"), drain = net(fet,"D"), ground = net(fet,"S");
    if (!gate || !drain || !ground || !isGroundNet(ground) || dc(drain).has(ground) ||
        !signals(gate).size || signals(gate).has(drain)) continue;
    const port = built.parts.find(p => isBoardConnector(p) && p.pins.length === 2 && !p.nc.length &&
      p.pins.some(x => x.net === drain) && p.pins.some(x =>
        x.net !== drain && supply.some(b => dc(b.net).has(x.net) && !dc(b.net).has(drain))));
    if (!port) continue;
    const positive = port.pins.find(x => x.net !== drain)!.net;
    const flyback = built.parts.find(p => /^(?:Diode:|Device:D(?:_|$))/.test(p.libId) &&
      net(p,"K") === positive && net(p,"A") === drain);
    const bias = built.parts.find(p => p.libId === "Device:R" && (parseResistance(p.value) ?? 0) > 0 &&
      p.pins.some(x => x.net === gate) && p.pins.some(x => x.net === ground));
    const driver = controllers.find(p => {
      const cap = controllerCapability(p.libId);
      return cap && p.pins.some(x => cap.ground.includes(x.number) && x.net === ground) &&
        p.pins.some(x => signals(gate).has(x.net) && cap.routes.some(r => r.type === "GPIO" && r.pins.includes(x.number)));
    });
    if (flyback && bias && driver) return {id,status:"PASS",refs:[port.ref,fet.ref,flyback.ref,bias.ref,driver.ref],
      detail:"已核对水泵低边开关、GPIO、栅极下拉和续流方向，电流与温升需另行核实"};
  }
  return {id,status:"UNKNOWN",refs:switches.map(p=>p.ref),
    detail:"需核实水泵两针端子接 5V 与 NMOS 漏极，续流二极管 K 接 5V、A 接漏极，源极共地，栅极接 GPIO 并下拉到地"};
}
