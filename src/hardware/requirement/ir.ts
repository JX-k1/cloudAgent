import { defaultMicSocket } from "../audioRequirements";
import { hardwarePortName } from "../portNames";
import { capabilityPrompt } from "./capabilities";
import { checkDedicated, checkPowerPathEvidence, dedicated, sharedRules, powerPaths, pathsPrompt, ph2Ports, ph2Prompt, inputSource, discrepancies, modelKey, optionalField, spiHeaderFlags, type Inventory } from "./inventory";
import { z } from "zod";
import type { InterfaceRequirements } from "../interfaceRequirements";
import type { DesignDomain } from "../designDomain";
import { extractTargetModule, type ModulePeripheralProfile } from "../moduleProfiles";
import { citationPrompt, resolveCitation, cleanSource } from "./evidence";
import { requiresPumpSwitch } from "./pump";
import { controllerModel, controllerOptions, groundedModel, resolveControllerReference } from "./controllerModel";

const quote = z.string().trim().min(1).max(500);
const positive = z.number().finite().positive();
const pin = z.string().trim().regex(/^[A-Za-z0-9_]{1,20}$/);
const port = pin.transform(hardwarePortName);
const mic = z.enum(["external2P", "onboardECM", "digital"]);
const portsShape = {
  SDA: optionalField(port), SCL: optionalField(port), DC: optionalField(port), CS: optionalField(port),
};
const ports = z.object(portsShape).strip().transform(value =>
  Object.fromEntries(Object.entries(value).filter(([, pin]) => pin !== undefined)) as typeof value);
