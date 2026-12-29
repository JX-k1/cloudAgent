import { controllerCapability } from "./requirement/capabilities";
import { isBoardConnector } from "./connectors";
import { requiresI2sAudioAmplifier } from "./audioRequirements";
// 需求约束在原理图层的确定性核对。
//
// 这些规则与具体板名无关，只读取「需求声称的电源/接地约束 + 结构化网表」：
//   - 两路独立输入不能被降级成一路公共 VCC；
//   - LDO 输出不能只接指示灯/阻容而没有实际负载；
//   - 明确要求单点共地时，不能悄悄用整片铺地当作已满足。

import { isStripDesign, stripSelectionErrors } from "./stripRequirements";
import type { BuiltDesign, BuiltDesignPart, DesignJson } from "./kicadDesignBuild";
import { nextPartRef, type LintIssue } from "./kicadElecLint";
import type { ModulePeripheralProfile } from "./moduleProfiles";
import { findRequirementConflicts } from "./requirementFeasibility";
import { readCandidate } from "./kicadPartSearch";
import { analyzeElectricalGraph, dcRails, parseResistance } from "./electricalGraph";
import { isGroundNet } from "./designDomain";

const SERVO_PWM_NET = /SERVO[A-Z0-9_]*PWM|PWM[A-Z0-9_]*SERVO/i;
const POWER_JACK = /(?:^|:)huaqiu_DC|(?:^|:)DC[-_]0\d|BarrelJack|PowerJack/i;
const NON_SOURCE_CONNECTOR = /Motor:|Audio:|Speaker|Microphone|Sensor|Relay|Motor_Servo/i;

/** 需求是否明确要求主控/模组尽量靠板边（这是布局约束，不是强制器件贴边封装）。 */
export function wantsPrimaryEdgePlacement(requirement: string): boolean {
  const text = String(requirement ?? "");
  return /(?:主控|主控芯片|模组|模块|核心板)[^。；;\n]{0,24}(?:尽量|优先|贴近|靠近|靠|移近|放到)[^。；;\n]{0,12}(?:板边|边缘)/i.test(text);
}

function canonical(value: string): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

function isGroundName(net: string): boolean {
  // 与电气 lint / 设计域共用同一套地网命名口径：除了 GND / PGND / GND_SERVO，
  // 也包含 LED_GND、SERVO_GND 这类后缀写法。只看前缀会漏掉已经拆好的功率地。
  return isGroundNet(net) || /^(?:EARTH|0V)$/i.test(net);
}

function isPowerLike(net: string): boolean {
  return isGroundName(net) || /^\+?\d+(?:\.\d+)?V\d*$|VCC|VDD|VBUS|VIN|VOUT|BAT/i.test(net);
}

/** 仅从网名推断明确写出的电压；推导不出就返回 null，不做猜测。 */
export function inferVoltageFromNetName(net: string): number | null {
  // Read a standalone rating before whitespace removal joins it to a description.
  const text = String(net ?? "").toUpperCase()
    .replace(/(\d)\s*V\s+(?=\S)/g, "$1V_")
    .replace(/\s+/g, "");
  const rating = /(?:^|[^0-9.])(\d+(?:\.\d+)?)V_/.exec(text);
  if (rating && +rating[1] > 0 && +rating[1] < 100) return +rating[1];
  if (/(?:^|[^0-9])(?:3V3|3\.3V|VCC3V3|VDD3V3|DVDD3V3)/.test(text)) return 3.3;
  if (/(?:^|[^0-9])(?:5V|5\.0V|VCC5|VDD5|VBUS)/.test(text)) return 5;
  if (/(?:^|[^0-9])(?:1V8|1\.8V)/.test(text)) return 1.8;
  const match = /(?:^|[^0-9])(\d+(?:\.\d+)?)V(?![A-Z0-9])/.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 && n < 100 ? n : null;
}

function modulePart(
  built: BuiltDesign,
  profile: ModulePeripheralProfile,
): BuiltDesignPart | undefined {
  const tokens = [...(profile.aliases ?? []), profile.name]
    .map(canonical)
    .filter((token) => token.length >= 4);
  if (!tokens.length) return undefined;
  return built.parts.find(part => tokens.includes(canonical(part.libId.split(":").pop() ?? "")));
}

function fixedSourceVoltage(part: BuiltDesignPart, pin: BuiltDesignPart["pins"][number]): number | null {
  if (part.libId === "Regulator_Linear:AP2112K-3.3" && pin.number === "5") return 3.3;
  if (pin.type === "power_out" && /^(?:3V3|3\.3V)$/.test(pin.name)) return 3.3;
  return null;
}

