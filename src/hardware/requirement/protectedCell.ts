import { isBoardConnector } from "../connectors";
import { isGroundNet } from "../designDomain";
import { chargerPins, DW, DW_INPUT, dcRails, parseResistance, TP4056 } from "../electricalGraph";
import type { BuiltDesign, BuiltDesignPart } from "../kicadDesignBuild";

export const DUAL_FET = "Transistor_FET:DMG9926UDM";
// Only recognize the imported FS8205 symbol with the verified common-drain pin
// order. This checks connectivity, not the current rating of the package.
export function isProtectionFet(p: BuiltDesignPart) {
  if (p.libId === DUAL_FET) return p.value === "DMG9926UDM" && p.footprint === "Package_TO_SOT_SMD:SOT-23-6";
  return p.libId === "huaqiu_FS8205:FS8205" && p.value === "FS8205" &&
    !!p.footprint?.startsWith("huaqiu_FS8205:") && p.pins.length === 6 &&
    ["S1","D12","S2","G2","D12","G1"].every((name,i) => p.pins.some(pin => pin.number === String(i+1) && pin.name === name));
}
const pin = (p: BuiltDesignPart, n: number | string) => p.pins.find(x => x.number === String(n))?.net;
export type ProtectedCell = {port: BuiltDesignPart; positive: string; systemGround: string; refs: string[]};

// DW01A-DS-13 p.5 and Diodes DS31770 p.1. Verify one specific low-side
// protector. Never union the cell negative with system ground in dcRails.
export function protectedCell({parts}: BuiltDesign): ProtectedCell | undefined {
  const unique = (id: string) => {
    const items = parts.filter(p => p.libId === id);
    return items.length === 1 ? items[0] : undefined;
  };
  const dw = unique(DW), fets = parts.filter(isProtectionFet), chargers = parts.filter(p => chargerPins(p.libId));
  if (fets.length > 1 || chargers.length !== 1) return;
  const fet = fets[0], charger = chargers[0], pins = chargerPins(charger.libId)!;
  if (fet && fet.libId !== DUAL_FET && charger.libId !== TP4056) return;
  if (!dw || !charger || dw.value !== "DW01A" ||
      dw.footprint !== "Package_TO_SOT_SMD:SOT-23-6" || pin(dw,4)) return;
  const positive = pin(charger,pins.output), systemGround = pin(charger,pins.ground), negative = pin(dw,6);
  const inputNet = pin(charger,pins.input);
  const od = pin(dw,1), cs = pin(dw,2), oc = pin(dw,3), supply = pin(dw,5);
  const discrete = parts.filter(p=>p.libId==="Transistor_FET:AO3400A" && p.value==="AO3400A" &&
    p.footprint==="Package_TO_SOT_SMD:SOT-23" && [od,oc].includes(pin(p,1)));
  const common = fet ? pin(fet,2) : discrete.length===2 && pin(discrete[0],3);
  const switches = fet ? [fet] : discrete;
  if (!positive || !systemGround || !negative || !od || !cs || !oc || !supply || !common ||
      !inputNet || !isGroundNet(systemGround)) return;
  const rails = dcRails(parts,true);
  const privateNets = [negative,od,cs,oc,supply,common];
  if (privateNets.some(n => isGroundNet(n) || rails(n).size !== 1) ||
      new Set([...privateNets,positive,systemGround,inputNet]).size !== 9) return;
  // The discharge FET source is on the cell side. Allow the two halves to swap together.
  if (fet) {
    if (pin(fet,5)!==common) return;
    const pair = (s:number,g:number,net:string,gate:string) => pin(fet,s) === net && pin(fet,g) === gate;
    if (!(pair(1,6,negative,od) && pair(3,4,systemGround,oc)) &&
        !(pair(3,4,negative,od) && pair(1,6,systemGround,oc))) return;
  } else {
    const side = (gate:string,source:string) => discrete.some(p=>pin(p,1)===gate &&
      pin(p,2)===source && pin(p,3)===common);
    if (!side(od,negative) || !side(oc,systemGround)) return;
  }
  const ports = parts.filter(p => isBoardConnector(p) && p.pins.some(x=>x.net===negative));
  const port = ports[0];
  if (ports.length !== 1 || port.pins.length !== 2 || port.nc.length ||
      !port.pins.some(x=>x.net===positive)) return;
  const between = (id:string,a:string,b:string) => parts.filter(p=>p.libId===id &&
    p.pins.length===2 && p.pins.some(x=>x.net===a) && p.pins.some(x=>x.net===b));
  const input = between("Device:R",positive,supply), sense = between("Device:R",cs,systemGround);
  const bypass = between("Device:C",supply,negative);
  if (input.length!==1 || sense.length!==1 || bypass.length!==1) return;
  const ohms = parseResistance(input[0].value);
  if (!ohms || ohms<DW_INPUT.minOhm || ohms>DW_INPUT.maxOhm || parseResistance(sense[0].value)!==1000) return;
  const verified = [port,dw,...switches,input[0],sense[0],bypass[0]];
  if (parts.some(p=>!verified.includes(p) && p.pins.some(x=>privateNets.includes(x.net)))) return;
  return {port,positive,systemGround,refs:verified.map(p=>p.ref)};
}
