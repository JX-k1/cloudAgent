import { assignJlPin, normalizePort, validateJlPins, type PinAssignment } from "./jlPins";
import { isFirmwareRef, type FirmwareRef } from "../firmwareTemplates/reference";

export const dogTemplate = "mechanical-dog-v2";
export type ProductPinPlan = {
  module: string;
  template: typeof dogTemplate | FirmwareRef | null;
  pins: PinAssignment[];
  commandChanges?: { action: string; words: string; reply: string }[];
};

// 机械小狗 414027 / SDK 1574584。产品只定义角色、端口与信号，复用通道和编号由模组提供。
const dogRoles = [
  ["LF", "左前腿", "PC01", "PWM", 50], ["RF", "右前腿", "PC05", "PWM", 50],
  ["LB", "左后腿", "PC08", "PWM", 50], ["RB", "右后腿", "PC07", "PWM", 50],
  ["tail", "尾巴", "PC06", "PWM", 50],
  ["light1", "调光一路", "PA08", "PWM", 2000], ["light2", "调光二路", "PA07", "PWM", 2000],
  ["key", "触摸输入", "PA09", "GPIO"],
  ["res", "屏幕复位", "PA10", "LCD_RES"], ["sda", "屏幕数据", "PC10", "SPI_SDA"],
  ["scl", "屏幕时钟", "PC09", "SPI_SCL"], ["cs", "屏幕片选", "PH06", "LCD_CS"],
  ["dc", "屏幕指令", "PB01", "LCD_DC"], ["tx", "调试发送", "PA05", "UART0_TX"],
  ["rx", "调试接收", "PA06", "UART0_RX"],
] as const;
export type DogRole = typeof dogRoles[number][0];
type DogOptions = { lighting?: boolean; touchKey?: boolean; pinPlan?: ProductPinPlan };
const aliases: Partial<Record<DogRole, string>> = {
  res: "RES|RST|复位", sda: "SDA", scl: "SCL", cs: "CS|片选", dc: "DC",
  key: "触摸键|触摸按键", tail: "尾部", light1: "灯光一|调光1", light2: "灯光二|调光2",
  LF: "左前", RF: "右前", LB: "左后", RB: "右后", tx: "UART0_TX", rx: "UART0_RX",
};

export function dogAssignments(plan: DogOptions) {
  const selected = plan.pinPlan;
  if (selected && (selected.template !== dogTemplate || selected.module !== "JL-17T"))
    throw Error("机械小狗与当前产品引脚表版本不一致");
  const result = dogRoles.flatMap(([id, label, port, fn, frequency]) => {
    if ((id === "key" && plan.touchKey === false) || (id.startsWith("light") && !plan.lighting)) return [];
    const stored = selected?.pins.find((p) => p.id === id);
    if (selected && !stored) throw Error(`产品引脚表缺少${label}`);
    const pin = assignJlPin(id, label, stored?.port ?? port, fn, frequency);
    if (stored && (stored.fn !== pin.fn || stored.frequency !== pin.frequency || stored.label !== label))
      throw Error(`${label} 与固件模板功能或频率不一致`);
    return [pin];
  });
  if (selected) {
    validateJlPins(selected.pins);
    if (selected.pins.length !== result.length) throw Error("产品外设和引脚表不一致");
  }
  return validateJlPins(result);
}

export function dogWiringText(rows: PinAssignment[]) {
  const names: Record<string, string> = { cs: "CS", dc: "DC", res: "复位", sda: "SDA", scl: "SCL" };
  const ports = (freq: number) => rows.filter((p) => p.frequency === freq).map((p) => p.label + " " + p.port).join("、");
  const display = rows.filter((p) => names[p.id]).map((p) => names[p.id] + " " + p.port).join("、");
  return `屏幕接线为 ${display}。五路 50 Hz 舵机分别为${ports(50)}。` +
    (ports(2000) ? `两路 2000 Hz PWM 同步调节灯光亮度，${ports(2000)}。` : "");
}
export const deskDogWiringText = dogWiringText(dogAssignments({ lighting: true, touchKey: false }));

function rolePattern(id: DogRole, label: string) {
  return [label, aliases[id], /^(?:LF|RF|LB|RB)$/.test(id) ? id : ""].filter(Boolean).join("|");
}

// 修正模型在展示文字中重复的旧接线，避免软硬件提示里同时出现两套映射。
export function alignDogText(text: string, plan: ProductPinPlan) {
  const ports = new Map(plan.pins.map((p) => [p.id, p.port]));
  for (const [id, label] of dogRoles) {
    const port = ports.get(id);
    if (!port) continue;
    const key = rolePattern(id, label);
    text = text.replace(new RegExp(`((?:${key})\\s*(?:[:：=]|接到?|用|使用)?\\s*)P[A-H]\\d{1,2}`, "gi"), `$1${port}`);
    text = text.replace(new RegExp(`P[A-H]\\d{1,2}(\\s*[（(]\\s*(?:${key})[)）])`, "gi"), `${port}$1`);
  }
  return text.replace(pairPattern(), (match, role) => {
    const [a,b] = pairIds(role);
    return ports.has(a) && ports.has(b) ? `${role} ${ports.get(a)}/${ports.get(b)}` : match;
  });
}