function moduleSupplyIssues(
  built: BuiltDesign,
  profile: ModulePeripheralProfile,
): LintIssue[] {
  const module = modulePart(built, profile);
  if (!module) return [];
  const rails = dcRails(built.parts);
  const issues: LintIssue[] = [];
  for (const supply of profile.powerInputs ?? []) {
    const pin = module.pins.find((candidate) => candidate.number === supply.pin);
    if (!pin?.net) {
      issues.push({ severity: "error", code: "MODULE_SUPPLY_MISSING", target: module.ref + "." + supply.pin,
        message: module.ref + "." + supply.pin + "（" + supply.name + "）未接电源" });
      continue;
    }
    const domain = rails(pin.net);
    const invalid = [...domain].find(net => {
      const v = inferVoltageFromNetName(net);
      return isGroundName(net) || (v !== null && (v < supply.minV - 0.001 || v > supply.maxV + 0.001));
    });
    // 固定输出器件的真实引脚优先于网名，例如稳压器输出经磁珠改名为 VCC。
    const source = built.parts.flatMap(part => part.pins.map(p => ({ part, p }))).find(({ part, p }) => {
      if (!domain.has(p.net)) return false;
      const v = fixedSourceVoltage(part, p);
      return v !== null && (v < supply.minV - 0.001 || v > supply.maxV + 0.001);
    });
    if (!invalid && !source) continue;
    const origin = source ? source.part.ref + "." + source.p.number : invalid!;
    const voltage = source ? fixedSourceVoltage(source.part, source.p)
      : isGroundName(invalid!) ? 0 : inferVoltageFromNetName(invalid!);
    issues.push({
      severity: "error",
      code: "MODULE_SUPPLY_VOLTAGE",
      target: `${module.ref}.${supply.pin}`,
      message: `${module.ref}.${supply.pin}（${supply.name}）接在 ${[...domain].join(" ↔ ")}（${origin} 约 ${voltage}V），超出 ${profile.name} 的允许范围 ${supply.minV}–${supply.maxV}V`,
    });
  }
  const limit = profile.output3V3;
  const output = limit && module.pins.find(pin => pin.number === limit.pin);
  if (limit && output) {
    const target = module.ref + "." + output.number;
    const domain = rails(output.net);
    const inputShort = profile.powerInputs?.some(input =>
      module.pins.some(p => p.number === input.pin && domain.has(p.net)));
    const external = built.parts.find(part => part.ref !== module.ref &&
      part.pins.some(p => domain.has(p.net) && (p.type === "power_out" ||
        (/^Connector:USB/.test(part.libId) && /^VBUS$/i.test(p.name)))));
    const wrongRail = [...domain].find(net => {
      const v = inferVoltageFromNetName(net);
      return isGroundName(net) || (v !== null && v !== 3.3);
    });
    if (inputShort || external || wrongRail) {
      const reason = inputShort ? "模组供电输入" : external ? external.ref + " 的电源输出" : wrongRail;
      issues.push({ severity: "error", code: "MODULE_OUTPUT_CONFLICT", target,
        message: target + " 3V3 输出经 " + [...domain].join(" ↔ ") + " 连到 " + reason + "，请核对电源隔离" });
    }
    // 只累加可由阻值确定的直流负载，未标定的外设不按零电流处理。
    let knownMa = 0;
    const loads: string[] = [];
    const unknown: string[] = [];
    for (const part of built.parts) {
      if (part.ref === module.ref || !part.pins.some(p => domain.has(p.net))) continue;
      const ohms = part.libId === "Device:R" ? parseResistance(part.value) : null;
      if (ohms && part.pins.length === 2 && part.pins.some(p => isGroundName(p.net))) {
        knownMa += 3300 / ohms;
        loads.push(part.ref);
      } else if (!isPassiveConsumer(part) && !part.pins.some(p => p.type === "power_out" && domain.has(p.net))) {
        unknown.push(part.ref);
      }
    }
    const budget = (limit.exclusive ? "<" : "≤") + limit.maxMa + "mA";
    if (knownMa > limit.maxMa || (limit.exclusive && knownMa >= limit.maxMa)) {
      issues.push({ severity: "error", code: "MODULE_OUTPUT_OVERLOAD", target,
        message: target + " 3V3 输出仅 " + loads.join("、") + " 的标称负载已达 " +
          knownMa.toFixed(2) + "mA，不满足 " + budget + "（" + limit.source + "）" });
    } else if (unknown.length) {
      issues.push({ severity: "warning", code: "MODULE_OUTPUT_UNVERIFIED", target,
        message: target + " 3V3 总负载要求 " + budget + "，已知电阻负载 " + knownMa.toFixed(2) +
          "mA，仍需核实 " + unknown.join("、") + " 的峰值电流" });
    }
  }
  return issues;
}

function isPassiveConsumer(part: BuiltDesignPart | undefined): boolean {
  if (!part) return false;
  if (/^(?:R|C|L|D|F|FB|TP|LED)\d+$/i.test(part.ref)) return true;
  return /^(?:Device:(?:R|C|L|D|D_|LED|FerriteBead|Polyfuse|Fuse)|Connector:TestPoint)/.test(part.libId);
}

function regulatorOutputs(built: BuiltDesign): LintIssue[] {
  const issues: LintIssue[] = [];
  const byRef = new Map(built.parts.map((part) => [part.ref, part]));
  for (const part of built.parts) {
    if (!/^Regulator_/.test(part.libId)) continue;
    for (const pin of part.pins) {
      const isOutput = pin.type === "power_out" || /^(?:V?OUT|VREG|VO|OUTPUT)$/i.test(pin.name.trim());
      if (!isOutput || !pin.net || isGroundName(pin.net)) continue;
      const others = (built.nets[pin.net] ?? []).filter((entry) => entry.ref !== part.ref);
      const meaningfulLoad = others.some((entry) => {
        const target = byRef.get(entry.ref);
        if (!target) return false;
        if (isPassiveConsumer(target)) return false;
        // A connector is a legitimate off-board load; a regulator feeding only another passive network is not.
        return true;
      });
      if (!meaningfulLoad) {
        issues.push({
          severity: "warning",
          code: "REGULATOR_OUTPUT_UNUSED",
          target: `${part.ref}.${pin.number}`,
          message: `稳压器 ${part.ref} 的输出 ${pin.net} 只接阻容/指示灯，没有给任何芯片、模组或对外端子供电`,
        });
      }
    }
  }
  return issues;
}

/** 同一输入经保护件、跳线拆出多个网名时仍然只有一个电源域。 */
function powerDomainGroups(built: BuiltDesign, powerNets: Set<string>): Map<string, string> {
  const rails = dcRails(built.parts, true);
  const groups = new Map<string, string>();
  for (const net of powerNets) {
    const [root] = rails(net);
    groups.set(net, root);
  }
  return groups;
}