const powerInputShape = { source: inputSource, voltage: positive.nullable(), evidence: quote };
const powerShape = {
  input: optionalField(inputSource),
  inputs: optionalField(z.array(z.object(powerInputShape).strip()).min(1).max(32)),
  voltage: positive.nullable().optional(),
  mains: z.enum(["on_board", "external", "none", "unknown"]),
  switchesMains: z.boolean().nullable(),
  evidence: z.array(quote).min(1).max(6),
};
const boardShape = {
  layers: optionalField(positive.int()), maxWidthMm: optionalField(positive), maxHeightMm: optionalField(positive),
};
const microphoneShape = {
  allowed: z.array(mic).min(1).max(3),
  preferred: optionalField(mic), channel: optionalField(z.enum(["M1", "M2"])),
  biasOhm: optionalField(positive), evidence: quote,
};
const controlOutputShape = {
  allowed: z.array(z.enum(["PWM", "GPIO"])).min(1).max(2),
  ground: z.boolean(), evidence: quote,
};
const portCountShape = {
  type: z.enum(["PWM","GPIO","PWM_OR_GPIO","UART","I2C","SPI","ADC","CAN","DAC"]),
  quantity: positive.int().max(256),
};
const programmingShape = { tx: pin, rx: pin, evidence: quote };
const headerPinCount = z.preprocess(value => {
  const match = typeof value === "string" && /^(\d{1,2})\s*[Pp]?$/.exec(value.trim());
  return match ? Number(match[1]) : value;
}, positive.int().max(99));
// Older plans used size for the pin count. Do not advertise it to the model:
// screen diagonals and resolutions are not connector specifications.
const legacyDisplaySize = z.preprocess(value => {
  if (typeof value === "string" && /^(?:\d+\.\d+|\d+(?:\.\d+)?\s*(?:英?寸|in(?:ch(?:es)?)?|["″])|\d+\s*[x×]\s*\d+)$/i.test(value.trim()))
    return undefined;
  return value;
}, optionalField(headerPinCount));
const displayShape = {
  headerPins: optionalField(headerPinCount), pitch: optionalField(positive), spi: z.boolean(),
  evidence: optionalField(z.union([quote, z.array(quote).min(1).max(6)])),
  ports: z.preprocess(value => value == null ? {} : value, ports),
  supply: z.enum(["module3V3", "3V3", "unspecified"]),
};

// Facts are model output. A model cannot set the resolved domain or selected implementation.
const factsShape = {
  dedicated: optionalField(dedicated),
  power: z.object(powerShape).strip().transform((power, ctx) => {
    // Older plans supply a compatibility summary. Never mix a source from
    // one row with the voltage of another or change the rows under review.
    const { inputs, input, voltage } = power;
    if (!inputs && input !== undefined && voltage !== undefined)
      return { ...power, input, voltage };
    if (!inputs) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "缺少逐路供电输入 power.inputs" });
      return z.NEVER;
    }
    // The summary is optional and has no priority semantics. A legacy
    // source hint can be used only if it identifies a single input.
    const candidates = inputs.filter(s => s.source === input);
    const row = input === undefined ? inputs[0] :
      candidates.length === 1 ? candidates[0] : candidates.find(s => s.voltage === voltage);
    if (!row || (voltage != null && !inputs.some(s => s.voltage === voltage))) {
      const details = inputs.map(s => s.source + " " + (s.voltage ?? "未知") + "V").join("、");
      ctx.addIssue({ code: z.ZodIssueCode.custom,
        message: "供电摘要 " + (input ?? "未指定") + " " + (voltage ?? "未知") +
          "V 与 power.inputs 不符（" + details + "），请核对各路供电并省略摘要" });
      return z.NEVER;
    }
    return { ...power, input: row.source, voltage: row.voltage };
  }),
  board: z.object(boardShape).strip(),
  controller: controllerModel.nullable(),
  microphone: z.object(microphoneShape).strip().nullable(),
  button: z.enum(["required", "forbidden", "unspecified"]),
  controlOutput: z.object(controlOutputShape).strip().nullable(),
  regulatedVoltages: optionalField(z.array(positive.nullable()).max(32)),
  portCounts: optionalField(z.array(z.object(portCountShape).strip()).max(64)),
  powerPaths: optionalField(powerPaths),
  ph2Ports: optionalField(ph2Ports),
  speaker2P: z.boolean(),
  uart4P: z.boolean(),
  programming: z.object(programmingShape).strip().nullable(),
  display: z.object({ ...displayShape, size: legacyDisplaySize }).strip().refine(d => (d.headerPins ?? d.size) !== undefined &&
    (d.headerPins === undefined || d.size === undefined || d.size === d.headerPins), "请核对排母针数，只用 headerPins 填写针数，不填屏幕尺寸")
    .transform(({headerPins, ...display}) => ({...display, size:headerPins ?? display.size!})).nullable(),
  conflicts: z.array(quote).max(8),
};
export const factsSchema = z.object(factsShape).strict();
const FACTS_FIELDS = [
  "顶层只允许 " + Object.keys(factsShape).join("、"),
  "power 只允许 " + Object.keys(powerShape).join("、"),
  "power.inputs 项只允许 " + Object.keys(powerInputShape).join("、"),
  "board 只允许 " + Object.keys(boardShape).join("、"),
  "microphone 只允许 " + Object.keys(microphoneShape).join("、"),
  "controlOutput 只允许 " + Object.keys(controlOutputShape).join("、"),
  "portCounts 项只允许 " + Object.keys(portCountShape).join("、"),
  "programming 只允许 " + Object.keys(programmingShape).join("、"),
  "display 只允许 " + Object.keys(displayShape).join("、"),
  "display.ports 只允许 " + Object.keys(portsShape).join("、"),
].join("；");

export type HardwareFacts = z.infer<typeof factsSchema>;
export type RequirementIR = Readonly<{
  reviewPolicy?: { mode: import("../../db/hardwareSettings").ReviewMode; notes: string[]; diagnosticOnly: boolean };
  facts: HardwareFacts;
  directBattery?: boolean;
  batteryProtection?: boolean;
  pumpSwitch?: boolean;
  noIndicators?: boolean;
  domain: DesignDomain;
  interfaces: InterfaceRequirements;
} & ({version: 1; inventory?: never} | {version: 2; inventory: Inventory})>;

export const FACTS_PROMPT = [
  "同一个 JSON 的顶层必须有 blocks 和 facts。只提取用户对本 PCB 的事实，忽略范围说明、模组资料中的示例及软件功能。禁止自行输出设计域。不要杜撰参数。",
  citationPrompt,
  'facts.controller 必须是单个字符串或 null。若 controllerOptions 中有对应型号，填写其编号，例如 "controller":"@1"。否则只填原文型号，保留订货后缀，不带器件描述、引脚数或封装。不要填对象、数组或数字。',
  "conflicts 仅列无法同时满足的明确要求，逐项指出相互矛盾的两条原文依据。缺少选型细节不代表冲突，未提供的参数保持未指定，关键参数缺失由独立复核列出。无矛盾时 conflicts 必须为 []。",
  'facts 格式（所有顶层键必填）：{"dedicated":{},"power":{"inputs":[{"source":"dc","voltage":5,"evidence":"@1"}],"mains":"none","switchesMains":false,"evidence":["@1"]},"board":{},"controller":null,"microphone":null,"button":"unspecified","portCounts":[],"regulatedVoltages":[],"controlOutput":null,"powerPaths":[],"ph2Ports":[],"speaker2P":false,"uart4P":false,"programming":null,"display":null,"conflicts":[]}',
  "字段名必须与下面的 schema 一致：" + FACTS_FIELDS + "。不得新增未列出的字段。",
  'button=required/forbidden/unspecified 只描述本板实体按键。明确要求引出单独的 PWM 或 GPIO 控制端子时填 controlOutput={"allowed":["PWM","GPIO"],"ground":true,"evidence":"@1"}，只保留允许的信号类型，ground 表示必须同座引出地，其余情况 null。',
  'portCounts 必填，按原文列出所有必须独立引出的信号端口及数量，例如 [{"type":"PWM","quantity":4},{"type":"UART","quantity":2}]。type=PWM/GPIO/PWM_OR_GPIO(二选一)/UART/I2C/SPI/ADC/CAN/DAC。并列要求分列。只要求存在、未写数量时最低为 1，PWM/GPIO 记为 PWM_OR_GPIO，UART 按 TX/RX 对计。已填 programming 的烧录口、音频和屏幕专用信号不重复统计，无则 []。',
  "regulatedVoltages 逐路列出明确要求本板独立稳压产生的内部电源轨，例如 5V 输入、稳压 3.3V 给 MCU 填 [3.3]。未明电压填 null，模组自带 LDO 或模组输出、电平、禁止的稳压器不计，无则 []。",
  "power.inputs 必填，逐路列出本板所有独立输入，source=dc/usb/battery/ac_mains/unknown，voltage 是各路标称伏数或 null，evidence 填原文编号。含供电兼充电、备用等，共用 VCC 也要分列，如 USB 5V 和锂电池 3.7V 需分列 usb 和 battery。模组允许范围和内部输出不算外部输入。只在 inputs 各项内填写来源与电压，不另列摘要，不推断优先级。mains=on_board(本板接入、转换或开断市电，包括低压供电但触点接市电)/external(明确在别板)/none(普通低压且无本板市电)/unknown(归属不明)。switchesMains 是本板直接开断市电 true/false，无法确定 null。向外板发控制信号不算开断。不能仅凭整机用途推断。矛盾写入 conflicts。",
  "未指定的可选字段直接省略（空对象填 {}），不要用 null 代替字符串、数字、数组或对象；只有明确允许为空的字段（如 controller、microphone、programming、display、controlOutput，或电压未知时的 voltage）才填 null。",
  "power.evidence 数组分别包含供电和市电归属依据的编号。board 仅填明确 layers、maxWidthMm、maxHeightMm 数字。controller 填原文明确指定的主控型号或系列，包括通用 MCU、STM32、ESP32 等，多个主控时填主控之一，未指定填 null。",
  '本板无咪头要求则 microphone=null，否则例如 {"allowed":["external2P"],"channel":"M1","biasOhm":2200,"evidence":"@1"}。allowed 只列允许的实现：外接咪头座 external2P、板载驻极体 onboardECM、数字麦 digital，二选一保留两项。仅明确时填 preferred、channel(M1/M2)、biasOhm。',
  "facts." + sharedRules,
  "facts." + pathsPrompt,
  "facts." + ph2Prompt,
  'speaker2P 仅独立 SPK± 二针喇叭座。uart4P 仅明确 TX/RX/GND 加空脚。指定主控烧录口脚号时 programming={"tx":"18","rx":"19","evidence":"@1"}，否则 null。',
  '明确针数的屏幕排针或排母才填 display={"headerPins":8,"pitch":2.54,"spi":true,"evidence":"@1","ports":{"SDA":"PA1"},"supply":"unspecified"}。headerPins 只填排母针数整数（如 2.0 寸屏的 8P 排母填 8），不填屏幕尺寸或分辨率。display.evidence 只填标明针数的单个原文编号字符串，不填数组。pitch 是针距 mm 可省，ports 仅填原文明示的 SDA/SCL/CS/DC 脚号，未指定的信号省略（不得填 null），全部未指定时 ports 填 {}，supply=module3V3/3V3/unspecified。',
].join("\n");

type ReviewCode = "MISSING_PARAMETER" | "UNSUPPORTED_FEATURE" | "EXTRACTION_MISMATCH" | "ELECTRICAL_CONFLICT";
export class RequirementConflict extends Error {
  constructor(message: string, readonly review?: {
    code: ReviewCode; facts: HardwareFacts; inventory: Inventory; issues: string[];
  }) { super(message); }
}

function resolveDomain(p: HardwareFacts["power"]): DesignDomain {
  const sources = p.inputs ?? [{source:p.input, voltage:p.voltage}];
  if (sources.some(s => s.source === "unknown")) throw new RequirementConflict("请明确本板各路输入电源");
  const direct = sources.some(s => s.source === "ac_mains") || p.switchesMains === true;
  if (direct && (p.mains === "none" || p.mains === "external"))
    throw new RequirementConflict("市电归属冲突，请明确本板是否接入或开断市电");
  if (direct || p.mains === "on_board") return "mains";
  if (p.mains === "unknown" || p.switchesMains === null)
    throw new RequirementConflict("请明确本板输入电源以及市电负载是否完全由外板处理");
  // 低压生成器不覆盖高压直流板，不能仅因 input=dc 就放行。
  if (sources.some(s => s.voltage !== null && s.voltage > 60))
    throw new RequirementConflict("本板输入超出低压生成器支持范围，请核对高压直流设计");
  return "low-voltage";
}

const canonical = (id: string) => id.toUpperCase().replace(/[-_ ]/g, "");
export function resolveRequirement(raw: unknown, source: string, profile?: ModulePeripheralProfile | null): RequirementIR {
  const parsed = factsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("硬件需求字段无效：" + parsed.error.issues.slice(0, 5)
    .map(i => i.path.join(".") + " " + i.message).join("；"));
  const facts = parsed.data;
  const cite = resolveCitation(source);
  source = cleanSource(source);
  const options = controllerOptions(source);
  if (facts.controller) {
    const model = resolveControllerReference(facts.controller,options);
    facts.controller = groundedModel(model,source);
  } else if (Object.keys(options).length && /(?:^|\n)目标芯片[\/／]模组[：:]/.test(source)) {
    throw new Error("规划遗漏原文明确指定的目标主控，请核对 controllerOptions 并填写对应编号");
  }
  const { power, microphone: m, controller, display, programming } = facts;
  power.evidence = power.evidence.map(cite);
  if (display?.evidence) {
    // Validate every reference before retaining the primary quote in the IR.
    display.evidence = Array.isArray(display.evidence) ? display.evidence.map(cite)[0] : cite(display.evidence);
  }
  for (const item of [...(facts.powerPaths ?? []), ...(power.inputs ?? []), m, programming, facts.controlOutput])
    if (item?.evidence) item.evidence = cite(item.evidence);
  checkPowerPathEvidence(facts.powerPaths);
  if (facts.conflicts.length) throw new RequirementConflict("需求冲突：" + facts.conflicts.join("；"));
  const domain = resolveDomain(power);
  if (display) facts.dedicated = spiHeaderFlags(source, facts.dedicated, display.spi);
  checkDedicated(source, facts.dedicated);
  // Avoid selecting a board-mounted capsule based solely on the planner's preference.
  if (m && m.allowed.includes("onboardECM") && !m.allowed.includes("digital") && defaultMicSocket(source)) {
    m.allowed = ["external2P"];
    if (m.preferred === "onboardECM") delete m.preferred;
  }
  const explicit = extractTargetModule(source);
  if (explicit && profile?.aliases?.some(alias => canonical(alias) === canonical(explicit)) &&
      !controller && /^(?:CI|SU|JL)/i.test(explicit))
    throw new Error("规划缺少明确指定的语音主控型号 " + explicit);
  if (controller && /^(?:CI|SU|JL)[- _]?\d/i.test(controller) && profile?.aliases?.length &&
      !profile.aliases.some(alias => canonical(alias) === canonical(controller)))
    throw new RequirementConflict("主控型号与模组资料不一致，请核对型号");
  if (controller && canonical(controller) === "CI03T" && programming &&
      (programming.tx !== "18" || programming.rx !== "19"))
    throw new RequirementConflict("CI-03T 烧录口应为 TX 18、RX 19，请核对引脚");
  if (programming && programming.tx === programming.rx) throw new Error("烧录 TX/RX 引脚冲突");
  if (display) {
    const assigned = Object.values(display.ports);
    if (display.size < assigned.length) throw new Error("屏幕排母针数不足以接出指定信号，请核对 headerPins");
    if (new Set(assigned).size !== assigned.length) throw new Error("屏幕信号占用同一端口");
  }
  if (m?.preferred && !m.allowed.includes(m.preferred)) throw new Error("咪头偏好不在允许方案中");
  if (m && new Set(m.allowed).size !== m.allowed.length) throw new Error("咪头方案重复");
  const available = m?.allowed.filter(x => !(profile?.mic === "external-element" && x === "digital"));
  const selected = m?.preferred ?? (available?.includes("external2P") ? "external2P" : available?.[0]);
  if (m && (!selected || !available?.includes(selected) || profile?.mic === "integrated" || profile?.mic === "socket"))
    throw new Error("咪头要求与目标模组能力冲突，请核对外接方式");
  if ((facts.ph2Ports?.includes("microphone") && selected !== "external2P") ||
      (facts.ph2Ports?.includes("speaker") && !facts.speaker2P) ||
      new Set(facts.ph2Ports).size !== (facts.ph2Ports?.length ?? 0))
    throw new Error("PH2.0 音频接口与外接端子要求不一致或重复");
  const header = display ? {size:display.size,pitch:display.pitch,spi:display.spi,
    ports:display.ports,supply:display.supply} : undefined;
  const interfaces: InterfaceRequirements = {
    ...(facts.ph2Ports?.length ? {ph2Ports:facts.ph2Ports} : {}),
    version: 1, controller: controller && canonical(controller) === "JL17T" ? "JL-17T1" : controller ?? undefined,
    microphone: selected ?? "unspecified",
    ...(/(?:喇叭|扬声器)\s*[（(]或\s*2P\s*(?:喇叭|扬声器)插座[）)]\s*直接接(?:模组|主控)\s*SPK±/i.test(source) &&
        !/(?:无需|不用|不接|禁止|可选|如需)[^。；\n]{0,20}(?:喇叭|扬声器)/.test(source)
      ? { speakerOutput: true } : {}),
    channel: m?.channel, speaker2P: facts.speaker2P, uart4P: facts.uart4P, display: header,
  };
  const directBattery = /(?:^|[，。；：\n\s])电池正极直连(?:模组|主控)\s*VCC\b/i.test(source);
  const batteryProtection = source.split(/[，,。；;\n]/).some(clause => {
    const text = clause.replace(/\s/g,"");
    if (/(?:不需要?|不要|不配|不经|不设|不得|禁止|取消|可选|自带|外置|板外|无需)[^。；]{0,32}(?:保护|DW01)/i.test(text)) return false;
    return /电池经(?:过)?(?:电池|电芯)?保护电路|(?:需包含|必须包含|板载|需设计|需增加|配|经)(?:充电管理(?:电路)?(?:[（(][^）)]{1,32}[）)])?[与和、及])?(?:电池|电芯)保护电路/.test(text);
  });
  const noIndicators = /(?:不配置|不使用|不放|不要|不设|不需要|无需|禁止|不得|不加|不装)(?:用户未要求的)?(?:屏幕|按键|显示屏|实体按键|、|和|及|\s)*(?:充电|状态|电源|LED)?指示灯/i.test(source);
  return freezeSnapshot({ version: 1 as const, facts, domain, interfaces, ...(directBattery ? {directBattery} : {}),
    ...(requiresPumpSwitch(source) ? {pumpSwitch:true} : {}),
    ...(batteryProtection ? {batteryProtection} : {}), ...(noIndicators ? {noIndicators} : {}) });
}

