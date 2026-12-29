import { defaultMicSocket } from "./audioRequirements";
import { documentedMatch } from "./requirement/capabilities";
import { modelKey, wroomCode } from "./requirement/controllerModel";
import { isBoardConnector } from "./connectors";
import { dcRails } from "./electricalGraph";
import { speakerInterfaceFromText, extractTargetModule, micInterfaceFromText, wantsDigitalMic } from "./moduleProfiles";

type Part = {
  libId: string;
  ref: string;
  value?: string;
  footprint?: string;
  pins?: Array<{ net: string; name?: string; number?: string }>;
  nc?: string[];
};

// 限定到明确指定的语音模组，不能把串口对端、可选型号当成主控。
export function requiredVoiceModule(text: string): string | undefined {
  const target = extractTargetModule(text);
  const match = /(?:主控|核心)(?:芯片|模组|与集成)?\s*(?:[：:]\s*)?(?:采用|选用|使用|为|[：:])\s*(?:用户指定的\s*)?((?:CI|SU|JL)[- ]?\d+[A-Z]\d*)(?![A-Z0-9])/i;
  const prefix = match.exec("主控为" + target);
  const body = match.exec(text);
  const explicit = prefix ?? body;
  if (!explicit || /^\s*(?:或|任选|\/\s*(?:CI|SU|JL))/i.test(explicit.input.slice(explicit.index + explicit[0].length))) return;
  const canonical = (id: string) => {
    const name = id.toUpperCase().replace(/^(CI|SU|JL)[- ]?/, "$1-");
    // 与 targetChip.recommendedChip 的平台目录项对应。
    return name === "JL-17T" ? "JL-17T1" : name;
  };
  if (prefix && body && canonical(prefix[1]) !== canonical(body[1]))
    throw new Error("主控型号要求冲突：" + prefix[1] + " 与 " + body[1]);
  return canonical(explicit[1]);
}

type Selection = { libId?: unknown; symbol?: unknown; value?: unknown; footprint?: unknown };
type Signal = "SDA" | "SCL" | "CS" | "DC";
type Display = Readonly<{
  size: number;
  pitch?: number;
  spi: boolean;
  ports: Readonly<Partial<Record<Signal, string>>>;
  supply: "module3V3" | "3V3" | "unspecified";
}>;

export type InterfaceRequirements = Readonly<{
  version: 1;
  controller?: string;
  controllerMatch?: "exact" | "family";
  microphone: "external2P" | "onboardECM" | "digital" | "unspecified";
  channel?: "M1" | "M2";
  ph2Ports?: readonly ("microphone" | "speaker")[];
  speaker2P: boolean;
  speakerOutput?: boolean;
  uart4P: boolean;
  display?: Display;
}>;

function normalizePort(name: string) {
  return name.toUpperCase().replace(/^(P[A-Z])0+(\d+)$/, "$1$2");
}

function parseDisplay(text: string): Display | undefined {
  const header = /(\d{1,2})\s*P\s*(?:(\d+(?:\.\d+)?)\s*(?:mm)?)?\s*排母(?:[，,]\s*插接)?[^；;。\n，,]{0,55}(?:屏|显示|LCD|OLED|ST7789)/i;
  const section = text.split(/[。；;\n]/).find(line => header.test(line) && !/(?:不要|取消|无需|不装|不使用)[^，,]{0,12}排母/.test(line));
  const match = section?.match(header);
  if (!match || !section) return;
  const ports: Partial<Record<Signal, string>> = {};
  for (const m of section.matchAll(/(SDA|SCL|CS|DC)\s*[=＝:：]\s*(P[A-Z]\d+)\b/gi)) {
    const label = m[1].toUpperCase() as Signal;
    const pin = normalizePort(m[2]);
    if (ports[label] && ports[label] !== pin) throw new Error("屏幕引脚要求冲突：" + label + " 指定了多个端口");
    ports[label] = pin;
  }
  const assigned = Object.values(ports);
  if (new Set(assigned).size !== assigned.length) throw new Error("屏幕引脚要求冲突：多个信号占用同一端口");
  const power = /屏(?:幕|模组)?供电[^。；;，,\n]{0,20}(?:3V3|3\.3V)/i.exec(text)?.[0];
  return Object.freeze({
    size: Number(match[1]), pitch: match[2] ? Number(match[2]) : undefined,
    spi: /(?:四|4)线\s*SPI/i.test(section) || assigned.length === 4,
    ports: Object.freeze(ports),
    supply: !power ? "unspecified" : /模组/.test(power) ? "module3V3" : "3V3",
  });
}