function independentPowerInputIssues(
  built: BuiltDesign,
  requirement: string,
): LintIssue[] {
  const wantsIndependent = /(?:两路|2\s*路|双路)[^。；;\n]{0,20}(?:供电|电源|输入)|独立[^。；;\n]{0,8}(?:电源输入|供电输入)|互不[^。；;\n]{0,8}(?:取电|供电)|不互相取电/i.test(requirement);
  if (!wantsIndependent) return [];
  const powerNets = new Set<string>(built.powerNets.filter((net) => !isGroundName(net)));
  for (const [net, entries] of Object.entries(built.nets)) {
    if (isGroundName(net) || net.startsWith("unconnected-")) continue;
    if (!isPowerLike(net) && !entries.some((entry) => /VCC|VDD|VIN|VOUT|5V|3V3|VBUS/i.test(entry.pinName))) continue;
    powerNets.add(net);
  }
  const groups = powerDomainGroups(built, powerNets);
  const drivenByRegulator = new Set<string>();
  for (const part of built.parts) {
    if (/^Connector/.test(part.libId)) continue;
    for (const pin of part.pins) {
      if (pin.net && (pin.type === "power_out" || /^Regulator_/.test(part.libId) && /^(?:V?OUT|VREG|VO|OUTPUT)$/i.test(pin.name.trim()))) {
        drivenByRegulator.add(groups.get(pin.net) ?? pin.net);
      }
    }
  }
  const sourceRefs = new Map<string, string>();
  for (const part of built.parts) {
    if ((!isBoardConnector(part) && !POWER_JACK.test(part.libId)) || NON_SOURCE_CONNECTOR.test(part.libId) || NON_SOURCE_CONNECTOR.test(part.value)) continue;
    const powerPins = part.pins.filter((pin) => powerNets.has(pin.net));
    if (!powerPins.length) continue;
    if (powerPins.every((pin) => drivenByRegulator.has(groups.get(pin.net) ?? pin.net))) continue;
    const domain = groups.get(powerPins[0].net) ?? powerPins[0].net;
    sourceRefs.set(domain, [...(sourceRefs.get(domain) ? [sourceRefs.get(domain)!] : []), part.ref].join(","));
  }
  if (sourceRefs.size >= 2) return [];
  return [{
    severity: "error",
    code: "INDEPENDENT_POWER_INPUTS_MISSING",
    target: "POWER_INPUTS",
    message: `需求要求两路独立电源输入/互不取电，但原理图中只识别到 ${sourceRefs.size} 个独立供电源域` +
      `${sourceRefs.size ? `（${[...sourceRefs.values()].join("；")}）` : ""}；各路负载不能共用同一个稳压前 VCC`,
  }];
}

function stripTopologyIssues(parts: BuiltDesignPart[], text: string): LintIssue[] {
  if (!isStripDesign(text) || !/2\s*P\s*可插拔/i.test(text) || !/330\s*(?:Ω|欧|ohm)/i.test(text)) return [];
  const issues: LintIssue[] = [];
  const fail = (message: string) => issues.push({ severity: "error", code: "STRIP_TOPOLOGY", target: "LED", message });
  const nets = (p: BuiltDesignPart) => p.pins.map(pin => pin.net);
  const terminals = parts.filter(isPluggableTerminal);
  const input = terminals.find(p => p.pins.length === 2 && nets(p).some(isGroundName) &&
    terminals.some(out => out.pins.length === 3 && nets(p).every(n => nets(out).includes(n))));
  const power = input && nets(input).find(n => !isGroundName(n));
  const ground = input && nets(input).find(isGroundName);
  if (!power || !ground || (inferVoltageFromNetName(power) ?? 5) !== 5) {
    fail("灯带 2P 输入与 3P 输出须共享外部 5V 和灯带地");
    return issues;
  }
  const outputs = terminals.filter(p => p.pins.length === 3 && nets(p).includes(power) && nets(p).includes(ground));
  const data = outputs.flatMap(nets).filter(n => n !== power && n !== ground);
  const mcu = parts.find(p => /ESP32[-_ ]?S3/i.test(p.libId));
  const signals = new Set(mcu?.pins.filter(pin => !isPowerLike(pin.net)).map(pin => pin.net));
  const drivers = new Set<string>();
  for (const chip of parts.filter(p => /AHCT(?:1G)?125/i.test(p.libId))) {
    const channels = /1G125/i.test(chip.libId) ? [[2,4]] : [[2,3],[5,6],[9,8],[12,11]];
    const net = (number: number) => chip.pins.find(p => p.number === String(number))?.net;
    for (const [a, y] of channels) {
      const source = net(a), out = net(y);
      if (source && out && source !== out && signals.has(source)) drivers.add(out);
    }
  }
  const matched = parts.some(r => {
    if (r.libId !== "Device:R" || !/^330(?:[rΩ]|ohm)?$/i.test(r.value.trim()) || r.pins.length !== 2) return false;
    const [a,b] = nets(r);
    return a !== b && ((drivers.has(a) && data.includes(b)) || (drivers.has(b) && data.includes(a)));
  });
  if (!matched || data.some(n => drivers.has(n)) || (/1\s*路/.test(text) && data.length !== 1))
    fail("灯带数据须从 ESP32-S3 经同一 AHCT 通道和 330Ω 串阻到达 3P 端子");

  const usb = parts.filter(isUsbConnector);
  if (/不得由.*USB|禁止.*USB.*取电/i.test(text)) {
    const reachable = new Set(usb.flatMap(p => p.pins.filter(pin =>
      /VBUS/i.test(pin.name) || /^[AB](4|9)$/.test(pin.number)).map(pin => pin.net)));
    for (let size = -1; size !== reachable.size;) {
      size = reachable.size;
      for (const p of parts) {
        if (p.pins.length !== 2 || !/^(?:Device:(?:Fuse|Polyfuse|FerriteBead|L|D(?:_Schottky)?|R)|.*NetTie.*)$/.test(p.libId)) continue;
        if (nets(p).some(n => reachable.has(n))) nets(p).forEach(n => reachable.add(n));
      }
    }
    if (reachable.has(power)) fail("USB VBUS 存在向灯带电源供电的路径");
  }
  if (/单点共地/.test(text)) {
    const logic = usb.flatMap(nets).find(isGroundName);
    const links = parts.filter(p => (p.libId.includes("NetTie") ||
      (p.libId === "Device:R" && /^0(?:\.0+)?(?:r|Ω|ohm)?$/i.test(p.value.trim()))) &&
      nets(p).includes(ground) && logic && nets(p).includes(logic));
    if (!logic || logic === ground || links.length !== 1)
      fail("灯带地与 USB 逻辑地须分网并由唯一的 0Ω 或 NetTie 汇接");
  }
  return issues;
}