export function reviewedRequirement(plan: RequirementIR, inventory: Inventory): RequirementIR {
  const issues = discrepancies(plan.facts, inventory);
  const counts = (ports: Array<{type:string; quantity:number}>) => {
    const sums = new Map<string, number>();
    for (const p of ports) sums.set(p.type, (sums.get(p.type) ?? 0) + p.quantity);
    return JSON.stringify([...sums].sort());
  };
  if (counts(plan.facts.portCounts ?? []) !== counts(inventory.interfaces))
    issues.push("接口类型或数量不一致，规划 " + counts(plan.facts.portCounts ?? []) + "，复核 " + counts(inventory.interfaces));
  if (issues.length) {
    const unknown = inventory.unresolved;
    const code: ReviewCode = issues.some(i => /市电|短路|电压冲突|供电或充电路径|供电输入类型|内部稳压|相互矛盾/.test(i))
      ? "ELECTRICAL_CONFLICT" : unknown.some(i => /无法表达|不支持|无法表示|不在.*范围/.test(i))
      ? "UNSUPPORTED_FEATURE" : unknown.length ? "MISSING_PARAMETER" : "EXTRACTION_MISMATCH";
    const summary = {
      MISSING_PARAMETER: "请补充以下硬件参数后重新生成",
      UNSUPPORTED_FEATURE: "当前生成器无法表示以下要求",
      EXTRACTION_MISMATCH: "需求独立复核未通过",
      ELECTRICAL_CONFLICT: "请核对供电或电气约束",
    };
    throw new RequirementConflict(summary[code] + "：" + issues.join("；"), {code, facts: plan.facts, inventory, issues});
  }
  const target = inventory.controllers.find(c => modelKey(c.model) === modelKey(plan.facts.controller ?? ""));
  return freezeSnapshot({ ...plan, version: 2 as const, inventory,
    interfaces: { ...plan.interfaces, controllerMatch: target?.match } });
}