export function parseInterfaceRequirements(text: string): InterfaceRequirements {
  const mode = micInterfaceFromText(text);
  const microphone = wantsDigitalMic(text) ? "digital" : (mode === "connector" || defaultMicSocket(text)) ? "external2P"
    : mode === "component" && /(?:板载|板上(?:安装|放置|焊接))[^。；;，,\n]{0,12}(?:咪头|麦克风|ECM)/i.test(text) ? "onboardECM" : "unspecified";
  const channel = /(?:咪头|麦克风)[^。；;，,\n]{0,18}(M[12])(?:±|\+\/-)/i.exec(text)?.[1].toUpperCase() as "M1" | "M2" | undefined;
  const controller = requiredVoiceModule(text);
  const speaker2P = !!controller && speakerInterfaceFromText(text) === "connector" &&
    /(?:喇叭|扬声器)[^。；;，,\n]{0,24}(?:SPK(?:±|\+\/-)|2P\s*(?:座子|端子|插座))/i.test(text);
  // 仅匹配明确指定 TX/RX/GND 加一个预留空脚的串口，不推断第四脚用途。
  const uart4P = text.split(/[；;。\n]/).some(line =>
    /(?:^|\D)4P[^；;。\n]{0,36}(?:串口|UART)[^；;。\n]{0,60}(?:预留空脚|空脚|悬空|NC\b)/i.test(line)
    && /TX[、/，,\s]+RX[、/，,\s]+GND/i.test(line));
  return Object.freeze({ version: 1, controller, microphone, channel, speaker2P, uart4P, display: parseDisplay(text) });
}

export function interfacePrompt(spec: InterfaceRequirements): string {
  if (!spec.controller && !spec.display && !spec.speaker2P && !spec.uart4P && spec.microphone === "unspecified") return "";
  return "接口约束（external2P 为外接咪头加板上 2P 咪头座，PCB 只放咪头座，正负端分别接目标通道，不额外放驻极体，speaker2P 为独立 SPK± 喇叭端子，uart4P 仅接 TX/RX/GND 且另留一脚悬空，display 为屏幕排母，ports 指定主控引脚，module3V3 要接模组输出）\n" + JSON.stringify(spec);
}

export function matchesController(p: Selection, id: string, match: "exact" | "family" = "exact") {
  const symbol = String(p.libId || p.symbol || "");
  if (wroomCode(id)) return (!p.footprint || p.footprint === symbol) && documentedMatch(symbol, p.value, id);
  if (documentedMatch(symbol, p.value, id)) return true;
  const actual = modelKey(symbol.split(":").pop() ?? "");
  return match === "family" ? actual.startsWith(modelKey(id)) : actual === modelKey(id);
}

type Input = string | InterfaceRequirements;
function resolve(input: Input) {
  return typeof input === "string" ? parseInterfaceRequirements(input) : input;
}

export function checkTargetModule(input: Input, selected: Selection[]): string[] {
  const {controller: id, controllerMatch} = resolve(input);
  if (!id || selected.some(p => matchesController(p, id, controllerMatch))) return [];
  return ["主控型号校验失败：需求指定 " + id + "，选型未包含该型号。请核对符号、封装和规格书，禁止用相似型号替代。"];
}

export function isMicNetName(net: string): boolean {
  return /(?:^|[_+-])MIC(?:\d|[_+-]|[PN]$|IN|$)|咪|^M\d*(?:[+-]|_?[PN])$/i.test(net.trim());
}