function singlePointGroundIssues(built: BuiltDesign, requirement: string): LintIssue[] {
  const wantsSinglePoint = /(?:单点|星形|星型|一点)[^。；;\n]{0,8}(?:共地|接地)|单点共地/i.test(requirement);
  if (!wantsSinglePoint) return [];
  const plane = /^\s*ground_plane:\s*["']?([^\s"']+)/m.exec(built.yaml)?.[1] ?? "";
  const groundNets = [...new Set(built.parts.flatMap((part) => part.pins.map((pin) => pin.net)))].filter(isGroundName);
  if (!plane || groundNets.length > 1) return [];
  return [{
    severity: "error",
    code: "GROUND_TOPOLOGY_NOT_SINGLE_POINT",
    target: "GND",
    message: `需求要求单点共地，但当前原理图只有同一个 ${plane || "GND"} 网络并启用整板地平面铺铜；这会形成分布回流，需拆分功率地/逻辑地并用明确的单点汇接（网蒂或 0Ω）后再生成`,
  }];
}

/** 对外连接器是否明确要求可插拔接线端子（区别于螺钉端子/排针） */
function wantsPluggableTerminals(requirement: string): boolean {
  return /(?:可插拔|插拔式|拔插式)[^。；;\n]{0,10}(?:端子|接线)|(?:pluggable|plug[\s_-]?in)[^.;\n]{0,24}terminal/i.test(
    String(requirement ?? ""),
  );
}

function isConnectorLike(part: BuiltDesignPart): boolean {
  return isBoardConnector(part) || /^Motor:Motor_Servo$/i.test(part.libId);
}

/** USB Type-C 是需求单列的烧录/供电口，不属于「可插拔接线端子」的检查范围 */
function isUsbConnector(part: BuiltDesignPart): boolean {
  return /USB|Type[_-]?C/i.test(`${part.libId} ${part.footprint ?? ""}`);
}

/**
 * 只认真正的可插拔板端针座：
 *   - 自建库 Connector_Pluggable:*（Phoenix MCV 1.5 3.5mm 官方封装）；
 *   - 官方 KiCad 的 Phoenix MC / GMSTB / MSTB 板端针座封装；
 *   - 型号本身明确是 KF2EDGV/KF2EDGR 等可插拔系列。
 * 螺钉端子、2.54mm 排针、JST 线对板座都不算。
 */
function isPluggableTerminal(part: BuiltDesignPart): boolean {
  const libId = String(part.libId ?? "");
  const footprint = String(part.footprint ?? "");
  return (
    /^Connector_Pluggable:/i.test(libId) ||
    /^Connector_Phoenix_(?:MC|GMSTB|MSTB)/i.test(footprint) ||
    /(?:KF2EDG[VR]|KF2EDGK|PhoenixContact_(?:MCV?|GMSTB|MSTB))/i.test(`${libId} ${footprint}`)
  );
}

function pluggableTerminalIssues(built: BuiltDesign, requirement: string): LintIssue[] {
  if (!wantsPluggableTerminals(requirement)) return [];
  const issues: LintIssue[] = [];
  for (const part of built.parts) {
    if (!isConnectorLike(part) || isUsbConnector(part) || isPluggableTerminal(part)) continue;
    const pins = part.pins.length;
    const suggestion =
      pins >= 2 && pins <= 9
        ? `本机已有 Connector_Pluggable:Pluggable_Terminal_01x${String(pins).padStart(2, "0")}（Phoenix MCV 1.5 3.5mm 板端针座，官方封装）`
        : "请用 search_parts(\"pluggable terminal block\") 找到真实的可插拔接线端子";
    issues.push({
      severity: "error",
      code: "PLUGGABLE_TERMINAL_REQUIRED",
      target: part.ref,
      message:
        `${part.ref} 使用的是 ${part.libId}${part.footprint ? `（${part.footprint}）` : ""}，不是可插拔接线端子；` +
        `需求要求对外连接采用可插拔端子。${suggestion}，不得用螺钉端子或排针代替。`,
    });
  }
  return issues;
}

function symbolNameOf(part: BuiltDesignPart): string {
  const libId = String(part.libId ?? "");
  return libId.slice(libId.lastIndexOf(":") + 1);
}

/**
 * 需求点名 74AHCT1G125/74AHCT125（TTL 输入门限）时，核对实际符号身份。
 * 网络库里存在「料号写 AHCT、EDA 符号却是 74VHC」的错配，且模型自填的 value 可能
 * 仍是 74AHCT1G125；这里只认符号名，不认 value/库名，避免把 VHC 错件放行。
 */
function ahctLevelShifterIssues(built: BuiltDesign, requirement: string): LintIssue[] {
  if (!/AHCT/i.test(String(requirement ?? ""))) return [];
  const actualAhct = built.parts.filter((part) => /AHCT/i.test(symbolNameOf(part)));
  const mismatched = built.parts.filter((part) => {
    if (/AHCT/i.test(symbolNameOf(part))) return false;
    const libraryName = String(part.libId ?? "").split(":")[0] ?? "";
    return /AHCT/i.test(String(part.value ?? "")) || /AHCT/i.test(libraryName);
  });
  const issues: LintIssue[] = mismatched.map((part) => ({
    severity: "error",
    code: "LEVEL_SHIFTER_FAMILY_MISMATCH",
    target: part.ref,
    message:
      `${part.ref} 的 value/库名标成 74AHCT，但实际符号是 ${symbolNameOf(part)}（${part.libId}）；` +
      "它不是 AHCT/TTL 输入门限器件，3.3V→5V 的高电平不保证被识别。请改用本机官方符号 " +
      "74xGxx:74AHCT1G125（SOT-23-5）或 74xx:74AHCT125（SOIC-14），并按真实引脚表重新接线。",
  }));
  if (!actualAhct.length && !mismatched.length) {
    const actual = built.parts
      .filter((part) => /(?:74|SN74|NLV|MC74).*(?:125|126)|level.?shift/i.test(`${part.libId} ${part.value}`))
      .map((part) => `${part.ref}=${symbolNameOf(part)}`)
      .join("、");
    issues.push({
      severity: "error",
      code: "LEVEL_SHIFTER_AHCT_MISSING",
      target: "LEVEL_SHIFTER",
      message:
        "需求要求 74AHCT 类 TTL 门限电平转换，但设计中没有实际符号为 AHCT 的器件" +
        `${actual ? `（当前：${actual}）` : ""}。请使用 74xGxx:74AHCT1G125 或 74xx:74AHCT125。`,
    });
  }
  return issues;
}

function pwmPinIssues(
  built: BuiltDesign,
  profile: ModulePeripheralProfile | null | undefined,
): LintIssue[] {
  const pins = profile?.pwmPins ?? [];
  if (!profile || !pins.length) return [];
  const module = modulePart(built, profile);
  if (!module) return [];
  const allowed = new Set(pins);
  return module.pins
    .filter((pin) => SERVO_PWM_NET.test(pin.net) && !allowed.has(pin.number))
    .map((pin) => ({
      severity: "error" as const,
      code: "MODULE_PWM_PIN_UNSUPPORTED",
      target: `${module.ref}.${pin.number}`,
      message: `${module.ref}.${pin.number}（${pin.name}）没有在 ${profile.name} 的已核实 PWM 引脚中，不能直接作为舵机 PWM；可用引脚：${pins.join("、")}`,
    }));
}

type I2sAmpRolePin = { role: "DIN" | "BCLK" | "LRCLK"; number: string; name: string };

/** 依据真实符号引脚名识别 I2S 音频接口，不凭器件型号或封装猜。 */
function i2sAmpRolePins(part: BuiltDesignPart): I2sAmpRolePin[] {
  const candidate = readCandidate(part.libId);
  const all = candidate?.pins ?? part.pins;
  const roles: I2sAmpRolePin[] = [];
  const pick = (role: I2sAmpRolePin["role"], names: RegExp) => {
    const pin = all.find((item) => names.test(canonical(item.name)));
    if (pin) roles.push({ role, number: pin.number, name: pin.name });
  };
  pick("DIN", /^(?:DIN|SDIN|DATAIN|AUDIOIN|SDATA)$/);
  pick("BCLK", /^(?:BCLK|SCLK|SCK|BITCLK)$/);
  pick("LRCLK", /^(?:LRCLK|LRCK|WCLK|WS)$/);
  return roles;
}

function i2sAmplifierIssues(built: BuiltDesign, requirement: string): LintIssue[] {
  if (!requiresI2sAudioAmplifier(requirement)) return [];
  const amplifiers = built.parts.filter((part) => /^(?:Audio|Amplifier_Audio):/.test(part.libId));
  if (!amplifiers.length) {
    return [{
      severity: "error",
      code: "AUDIO_AMP_MISSING",
      target: "AUDIO_AMP",
      message: "需求要求 I2S 数字功放，但没有找到功放器件；本机真实可用 Audio:MAX98357A（DIN/BCLK/LRCLK 为数字音频输入）",
    }];
  }
  const issues: LintIssue[] = [];
  let i2sCapable = false;
  for (const part of amplifiers) {
    const roles = i2sAmpRolePins(part);
    if (roles.length < 3) {
      const analogInput = part.pins.find((pin) => /^(?:IN|INP|IN\+|INPUT|AIN)$/i.test(pin.name));
      issues.push({
        severity: "error",
        code: "AUDIO_AMP_INTERFACE_MISMATCH",
        target: `${part.ref}.${analogInput?.number ?? "1"}`,
        message: `需求明确要求 I2S 数字功放，但 ${part.ref}（${part.libId}）没有 DIN/BCLK/LRCLK 数字接口` +
          `${analogInput ? `，其 ${analogInput.name} 是模拟输入并接在 ${analogInput.net}` : ""}；` +
          "这只是模拟输入 Class-D 功放，不能当作 I2S 功放。应选本机真实器件 Audio:MAX98357A 并由 ESP32-S3 的 I2S 数据/时钟驱动，保留扬声器两端输出与端子",
      });
      continue;
    }
    i2sCapable = true;
    for (const role of roles) {
      const connected = part.pins.find((pin) => pin.number === role.number);
      if (!connected || !connected.net || /^(?:unconnected|nc|-)$/i.test(connected.net)) {
        issues.push({
          severity: "error",
          code: "AUDIO_AMP_I2S_UNWIRED",
          target: `${part.ref}.${role.number}`,
          message: `${part.ref}（${part.libId}）是 I2S 功放，但 ${role.name}（${role.role}，脚 ${role.number}）未接网络；DIN、BCLK、LRCLK 必须分别接到控制器的 I2S 数据与时钟`,
        });
      }
    }
  }
  if (!i2sCapable && amplifiers.length && issues.every((issue) => issue.code === "AUDIO_AMP_INTERFACE_MISMATCH")) {
    // 每个功放都会有自己的接口不匹配诊断；这里不重复追加 MISSING。
    return issues;
  }
  return issues;
}

/**
 * 汇总需求实现类问题。由 materializeDesign 的 collect 调用于写入失败清单，
 * 也导出给回归测试直接验证。
 */
export function analyzeDesignRequirementImplementation(
  built: BuiltDesign,
  requirement: string,
  profile?: ModulePeripheralProfile | null,
): LintIssue[] {
  const issues: LintIssue[] = [];
  const conflicts = findRequirementConflicts(requirement, profile);
  for (const conflict of conflicts) {
    issues.push({
      severity: "error",
      code: conflict.code,
      target: conflict.target,
      message: `${conflict.message} ${conflict.recommendation}`,
    });
  }
  if (profile) issues.push(...moduleSupplyIssues(built, profile));
  const regulatorIssues = regulatorOutputs(built);
  // 需求明确点名 LDO/3.3V 稳压供电时，“稳压器只带指示灯”不是可选建议而是需求未实现。
  if (/(?:LDO|低压差|稳压(?:器|电路)?|3\.3\s*V|3V3)/i.test(requirement)) {
    for (const issue of regulatorIssues) issue.severity = "error";
  }
  issues.push(...regulatorIssues);
  issues.push(...independentPowerInputIssues(built, requirement));
  for (const message of stripSelectionErrors(built.parts, requirement))
    issues.push({severity: "error", code: "STRIP_SELECTION", target: "BOM", message});
  issues.push(...stripTopologyIssues(built.parts, requirement));
  issues.push(...singlePointGroundIssues(built, requirement));
  issues.push(...pluggableTerminalIssues(built, requirement));
  issues.push(...ahctLevelShifterIssues(built, requirement));
  issues.push(...pwmPinIssues(built, profile));
  issues.push(...i2sAmplifierIssues(built, requirement));
  return issues;
}

function rawParts(design: DesignJson): Array<Record<string, any>> {
  return Array.isArray(design.parts)
    ? design.parts.filter((item): item is Record<string, any> => Boolean(item && typeof item === "object"))
    : (design.parts && typeof design.parts === "object"
      ? Object.values(design.parts as Record<string, unknown>).filter((item): item is Record<string, any> => Boolean(item && typeof item === "object"))
      : []);
}

function rawModulePart(design: DesignJson, moduleRef: string): Record<string, any> | undefined {
  return rawParts(design).find((part) => String(part.ref ?? "") === moduleRef);
}

/**
 * 把误接到普通 GPIO 的舵机 PWM 网络迁到同一模组已核实的空闲 PWM 脚。
 * 找不到空闲 PWM 脚时不擅自改动，交给校验/修复轮处理。
 */
export function fixModulePwmAssignments(
  design: DesignJson,
  built: BuiltDesign,
  profile?: ModulePeripheralProfile | null,
): { design: DesignJson; changes: string[] } {
  const pins = profile?.pwmPins ?? [];
  if (!profile || !pins.length) return { design, changes: [] };
  const module = modulePart(built, profile);
  if (!module) return { design, changes: [] };
  const copy = { ...design, parts: clonedRawParts(design) };
  const raw = rawModulePart(copy, module.ref);
  if (!raw) return { design, changes: [] };
  const allowed = new Set(pins);
  const wrong = module.pins.filter((pin) => SERVO_PWM_NET.test(pin.net) && !allowed.has(pin.number));
  if (!wrong.length) return { design, changes: [] };
  const routes = controllerCapability(module.libId)?.routes.filter(p=>p.type==="PWM");
  const channel = (n:string) => routes?.find(r=>r.pins[0]===n)?.channel ?? n;
  const occupiedChannels = new Set(module.pins.filter(p=>allowed.has(p.number)).map(p=>channel(p.number)));
  const occupied = new Set(module.pins.map((pin) => pin.number));
  const nc = new Set(module.nc.map(String));
  const changes: string[] = [];
  const rawPins = (raw.pins && typeof raw.pins === "object" ? raw.pins : {}) as Record<string, unknown>;
  for (const pin of wrong) {
    const replacement = pins.find((candidate) => candidate !== pin.number && !occupied.has(candidate) && nc.has(candidate) && !occupiedChannels.has(channel(candidate)));
    if (!replacement) continue;
    rawPins[replacement] = pin.net;
    delete rawPins[pin.number];
    nc.delete(replacement);
    nc.add(pin.number);
    occupiedChannels.add(channel(replacement));
    occupied.add(replacement);
    occupied.delete(pin.number);
    changes.push(`${module.ref}.${pin.number}→${module.ref}.${replacement}：${pin.net} 改接已核实的 PWM 引脚`);
  }
  if (!changes.length) return { design, changes: [] };
  raw.pins = rawPins;
  raw.nc = [...nc];
  return { design: copy, changes };
}

function clonedRawParts(design: DesignJson): Array<Record<string, any>> {
  return rawParts(design).map((part) => ({
    ...part,
    pins: { ...(part.pins && typeof part.pins === "object" ? part.pins : {}) },
    nc: Array.isArray(part.nc) ? [...part.nc] : [],
  }));
}

/**
 * 需求明确写 I2S 数字功放时，把“选成模拟输入 Class-D”的 PAM8301 参考接线迁移到真实
 * I2S 功放 Audio:MAX98357A。仅在证据足够时执行：唯一功放、唯一 ICS-43434 时钟源、
 * 原模拟输入由 ESP32 模块 GPIO 直接驱动、差分输出均已连到扬声器网络、电源/地有效。
 * 其他功放、已有 I2S 接口、耦合电容/分压输入、共用/缺时钟等情况保持原样，交由 lint 阻断。
 */
export function fixI2sAmplifierInterface(
  design: DesignJson,
  built: BuiltDesign,
  requirement: string,
): { design: DesignJson; changes: string[] } {
  if (!requiresI2sAudioAmplifier(requirement)) return { design, changes: [] };
  const amplifiers = built.parts.filter((part) => /^(?:Audio|Amplifier_Audio):/.test(part.libId));
  if (amplifiers.length !== 1) return { design, changes: [] };
  const amp = amplifiers[0];
  if (amp.libId !== "Amplifier_Audio:PAM8301" || i2sAmpRolePins(amp).length >= 3) {
    return { design, changes: [] };
  }
  if (!readCandidate("Audio:MAX98357A")) return { design, changes: [] };
  const mics = built.parts.filter((part) => part.libId === "Sensor_Audio:ICS-43434");
  if (mics.length !== 1) return { design, changes: [] };
  const mic = mics[0];
  const clockBy = (pattern: RegExp) => mic.pins.find((pin) => pattern.test(pin.name));
  const ws = clockBy(/^(?:WS|LRCLK|LRCK)$/i);
  const sck = clockBy(/^(?:SCK|BCLK)$/i);
  if (!ws?.net || !sck?.net || ws.net === sck.net || isGroundName(ws.net) || isGroundName(sck.net)) {
    return { design, changes: [] };
  }

  const pinBy = (pattern: RegExp) => amp.pins.find((pin) => pattern.test(pin.name.trim()));
  const input = pinBy(/^(?:IN|INP|IN\+|AIN)$/i);
  const vdd = pinBy(/^(?:VDD|VCC)$/i);
  const gnd = pinBy(/^(?:GND|VSS)$/i);
  const outPos = pinBy(/^(?:OUT\+|OUTP|SPK\+|SPK_P)$/i);
  const outNeg = pinBy(/^(?:OUT-|OUTN|SPK-|SPK_N)$/i);
  if (!input?.net || !vdd?.net || !gnd?.net || !outPos?.net || !outNeg?.net) {
    return { design, changes: [] };
  }
  if (
    !isGroundName(gnd.net) || isGroundName(vdd.net) || isGroundName(input.net) ||
    outPos.net === outNeg.net || isGroundName(outPos.net) || isGroundName(outNeg.net)
  ) {
    return { design, changes: [] };
  }
  // 只有原 IN 确实是 ESP32-S3 模组直接驱动的 GPIO 才把该网复用为 I2S DIN。
  // 如果它来自电阻/耦合电容/运放，不能把模拟电平网络改名为数字音频数据。
  const drivenByEsp32 = (built.nets[input.net] ?? []).some(
    (entry) => entry.ref !== amp.ref && /^RF_Module:ESP32-S3-WROOM-1U?$/i.test(entry.libId),
  );
  if (!drivenByEsp32) return { design, changes: [] };

  // KiCad 生成器的独立复核按真实引脚角色核对网络名：DIN 网络必须能被识别为 DIN/AUDIO_DATA，
  // 不能沿用 PAM8301 的 AMP_IN（那会得到 PIN_ROLE：MAX98357A 期望 DIN，实际 AMP_IN）。
  // 只重命名这一条模拟输入/数据网，不同时改共享时钟或电源名。
  const DATA_NET = /(?:^|_)(?:SD|DIN|DATA|DOUT|DATA_OUT)\d*$/i;
  const dataNet = DATA_NET.test(input.net) ? input.net : "I2S_AMP_DIN";
  if (dataNet !== input.net && Object.hasOwn(built.nets, dataNet)) return { design, changes: [] };

  // 经核对过的 Audio:MAX98357A 引脚定义（本机真实符号，17 脚含裸露焊盘）。
  const replacementPins: Record<string, string> = {
    "1": dataNet, // DIN：复用原 ESP32 直连 GPIO 作为 I2S 播放数据
    "2": gnd.net, // GAIN_SLOT：GND
    "3": gnd.net,
    "4": vdd.net, // SD_MODE：拉高使能
    "7": vdd.net, // VDD
    "8": vdd.net,
    "9": outPos.net, // OUTP
    "10": outNeg.net, // OUTN
    "11": gnd.net,
    "14": ws.net, // LRCLK：与数字麦克风共享帧时钟
    "15": gnd.net,
    "16": sck.net, // BCLK：与数字麦克风共享位时钟
    "17": gnd.net, // 裸露焊盘接地
  };
  const parts = clonedRawParts(design);
  if (dataNet !== input.net) {
    for (const part of parts) {
      for (const [number, rawNet] of Object.entries(part.pins ?? {})) {
        if (rawNet === input.net) part.pins[number] = dataNet;
      }
    }
  }
  const index = parts.findIndex((part) => String(part.ref) === amp.ref);
  if (index < 0) return { design, changes: [] };
  const existing = parts[index];
  const replacement: Record<string, unknown> = {
    ...existing,
    libId: "Audio:MAX98357A",
    symbol: "Audio:MAX98357A",
    value: "MAX98357A",
    pins: replacementPins,
    nc: ["5", "6", "12", "13"],
  };
  delete replacement.footprint;
  parts[index] = replacement;
  const nextDesign: DesignJson = { ...design, parts };
  if (dataNet !== input.net && design.net_classes && typeof design.net_classes === "object") {
    const netClasses: Record<string, unknown> = {};
    for (const [name, rawGroup] of Object.entries(design.net_classes as Record<string, unknown>)) {
      if (!rawGroup || typeof rawGroup !== "object") {
        netClasses[name] = rawGroup;
        continue;
      }
      const group = rawGroup as Record<string, unknown>;
      if (Array.isArray(group.nets)) {
        group.nets = [...new Set(group.nets.map((net) => net === input.net ? dataNet : net))];
      }
      netClasses[name] = group;
    }
    nextDesign.net_classes = netClasses;
  }
  const change = `${amp.ref}: 模拟输入功放 PAM8301 → I2S 数字功放 MAX98357A（DIN=${dataNet}${dataNet !== input.net ? `，数据网 ${input.net}→${dataNet}` : ""}，BCLK=${sck.net}，LRCLK=${ws.net}；喇叭输出保留 ${outPos.net}/${outNeg.net}）`;
  return { design: nextDesign, changes: [change] };
}

/**
 * 电池经肖特基给 VCC 供电、USB 经保险丝/磁珠直通 VCC 时，电池会反向倒灌 VBUS。
 * 在 VCC 到 USB VBUS 的被动路径上，把靠近 VCC 的第一颗磁珠/电感替换为同向串联肖特基：
 * 保留保险丝和路径连通性，二极管阳极朝 USB、阴极朝 VCC。0Ω/磁珠的滤波功能由人工复核。
 */
export function fixBatteryUsbBackfeed(
  design: DesignJson,
  built: BuiltDesign,
): { design: DesignJson; changes: string[] } {
  const backfeeds = analyzeElectricalGraph(built).filter((issue) => issue.code === "USB_BACKFEED");
  if (!backfeeds.length) return { design, changes: [] };
  const diodeRef = backfeeds[0].target.split(".")[0];
  const diode = built.parts.find((part) => part.ref === diodeRef);
  if (!diode || !/^Device:D_Schottky$/i.test(diode.libId)) return { design, changes: [] };
  const cathode = diode.pins.find((pin) => pin.number === "1");
  const anode = diode.pins.find((pin) => pin.number === "2");
  if (!cathode?.net || !anode?.net) return { design, changes: [] };

  const vbusNets = new Set<string>();
  for (const part of built.parts) {
    if (!part.libId.startsWith("Connector:USB_C_Receptacle")) continue;
    for (const pin of part.pins) {
      if (/^VBUS$/i.test(pin.name) || /^[AB](?:4|9)$/.test(pin.number)) vbusNets.add(pin.net);
    }
  }
  if (!vbusNets.size) return { design, changes: [] };
  // 只允许沿明确的 DC 串联件找反向通路；不能把二极管/电阻/有源开关当成可替换导线。
  const passiveLink = /^Device:(?:L|L_Small|FerriteBead|Ferrite_Bead|Ferrite|Polyfuse|Fuse|Fuse_Small)$/;
  const adjacency = new Map<string, Array<{ to: string; part: BuiltDesignPart }>>();
  const connect = (from: string, to: string, part: BuiltDesignPart) => {
    const edges = adjacency.get(from) ?? [];
    edges.push({ to, part });
    adjacency.set(from, edges);
  };
  for (const part of built.parts) {
    if (!passiveLink.test(part.libId) || part.pins.length !== 2) continue;
    const a = part.pins[0].net;
    const b = part.pins[1].net;
    if (!a || !b || a === b) continue;
    connect(a, b, part);
    connect(b, a, part);
  }
  const previous = new Map<string, { from: string; part: BuiltDesignPart }>();
  const queue = [cathode.net];
  const seen = new Set(queue);
  for (let index = 0; index < queue.length; index += 1) {
    const net = queue[index];
    for (const edge of adjacency.get(net) ?? []) {
      if (seen.has(edge.to)) continue;
      previous.set(edge.to, { from: net, part: edge.part });
      if (vbusNets.has(edge.to)) {
        // 回溯 sys net → USB VBUS 的路径，优先替换最靠近 VCC 的磁珠/电感。
        const path: Array<{ from: string; to: string; part: BuiltDesignPart }> = [];
        let cursor = edge.to;
        while (cursor !== cathode.net) {
          const step = previous.get(cursor)!;
          path.unshift({ ...step, to: cursor });
          cursor = step.from;
        }
        const replace = path.find((step) => /^Device:(?:L|L_Small|FerriteBead|Ferrite_Bead|Ferrite)$/.test(step.part.libId));
        if (!replace) return { design, changes: [] };
        const parts = clonedRawParts(design);
        const removeIndex = parts.findIndex((part) => String(part.ref) === replace.part.ref);
        if (removeIndex < 0) return { design, changes: [] };
        const removed = parts.splice(removeIndex, 1)[0];
        const replacementRef = nextPartRef(parts, "D");
        parts.push({
          ref: replacementRef,
          libId: "Device:D_Schottky",
          symbol: "Device:D_Schottky",
          value: "SS14",
          // 1=K 朝系统 VCC；2=A 朝 USB 侧。电流只能 USB → 系统，电池不能反灌。
          pins: { "1": replace.from, "2": replace.to },
          nc: [],
        });
        const change = `${anode.net}→${cathode.net} 的电池防倒灌：将 ${String(removed.ref)}（${replace.part.libId}，${replace.from}↔${replace.to}）替换为 ${replacementRef}（Device:D_Schottky，1=K 接 ${replace.from}、2=A 接 ${replace.to}，SS14）；原滤波功能与压降需人工复核`;
        return { design: { ...design, parts }, changes: [change] };
      }
      seen.add(edge.to);
      queue.push(edge.to);
    }
  }
  return { design, changes: [] };
}