function pairPattern() {
  return /(前腿|后腿|调光|灯光|CS\s*\/\s*DC)(?:舵机|输出)?\s*(?:[:：=接用]|改为|改到)?\s*(P[A-H]\d{1,2})\s*[/、和与]\s*(P[A-H]\d{1,2})/gi;
}
function pairIds(role: string): [DogRole, DogRole] {
  return role === "前腿" ? ["LF", "RF"] : role === "后腿" ? ["LB", "RB"]
    : role.includes("/") ? ["cs", "dc"] : ["light1", "light2"];
}

export function dogPortsFromText(text: string) {
  const ports = new Map<DogRole, string>();
  const positions = new Map<DogRole, number>();
  const assign = (id: DogRole, port: string, index: number) => {
    if ((positions.get(id) ?? -1) > index) return;
    positions.set(id, index);
    ports.set(id, normalizePort(port));
  };
  for (const [id, label] of dogRoles) {
    const key = rolePattern(id, label);
    const direct = new RegExp(`(?:${key})\\s*(?:(?:从|原为)?\\s*P[A-H]\\d{1,2}\\s*(?=改|换|移|挪))?(?:[:=：]|接到?|用|改为|改成|改到|换到|换成|使用|移到|挪到)?\\s*(P[A-H]\\d{1,2})`, "gi");
    for (const m of text.matchAll(direct)) assign(id, m[1], m.index);
    for (const m of text.matchAll(new RegExp(`(P[A-H]\\d{1,2})\\s*[（(]\\s*(?:${key})[)）]`, "gi"))) assign(id, m[1], m.index);
  }
  for (const m of text.matchAll(pairPattern())) {
    const [a, b] = pairIds(m[1]);
    assign(a, m[2], m.index); assign(b, m[3], m.index);
  }
  return ports;
}

export function dogPinPlan(options: DogOptions, input: string, previous?: ProductPinPlan): ProductPinPlan {
  const overrides = dogPortsFromText(input);
  const defaults = dogAssignments(options);
  for (const m of input.matchAll(/(P[A-H]\d{1,2})\s*(?:改为|改成|改到|换到|换成|移到|挪到|→)\s*(P[A-H]\d{1,2})/gi)) {
    const from = (previous?.pins ?? defaults).find((p) => p.port === normalizePort(m[1]));
    if (!from) throw Error(`原端口 ${m[1]} 未分配，请指明需要修改的信号`);
    overrides.set(from.id as DogRole, normalizePort(m[2]));
  }
  const pins = defaults.map((p) => {
    const id = p.id as DogRole;
    const port = overrides.get(id) ?? previous?.pins.find((x) => x.id === id)?.port ?? p.port;
    const role = dogRoles.find((r) => r[0] === id)!;
    return assignJlPin(p.id, p.label, port, role[3], p.frequency);
  });
  return { module: "JL-17T", template: dogTemplate, pins: validateJlPins(pins) };
}

// 模型只建议用途、端口和功能，不接受其提供的焊盘、平台号或验证状态。
export function customPinPlan(proposals: unknown): ProductPinPlan {
  if (!Array.isArray(proposals) || proposals.length > 16) throw Error("请核对 JL-17T1 的端口数量");
  const pins = proposals.map((p, index) => {
    if (typeof p?.port !== "string" || typeof p?.function !== "string" || typeof p?.label !== "string" ||
        !p.label.trim() || !/^[\u4e00-\u9fff\w ()（）-]{1,28}$/.test(p.label))
      throw Error("每个信号需要填写用途、端口和复用功能");
    return assignJlPin("signal" + index, p.label, p.port, p.function, p.frequency);
  });
  return { module: "JL-17T", template: null, pins: validateJlPins(pins) };
}

export function checkPinPlan(plan: ProductPinPlan) {
  if (isFirmwareRef(plan.template) && Array.isArray(plan.pins) && plan.module) {
    if (plan.module === "JL-17T") validateJlPins(plan.pins);
    return plan;
  }
  if (plan.module !== "JL-17T" || !Array.isArray(plan.pins) || (plan.template !== null && plan.template !== dogTemplate))
    throw Error("无法识别产品引脚表，请重新生成简报");
  validateJlPins(plan.pins);
  if (plan.template === dogTemplate) dogAssignments({
    pinPlan: plan, lighting: plan.pins.some((p) => p.id === "light1"), touchKey: plan.pins.some((p) => p.id === "key"),
  });
  return plan;
}

export function pinPlanText(plan: ProductPinPlan) {
  return plan.pins.map((p) => `${p.label} ${p.port} / ${p.pad ? "焊盘 " + p.pad : "平台编号 " + p.pin} / ${p.fn}` + (p.frequency ? ` / ${p.frequency} Hz` : "")).join("\n");
}

export function verifyPinPlan(doc: any, plan: ProductPinPlan) {
  checkPinPlan(plan);
  if (plan.module === "JL-17T" ? doc?._p_system_ !== "jl_ac791n" || Number(doc.module_id) !== 52
      : doc?._module_name_ !== plan.module) throw Error("产品引脚表与模组不一致");
  const raw = doc._ver_list[0].pin_config;
  const pins = typeof raw === "string" ? JSON.parse(raw) : raw;
  for (const p of plan.pins) {
    const matches = pins.filter((row: any) => String(row.pin) === p.pin || (plan.module === "JL-17T" && row.function === p.fn));
    if (matches.length !== 1 || String(matches[0].pin) !== p.pin || matches[0].function !== p.fn ||
        (p.frequency && Number(matches[0].params?.frequency) !== p.frequency))
      throw Error(`${p.label} ${p.port} 与已确认引脚表不一致`);
  }
}