export function isMicLandingConnector(part: Part): boolean {
  const pins = part.pins ?? [];
  return isBoardConnector(part) && pins.length === 2 && !part.nc?.length &&
    !/01x(?!02\b)\d+/i.test(part.libId) &&
    pins[0].net !== pins[1].net && pins.some(p => isMicNetName(p.net)) &&
    pins.every(p => isMicNetName(p.net) || /GND/i.test(p.net));
}

export function isImportedMic(part: Part): boolean {
  return /^huaqiu_/i.test(part.libId) &&
    /GMI\d|electret|microphone|驻极体|咪头|\bECM/i.test(part.libId + " " + (part.value ?? ""));
}

const signals = {
  SDA: /MOSI|SDA|SDI|DIN/i, SCL: /SCK|SCL|CLK/i, CS: /CS|NSS/i, DC: /DC|D_C|RS\b/i,
};
const ground = /^(?:[ADP]?GND|VSS)(?:_|$)/i;
const rail = /3V3|3\.3V|VCC|VDD|5V/i;
type Pin = NonNullable<Part["pins"]>[number];

function displayIssue(p: Part, display: Display, endpoints: Pin[], rails: ReturnType<typeof dcRails>): string | undefined {
  const pins = p.pins ?? [];
  const has = (re: RegExp) => pins.some(pin => re.test(pin.net));
  if (!has(ground)) return "缺少地线";
  if (display.supply === "module3V3") {
    const supply = endpoints.find(pin => /^(?:3V3|3\.3V)$/i.test(pin.name ?? ""));
    if (!supply || !pins.some(pin => rails(supply.net).has(pin.net))) return "未接模组 3V3 输出";
  } else if (!has(display.supply === "3V3" ? /3V3|3\.3V/i : rail)) return "缺少要求的供电";
  if (!display.spi && !Object.keys(display.ports).length)
    return has(/SDA|MOSI|LCD|TFT|DISP|OLED/i) ? undefined : "缺少显示信号";
  const used = new Set<string>();
  for (const label of Object.keys(signals) as Signal[]) {
    const port = display.ports[label];
    if (!display.spi && !port) continue;
    const endpoint = port && endpoints.find(pin =>
      pin.name?.split(/[^A-Za-z0-9]+/).some(name => normalizePort(name) === port));
    const eligible = (net: string) => !used.has(net) && !ground.test(net) && !rail.test(net);
    const net = pins.find(({net}) => eligible(net) &&
      (port ? endpoint && endpoint.net === net &&
        (signals[label].test(net) || !Object.values(signals).some(re => re.test(net))) : signals[label].test(net)))?.net;
    if (!net) return label + (port ? " 未接指定引脚 " + port : " 信号缺失");
    used.add(net);
  }
}

function audioPair(p: Part, endpoints: Pin[], prefixes: string[], allowSpeaker = false): boolean {
  const speaker = allowSpeaker && /^Device:Speaker(?:_Small)?$/.test(p.libId);
  if ((!speaker && !isBoardConnector(p)) || p.pins?.length !== 2 || p.nc?.length) return false;
  const nets = new Set(p.pins.map(pin => pin.net));
  if (nets.size !== 2) return false;
  for (const prefix of prefixes) {
    const plus = endpoints.find(pin => pin.name?.toUpperCase() === prefix + "+");
    const minus = endpoints.find(pin => pin.name?.toUpperCase() === prefix + "-");
    if (plus && minus && plus.net !== minus.net && !ground.test(plus.net) && !rail.test(plus.net) &&
        !rail.test(minus.net) && (prefix !== "SPK" || !ground.test(minus.net)) &&
        nets.has(plus.net) && nets.has(minus.net)) return true;
  }
  return false;
}

