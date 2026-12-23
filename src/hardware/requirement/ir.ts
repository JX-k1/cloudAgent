import { defaultMicSocket } from "../audioRequirements";
import { capabilityPrompt } from "./capabilities";
import { checkDedicated, dedicated, sharedRules, powerPaths, pathsPrompt, ph2Ports, ph2Prompt, inputSource, discrepancies, modelKey, type Inventory } from "./inventory";
import { z } from "zod";
import type { InterfaceRequirements } from "../interfaceRequirements";
import type { DesignDomain } from "../designDomain";
import { extractTargetModule, type ModulePeripheralProfile } from "../moduleProfiles";
import { HARDWARE_SCOPE_NOTE } from "../requirementScope";

const quote = z.string().trim().min(1).max(500);
const positive = z.number().finite().positive();
const pin = z.string().trim().regex(/^[A-Za-z0-9_]{1,20}$/);
const port = pin.transform(s => s.toUpperCase().replace(/^(P[A-Z])0+(\d+)$/, "$1$2"));
const mic = z.enum(["external2P", "onboardECM", "digital"]);
const ports = z.object({
  SDA: port.optional(), SCL: port.optional(), DC: port.optional(), CS: port.optional(),
}).strict();

// Facts are model output. A model cannot set the resolved domain or selected implementation.
export const factsSchema = z.object({
  dedicated: dedicated.optional(),
  power: z.object({
    input: inputSource,
    inputs: z.array(z.object({ source: inputSource, voltage: positive.nullable(), evidence: quote }).strict()).min(1).max(32).optional(),
    voltage: positive.nullable(),
    mains: z.enum(["on_board", "external", "none", "unknown"]),
    switchesMains: z.boolean().nullable(),
    evidence: z.array(quote).min(1).max(6),
  }).strict(),
  board: z.object({
    layers: positive.int().optional(), maxWidthMm: positive.optional(), maxHeightMm: positive.optional(),
  }).strict(),
  controller: z.string().trim().regex(/^[A-Za-z0-9_-]{2,40}$/).nullable(),
  microphone: z.object({
    allowed: z.array(mic).min(1).max(3),
    preferred: mic.optional(), channel: z.enum(["M1", "M2"]).optional(),
    biasOhm: positive.optional(), evidence: quote,
  }).strict().nullable(),
  button: z.enum(["required", "forbidden", "unspecified"]),
  controlOutput: z.object({
    allowed: z.array(z.enum(["PWM", "GPIO"])).min(1).max(2),
    ground: z.boolean(), evidence: quote,
  }).strict().nullable(),
  regulatedVoltages: z.array(positive.nullable()).max(32).optional(),
  portCounts: z.array(z.object({
    type: z.enum(["PWM","GPIO","PWM_OR_GPIO","UART","I2C","SPI","ADC","CAN","DAC"]),
    quantity: positive.int().max(256),
  }).strict()).max(64).optional(),
  powerPaths: powerPaths.optional(),
  ph2Ports: ph2Ports.optional(),
  speaker2P: z.boolean(),
  uart4P: z.boolean(),
  programming: z.object({ tx: pin, rx: pin, evidence: quote }).strict().nullable(),
  display: z.object({
    headerPins: positive.int().max(99).optional(), size: positive.int().max(99).optional(), pitch: positive.optional(), spi: z.boolean(),
    evidence:quote.optional(), ports, supply: z.enum(["module3V3", "3V3", "unspecified"]),
  }).strict().refine(d => (d.headerPins ?? d.size) !== undefined &&
    (d.headerPins === undefined || d.size === undefined || d.size === d.headerPins), "请填写排母针数 headerPins")
    .transform(({headerPins, ...display}) => ({...display, size:headerPins ?? display.size!})).nullable(),
  conflicts: z.array(quote).max(8),
}).strict();

export type HardwareFacts = z.infer<typeof factsSchema>;
export type RequirementIR = Readonly<{
  reviewPolicy?: { mode: import("../../db/hardwareSettings").ReviewMode; notes: string[]; diagnosticOnly: boolean };
  facts: HardwareFacts;
  directBattery?: boolean;
  domain: DesignDomain;
  interfaces: InterfaceRequirements;
} & ({version: 1; inventory?: never} | {version: 2; inventory: Inventory})>;

