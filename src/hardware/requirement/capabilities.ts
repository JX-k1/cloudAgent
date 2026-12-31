import type { Inventory } from "./inventory";
import type { BuiltDesignPart } from "../kicadDesignBuild";
import { chargerPins, dcRails, TP4056, TPS61022, TSR_2433, TSR_2433_LIMITS } from "../electricalGraph";
import { isGroundNet } from "../designDomain";
import { wroomCode } from "./controllerModel";

type Signal = Exclude<Inventory["interfaces"][number]["type"],"PWM_OR_GPIO">;
export type Route = Readonly<{
  type: Signal;
  channel: string;
  // Role order: TX/RX, SDA/SCL, SCK/MOSI/MISO, or one scalar pin.
  pins: string[];
}>;
type Controller = {
  symbol: string;
  models: string[];
  source: string;
  supply: string[];
  ground: string[];
  forbidden?: string[];
  output?: string;
  logic?: number;
  pwmChannels?: number;
  routes: Route[];
};

const pair = (type: Signal, channel: string, ...pins:string[]):Route => ({type,channel,pins});
const individual = (type:Signal, ...pins:string[]) => pins.map(p => pair(type,p,p));
const pwm = (channel:string, pin:string) => pair("PWM",channel,pin);
// LEDC can be routed through the GPIO matrix. Exclude boot straps, UART0
// and the pads reserved by octal PSRAM. Pin numbers here are module pads.
const s3Outputs = ["4","5","6","7","8","9","10","11","12","13","14","17","18","19","20","21","22",
  "23","24","25","31","32","33","34","35","38","39"];
const controllers: Controller[] = [
  {
    symbol:"ci03t:CI-03T",models:["CI-03T"],source:"docs/ci03t-module.md",
    supply:["1"],ground:["2","20"],output:"3",logic:3.3,
    routes:[
      pair("UART","1","14","15"),pair("UART","0","18","19"),
      pair("I2C","0","14","15"),pair("I2C","0","18","19"),
      pwm("3","16"),pwm("1","15"),pwm("0","14"),pwm("5","6"),pwm("0","7"),pwm("2","17"),
      ...individual("GPIO","5","6","7","14","15","16","17","18","19"), ...individual("ADC","7"),
    ],
  },
  {
    symbol:"su03t:SU-03T",models:["SU-03T"],source:"docs/su03t-module.md",
    supply:["1"],ground:["2","16"],output:"3",logic:3.3,
    routes:[
      ...[["5","6"],["7","10"],["14","15"]].flatMap(([a,b]) =>
        [pair("UART","1",a,b),pair("I2C","0",b,a)]),
      pair("SPI","0","12","11","13"),
      pwm("3","7"),pwm("3","11"),pwm("3","14"),pwm("4","10"),pwm("4","15"),
      ...individual("GPIO","5","6","7","10","11","12","13","14","15"),
      ...individual("ADC","5","6","11","12","13"),
    ],
  },
  {
    symbol:"jl17t:JL-17T1",models:["JL-17T1","JL-17T"],source:"docs/jl17t-module.md",
    supply:["2"],ground:["1","36"],forbidden:["3","17","18","19","31","32","33"],output:"35",
    routes:[
      pair("UART","0","30","29"),pair("UART","1","22","21"),pair("UART","2","5","4"),
      pair("SPI","1","5","4","6"),
      pair("I2C","0","9","10"),pair("I2C","0","21","22"),pair("I2C","0","27","28"),
      pwm("3","4"),pwm("2","6"),pwm("2","7"),pwm("5","8"),pwm("4","9"),
      pwm("1","10"),pwm("4","11"),pwm("1","27"),pwm("1","28"),pwm("2","34"),
      ...individual("ADC","4","5","10","11","12","21","22","25","27","28"),
      ...individual("GPIO","4","5","6","7","8","9","10","11","12","25","26","27","28","29","30","34"),
    ],
  },
  {
    symbol:"RF_Module:ESP32-S3-WROOM-1",models:["ESP32-S3-WROOM-1"],
    source:"https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf#page=11",
    supply:["2"],ground:["1","40","41"],logic:3.3,pwmChannels:8,
    // ADC1 only. Keep the strapping pin IO3 out of automatic assignments.
    routes:[pair("UART","0","37","36"),
      ...["39","38",null,"4","5","6","7","12","17","18"].flatMap((pin, ch) =>
        pin ? [pair("ADC","ADC1_CH" + ch,pin)] : []),
      ...individual("GPIO",...s3Outputs), ...individual("PWM",...s3Outputs)],
  },
  {
    // DS5319 table 5. Default AF assignments only, no implied remap.
    symbol:"MCU_ST_STM32F1:STM32F103C8Tx",models:["STM32F103C8T6"],
    source:"https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=28",
    supply:["9","24","36","48"],ground:["8","23","35","47"],
    routes:[
      pair("UART","1","30","31"),pair("UART","2","12","13"),pair("UART","3","21","22"),
      pair("I2C","1","43","42"),pair("I2C","2","22","21"),
      pair("SPI","1","15","17","16"),pair("SPI","2","26","28","27"),pair("CAN","1","33","32"),
      ...[["29","30","31","32"],["10","11","12","13"],["16","17","18","19"],["42","43","45","46"]]
        .flatMap((pins,timer)=>pins.map((n,ch)=>pwm("TIM"+(timer+1)+"_CH"+(ch+1),n))),
      ...individual("ADC","10","11","12","13","14","15","16","17","18","19"),
      ...individual("GPIO","2","3","4","10","11","12","13","14","15","16","17","18","19","20","21","22",
        "25","26","27","28","29","30","31","32","33","41","42","43","45","46"),
    ],
  },
];