function freezeSnapshot<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freezeSnapshot(child);
    Object.freeze(value);
  }
  return value;
}

// Pass decisions, never the quoted user text, to downstream system prompts.
export function decisionPrompt(ir: RequirementIR): string {
  const { power, board, programming, microphone } = ir.facts;
  const battery = ir.inventory?.powerDomains.some(p => p.role === "battery" && p.voltage !== null);
  const rated3V3 = ir.inventory?.powerDomains.some(p => p.role === "regulated" && p.voltage === 3.3 &&
    p.minCurrentMa !== undefined && p.minCurrentMa >= 500 && p.minCurrentMa <= 1000);
  const d = ir.facts.dedicated;
  return (ir.noIndicators ? "禁止添加指示灯、充电 LED 和对应限流支路，MCP73831 的 STAT 标 nc。\n" : "") +
    (ir.pumpSwitch ? "水泵外接两针端子，一脚接 +5V，另一脚接 N 沟道 MOSFET 漏极，源极接 GND。栅极经电阻接独立 GPIO 并下拉到 GND。续流二极管 K 接 +5V、A 接漏极。可用 Transistor_FET:AO3400A 和 Diode:SS14 做诊断，额定电流和温升必须另核。\n" : "") +
    (ir.batteryProtection ? "单节电池板载保护须预留 DW01A、双 MOS、两颗电阻及去耦电容。电池座正极接实选充电芯片的 BAT 输出（TP4056-42-ESOP8 脚5，MCP73831-2-OT 脚3）。负极 BAT_NEG 仅接 DW01A 脚6、滤波电容负端和放电 MOS 源极。按实选管脚表核对共漏端及充放电方向。若选 DMG9926UDM，脚3 接 BAT_NEG，脚1 接系统 GND，2/5 共漏同网，4 接 DW 脚1 OD，6 接 DW 脚3 OC。DW 脚2 经 1k 接系统 GND，脚5 经 100Ω 接电池正极并以 100nF 接 BAT_NEG，脚4 悬空。禁止短接 BAT_NEG 与系统地。\n" : "") +
    (ir.directBattery ? "电池正极与主控 VCC 必须同网，不能串联二极管。未要求 USB 直供主控时，USB 仅供充电管理，禁止另加 USB 到主控的供电支路。\n" : "") +
    (ir.interfaces.speakerOutput ? "原文允许喇叭或 2P 喇叭插座，选用独立 Connector_Generic:Conn_01x02 喇叭座，1 接 SPK+、2 接 SPK-，不得悬空。喇叭外接，不另检索或导入喇叭本体。\n" : "") +
    (d?.swd4P ? "独立 4P SWD 座接主控 SWDIO、SWCLK、3V3、GND。\n" : "") +
    (d?.relayComNo ? "继电器 COM、NO 分别接独立负载端子，保留触点额定值、驱动与保护要求。\n" : "") +
    (d?.spiDisplay ? "屏接口应实际引出 SCK、MOSI 及指定控制线，按确认的屏幕针序连接。\n" : "") +
    (rated3V3 && power.voltage === 5 && (power.inputs?.length ?? 1) === 1 ?
      "5V 输入、3.3V 大电流稳压输出：若工艺、拓扑和尺寸允许，优先检索 Converter_DCDC:TSR_1-2433，value 用 TSR 1-2433，直插模块 1 接 +5V、2 接 GND、3 接 +3V3。输入最低 4.75V，必须复核启动压降。不要再并联 LDO。\n" : "") +
    (ir.inventory ? capabilityPrompt(ir.inventory) : "") + (battery ? "电池端子 value 必须标明需求中的标称电压，电池正极网名用 BAT+ 或 VBAT，不能把标称电压写成充电截止电压。\n" : "") +
    "已确定的板级约束，保持不变：" + JSON.stringify({
    ...(ir.inventory ? { kind: ir.inventory.kind,
      controllers: ir.inventory.controllers.map(({evidence, ...c}) => c),
      requiredPorts: ir.inventory.interfaces.map(({evidence, ...p}) => p),
      powerPaths: ir.inventory.powerPaths?.map(({evidence,...p})=>p),
      powerDomains: ir.inventory.powerDomains.map(({evidence, ...p}) => p) } : {}),
    dedicated: ir.facts.dedicated,
    domain: ir.domain, board, mains: power.mains,
    ...(!ir.inventory ? {input:power.input, voltage:power.voltage} : {}),
    button: ir.facts.button,
    controlOutput: ir.facts.controlOutput && { allowed: ir.facts.controlOutput.allowed, ground: ir.facts.controlOutput.ground },
    interfaces: ir.interfaces, biasOhm: microphone?.biasOhm,
    programming: programming && { tx: programming.tx, rx: programming.rx },
  });
}