export const FACTS_PROMPT = [
  "同一个 JSON 的顶层必须有 blocks 和 facts。只提取用户对本 PCB 的事实，忽略范围说明、模组资料中的示例及软件功能。禁止自行输出设计域。不要杜撰参数。",
  'facts 格式（所有顶层键必填）：{"dedicated":{},"power":{"input":"dc","voltage":5,"inputs":[{"source":"dc","voltage":5,"evidence":"原文供电短句"}],"mains":"none","switchesMains":false,"evidence":["原文供电短句"]},"board":{},"controller":null,"microphone":null,"button":"unspecified","portCounts":[],"regulatedVoltages":[],"controlOutput":null,"powerPaths":[],"ph2Ports":[],"speaker2P":false,"uart4P":false,"programming":null,"display":null,"conflicts":[]}',
  'button=required/forbidden/unspecified 只描述本板实体按键。明确要求引出单独的 PWM 或 GPIO 控制端子时填 controlOutput={"allowed":["PWM","GPIO"],"ground":true,"evidence":"原文"}，只保留允许的信号类型，ground 表示必须同座引出地，其余情况 null。',
  'portCounts 必填，按原文列出所有必须独立引出的信号端口及数量，例如 [{"type":"PWM","quantity":4},{"type":"UART","quantity":2}]。type=PWM/GPIO/PWM_OR_GPIO(二选一)/UART/I2C/SPI/ADC/CAN/DAC。并列要求分列。只要求存在、未写数量时最低为 1，PWM/GPIO 记为 PWM_OR_GPIO，UART 按 TX/RX 对计。烧录、音频和屏幕排母不重复统计，无则 []。',
  "regulatedVoltages 逐路列出明确要求本板独立稳压产生的内部电源轨，例如 5V 输入、稳压 3.3V 给 MCU 填 [3.3]。未明电压填 null，模组自带 LDO 或模组输出、电平、禁止的稳压器不计，无则 []。",
  "power.inputs 必填，逐路列出本板所有独立输入，source=dc/usb/battery/ac_mains/unknown，voltage 是各路标称伏数或 null，evidence 逐字引用。含供电兼充电、备用等，共用 VCC 也要分列，如 USB 5V 和锂电池 3.7V 需分列 usb 和 battery。模组允许范围和内部输出不算外部输入。power.input 和 voltage 只作兼容摘要，取其中一路，不推断优先级。mains=on_board(本板接入、转换或开断市电，包括低压供电但触点接市电)/external(明确在别板)/none(普通低压且无本板市电)/unknown(归属不明)。switchesMains 是本板直接开断市电 true/false，无法确定 null。向外板发控制信号不算开断。不能仅凭整机用途推断。矛盾写入 conflicts。",
  "evidence 必须逐字摘录用户原文，power.evidence 数组分别包含供电和市电归属依据。board 仅填明确 layers、maxWidthMm、maxHeightMm 数字。controller 填原文明确指定的主控型号或系列，包括通用 MCU、STM32、ESP32 等，多个主控时填主控之一，未指定填 null。",
  '本板无咪头要求则 microphone=null，否则例如 {"allowed":["external2P"],"channel":"M1","biasOhm":2200,"evidence":"原文"}。allowed 只列允许的实现：外接咪头座 external2P、板载驻极体 onboardECM、数字麦 digital，二选一保留两项。仅明确时填 preferred、channel(M1/M2)、biasOhm。',
  "facts." + sharedRules,
  "facts." + pathsPrompt,
  "facts." + ph2Prompt,
  'speaker2P 仅独立 SPK± 二针喇叭座。uart4P 仅明确 TX/RX/GND 加空脚。指定主控烧录口脚号时 programming={"tx":"18","rx":"19","evidence":"原文"}，否则 null。明确屏幕排母才填 display={"headerPins":8,"pitch":2.54,"spi":true,"ports":{"SDA":"PA1"},"supply":"unspecified"}，headerPins 是排母针数（如 2.0 寸屏的 8P 排母填 8），pitch 是针距 mm 可省，ports 仅 SDA/SCL/CS/DC，supply=module3V3/3V3/unspecified。',
].join("\n");

type ReviewCode = "MISSING_PARAMETER" | "UNSUPPORTED_FEATURE" | "EXTRACTION_MISMATCH" | "ELECTRICAL_CONFLICT";
export class RequirementConflict extends Error {
  constructor(message: string, readonly review?: {
    code: ReviewCode; facts: HardwareFacts; inventory: Inventory; issues: string[];
  }) { super(message); }
}

function resolveDomain(p: HardwareFacts["power"]): DesignDomain {
  const sources = p.inputs ?? [{source:p.input, voltage:p.voltage}];
  if (!sources.some(s => s.source === p.input && s.voltage === p.voltage))
    throw new Error("供电摘要必须对应 inputs 中的同一路来源和电压");
  if (sources.some(s => s.source === "unknown")) throw new RequirementConflict("请明确本板各路输入电源");
  const direct = sources.some(s => s.source === "ac_mains") || p.switchesMains === true;
  if (direct && (p.mains === "none" || p.mains === "external"))
    throw new RequirementConflict("市电归属冲突，请明确本板是否接入或开断市电");
  if (direct || p.mains === "on_board") return "mains";
  if (p.input === "unknown" || p.mains === "unknown" || p.switchesMains === null)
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
  if (source.endsWith(HARDWARE_SCOPE_NOTE)) source = source.slice(0, -HARDWARE_SCOPE_NOTE.length).trimEnd();
  const { power, microphone: m, controller, display, programming } = facts;
  for (const evidence of [...power.evidence, ...(facts.powerPaths ?? []).map(p=>p.evidence), ...(power.inputs ?? []).map(s => s.evidence), m?.evidence, display?.evidence, programming?.evidence, facts.controlOutput?.evidence]) {
    if (evidence && !source.includes(evidence)) throw new Error("需求依据必须逐字引用用户原文：" + evidence);
  }
  if (facts.conflicts.length) throw new RequirementConflict("需求冲突：" + facts.conflicts.join("；"));
  const domain = resolveDomain(power);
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
  if (controller && !canonical(source).includes(canonical(controller))) throw new Error("主控型号缺少原文依据");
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
  return freezeSnapshot({ version: 1 as const, facts, domain, interfaces, ...(directBattery ? {directBattery} : {}) });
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
  const d = ir.facts.dedicated;
  return (ir.directBattery ? "电池正极与主控 VCC 必须同网，不能串联二极管。未要求 USB 直供主控时，USB 仅供充电管理，禁止另加 USB 到主控的供电支路。\n" : "") +
    (ir.interfaces.speakerOutput ? "喇叭功能必需，选型时保留喇叭或独立 2P 喇叭座，直接接 SPK+、SPK-，两脚不得悬空。\n" : "") +
    (d?.swd4P ? "独立 4P SWD 座接主控 SWDIO、SWCLK、3V3、GND。\n" : "") +
    (d?.relayComNo ? "继电器 COM、NO 分别接独立负载端子，保留触点额定值、驱动与保护要求。\n" : "") +
    (d?.spiDisplay ? "屏接口应实际引出 SCK、MOSI 及指定控制线，按确认的屏幕针序连接。\n" : "") +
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