const normalize = (s:string) => s.toUpperCase().replace(/[-_ ]/g,"");
const bySymbol = new Map(controllers.map(c => [c.symbol, c]));
const byModel = new Map(controllers.flatMap(c => c.models.map(m => [normalize(m),c] as const)));
export function controllerCapability(symbol:string, value?:unknown) {
  const cap = bySymbol.get(symbol);
  if (cap && symbol === "RF_Module:ESP32-S3-WROOM-1" && typeof value === "string" &&
      /R(?:8|16VA)$/.test(wroomCode(value) ?? "")) return {...cap,forbidden:["28","29","30"]};
  return cap;
}
export function modelCapability(model:string) {
  const code = wroomCode(model);
  return code?.startsWith("ESP32-S3-WROOM-1-") ? controllerCapability("RF_Module:ESP32-S3-WROOM-1",code)
    : byModel.get(normalize(model));
}

// A shared KiCad symbol identifies a package, not an ordering code. Require the
// exact part number in the BOM as well, never trust an arbitrary value alone.
export function documentedMatch(symbol:string, value:unknown, model:string) {
  const cap = modelCapability(model);
  const code = wroomCode(model);
  if (code) return cap?.symbol === symbol && typeof value === "string" && wroomCode(value) === code;
  return !!cap && cap.symbol === symbol &&
    (cap.models.some(m => normalize(m) === normalize(symbol.split(":")[1])) ||
      normalize(String(value ?? "")) === normalize(model));
}

export function capabilityPrompt(inv:Inventory):string {
  const entries = inv.controllers.flatMap(c => {
    const family = c.match === "family" && ["ESP32S3", "ESP32S3WROOM"].includes(normalize(c.model));
    const cap = modelCapability(family ? "ESP32-S3-WROOM-1" : c.model);
    if (!cap) return [];
    return [{symbol:cap.symbol,value:family ? cap.models[0] : c.model,supply:cap.supply,ground:cap.ground,NC:cap.forbidden,
      pwmChannels:cap.pwmChannels,
      output3V3:cap.output, routes:cap.routes.filter(r=>inv.interfaces.some(i=>
        i.type === r.type || (i.type === "PWM_OR_GPIO" && (r.type === "PWM" || r.type === "GPIO"))))}];
  });
  if (!entries.length) return "";
  const servo = entries.some(c=>c.symbol==="jl17t:JL-17T1") &&
    inv.interfaces.some(p=>p.type==="PWM" && /舵机|servo/i.test(p.evidence));
  return "已核对的主控引脚。使用所列符号，value 保留完整型号。每项 pins 顺序为 TX/RX、SDA/SCL、SCK/MOSI/MISO 或单脚，复用脚及同类型同 channel 不可重复分配为独立通道。" +
    (servo ? "固件若同时锁定 JL-17T1 的焊盘 6、7，保留 PWM2L、PWM2H 两条独立接线，各接对应的 3P 舵机座，不得换脚或合并。独立脉宽能力留待实测。" : "") +
    JSON.stringify(entries)+"\n";
}