function uartHeader(p: Part, pins: Pin[]): boolean {
  if (!isBoardConnector(p) || p.pins?.length !== 3 || p.nc?.length !== 1) return false;
  const nets = p.pins.map(pin => pin.net);
  if (!nets.some(net => ground.test(net)) || nets.some(net => rail.test(net)) || new Set(nets).size !== 3) return false;
  const signalNets = nets.filter(net => !ground.test(net));
  const roles = signalNets.map(net => pins.filter(pin => pin.net === net).map(pin => pin.name).join("/"));
  const tx = /TX(?:D|\d|\b|_)/i;
  const rx = /RX(?:D|\d|\b|_)/i;
  return (tx.test(roles[0]) && rx.test(roles[1])) || (rx.test(roles[0]) && tx.test(roles[1]));
}

export function inspectInterfaces(input: Input, parts: Part[]) {
  const spec = resolve(input);
  const errors = checkTargetModule(spec, parts);
  const controllers = parts.filter(p => spec.controller ? matchesController(p, spec.controller, spec.controllerMatch) : !isBoardConnector(p));
  const endpoints = controllers.flatMap(p => p.pins ?? []);
  const refs = controllers.map(p => p.ref).join("、");
  if (spec.uart4P && !parts.some(p => controllers.some(c => uartHeader(p, c.pins ?? []))))
    errors.push(refs + " 4P 串口必须接主控 TX、RX 和 GND，另留一个空脚，禁止引出电源");
  const speaker = parts.filter(p => controllers.some(c => audioPair(p, c.pins ?? [], ["SPK"])));
  const microphone: Part[] = [];
  if (spec.speakerOutput && !spec.speaker2P &&
      !parts.some(p => controllers.some(c => audioPair(p, c.pins ?? [], ["SPK"], true))))
    errors.push(refs + " 必须将 SPK+、SPK- 分别接到喇叭或独立 2P 喇叭座，不能悬空");
  if (spec.speaker2P && !speaker.length)
    errors.push(refs + " 缺少独立连接 SPK+ 和 SPK- 的 2P 喇叭座，不能用地线代替 SPK-");
  const onboard = parts.filter(p => isImportedMic(p) || /^(Sensor_Audio:|Device:Microphone|Microphone:)/i.test(p.libId));
  if (spec.microphone === "external2P") {
    const channels = spec.channel ? [spec.channel] : ["M1", "M2", "MIC"];
    microphone.push(...parts.filter(p => controllers.some(c => audioPair(p, c.pins ?? [], channels)) ||
      (!spec.controller && !spec.channel && isMicLandingConnector(p))));
    if (!microphone.length) errors.push((spec.controller ? refs : "") + " 缺少接入 " + (spec.channel ?? "MIC") + "± 的 2P 咪头座，核对两端网络");
    if (onboard.length) errors.push(onboard.map(p => p.ref).join("、") + " 需求指定外接咪头，不能额外安装板载麦克风");
  }
  if (spec.microphone === "onboardECM" && !onboard.some(p => isImportedMic(p) && p.pins?.length === 2))
    errors.push("缺少板载 2 脚驻极体 ECM 咪头");
  const display = spec.display;
  let header: Part | undefined;
  if (display) {
    const candidates = parts.filter(p => isBoardConnector(p) &&
      (p.pins?.length ?? 0) + (p.nc?.length ?? 0) === display.size);
    const issues: string[] = [];
    const rails = dcRails(parts);
    for (const p of candidates) {
      const issue = displayIssue(p, display, endpoints, rails);
      if (!issue) {
        if (header) errors.push(header.ref + "、" + p.ref + " 同时匹配屏幕接线，无法唯一确定排母");
        else header = p;
        continue;
      }
      issues.push(p.ref + " " + issue);
    }
    if (!header) errors.push(display.size + "P 屏幕排母校验失败：" + (issues.join("；") || "缺少对应针数的连接器"));
  }
  const audio = {speaker,microphone};
  for (const role of spec.ph2Ports ?? []) {
    if (audio[role].length !== 1) errors.push("无法唯一定位 PH2.0 端子 " + role);
  }
  return { errors, header, audio };
}

export function checkInterfaceRequirements(input: Input, parts: Part[]): string[] {
  return inspectInterfaces(input, parts).errors;
}