export type PowerDevice = { input:string; output:string; ground?:string; enable?:string; voltage?:number;
  synchronousBoost?: { switchPin:string; secondGround?:string };
  kind:"regulator"|"charger"|"diode"; source:string };
const devices = new Map<string,PowerDevice>([
  ["Regulator_Switching:LTC3525-5",{input:"3",output:"4",ground:"2",enable:"1",voltage:5,
    kind:"regulator",synchronousBoost:{switchPin:"6",secondGround:"5"},
    source:"https://www.analog.com/media/en/technical-documentation/data-sheets/3525fc.pdf#page=8"}],
  [TSR_2433,{input:"1",output:"3",ground:"2",voltage:3.3,kind:"regulator",source:TSR_2433_LIMITS.source}],
  [TPS61022,{input:"7",output:"3",ground:"1",enable:"5",kind:"regulator",synchronousBoost:{switchPin:"2"},
    source:"https://www.ti.com/lit/ds/symlink/tps61022.pdf"}],
  ["Regulator_Linear:AP2112K-3.3",{input:"1",output:"5",enable:"3",ground:"2",voltage:3.3,kind:"regulator",source:"KiCad Regulator_Linear:AP2112K-3.3"}],
  ...["Device:D","Device:D_Schottky"].map(id => [id,{input:"2",output:"1",kind:"diode",source:"KiCad "+id}] as [string,PowerDevice]),
]);
export function powerDevice(part:BuiltDesignPart):PowerDevice | undefined {
  const charger = chargerPins(part.libId);
  if (charger) return {...charger,kind:"charger",source:part.libId,...(part.libId === TP4056 ? {enable:"8"} : {})};
  const exact = devices.get(part.libId);
  if (exact) return exact;
  if (!part.libId.startsWith("Regulator_")) return;
  // KiCad symbols spell these pins as VIN, V_{IN}, IN, ...
  const inputs = part.pins.filter(p => ["VIN","IN","VI"].includes(pinName(p)));
  const outputs = part.pins.filter(p => ["OUT","VO","VOUT","VREG"].includes(pinName(p)));
  const grounds = part.pins.filter(p => ["GND","VSS"].includes(pinName(p)));
  if (inputs.length === 1 && outputs.length === 1 && grounds.length === 1)
    return {input:inputs[0].number,output:outputs[0].number,ground:grounds[0].number,kind:"regulator",source:part.libId};
}

const pinName = (pin: BuiltDesignPart["pins"][number]) =>
  pin.name.toUpperCase().replace(/[_${}\s]/g, "");

// Switching boost regulators such as LM2731/LM27313 expose a switch node and
// rectify externally; they have no VOUT pin. Recognize that stage only when a
// real diode carries the switch net to a distinct non-ground rail.
export function boostStage(part: BuiltDesignPart, parts: BuiltDesignPart[]) {
  if (!part.libId.startsWith("Regulator_")) return;
  const inputs = part.pins.filter(p => ["VIN","IN","VI"].includes(pinName(p)));
  const grounds = part.pins.filter(p => ["GND","VSS"].includes(pinName(p)));
  const switches = part.pins.filter(p => ["SW","LX"].includes(pinName(p)) || p.type === "output");
  if (inputs.length !== 1 || grounds.length !== 1 || switches.length !== 1) return;
  const sw = switches[0];
  const group = dcRails(parts, true)(sw.net);
  for (const diode of parts) {
    if (diode === part || diode.pins.length !== 2 || !/^(?:Diode:|Device:D(?:_|$))/.test(diode.libId)) continue;
    const k = diode.pins.find(p => /^K$/i.test(p.name)), a = diode.pins.find(p => /^A$/i.test(p.name));
    if (!k || !a || k.net === a.net || !group.has(a.net) || group.has(k.net) || isGroundNet(k.net)) continue;
    return { inputPin: inputs[0].number, groundPin: grounds[0].number, railNet: k.net, diodeRef: diode.ref };
  }
}
